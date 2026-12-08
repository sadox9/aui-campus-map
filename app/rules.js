/*
 * AUI Campus Map — shared rules + change files. Runs in the browser (live checks in the editor) and in Node
 * (automatic checks on every proposal, and applying accepted proposals to the map data).
 *
 *   CampusRules.makeChanges(base, edited)  -> change file ({ format, created, ops }) — only what differs
 *   CampusRules.applyChanges(base, changes) -> new map data
 *   CampusRules.summarize(changes)          -> "2 buildings added, 1 road changed"
 *   CampusRules.check(data, changes?)       -> [{ rule, message, where }] — problems the change would CREATE
 *
 * "data" = { network: {nodes, edges}, buildings, surfaces, boundary }  (lat/lng everywhere)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CampusRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var LAT0 = 33.539454, LNG0 = -5.106426, M_LAT = 110574, M_LNG = 111320 * Math.cos((LAT0 * Math.PI) / 180);
  function M(p) { return [(p[1] - LNG0) * M_LNG, (p[0] - LAT0) * M_LAT]; }
  function round6(v) { return Math.round(v * 1e6) / 1e6; }

  // ---------- geometry ----------
  function segDist(p, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }
  function inside(p, P) { var c = false; for (var i = 0, j = P.length - 1; i < P.length; j = i++) { var xi = P[i][0], yi = P[i][1], xj = P[j][0], yj = P[j][1]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c; } return c; }
  function edgeDist(p, P) { var b = Infinity; for (var i = 0; i < P.length; i++) b = Math.min(b, segDist(p, P[i], P[(i + 1) % P.length])); return b; }
  function bbox(P) { var a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; P.forEach(function (p) { if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > d) d = p[1]; }); return [a, b, c, d]; }
  function bbHit(A, B, m) { return !(A[2] + m < B[0] || B[2] + m < A[0] || A[3] + m < B[1] || B[3] + m < A[1]); }
  function area(P) { var a = 0; for (var i = 0; i < P.length; i++) { var p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return Math.abs(a / 2); }
  /** two polygons overlap (sharing a border is fine) */
  function polysOverlap(A, B, inner) {
    var EPS = 0.05; inner = inner == null ? 0.3 : inner;
    if (!bbHit(bbox(A), bbox(B), 0)) return false;
    var cross = function (o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); };
    for (var i = 0; i < A.length; i++) { var p1 = A[i], p2 = A[(i + 1) % A.length], l1 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
      for (var j = 0; j < B.length; j++) { var q1 = B[j], q2 = B[(j + 1) % B.length], l2 = Math.hypot(q2[0] - q1[0], q2[1] - q1[1]) || 1;
        var o1 = cross(p1, p2, q1) / l1, o2 = cross(p1, p2, q2) / l1, o3 = cross(q1, q2, p1) / l2, o4 = cross(q1, q2, p2) / l2;
        if (Math.abs(o1) > EPS && Math.abs(o2) > EPS && Math.abs(o3) > EPS && Math.abs(o4) > EPS && (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)) return true; } }
    var deep = function (P, Q) { return P.some(function (p) { return inside(p, Q) && edgeDist(p, Q) > inner; }); };
    if (deep(A, B) || deep(B, A)) return true;
    var cen = function (P) { var x = 0, y = 0; P.forEach(function (p) { x += p[0]; y += p[1]; }); return [x / P.length, y / P.length]; };
    var ca = cen(A), cb = cen(B);
    return (inside(ca, B) && inside(ca, A) && edgeDist(ca, B) > inner) || (inside(cb, A) && inside(cb, B) && edgeDist(cb, A) > inner);
  }
  /** every corner is a right angle (the shape is made of squares/rectangles, rotated as a whole) */
  function isRectilinear(P, tolDeg) {
    var tol = Math.sin(((tolDeg || 3) * Math.PI) / 180);
    for (var i = 0; i < P.length; i++) {
      var a = P[(i + P.length - 1) % P.length], b = P[i], c = P[(i + 1) % P.length];
      var u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]], lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
      if (lu < 0.05 || lv < 0.05) continue;
      var dot = (u[0] * v[0] + u[1] * v[1]) / (lu * lv), crs = (u[0] * v[1] - u[1] * v[0]) / (lu * lv);
      var straight = Math.abs(crs) < tol && dot > 0, right = Math.abs(dot) < tol;
      if (!straight && !right) return false;
    }
    return true;
  }

  // ---------- roads ----------
  function roadKey(e) { return e.kind + '|' + e.coords.map(function (c) { return round6(c[0]) + ',' + round6(c[1]); }).join(';'); }
  function roadFacts(e) { var o = { kind: e.kind, coords: e.coords.map(function (c) { return [round6(c[0]), round6(c[1])]; }) }; ['name', 'oneway', 'restricted', 'noFoot', 'source'].forEach(function (k) { if (e[k]) o[k] = e[k]; }); return o; }
  /** campus roads may not run alongside another road (within 4.5 m, same direction ±30°) for more than 8 m */
  function roadOverlaps(edges) {
    var lines = edges.map(function (e) { return e.coords.map(M); }), G = 20, grid = new Map();
    lines.forEach(function (l, i) { for (var k = 0; k < l.length - 1; k++) { var a = l[k], b = l[k + 1], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / G) + 1;
      for (var t = 0; t <= n; t++) { var c = Math.floor((a[0] + ((b[0] - a[0]) * t) / n) / G) + ',' + Math.floor((a[1] + ((b[1] - a[1]) * t) / n) / G); if (!grid.has(c)) grid.set(c, new Set()); grid.get(c).add(i); } } });
    var near = function (p, j, d) { var l = lines[j]; for (var k = 0; k < l.length - 1; k++) { if (segDist(p, l[k], l[k + 1]) >= 4.5) continue; var sx = l[k + 1][0] - l[k][0], sy = l[k + 1][1] - l[k][1], L = Math.hypot(sx, sy) || 1; if (Math.abs((sx * d[0] + sy * d[1]) / L) > 0.866) return true; } return false; };
    var bad = [];
    lines.forEach(function (l, i) {
      if (edges[i].source === 'osm-town') return;
      var total = 0; for (var k = 1; k < l.length; k++) total += Math.hypot(l[k][0] - l[k - 1][0], l[k][1] - l[k - 1][1]);
      var acc = 0, run = 0, worst = 0;
      for (var k2 = 1; k2 < l.length; k2++) {
        var a = l[k2 - 1], b = l[k2], L = Math.hypot(b[0] - a[0], b[1] - a[1]), dir = [(b[0] - a[0]) / (L || 1), (b[1] - a[1]) / (L || 1)];
        for (var t = 0; t < L; t += 2) {
          var p = [a[0] + ((b[0] - a[0]) * t) / L, a[1] + ((b[1] - a[1]) * t) / L], s = acc + t;
          if (s < 8 || s > total - 8) { run = 0; continue; }
          var cands = new Set(); for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) (grid.get((Math.floor(p[0] / G) + dx) + ',' + (Math.floor(p[1] / G) + dy)) || []).forEach(function (j) { cands.add(j); });
          cands.delete(i); var hit = false; cands.forEach(function (j) { if (!hit && near(p, j, dir)) hit = true; });
          run = hit ? run + 2 : 0; worst = Math.max(worst, run);
        }
        acc += L;
      }
      if (worst > 8) bad.push(i);
    });
    return bad;
  }

  // ---------- change files ----------
  function bFacts(b) { var o = { id: b.id, ring: b.ring.map(function (p) { return [round6(p[0]), round6(p[1])]; }), levels: b.levels || 2, kind: b.kind || 'ACADEMIC' }; if (b.name) o.name = b.name; if (b.number) o.number = b.number; ['center', 'areaM2', 'osmRef', 'osmLabel', 'ringOverride'].forEach(function (k) { if (b[k] != null) o[k] = b[k]; }); return o; }
  function sFacts(s) { return { id: s.id, type: s.type, ring: s.ring.map(function (p) { return [round6(p[0]), round6(p[1])]; }) }; }
  var same = function (a, b) { return JSON.stringify(a) === JSON.stringify(b); };
  function diffById(baseList, editList, facts, cmp) {
    var bm = new Map(baseList.map(function (x) { return [x.id, facts(x)]; })), em = new Map(editList.map(function (x) { return [x.id, facts(x)]; }));
    var upsert = [], del = [];
    em.forEach(function (v, id) { var o = bm.get(id); if (!o || !same(cmp ? cmp(o) : o, cmp ? cmp(v) : v)) upsert.push(v); });
    bm.forEach(function (v, id) { if (!em.has(id)) del.push(id); });
    return { upsert: upsert, delete: del };
  }
  var bCompare = function (b) { return { ring: b.ring, levels: b.levels, kind: b.kind, name: b.name || null, number: b.number || null }; };
  function makeChanges(base, edited) {
    var bk = new Map(base.network.edges.map(function (e) { return [roadKey(e), roadFacts(e)]; }));
    var ek = new Map(edited.network.edges.map(function (e) { return [roadKey(e), roadFacts(e)]; }));
    var add = [], remove = [];
    ek.forEach(function (v, k) { var o = bk.get(k); if (!o || !same(o, v)) add.push(v); if (o && !same(o, v)) remove.push(k); });
    bk.forEach(function (v, k) { if (!ek.has(k)) remove.push(k); });
    return {
      format: 1, created: new Date().toISOString(),
      ops: {
        buildings: diffById(base.buildings, edited.buildings, bFacts, bCompare),
        surfaces: diffById(base.surfaces || [], edited.surfaces || [], sFacts),
        roads: { add: add, remove: remove },
        terrain: terrainDiff(base.elevation, edited.elevation),
      },
    };
  }
  /** landscaping: the heights that differ from the official terrain, as [cell index, new height] (0.1 m) */
  function terrainDiff(b, e) {
    var set = [];
    if (b && e && b.grid && e.grid && b.rows === e.rows && b.cols === e.cols)
      for (var i = 0; i < b.grid.length; i++) { var h = Math.round(e.grid[i] * 10) / 10; if (Math.abs(h - b.grid[i]) >= 0.05) set.push([i, h]); }
    return { rows: b ? b.rows : 0, cols: b ? b.cols : 0, set: set };
  }
  function terrainSet(o) { return o && o.terrain && Array.isArray(o.terrain.set) ? o.terrain.set : []; }
  function countChanges(c) { if (!c || !c.ops) return 0; var o = c.ops; return o.buildings.upsert.length + o.buildings.delete.length + o.surfaces.upsert.length + o.surfaces.delete.length + o.roads.add.length + o.roads.remove.length + (terrainSet(o).length ? 1 : 0); }
  function summarize(c, base) {
    if (!countChanges(c)) return 'No changes yet';
    var o = c.ops, parts = [], ids = new Set(((base && base.buildings) || []).map(function (b) { return b.id; }));
    var bAdd = o.buildings.upsert.filter(function (b) { return !ids.has(b.id); }).length, bMod = o.buildings.upsert.length - bAdd;
    var plural = function (n, w) { return n + ' ' + w + (n > 1 ? 's' : ''); };
    if (bAdd) parts.push(plural(bAdd, 'building') + ' added'); if (bMod) parts.push(plural(bMod, 'building') + ' changed'); if (o.buildings.delete.length) parts.push(plural(o.buildings.delete.length, 'building') + ' removed');
    var sAll = o.surfaces.upsert.length + o.surfaces.delete.length; if (sAll) parts.push(plural(sAll, 'area') + ' painted / changed');
    var rAdd = o.roads.add.length, rDel = o.roads.remove.length; if (rAdd || rDel) parts.push(plural(Math.max(rAdd, rDel), 'road piece') + ' edited');
    if (terrainSet(o).length) parts.push('landscaping (' + Math.round(terrainSet(o).length * cellArea(base)) .toLocaleString('en') + ' m² of ground reshaped)');
    return parts.join(' · ');
  }
  function applyChanges(base, c) {
    var d = JSON.parse(JSON.stringify(base)), o = c.ops, warn = [];
    // buildings + surfaces by id
    var up = function (list, items, facts) { var m = new Map(list.map(function (x, i) { return [x.id, i]; })); items.forEach(function (x) { var i = m.get(x.id); if (i == null) list.push(x); else list[i] = Object.assign({}, list[i], x); }); };
    up(d.buildings, o.buildings.upsert); d.buildings = d.buildings.filter(function (b) { return o.buildings.delete.indexOf(b.id) < 0; });
    d.surfaces = d.surfaces || []; up(d.surfaces, o.surfaces.upsert); d.surfaces = d.surfaces.filter(function (s) { return o.surfaces.delete.indexOf(s.id) < 0; });
    // roads by geometry, then rebuild the junctions from the road ends
    var removeSet = new Set(o.roads.remove), have = new Set(d.network.edges.map(roadKey));
    o.roads.remove.forEach(function (k) { if (!have.has(k)) warn.push('a removed road was already gone'); });
    var edges = d.network.edges.filter(function (e) { return !removeSet.has(roadKey(e)); }).concat(o.roads.add.map(function (e) { return Object.assign({ source: 'community', smooth: false }, e); }));
    var nodeAt = new Map(), nodes = [], nid = 0;
    d.network.nodes.forEach(function (n) { nid = Math.max(nid, n.id + 1); });
    var keep = new Map(d.network.nodes.map(function (n) { return [round6(n.lat) + ',' + round6(n.lng), n.id]; }));
    var node = function (c) { var k = round6(c[0]) + ',' + round6(c[1]); if (!nodeAt.has(k)) { var id = keep.has(k) ? keep.get(k) : nid++; nodeAt.set(k, id); nodes.push({ id: id, lat: round6(c[0]), lng: round6(c[1]) }); } return nodeAt.get(k); };
    edges.forEach(function (e, i) { e.id = i; e.from = node(e.coords[0]); e.to = node(e.coords[e.coords.length - 1]); });
    d.network = { nodes: nodes, edges: edges };
    var ts = terrainSet(o);
    if (ts.length && d.elevation && d.elevation.grid) {
      if (o.terrain.rows !== d.elevation.rows || o.terrain.cols !== d.elevation.cols) warn.push('landscaping was made for a different terrain grid — skipped');
      else ts.forEach(function (x) { if (x[0] >= 0 && x[0] < d.elevation.grid.length && isFinite(x[1])) d.elevation.grid[x[0]] = x[1]; });
    }
    return { data: d, warnings: warn };
  }

  // ---------- checks ----------
  function problems(d) {
    var out = [], campus = (d.boundary || []).map(M);
    var inCampus = function (p, tol) { return !campus.length || inside(p, campus) || edgeDist(p, campus) <= tol; };
    var edges = d.network.edges;
    roadOverlaps(edges).forEach(function (i) { out.push({ rule: 'road-overlap', key: 'ro:' + roadKey(edges[i]), message: 'Two roads run on top of each other', where: edges[i].coords[0] }); });
    var B = d.buildings.map(function (b) { return { b: b, P: b.ring.map(M) }; });
    B.forEach(function (x) { x.bb = bbox(x.P); });
    var roads = edges.map(function (e) { var l = e.coords.map(M); return { e: e, l: l, bb: bbox(l) }; });
    var half = { primary: 3.6, street: 2.7 };
    B.forEach(function (x) {
      roads.forEach(function (r) {
        if (!bbHit(x.bb, r.bb, 5)) return;
        var hit = false;
        if (r.e.kind === 'path') hit = r.l.some(function (p) { return inside(p, x.P) && edgeDist(p, x.P) > 1.2; });
        else { var h = half[r.e.kind] || 2.7; hit = r.l.some(function (p) { return inside(p, x.P); }) || x.P.some(function (q) { for (var k = 0; k < r.l.length - 1; k++) if (segDist(q, r.l[k], r.l[k + 1]) < h * 0.8) return true; return false; }); }
        if (hit) out.push({ rule: 'building-on-road', key: 'br:' + x.b.id + ':' + roadKey(r.e), message: 'A building sits on a road or path (' + (x.b.name || x.b.number || x.b.id) + ')', where: x.b.ring[0] });
      });
    });
    for (var i = 0; i < B.length; i++) for (var j = i + 1; j < B.length; j++)
      if (bbHit(B[i].bb, B[j].bb, 0) && polysOverlap(B[i].P, B[j].P, 0.4)) out.push({ rule: 'building-overlap', key: 'bo:' + [B[i].b.id, B[j].b.id].sort().join('|'), message: 'Two buildings overlap (' + (B[i].b.name || B[i].b.id) + ', ' + (B[j].b.name || B[j].b.id) + ')', where: B[i].b.ring[0] });
    var S = (d.surfaces || []).map(function (s) { return { s: s, P: s.ring.map(M) }; });
    for (var a = 0; a < S.length; a++) for (var b2 = a + 1; b2 < S.length; b2++) if (polysOverlap(S[a].P, S[b2].P)) out.push({ rule: 'surface-overlap', key: 'so:' + [S[a].s.id, S[b2].s.id].sort().join('|'), message: 'Two painted areas overlap', where: S[a].s.ring[0] });
    S.forEach(function (x) { if (x.P.some(function (p) { return !inCampus(p, 3); })) out.push({ rule: 'outside-campus', key: 'sc:' + x.s.id, message: 'A painted area goes outside the campus', where: x.s.ring[0] }); });
    B.forEach(function (x) { if (x.P.some(function (p) { return !inCampus(p, 3); })) out.push({ rule: 'outside-campus', key: 'bc:' + x.b.id, message: 'A building is outside the campus (' + (x.b.name || x.b.id) + ')', where: x.b.ring[0] }); });
    return out;
  }
  /** problems the change CREATES (problems already in the map are not the contributor's fault) + change-only rules */
  function check(base, changes, beforeKeys) {
    var before = beforeKeys || new Set(problems(base).map(function (p) { return p.key; }));
    var res = applyChanges(base, changes), after = problems(res.data);
    var out = after.filter(function (p) { return !before.has(p.key); });
    var campus = (base.boundary || []).map(M);
    var outside = function (c) { return c.some(function (p) { var q = M(p); return campus.length && !inside(q, campus) && edgeDist(q, campus) > 25; }); };
    var o = changes.ops, baseIds = new Set(base.buildings.map(function (b) { return b.id; }));
    o.roads.add.forEach(function (e) { if (outside(e.coords)) out.push({ rule: 'outside-campus', message: 'A new or changed road is outside the campus', where: e.coords[0] }); });
    var byKey = new Map(base.network.edges.map(function (e) { return [roadKey(e), e]; }));
    o.roads.remove.forEach(function (k) { var e = byKey.get(k); if (e && (e.source === 'osm-town' || outside(e.coords))) out.push({ rule: 'outside-campus', message: 'A road outside the campus was removed or changed (only the campus can be edited)', where: e.coords[0] }); });
    o.buildings.upsert.forEach(function (b) { if (!baseIds.has(b.id) && !isRectilinear(b.ring.map(M))) out.push({ rule: 'square-buildings', message: 'New buildings must be made of squares/rectangles (right angles only) — ' + (b.name || b.id), where: b.ring[0] }); });
    var ts = terrainSet(o), ev = base.elevation;
    if (ts.length) {
      if (!ev || !ev.grid || o.terrain.rows !== ev.rows || o.terrain.cols !== ev.cols) out.push({ rule: 'terrain-grid', message: 'The landscaping was made for a different version of the terrain — please redo it' });
      else {
        var tooMuch = null, outsideT = null;
        ts.forEach(function (x) {
          var i = x[0], r = Math.floor(i / ev.cols), cI = i % ev.cols;
          var lat = ev.bbox.n - (r / (ev.rows - 1)) * (ev.bbox.n - ev.bbox.s), lng = ev.bbox.w + (cI / (ev.cols - 1)) * (ev.bbox.e - ev.bbox.w), q = M([lat, lng]);
          if (!isFinite(x[1]) || Math.abs(x[1] - ev.grid[i]) > TERRAIN_MAX) tooMuch = tooMuch || [lat, lng];
          if (campus.length && !inside(q, campus) && edgeDist(q, campus) > 30) outsideT = outsideT || [lat, lng];
        });
        if (tooMuch) out.push({ rule: 'terrain-limit', message: 'The ground was raised or lowered by more than ' + TERRAIN_MAX + ' m somewhere', where: tooMuch });
        if (outsideT) out.push({ rule: 'outside-campus', message: 'The landscaping goes outside the campus', where: outsideT });
      }
    }
    return out;
  }
  var TERRAIN_MAX = 30;
  function cellArea(d) { var ev = d && d.elevation; if (!ev || !ev.bbox) return 150; return ((ev.bbox.e - ev.bbox.w) * M_LNG / (ev.cols - 1)) * ((ev.bbox.n - ev.bbox.s) * M_LAT / (ev.rows - 1)); }

  return { M: M, TERRAIN_MAX: TERRAIN_MAX, terrainSet: terrainSet, isRectilinear: isRectilinear, polysOverlap: polysOverlap, roadKey: roadKey, roadOverlaps: roadOverlaps, area: area,
    makeChanges: makeChanges, applyChanges: applyChanges, summarize: summarize, countChanges: countChanges, problems: problems, check: check };
});
