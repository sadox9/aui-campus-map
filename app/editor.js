/*
 * Campus map EDITOR — road building with Cities: Skylines conventions, constraints enforced live.
 *
 *  Road tools (1 Main road · 2 Street · 3 Footpath), modes (Tab): Straight · Curved · Freeform
 *    Left-click   place the start point, then every click BUILDS a segment and keeps going from its end
 *    Right-click  step back: drop the pending bend point / start point; again = leave the tool (Esc too)
 *    Snapping (G) to junctions, roads and 90°/straight guides · hold Alt to place freely · Shift = 15° steps
 *  B Bulldoze (click or drag over roads/buildings) · U Upgrade (click a road -> selected road type)
 *  V Move/select: drag junctions, bend roads, move/rotate/resize buildings (Q/E, +/-, PgUp/PgDn, arrows)
 *  Camera: W A S D pan · wheel zoom · middle-drag or Space+drag pan · Ctrl+Z / Ctrl+Y undo/redo
 *
 * Hard rule: roads never overlap (any change that would overlap is refused; the server refuses it too).
 * Also checked: everything connected (cul-de-sacs OK), no building on a road/path, no overlapping buildings.
 */
(function () {
  'use strict';
  var M_LAT = 110574;
  var HALF = { primary: 4, street: 3, path: 1 };            // corridor half-widths (m)
  var OVERLAP = 4.5;                                         // two roads closer than this along their length overlap
  var KIND_COLOR = { primary: '#ffffff', street: '#f5f0e6', path: '#c9b48a' };

  var $ = function (id) { return document.getElementById(id); };
  var E = window.CampusEditor = { active: false };
  var doc = null, base = null, history = [], future = [], dirty = false, saveT = 0;
  var tool = 'select', sel = null, drag = null, draft = null, lastValidation = null;
  var mode = 'straight', snapOn = true, roadKind = 'street', held = {}, panning = false;
  var roadDir = 'two';   // new roads: 'two' = two-way, 'one' = one-way in the direction they are drawn
  function reverseEdge(e) { var t = e.a; e.a = e.b; e.b = t; e.mid = e.mid.slice().reverse(); }
  function setOneway(e, on) { if (e.kind === 'path') return toast('Footpaths are always two-way.', true); snapshot(); if (on) e.oneway = true; else delete e.oneway; changed(on ? 'One-way (arrows show the direction)' : 'Two-way'); }
  function setRoadDir(d) { roadDir = d; toast(d === 'one' ? 'New roads: one-way, in the direction you draw' : 'New roads: two-way'); renderPanel(); redraw(); }
  var KIND_NAME = { primary: 'Main road', street: 'Street', path: 'Footpath' };
  var zoneKind = 'ACADEMIC';
  // ---------- landscaping (terrain brush) ----------
  var TR = E.terrain = { mode: 'shift', size: 40, strength: 0.5, hover: null, stroke: null, slopeA: null };
  var TMODES = [['shift', 'Raise / Lower', 'Left-click raises · right-click (or Ctrl) lowers'], ['level', 'Level', 'Flattens to the height where you start'], ['soften', 'Soften', 'Smooths bumps and sharp edges'], ['slope', 'Slope', 'Click a start point, then brush a ramp towards it']];
  var tgrid = null;   // cached cell positions (metres) + campus mask for the current terrain grid
  function tGrid() {
    var ev = doc && doc.elevation; if (!ev || !ev.grid) return null;
    if (tgrid && tgrid.ev === ev) return tgrid;
    var X = [], Y = [], mask = new Uint8Array(ev.rows * ev.cols);
    for (var c = 0; c < ev.cols; c++) X.push(toM(lat0, ev.bbox.w + (c / (ev.cols - 1)) * (ev.bbox.e - ev.bbox.w))[0]);
    for (var r = 0; r < ev.rows; r++) Y.push(toM(ev.bbox.n - (r / (ev.rows - 1)) * (ev.bbox.n - ev.bbox.s), lng0)[1]);
    for (r = 0; r < ev.rows; r++) for (c = 0; c < ev.cols; c++) mask[r * ev.cols + c] = inCampus([X[c], Y[r]], 30) ? 1 : 0;
    var off = CampusBackend.base() && CampusBackend.base().elevation;
    tgrid = { ev: ev, X: X, Y: Y, mask: mask, dx: X[1] - X[0], dy: Y[0] - Y[1], orig: off && off.grid && off.grid.length === ev.grid.length ? off.grid : ev.grid.slice() };
    return tgrid;
  }
  function heightAt(m) {
    var g = tGrid(); if (!g) return null; var ev = g.ev;
    var fc = (m[0] - g.X[0]) / g.dx, fr = (g.Y[0] - m[1]) / g.dy, c = Math.max(0, Math.min(ev.cols - 2, Math.floor(fc))), r = Math.max(0, Math.min(ev.rows - 2, Math.floor(fr))), a = Math.min(1, Math.max(0, fc - c)), b = Math.min(1, Math.max(0, fr - r));
    var G = function (rr, cc) { return ev.grid[rr * ev.cols + cc]; };
    return G(r, c) * (1 - a) * (1 - b) + G(r, c + 1) * a * (1 - b) + G(r + 1, c) * (1 - a) * b + G(r + 1, c + 1) * a * b;
  }
  /** one brush step at metre point m for dt seconds; returns true if anything moved */
  function brush(m, dt, lower) {
    var g = tGrid(); if (!g) return false; var ev = g.ev, H = ev.grid, R = TR.size, k = TR.strength, MAX = (window.CampusRules && CampusRules.TERRAIN_MAX) || 30;
    var c0 = Math.max(0, Math.floor((m[0] - R - g.X[0]) / g.dx)), c1 = Math.min(ev.cols - 1, Math.ceil((m[0] + R - g.X[0]) / g.dx));
    var r0 = Math.max(0, Math.floor((g.Y[0] - (m[1] + R)) / g.dy)), r1 = Math.min(ev.rows - 1, Math.ceil((g.Y[0] - (m[1] - R)) / g.dy));
    var src = TR.mode === 'soften' ? H.slice() : H, moved = false, blocked = false;
    for (var r = r0; r <= r1; r++) for (var c = c0; c <= c1; c++) {
      var d = Math.hypot(g.X[c] - m[0], g.Y[r] - m[1]); if (d > R) continue;
      var i = r * ev.cols + c; if (!g.mask[i]) { blocked = true; continue; }
      var w = 0.5 + 0.5 * Math.cos(Math.PI * d / R), h = H[i], nh = h;
      if (TR.mode === 'shift') nh = h + (lower ? -1 : 1) * 10 * k * w * dt;
      else if (TR.mode === 'level') nh = h + (TR.stroke.target - h) * Math.min(1, 7 * k * w * dt);
      else if (TR.mode === 'soften') {
        var sum = 0, n = 0; for (var dr = -1; dr <= 1; dr++) for (var dc = -1; dc <= 1; dc++) { var rr = r + dr, cc = c + dc; if (rr >= 0 && rr < ev.rows && cc >= 0 && cc < ev.cols) { sum += src[rr * ev.cols + cc]; n++; } }
        nh = h + (sum / n - h) * Math.min(1, 9 * k * w * dt);
      } else if (TR.mode === 'slope' && TR.slopeA && TR.stroke.B) {
        var A = TR.slopeA, B = TR.stroke.B, vx = B.m[0] - A.m[0], vy = B.m[1] - A.m[1], L2 = vx * vx + vy * vy || 1;
        var t = Math.max(0, Math.min(1, ((g.X[c] - A.m[0]) * vx + (g.Y[r] - A.m[1]) * vy) / L2));
        nh = h + (A.h + (B.h - A.h) * t - h) * Math.min(1, 7 * k * w * dt);
      }
      nh = Math.max(g.orig[i] - MAX, Math.min(g.orig[i] + MAX, nh));
      if (Math.abs(nh - h) > 1e-4) { H[i] = nh; moved = true; }
    }
    if (moved) terrainVer++;   // contour lines need recomputing
    if (blocked && !TR.warned) { TR.warned = true; toast('Only the campus can be landscaped — the brush stops at the edge.', true); }
    return moved;
  }
  function terrainTick(now) {
    var st = TR.stroke; if (!st || !E.active) return;
    var dt = Math.min(0.05, (now - st.t) / 1000); st.t = now;
    if (TR.hover && brush(TR.hover, dt, st.lower)) { st.moved = true; if (now - (st.drawn || 0) > 33) { st.drawn = now; window.__view.refreshTerrain(); } }   // terrain only, not the whole map
    requestAnimationFrame(terrainTick);
  }
  function terrainDown(e, p) {
    var m = mAt(p[0], p[1]); TR.hover = m;
    if (!tGrid()) return toast('No terrain data loaded.', true);
    if (TR.mode === 'slope' && (!TR.slopeA || e.shiftKey)) { TR.slopeA = { m: m, h: heightAt(m) }; toast('Slope start set — now brush where the ramp should go (Shift+click to move the start).'); renderPanel(); return redraw(); }
    snapshot(); TR.warned = false;
    TR.stroke = { t: performance.now(), lower: e.button === 2 || e.ctrlKey, target: heightAt(m), B: { m: m, h: heightAt(m) }, moved: false };
    drag = { terrain: true }; capture(e); requestAnimationFrame(terrainTick);
  }
  function terrainUp() {
    var st = TR.stroke; TR.stroke = null; if (!st) return;
    if (!st.moved) { history.pop(); return; }
    changed(null, true);
  }
  var bDraft = null;   // { angle, rects: [[x0,y0,x1,y1] in the building's own frame], cur }
  function bFrame(angle) { var c = Math.cos(angle), s2 = Math.sin(angle); return { to: function (p) { return [p[0] * c + p[1] * s2, -p[0] * s2 + p[1] * c]; }, from: function (q) { return [q[0] * c - q[1] * s2, q[0] * s2 + q[1] * c]; } }; }
  function snapHalf(v) { return Math.round(v * 2) / 2; }   // 0.5 m grid: clean right-angled shapes
  function rectPoly(r) { var x0 = Math.min(r[0], r[2]), x1 = Math.max(r[0], r[2]), y0 = Math.min(r[1], r[3]), y1 = Math.max(r[1], r[3]); return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; }
  function draftOutline() {   // union of the rectangles (still in the building frame) -> one outline, or null
    if (!bDraft || !bDraft.rects.length || !window.polygonClipping) return null;
    var polys = bDraft.rects.map(function (r) { var p = rectPoly(r); return [p.concat([p[0]])]; });
    var u = window.polygonClipping.union.apply(null, polys);
    if (u.length !== 1) return { pieces: u.length };
    var ring = u[0][0].slice(0, -1), f = bFrame(bDraft.angle);
    return { ring: ring.map(f.from), holes: u[0].length - 1 };
  }
  function finishBuilding() {
    var o = draftOutline();
    if (!o) return toast('Draw at least one rectangle first.', true);
    if (o.pieces) return toast('All the squares of a building must touch each other (' + o.pieces + ' separate pieces).', true);
    var ring = o.ring, b = { id: 'N-' + Math.random().toString(36).slice(2, 7), name: null, number: null, kind: 'ACADEMIC', levels: 2, ring: ring.map(function (p) { return toLL(p[0], p[1]); }) };
    var c = centroid(ring); b.center = toLL(c[0], c[1]); b.areaM2 = Math.round(area(ring)); b.ringOverride = true;
    if (!ring.every(function (p) { return inCampus(p, 2); })) return outsideToast();
    var pr = buildingProblems(b, ring);
    if (pr.roads.length) return toast('It would sit on a road or path — move it a bit.', true);
    if (pr.buildings.length) return toast('It would overlap another building.', true);
    snapshot(); doc.buildings.push(b); bDraft = null;
    setTool('select'); sel = { type: 'building', b: b };
    changed('Building added (' + b.areaM2 + ' m²)' + (o.holes ? ' — courtyards are filled in' : '') + ' · give it a number or name on the right');
  }
  /** existing building -> right angles only (keeps its size and orientation as far as possible) */
  function squareUp(b) {
    var P = bPoly(b), L = 0, ang = 0;
    for (var i = 0; i < P.length; i++) { var a = P[i], q = P[(i + 1) % P.length], d = dist(a, q); if (d > L) { L = d; ang = Math.atan2(q[1] - a[1], q[0] - a[0]); } }
    var f = bFrame(ang), Q = P.map(f.to), n = Q.length, kinds = [];
    for (var k = 0; k < n; k++) { var A = Q[k], Bq = Q[(k + 1) % n]; kinds.push(Math.abs(Bq[0] - A[0]) >= Math.abs(Bq[1] - A[1]) ? 'H' : 'V'); }
    var segs = [];   // merge neighbouring edges of the same direction
    for (var k2 = 0; k2 < n; k2++) { var A2 = Q[k2], B2 = Q[(k2 + 1) % n], len = dist(A2, B2), val = kinds[k2] === 'H' ? (A2[1] + B2[1]) / 2 : (A2[0] + B2[0]) / 2;
      if (segs.length && segs[segs.length - 1].k === kinds[k2]) { var sg = segs[segs.length - 1]; sg.v = (sg.v * sg.w + val * len) / (sg.w + len); sg.w += len; } else segs.push({ k: kinds[k2], v: val, w: len }); }
    if (segs.length > 1 && segs[0].k === segs[segs.length - 1].k) { var last = segs.pop(); segs[0].v = (segs[0].v * segs[0].w + last.v * last.w) / (segs[0].w + last.w); segs[0].w += last.w; }
    var out;
    if (segs.length < 4 || segs.length % 2) {   // fall back to the bounding rectangle in the building's frame
      var xs = Q.map(function (p) { return p[0]; }), ys = Q.map(function (p) { return p[1]; });
      out = rectPoly([Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)]);
    } else {
      out = segs.map(function (sg, k3) { var nx = segs[(k3 + 1) % segs.length]; return sg.k === 'H' ? [nx.v, sg.v] : [sg.v, nx.v]; });
    }
    var ring = out.map(f.from), before = JSON.stringify(b.ring);
    snapshot(); b.ring = ring.map(function (p) { return toLL(p[0], p[1]); }); transformBuilding(b, function (p) { return p; });
    if (!legalPlacement(b)) { b.ring = JSON.parse(before); transformBuilding(b, function (p) { return p; }); history.pop(); return toast('Squaring it up would touch a road or another building.', true); }
    changed('Squared up — right angles only now');
  }
  E.squareUp = function () { if (sel && sel.type === 'building') squareUp(sel.b); };
  // ---- surfaces (looks only): draw areas of plaza, grass, forest, dirt… ----
  var surfaceType = 'plaza', surfaceShape = 'polygon', draftS = null;
  function STYPES() { return window.campusSurfaceTypes || []; }
  function stypeOf(id) { return STYPES().filter(function (t) { return t.id === id; })[0] || STYPES()[0]; }
  function sPoly(s) { return s.ring.map(function (p) { return toM(p[0], p[1]); }); }
  function surfacesOverlap(A, B) {   // A, B: [[x, y]…] in metres; touching / shared borders are fine
    var EPS = 0.05, INNER = 0.3;
    var bb = function (P) { var a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; P.forEach(function (p) { if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > d) d = p[1]; }); return [a, b, c, d]; };
    var ba = bb(A), bB = bb(B); if (ba[2] < bB[0] || bB[2] < ba[0] || ba[3] < bB[1] || bB[3] < ba[1]) return false;
    var cross = function (o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); };
    var inside = function (p, P) { var c = false; for (var i = 0, j = P.length - 1; i < P.length; j = i++) { var xi = P[i][0], yi = P[i][1], xj = P[j][0], yj = P[j][1]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
    var edgeDist = function (p, P) { var best = Infinity; for (var i = 0; i < P.length; i++) { var a = P[i], b = P[(i + 1) % P.length], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)); } return best; };
    for (var i = 0; i < A.length; i++) { var p1 = A[i], p2 = A[(i + 1) % A.length], l1 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
      for (var j = 0; j < B.length; j++) { var q1 = B[j], q2 = B[(j + 1) % B.length], l2 = Math.hypot(q2[0] - q1[0], q2[1] - q1[1]) || 1;
        var o1 = cross(p1, p2, q1) / l1, o2 = cross(p1, p2, q2) / l1, o3 = cross(q1, q2, p1) / l2, o4 = cross(q1, q2, p2) / l2;
        if (Math.abs(o1) > EPS && Math.abs(o2) > EPS && Math.abs(o3) > EPS && Math.abs(o4) > EPS && (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)) return true; } }
    var deep = function (P, Q) { return P.some(function (p) { return inside(p, Q) && edgeDist(p, Q) > INNER; }); };
    if (deep(A, B) || deep(B, A)) return true;
    var cen = function (P) { var x = 0, y = 0; P.forEach(function (p) { x += p[0]; y += p[1]; }); return [x / P.length, y / P.length]; };
    var ca = cen(A), cb = cen(B);
    return (inside(ca, B) && inside(ca, A) && edgeDist(ca, B) > INNER) || (inside(cb, A) && inside(cb, B) && edgeDist(cb, A) > INNER);
  }
  /** the first surface (other than skip) that poly would overlap */
  function surfaceClash(poly, skip) { var list = doc.surfaces || []; for (var i = 0; i < list.length; i++) if (list[i] !== skip && surfacesOverlap(poly, sPoly(list[i]))) return list[i]; return null; }
  function clashToast(s) { toast('Surfaces can’t overlap (this one would cover ' + stypeOf(s.type).label.toLowerCase() + ') — they can share a border: corners snap to neighbours.', true); }
  /** snap a screen point to the nearest surface corner (10 px), else onto a surface edge (8 px) — skip = surface being edited */
  function snapSurface(X, Y, skip, ev) {
    var m = mAt(X, Y); if (ev && ev.altKey) return m;
    var v = window.__view, best = null, bd = 10;
    (doc.surfaces || []).forEach(function (s) { if (s === skip) return; s.ring.forEach(function (p) { var q = v.toScreen(p[0], p[1]), d = Math.hypot(q[0] - X, q[1] - Y); if (d < bd) { bd = d; best = toM(p[0], p[1]); } }); });
    if (best) return best;
    bd = 8;
    (doc.surfaces || []).forEach(function (s) { if (s === skip) return; var P = sPoly(s);
      for (var i = 0; i < P.length; i++) { var a = P[i], b = P[(i + 1) % P.length], sa = v.toScreen.apply(null, toLL(a[0], a[1])), sb = v.toScreen.apply(null, toLL(b[0], b[1])), r = segDist([X, Y], sa, sb);
        if (r[0] < bd) { bd = r[0]; best = [a[0] + (b[0] - a[0]) * r[1], a[1] + (b[1] - a[1]) * r[1]]; } } });
    return best || m;
  }
  /** the painted / edited surface takes the ground: the server cuts the others around it (they keep shared borders) */
  function paintSurface(s, msg, onFail) {
    var body = JSON.stringify({ surfaces: (doc.surfaces || []).map(function (x) { return { id: x.id, type: x.type, ring: x.ring }; }), paint: { id: s.id, type: s.type, ring: s.ring } });
    $('ed-status').textContent = 'Painting…';
    return CampusBackend.surfaceOp(JSON.parse(body))
      .then(function (res) {
        var keepSel = sel && sel.type === 'surface' ? sel.s.id : null;
        doc.surfaces = res.surfaces;
        if (keepSel) { var again = doc.surfaces.filter(function (x) { return x.id === keepSel; })[0]; sel = again ? { type: 'surface', s: again } : null; }
        changed(msg);
      })
      .catch(function (e) { if (onFail) onFail(); toast('Could not paint: ' + String(e.message || e).slice(0, 120), true); });
  }
  /** grow (+) or shrink (−) the selected surface by metres — free ground only, inside the campus */
  function growSurface(s, meters) {
    snapshot();
    var body = JSON.stringify({ surfaces: (doc.surfaces || []).map(function (x) { return { id: x.id, type: x.type, ring: x.ring }; }), grow: { id: s.id, meters: meters }, campus: base.boundary || null });
    $('ed-status').textContent = meters > 0 ? 'Growing…' : 'Shrinking…';
    return CampusBackend.surfaceOp(JSON.parse(body))
      .then(function (res) {
        if (res.note) { history.pop(); return toast(meters > 0 ? 'No free ground left around it.' : 'Too small to shrink further.', true); }
        doc.surfaces = res.surfaces;
        var again = doc.surfaces.filter(function (x) { return x.id === s.id; })[0]; sel = again ? { type: 'surface', s: again } : null;
        var gained = res.area - res.before;
        if (Math.abs(gained) < 1) { history.pop(); renderPanel(); redraw(); return toast(meters > 0 ? 'No free ground to grow into here (neighbours or the campus border are in the way).' : 'Nothing to shrink.', true); }
        changed(stypeOf(s.type).label + ' ' + (gained > 0 ? 'grew' : 'shrank') + ' by ' + Math.abs(Math.round(gained)) + ' m² → ' + res.area + ' m²');
      })
      .catch(function (e) { history.pop(); toast('Could not resize: ' + String(e.message || e).slice(0, 120), true); });
  }
  /** index of the selected surface's corner under screen point p (or -1) */
  function cornerAt(p) {
    if (!sel || sel.type !== 'surface') return -1;
    var sp = sPoly(sel.s);
    for (var i = 0; i < sp.length; i++) { var q = window.__view.toScreen.apply(null, toLL(sp[i][0], sp[i][1])); if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 9) return i; }
    return -1;
  }
  function deleteCorner(i) {
    if (!sel || sel.type !== 'surface' || i < 0) return;
    if (sel.s.ring.length <= 3) return toast('A surface needs at least 3 corners — delete the whole surface instead (Del with no corner selected).', true);
    snapshot(); sel.s.ring.splice(i, 1); sel.corner = -1; changed('Corner deleted');
  }
  /** select / edit a surface at screen point p (corners, "+" handles, move); returns true when handled */
  function surfaceSelectDown(p) {
    if (sel && sel.type === 'surface') {
      var sp = sPoly(sel.s);
      for (var si = 0; si < sp.length; si++) { var ss2 = window.__view.toScreen.apply(null, toLL(sp[si][0], sp[si][1])); if (Math.hypot(ss2[0] - p[0], ss2[1] - p[1]) < 9) { snapshot(); drag = { surf: sel.s, vi: si, orig: JSON.stringify(sel.s.ring) }; return true; } }
      for (var mi = 0; mi < sp.length; mi++) {
        var qa = sp[mi], qb = sp[(mi + 1) % sp.length], mid2 = [(qa[0] + qb[0]) / 2, (qa[1] + qb[1]) / 2], ms2 = window.__view.toScreen.apply(null, toLL(mid2[0], mid2[1]));
        if (Math.hypot(ms2[0] - p[0], ms2[1] - p[1]) < 8) { snapshot(); var orig2 = JSON.stringify(sel.s.ring); sel.s.ring.splice(mi + 1, 0, toLL(mid2[0], mid2[1])); drag = { surf: sel.s, vi: mi + 1, orig: orig2, inserted: true }; return true; }
      }
    }
    var hit = surfaceAt(mAt(p[0], p[1]));
    if (!hit) return false;
    sel = { type: 'surface', s: hit }; snapshot(); drag = { surf: hit, vi: -1, start: mAt(p[0], p[1]), orig: JSON.stringify(hit.ring) }; renderPanel(); redraw(); return true;
  }
  function surfaceAt(m) { var list = doc.surfaces || []; for (var i = list.length - 1; i >= 0; i--) if (inPoly(m, sPoly(list[i]))) return list[i]; return null; }
  function polyArea(poly) { var a = 0; for (var i = 0; i < poly.length; i++) { var p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; } return Math.abs(a / 2); }
  function draftShape(cur) {   // metre polygon of the shape being drawn (cur = cursor point)
    if (!draftS) return null;
    var a = draftS.pts[0];
    if (draftS.shape === 'rect') { if (!cur) return null; return [a, [cur[0], a[1]], cur, [a[0], cur[1]]]; }
    if (draftS.shape === 'circle') { if (!cur) return null; var r = dist(a, cur), out = []; for (var k = 0; k < 40; k++) { var t = k / 40 * Math.PI * 2; out.push([a[0] + r * Math.cos(t), a[1] + r * Math.sin(t)]); } return out; }
    return draftS.pts.concat(cur ? [cur] : []);
  }
  function finishSurface(cur) {
    var poly = draftShape(cur);
    if (!poly || poly.length < 3 || polyArea(poly) < 4) { toast('Too small — draw a bigger area.', true); return; }
    if (!poly.every(function (p) { return inCampus(p, 2); })) return outsideToast();
    var ns = { id: newId('s'), type: surfaceType, ring: poly.map(function (p) { return toLL(p[0], p[1]); }) }, msg = stypeOf(surfaceType).label + ' added · ' + Math.round(polyArea(poly)) + ' m²';
    snapshot();
    doc.surfaces = doc.surfaces || [];
    draftS = null;
    if (!surfaceClash(poly, null)) { doc.surfaces.push(ns); return changed(msg); }
    paintSurface(ns, msg + ' (surfaces under it were cut around it)', function () { history.pop(); });   // takes the ground
  }
  function TYPES() { return window.campusBuildingTypes || []; }
  function normKind(k) { var a = { SERVICE: 'ADMIN', FOOD: 'CATERING', LANDMARK: 'MULTIUSE', WORSHIP: 'RELIGIOUS' }; return a[k] || k || 'ACADEMIC'; }
  function typeOf(k) { k = normKind(k); return TYPES().filter(function (t) { return t.id === k; })[0] || TYPES()[0]; }
  function setBuildingKind(b, k) { if (normKind(b.kind) === k && b.kind === k) return false; b.kind = k; return true; }
  function focusBuilding(b) {   // centre the view on a building
    var c = centroid(bPoly(b)), ll = toLL(c[0], c[1]), s0 = window.__view.toScreen(ll[0], ll[1]);
    window.__view.panBy(innerWidth * 0.45 - s0[0], innerHeight * 0.45 - s0[1]);
  }
  /** Building details form (used in the editor panel and in the viewer card).
   *  opts.onSave({number, name, kind}) · opts.onCancel() · opts.extraButton {label, onClick(vals)} */
  function buildingForm(b, opts) {
    var f = document.createElement('div'); f.className = 'bform';
    var ty0 = typeOf(b.kind), state = { kind: normKind(b.kind) };
    f.innerHTML = '<div class="bf-head"><div class="bf-title"></div><div class="bf-sub"></div></div>'
      + '<div class="bf-row"><label class="bf-num">Number<input maxlength="12" placeholder="e.g. 39" autocomplete="off"></label>'
      + '<label class="bf-name">Name<input maxlength="80" placeholder="e.g. School of Business" autocomplete="off"></label></div>'
      + '<div class="bf-hint">A number, a name, or both — at least one is required.</div>'
      + '<div class="bf-lab">Type</div><div class="bf-types"></div>'
      + '<div class="bf-actions"><button class="bf-save">Save</button><button class="bf-cancel">Cancel</button><span class="bf-state"></span></div>';
    var num = f.querySelector('.bf-num input'), nm = f.querySelector('.bf-name input'), save = f.querySelector('.bf-save'), st = f.querySelector('.bf-state');
    var title = function () { var n = num.value.trim(), m = nm.value.trim(); return n && m ? n + ' · ' + m : m || (n ? 'Building ' + n : 'Unnamed building'); };
    num.value = b.number || ''; nm.value = b.name || '';
    f.querySelector('.bf-sub').textContent = 'Map id ' + b.id + ' · ' + (b.levels || 2) + ' floors · ' + Math.round(Math.abs(area(bPoly(b)))) + ' m²';
    var types = f.querySelector('.bf-types');
    TYPES().forEach(function (t) {
      var bt = document.createElement('button'); bt.type = 'button'; bt.dataset.k = t.id;
      bt.innerHTML = '<i style="background:' + t.swatch + '"></i>'; bt.appendChild(document.createTextNode(t.label));
      bt.onclick = function () { state.kind = t.id; refresh(); };
      types.appendChild(bt);
    });
    function vals() { return { number: num.value.trim() || null, name: nm.value.trim() || null, kind: state.kind }; }
    function dirty() { var v = vals(); return v.number !== (b.number || null) || v.name !== (b.name || null) || v.kind !== b.kind; }
    function refresh() {
      f.querySelector('.bf-title').textContent = title();
      types.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x.dataset.k === state.kind); });
      var v = vals(), ok = !!(v.number || v.name);
      save.disabled = !dirty() || !ok;
      f.querySelector('.bf-hint').classList.toggle('bad', !ok);
      st.textContent = !ok ? 'Add a number or a name' : dirty() ? 'Unsaved changes' : (b.name || b.number) ? 'Saved ✓' : '';
      st.className = 'bf-state' + (!ok ? ' bad' : dirty() ? ' warn' : ' ok');
    }
    function doSave() { if (save.disabled) return; opts.onSave(vals()); }
    save.onclick = doSave;
    f.querySelector('.bf-cancel').onclick = function () { num.value = b.number || ''; nm.value = b.name || ''; state.kind = normKind(b.kind); refresh(); if (opts.onCancel) opts.onCancel(); };
    if (opts.extraButton) { var xb = document.createElement('button'); xb.className = 'bf-next'; xb.textContent = opts.extraButton.label; xb.onclick = function () { if (!save.disabled) opts.onSave(vals()); opts.extraButton.onClick(); }; f.querySelector('.bf-actions').insertBefore(xb, st); }
    [num, nm].forEach(function (inp) {
      inp.oninput = refresh;
      inp.onkeydown = function (ev) { ev.stopPropagation(); if (ev.key === 'Enter') { ev.preventDefault(); doSave(); } if (ev.key === 'Escape') { ev.preventDefault(); f.querySelector('.bf-cancel').click(); inp.blur(); } };
    });
    refresh();
    f.focusFirst = function () { (b.number ? nm : num).focus(); };
    return f;
  }
  E.buildingForm = function (b, opts) { return buildingForm(b, opts); };
  function nextUnnamed(after) {
    var list = doc.buildings.slice().sort(function (a, b) { return (+a.id.slice(1) || 0) - (+b.id.slice(1) || 0); });
    var i = after ? list.indexOf(after) : -1;
    for (var k = 1; k <= list.length; k++) { var b = list[(i + k) % list.length]; if (!b.name && !b.number) return b; }
    return null;
  }
  function selectBuilding(b, focusName) {
    if (!b) { toast('Every building has a name or number ✓'); return; }
    if (tool !== 'select') setTool('select');
    sel = { type: 'building', b: b }; focusBuilding(b); renderPanel(); redraw();
    if (focusName) setTimeout(function () { var f = document.querySelector('#ed-insp .bform'); if (f) f.focusFirst(); }, 30);
  }
  function isDraw(t) { return t === 'primary' || t === 'street' || t === 'path'; }
  function unit(v) { var L = Math.hypot(v[0], v[1]) || 1; return [v[0] / L, v[1] / L]; }
  function angDeg(a, b) { return Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) * 180 / Math.PI; }
  var lat0 = 33.539, lng0 = -5.1063, mLng = 111320 * Math.cos(lat0 * Math.PI / 180);

  // ---------- geometry (local metres) ----------
  function toM(lat, lng) { return [(lng - lng0) * mLng, (lat - lat0) * M_LAT]; }
  function toLL(x, y) { return [lat0 + y / M_LAT, lng0 + x / mLng]; }
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function segDist(p, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    var t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    return [Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t];
  }
  function polyDist(p, pts) { var best = Infinity; for (var i = 0; i < pts.length - 1; i++) best = Math.min(best, segDist(p, pts[i], pts[i + 1])[0]); return best; }
  function segsCross(a, b, c, d) {
    function o(p, q, r) { return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); }
    var d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
  }
  function crossPoint(a, b, c, d) {
    var den = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
    var t = ((a[0] - c[0]) * (c[1] - d[1]) - (a[1] - c[1]) * (c[0] - d[0])) / den;
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  }
  function inPoly(p, poly) {
    var c = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      if ((poly[i][1] > p[1]) !== (poly[j][1] > p[1]) && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c;
    }
    return c;
  }
  function centroid(poly) { var x = 0, y = 0; poly.forEach(function (p) { x += p[0]; y += p[1]; }); return [x / poly.length, y / poly.length]; }
  function catmull(pts, n) {          // smooth curve through the points
    if (pts.length < 3) return pts.slice();
    var out = [pts[0]];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      for (var k = 1; k <= n; k++) {
        var t = k / n, t2 = t * t, t3 = t2 * t;
        out.push([0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
                  0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)]);
      }
    }
    return out;
  }

  // ---------- document model ----------
  // nodes: {id: {lat,lng}} · edges: [{id, kind, a, b, mid:[[lat,lng]], smooth}] · buildings: campus-buildings entries
  function nodeM(id) { var n = doc.nodes[id]; return toM(n.lat, n.lng); }
  function edgeShape(e) { return [nodeM(e.a)].concat(e.mid.map(function (p) { return toM(p[0], p[1]); }), [nodeM(e.b)]); }
  function edgeLine(e) { var s = edgeShape(e); return e.smooth ? catmull(s, 6) : s; }
  function bPoly(b) { return b.ring.map(function (p) { return toM(p[0], p[1]); }); }
  function newId(prefix) { return prefix + Math.random().toString(36).slice(2, 8); }

  function fromServer(d) {
    var nodes = {};
    d.network.nodes.forEach(function (n) { nodes['n' + n.id] = { lat: n.lat, lng: n.lng }; });
    var edges = d.network.edges.map(function (e) {
      var o = { id: 'e' + e.id, kind: e.kind, a: 'n' + e.from, b: 'n' + e.to, mid: e.coords.slice(1, -1), smooth: !!e.smooth, source: e.source };
      if (e.name) o.name = e.name; if (e.oneway) o.oneway = true; if (e.restricted) o.restricted = true; if (e.noFoot) o.noFoot = true;
      return o;
    });
    return { nodes: nodes, edges: edges, elevation: d.elevation ? JSON.parse(JSON.stringify(d.elevation)) : null, buildings: d.buildings, surfaces: (d.surfaces || []).map(function (s) { return { id: s.id || newId('s'), type: s.type, ring: s.ring }; }) };
  }
  function toServer() {
    var ids = {}, nodes = [], k = 0;
    Object.keys(doc.nodes).forEach(function (id) { ids[id] = k; nodes.push({ id: k++, lat: doc.nodes[id].lat, lng: doc.nodes[id].lng }); });
    var edges = doc.edges.map(function (e, i) {
      var line = edgeLine(e).map(function (p) { var q = toLL(p[0], p[1]); return [+q[0].toFixed(7), +q[1].toFixed(7)]; });
      var o = { id: i, from: ids[e.a], to: ids[e.b], kind: e.kind, source: e.source || 'editor', smooth: !!e.smooth, coords: line };
      if (e.name) o.name = e.name; if (e.oneway) o.oneway = true; if (e.restricted) o.restricted = true; if (e.noFoot) o.noFoot = true;
      return o;
    });
    return { network: { nodes: nodes, edges: edges }, elevation: doc.elevation, buildings: doc.buildings, surfaces: (doc.surfaces || []).map(function (s) { return { id: s.id, type: s.type, ring: s.ring.map(function (p) { return [+(+p[0]).toFixed(7), +(+p[1]).toFixed(7)]; }) }; }), validation: lastValidation && lastValidation.summary };
  }

  function snapshot() { history.push(JSON.stringify(doc)); if (history.length > 200) history.shift(); future = []; }
  function undo() { if (!history.length) return; future.push(JSON.stringify(doc)); doc = JSON.parse(history.pop()); changed(); }
  function redo() { if (!future.length) return; history.push(JSON.stringify(doc)); doc = JSON.parse(future.pop()); changed(); }

  // ---------- constraints ----------
  function components() {
    var parent = {};
    function f(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    Object.keys(doc.nodes).forEach(function (n) { parent[n] = n; });
    doc.edges.forEach(function (e) { parent[f(e.a)] = f(e.b); });
    var len = {};
    doc.edges.forEach(function (e) { var c = f(e.a), l = 0, s = edgeLine(e); for (var i = 1; i < s.length; i++) l += dist(s[i - 1], s[i]); len[c] = (len[c] || 0) + l; });
    var cnt = {}; doc.edges.forEach(function (e) { var c = f(e.a); cnt[c] = (cnt[c] || 0) + 1; });
    var main = Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a] || len[b] - len[a]; })[0];   // the campus network (most segments)
    return { find: f, main: main };
  }
  var GRID = 25, grid = {};
  function buildGrid() {
    grid = {};
    doc.edges.forEach(function (e) {
      var l = e._line || edgeLine(e), a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (var i = 0; i < l.length; i++) { var p = l[i]; if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > d) d = p[1]; }
      e._bb = [a, b, c, d];
      for (var x = Math.floor(a / GRID); x <= Math.floor(c / GRID); x++) for (var y = Math.floor(b / GRID); y <= Math.floor(d / GRID); y++) (grid[x + ',' + y] = grid[x + ',' + y] || []).push(e);
    });
  }
  function nearEdges(p) {
    var out = [], seen = new Set(), cx = Math.floor(p[0] / GRID), cy = Math.floor(p[1] / GRID);
    for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) (grid[(cx + dx) + ',' + (cy + dy)] || []).forEach(function (e) { if (!seen.has(e)) { seen.add(e); out.push(e); } });
    return out;
  }
  function isTown(e) { return e.source === 'osm-town'; }
  // Editing is limited to the campus: everything outside the border (the town) is read-only.
  var campusPoly = null, CAMPUS_TOL = 10;   // metres of slack at the border (gates where campus roads meet town roads)
  function inCampus(m, tol) {
    if (!campusPoly) return true;
    if (inPoly(m, campusPoly)) return true;
    return polyDist(m, campusPoly.concat([campusPoly[0]])) <= (tol == null ? CAMPUS_TOL : tol);
  }
  function editableEdge(e) { if (isTown(e)) return false; var l = e._line || edgeLine(e); return inCampus(l[Math.floor(l.length / 2)]) && inCampus(l[0], 25) && inCampus(l[l.length - 1], 25); }
  function editableNode(id) { return inCampus(nodeM(id)) && doc.edges.some(function (e) { return (e.a === id || e.b === id) && editableEdge(e); }); }
  function lineInCampus(line) { return line.every(function (p) { return inCampus(p, 25); }); }
  function outsideToast() { toast('Outside the campus — the map can only be edited inside Al Akhawayn.', true); }
  function edgeOverlaps(e, others) {
    // sample along e (ignoring the ends, where junctions legitimately meet) and look for long runs next to another road
    var line = e._lineOverride || edgeLine(e), samples = [], acc = 0;
    for (var i = 1; i < line.length; i++) {
      var a = line[i - 1], b = line[i], L = dist(a, b);
      for (var t = 0; t < L; t += 2) samples.push({ p: [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L], s: acc + t, d: L ? [(b[0] - a[0]) / L, (b[1] - a[1]) / L] : [1, 0] });
      acc += L;
    }
    var run = 0, worst = 0;
    samples.forEach(function (sm) {
      if (sm.s < 8 || sm.s > acc - 8) { run = 0; return; }
      var near = nearEdges(sm.p).some(function (o) { return o !== e && alongside(sm.p, sm.d, o._line || edgeLine(o)); });
      run = near ? run + 2 : 0; worst = Math.max(worst, run);
    });
    return worst > 8;
  }
  /** true when point p (heading d) is within OVERLAP of the line and that part of the line runs the same way (±30°) */
  function alongside(p, d, line) {
    for (var i = 0; i < line.length - 1; i++) {
      var r = segDist(p, line[i], line[i + 1]); if (r[0] >= OVERLAP) continue;
      var sx = line[i + 1][0] - line[i][0], sy = line[i + 1][1] - line[i][1], L = Math.hypot(sx, sy) || 1;
      if (Math.abs((sx * d[0] + sy * d[1]) / L) > 0.866) return true;
    }
    return false;
  }
  function polyHitsLine(poly, line, half) {
    for (var i = 0; i < line.length; i++) if (inPoly(line[i], poly)) return true;
    for (var j = 0; j < poly.length; j++) if (polyDist(poly[j], line) < half) return true;
    for (var k = 0; k < line.length - 1; k++) for (var m = 0; m < poly.length; m++) if (segsCross(line[k], line[k + 1], poly[m], poly[(m + 1) % poly.length])) return true;
    // edge passing near a wall without touching a vertex
    for (var q = 0; q < line.length; q++) if (polyDist(line[q], poly.concat([poly[0]])) < half) return true;
    return false;
  }
  function polysOverlap(A, B) {
    for (var i = 0; i < A.length; i++) if (inPoly(A[i], B)) return true;
    for (var j = 0; j < B.length; j++) if (inPoly(B[j], A)) return true;
    for (var k = 0; k < A.length; k++) for (var m = 0; m < B.length; m++) if (segsCross(A[k], A[(k + 1) % A.length], B[m], B[(m + 1) % B.length])) return true;
    return false;
  }
  function shrink(poly, m) {   // pull vertices ~m metres toward the centre (touching walls are not overlaps)
    var c = centroid(poly);
    return poly.map(function (p) { var d = dist(p, c) || 1; return [p[0] + (c[0] - p[0]) * Math.min(0.5, m / d), p[1] + (c[1] - p[1]) * Math.min(0.5, m / d)]; });
  }
  function pathEnters(poly, line) {   // a footpath may end at a wall (entrance), but not run through the building
    var inner = shrink(poly, 0.6);
    for (var i = 0; i < line.length; i++) if (inPoly(line[i], inner)) return true;
    for (var k = 0; k < line.length - 1; k++) for (var m = 0; m < inner.length; m++) if (segsCross(line[k], line[k + 1], inner[m], inner[(m + 1) % inner.length])) return true;
    return false;
  }
  function buildingProblems(b, poly) {
    poly = poly || bPoly(b);
    var bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    poly.forEach(function (p) { if (p[0] < bx0) bx0 = p[0]; if (p[1] < by0) by0 = p[1]; if (p[0] > bx1) bx1 = p[0]; if (p[1] > by1) by1 = p[1]; });
    var roads = doc.edges.filter(function (e) {
      var bb = e._bb; if (bb && (bb[2] < bx0 - 6 || bb[0] > bx1 + 6 || bb[3] < by0 - 6 || bb[1] > by1 + 6)) return false;
      var line = e._line || edgeLine(e);
      return e.kind === 'path' ? pathEnters(poly, line) : polyHitsLine(poly, line, HALF[e.kind] * 0.9);
    });
    var small = shrink(poly, 0.4);
    var others = doc.buildings.filter(function (o) { return o !== b && polysOverlap(small, shrink(o._poly || bPoly(o), 0.4)); });
    return { roads: roads, buildings: others };
  }
  // validation is incremental: road checks only when the roads changed, building checks only when buildings or roads did
  var vc = { doc: null, roads: null, blds: null, overl: [], floating: [], onRoad: [], clash: [] };
  function roadSig() {
    var out = new Array(doc.edges.length);
    for (var i = 0; i < doc.edges.length; i++) { var e = doc.edges[i], na = doc.nodes[e.a], nb = doc.nodes[e.b];
      out[i] = e.kind + (na ? na.lat + ',' + na.lng : e.a) + '>' + (nb ? nb.lat + ',' + nb.lng : e.b) + (e.smooth ? 's' : '') + e.mid.join(';'); }
    return out.join('|');
  }
  function bldSig() { return doc.buildings.map(function (b) { return b.id + ':' + b.ring.join(';'); }).join('|'); }
  function validate() {
    var rs = roadSig(), roadsChanged = vc.doc !== doc || rs !== vc.roads;
    if (roadsChanged) {
      doc.edges.forEach(function (e) { e._line = edgeLine(e); });
      buildGrid();
      vc.overl = doc.edges.filter(function (e) { return !isTown(e) && edgeOverlaps(e, doc.edges); });
      var comp = components(); vc.floating = doc.edges.filter(function (e) { return !isTown(e) && comp.find(e.a) !== comp.main; });
      vc.roads = rs;
    }
    var bsig = bldSig();
    if (roadsChanged || bsig !== vc.blds) {
      doc.buildings.forEach(function (b) { b._poly = bPoly(b); });
      vc.onRoad = []; vc.clash = [];
      doc.buildings.forEach(function (b) { var pr = buildingProblems(b, b._poly); if (pr.roads.length) vc.onRoad.push(b); if (pr.buildings.length) vc.clash.push(b); });
      vc.blds = bsig;
    }
    vc.doc = doc;
    var overl = vc.overl, floating = vc.floating, onRoad = vc.onRoad, clash = vc.clash;
    lastValidation = { overlaps: overl, floating: floating, onRoad: onRoad, clash: clash,
      summary: { overlaps: overl.length, disconnected: floating.length, buildingsOnRoads: onRoad.map(function (b) { return b.id; }), buildingsOverlapping: clash.map(function (b) { return b.id; }) } };
    renderPanel();
    return lastValidation;
  }

  // ---------- operations ----------
  function nearestNodeScreen(X, Y, px) {
    var best = null, bd = px || 10, v = window.__view;
    var c = v.toLatLng(X, Y), r = (bd + 4) * v.metersPerPixel(), dLat = r / M_LAT, dLng = r / mLng;
    Object.keys(doc.nodes).forEach(function (id) { var n = doc.nodes[id]; if (Math.abs(n.lat - c.lat) > dLat || Math.abs(n.lng - c.lng) > dLng) return;
      var s = v.toScreen(n.lat, n.lng), d = Math.hypot(s[0] - X, s[1] - Y); if (d < bd && editableNode(id)) { bd = d; best = id; } });
    return best;
  }
  function nearestEdgeScreen(X, Y, px) {
    var v = window.__view, best = null, bd = px || 8;
    var c = v.toLatLng(X, Y), cm = toM(c.lat, c.lng), r = (bd + 4) * v.metersPerPixel();
    doc.edges.forEach(function (e) {
      var bb = e._bb; if (bb && (cm[0] < bb[0] - r || cm[0] > bb[2] + r || cm[1] < bb[1] - r || cm[1] > bb[3] + r)) return;
      if (!editableEdge(e)) return;   // town roads / roads outside the campus are read-only
      var pts = (e._line || edgeLine(e)).map(function (p) { var ll = toLL(p[0], p[1]); return v.toScreen(ll[0], ll[1]); });
      for (var i = 0; i < pts.length - 1; i++) { var r = segDist([X, Y], pts[i], pts[i + 1]); if (r[0] < bd) { bd = r[0]; best = { e: e, seg: i, t: r[1] }; } }
    });
    return best;
  }
  function buildingAtScreen(X, Y) {
    var v = window.__view, ll = v.toLatLng(X, Y), p = toM(ll.lat, ll.lng);
    for (var i = doc.buildings.length - 1; i >= 0; i--) if (inPoly(p, bPoly(doc.buildings[i]))) return doc.buildings[i];
    return null;
  }
  /** split edge e at metre point p, returning the new node id */
  function splitEdge(e, p) {
    var shape = edgeShape(e), best = { d: Infinity, i: 0 };
    for (var i = 0; i < shape.length - 1; i++) { var r = segDist(p, shape[i], shape[i + 1]); if (r[0] < best.d) best = { d: r[0], i: i }; }
    var id = newId('n'), ll = toLL(p[0], p[1]);
    doc.nodes[id] = { lat: ll[0], lng: ll[1] };
    var midLL = e.mid.slice();
    var e2 = { id: newId('e'), kind: e.kind, a: id, b: e.b, mid: midLL.slice(best.i), smooth: e.smooth, source: e.source };
    if (e.name) e2.name = e.name; if (e.oneway) e2.oneway = true; if (e.restricted) e2.restricted = true; if (e.noFoot) e2.noFoot = true;
    e.mid = midLL.slice(0, best.i); e.b = id;
    doc.edges.push(e2);
    return id;
  }
  function removeOrphanNodes() {
    var used = {};
    doc.edges.forEach(function (e) { used[e.a] = used[e.b] = true; });
    Object.keys(doc.nodes).forEach(function (id) { if (!used[id]) delete doc.nodes[id]; });
  }
  function bezier(a, c, b, n) { var out = []; for (var k = 1; k < n; k++) { var t = k / n, u = 1 - t; out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]); } return out; }
  /** segments of the draft as metre polylines: [{a, b, line}] */
  function draftSegments(extra) {
    var pts = draft.nodes.concat(extra ? [extra] : []), segs = [];
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1].m, b = pts[i].m, c = pts[i].ctrl;
      segs.push({ a: a, b: b, ctrl: c, line: c ? [a].concat(bezier(a, c, b, 10), [b]) : [a, b] });
    }
    return segs;
  }
  /** why a draft segment is illegal (or null). Junction ends are allowed to touch the roads they join. */
  function segmentProblem(seg, kind) {
    var others = doc.edges.map(function (o) { o._line = o._line || edgeLine(o); return o; });
    if (edgeOverlaps({ kind: kind, _lineOverride: seg.line }, others)) return 'it would run along an existing road';
    var hit = doc.buildings.filter(function (b) { return kind === 'path' ? pathEnters(bPoly(b), seg.line) : polyHitsLine(bPoly(b), seg.line, HALF[kind] * 0.9); });
    if (hit.length) return 'it would pass through ' + hit.map(function (b) { return b.name || b.id; }).join(', ');
    var L = 0; for (var i = 1; i < seg.line.length; i++) L += dist(seg.line[i - 1], seg.line[i]);
    if (L < 3) return 'it is too short';
    return null;
  }
  /** find or create the node for a metre point (existing node within 1.5 m, else split a road within 1.5 m, else new) */
  function attachPoint(m) {
    var best = null, bd = 1.5;
    Object.keys(doc.nodes).forEach(function (id) { var d = dist(nodeM(id), m); if (d < bd) { bd = d; best = id; } });
    if (best) return best;
    var be = null; bd = 1.5;
    doc.edges.forEach(function (e) { var d = polyDist(m, edgeLine(e)); if (d < bd) { bd = d; be = e; } });
    if (be) return splitEdge(be, m);
    var id = newId('n'), ll = toLL(m[0], m[1]); doc.nodes[id] = { lat: ll[0], lng: ll[1] }; return id;
  }
  /** commit the draft chain: one edge per segment, a node at every click, junctions where it crosses roads */
  function commitDraft(keepDrawing) {
    if (!draft || draft.nodes.length < 2) { if (!keepDrawing) { draft = null; renderPanel(); redraw(); } return false; }
    var kind = draft.kind, segs = draftSegments();
    var connected = !doc.edges.length || draft.nodes.some(function (n) { return n.snap; });
    if (!connected) { toast('Connect it: start or end on an existing road or junction (cul-de-sacs are fine).', true); return false; }
    for (var i = 0; i < segs.length; i++) { var why = segmentProblem(segs[i], kind); if (why) { toast('Can’t build here — ' + why + '.', true); return false; } }

    snapshot();
    var ids = draft.nodes.map(function (n) { return attachPoint(n.m); });
    var made = [];
    segs.forEach(function (sg, k) {
      if (ids[k] === ids[k + 1]) return;
      var e = { id: newId('e'), kind: kind, a: ids[k], b: ids[k + 1], mid: sg.line.slice(1, -1).map(function (p) { return toLL(p[0], p[1]); }), smooth: false, source: 'editor' };
      if (roadDir === 'one' && kind !== 'path') e.oneway = true;
      doc.edges.push(e); made.push(e);
    });
    // crossings with existing roads become junctions
    var junctions = 0;
    made.slice().forEach(function (e0) {
      var pieces = [e0];
      doc.edges.slice().forEach(function (o) {
        if (made.indexOf(o) >= 0) return;
        var ol = edgeLine(o);
        pieces.slice().forEach(function (e) {
          var line = edgeLine(e);
          for (var a = 0; a < line.length - 1; a++) for (var b = 0; b < ol.length - 1; b++) {
            if (!segsCross(line[a], line[a + 1], ol[b], ol[b + 1])) continue;
            var x = crossPoint(line[a], line[a + 1], ol[b], ol[b + 1]);
            if (dist(x, nodeM(e.a)) < 2 || dist(x, nodeM(e.b)) < 2) continue;
            var nid = splitEdge(o, x), before = doc.edges.length, nid2 = splitEdge(e, x);
            if (doc.edges.length > before) { pieces.push(doc.edges[doc.edges.length - 1]); made.push(doc.edges[doc.edges.length - 1]); }
            mergeNodes(nid2, nid); junctions++; return;
          }
        });
      });
    });
    var lastId = ids[ids.length - 1], lastM = draft.nodes[draft.nodes.length - 1].m;
    var ls = segs[segs.length - 1], from = ls.ctrl || ls.a, built = 0;
    segs.forEach(function (sg) { for (var q = 1; q < sg.line.length; q++) built += dist(sg.line[q - 1], sg.line[q]); });
    draft = keepDrawing ? { kind: kind, nodes: [{ m: lastM, snap: { node: lastId } }], prevDir: unit([ls.b[0] - from[0], ls.b[1] - from[1]]) } : null;
    var hBefore = history.length;
    E.lastBuilt = KIND_NAME[kind] + ' built · ' + Math.round(built) + ' m';
    changed(junctions ? junctions + ' new junction' + (junctions > 1 ? 's' : '') : null);
    if (history.length < hBefore) { draft = null; E.lastBuilt = null; return false; }     // refused by the overlap rule
    return true;
  }
  /** add a chain of metre points as roads without user-facing checks (used by proposals); returns new edges */
  function addChain(pts, kind, snapM) {
    function attachNear(m) {
      var best = null, bd = snapM;
      Object.keys(doc.nodes).forEach(function (id) { var d = dist(nodeM(id), m); if (d < bd) { bd = d; best = id; } });
      if (best) return best;
      var be = null, bp = null; bd = snapM;
      doc.edges.forEach(function (e) { var line = edgeLine(e); for (var i = 0; i < line.length - 1; i++) { var r = segDist(m, line[i], line[i + 1]); if (r[0] < bd) { bd = r[0]; be = e; bp = [line[i][0] + (line[i + 1][0] - line[i][0]) * r[1], line[i][1] + (line[i + 1][1] - line[i][1]) * r[1]]; } } });
      if (be) return splitEdge(be, bp);
      var id = newId('n'), ll = toLL(m[0], m[1]); doc.nodes[id] = { lat: ll[0], lng: ll[1] }; return id;
    }
    var a = attachNear(pts[0]), b = attachNear(pts[pts.length - 1]);
    if (a === b) return [];
    var e = { id: newId('e'), kind: kind, a: a, b: b, mid: pts.slice(1, -1).map(function (p) { return toLL(p[0], p[1]); }), smooth: false, source: 'paint', proposed: true };
    doc.edges.push(e);
    var pieces = [e];
    doc.edges.slice().forEach(function (o) {
      if (o.proposed) return;
      var ol = edgeLine(o);
      pieces.slice().forEach(function (q) {
        var line = edgeLine(q);
        for (var i = 0; i < line.length - 1; i++) for (var k = 0; k < ol.length - 1; k++) {
          if (!segsCross(line[i], line[i + 1], ol[k], ol[k + 1])) continue;
          var x = crossPoint(line[i], line[i + 1], ol[k], ol[k + 1]);
          if (dist(x, nodeM(q.a)) < 2 || dist(x, nodeM(q.b)) < 2) continue;
          var nid = splitEdge(o, x), before = doc.edges.length, nid2 = splitEdge(q, x);
          if (doc.edges.length > before) { var ne = doc.edges[doc.edges.length - 1]; ne.proposed = true; pieces.push(ne); }
          mergeNodes(nid2, nid); return;
        }
      });
    });
    return pieces;
  }
  E.loadPaintProposal = function () {
    if (E.proposal) return toast('A proposal is already open — Accept or Discard it first.', true);
    return fetch('/editor/paint-roads').then(function (r) { return r.json(); }).then(function (d) {
      var baseJson = JSON.stringify(doc);
      var campus = (base.boundary || []).map(function (p) { return toM(p[0], p[1]); });
      var midIn = function (e) { var l = edgeLine(e), mm = l[Math.floor(l.length / 2)]; return campus.length && inPoly(mm, campus); };
      // in-campus streets are replaced by the Paint roads; main roads, paths and outside roads stay
      // a street is replaced only where a Paint road redraws it (most of it within 12 m of a Paint road)
      var paintM = d.roads.map(function (r) { return r.map(function (p) { return toM(p[0], p[1]); }); });
      var covered = function (e) {
        var l = edgeLine(e), n = 0, inC = 0;
        for (var i = 0; i < l.length - 1; i++) {
          var mm = [(l[i][0] + l[i + 1][0]) / 2, (l[i][1] + l[i + 1][1]) / 2], L = dist(l[i], l[i + 1]);
          n += L; if (paintM.some(function (pm) { return polyDist(mm, pm) < 12; })) inC += L;
        }
        return n > 0 && inC >= 0.5 * n;
      };
      var removed = doc.edges.filter(function (e) { return e.kind === 'street' && midIn(e) && covered(e); });
      doc.edges = doc.edges.filter(function (e) { return removed.indexOf(e) < 0; });
      removeOrphanNodes();
      var added = 0;
      d.roads.forEach(function (r) { added += addChain(r.map(function (p) { return toM(p[0], p[1]); }), 'street', 15).length ? 1 : 0; });
      // reconnect footpath ends that used to meet a removed street
      var deg = {}; doc.edges.forEach(function (e) { deg[e.a] = (deg[e.a] || 0) + 1; deg[e.b] = (deg[e.b] || 0) + 1; });
      var relinked = 0;
      Object.keys(doc.nodes).forEach(function (id) {
        if (deg[id] !== 1) return;
        var own = doc.edges.filter(function (e) { return e.a === id || e.b === id; })[0];
        if (!own || own.kind !== 'path') return;
        var m = nodeM(id), best = null, bd = 12, bp = null;
        doc.edges.forEach(function (e) { if (!e.proposed) return; var l = edgeLine(e); for (var i = 0; i < l.length - 1; i++) { var r = segDist(m, l[i], l[i + 1]); if (r[0] < bd) { bd = r[0]; best = e; bp = [l[i][0] + (l[i + 1][0] - l[i][0]) * r[1], l[i][1] + (l[i + 1][1] - l[i][1]) * r[1]]; } } });
        if (best) { var nid = splitEdge(best, bp); doc.edges[doc.edges.length - 1].proposed = true; mergeNodes(id, nid); relinked++; }
      });
      var linked = linkFloating(30);
      // Paint roads win: any old road they still overlap is removed; if an overlap remains, refuse the proposal
      for (var pass = 0; pass < 5; pass++) {
        var vv = validate();
        if (!vv.overlaps.length) break;
        var drop = vv.overlaps.filter(function (e) { return !e.proposed; });
        if (!drop.length) break;
        doc.edges = doc.edges.filter(function (e) { return drop.indexOf(e) < 0; }); removed = removed.concat(drop); removeOrphanNodes();
        linkFloating(30);
      }
      if (validate().overlaps.length) {
        doc = JSON.parse(baseJson); validate(); window.__view.setData(payload());
        return toast('Error: the Paint roads would overlap each other — proposal refused. Fix those lines first.', true);
      }
      E.proposal = { base: baseJson, removed: removed.map(function (e) { return JSON.parse(JSON.stringify(edgeLineFromJson(e, JSON.parse(baseJson)))); }), added: added };
      changed('Proposal: ' + added + ' Paint roads (yellow) replace ' + removed.length + ' street segments (red dashed); ' + relinked + ' footpaths reconnected, ' + linked + ' links added — review, then Accept or Discard');
    });
  };
  /** link floating pieces to the main network (nearest point within maxM, never through a building) */
  function linkFloating(maxM) {
    var links = 0, skip = {};
    var walls = doc.buildings.map(bPoly);
    for (var it = 0; it < 600; it++) {
      var comp = components(), groups = {};
      doc.edges.forEach(function (e) { var c = comp.find(e.a); (groups[c] = groups[c] || []).push(e); });
      var todo = Object.keys(groups).filter(function (c) { return c !== comp.main && !skip[c]; });
      if (!todo.length) break;
      var c = todo[0], mine = groups[c], mains = groups[comp.main];
      var nodes = {}; mine.forEach(function (e) { nodes[e.a] = 1; nodes[e.b] = 1; });
      var best = null;
      Object.keys(nodes).forEach(function (id) {
        var m = nodeM(id);
        mains.forEach(function (o) {
          var l = o._line || edgeLine(o);
          for (var i = 0; i < l.length - 1; i++) {
            var r = segDist(m, l[i], l[i + 1]);
            var lim = mine.some(function (e) { return e.kind !== 'path'; }) ? Math.max(maxM, 80) : maxM;
            if (r[0] > lim || (best && r[0] >= best.d)) continue;
            var q = [l[i][0] + (l[i + 1][0] - l[i][0]) * r[1], l[i][1] + (l[i + 1][1] - l[i][1]) * r[1]];
            if (walls.some(function (w) { return pathEnters(w, [m, q]); })) continue;   // a link may not go through a building
            best = { d: r[0], id: id, o: o, q: q };
          }
        });
      });
      if (!best) { skip[c] = true; continue; }
      var kind = mine.some(function (e) { return e.kind !== 'path'; }) ? 'street' : 'path';
      var nid = best.d < 0.5 ? null : splitEdge(best.o, best.q);
      if (nid === null) { var near = dist(nodeM(best.o.a), best.q) < dist(nodeM(best.o.b), best.q) ? best.o.a : best.o.b; mergeNodes(best.id, near); }
      else { var ne = { id: newId('e'), kind: kind, a: best.id, b: nid, mid: [], smooth: false, source: 'link', proposed: true }; doc.edges.push(ne); doc.edges[doc.edges.length - 2].proposed = doc.edges[doc.edges.length - 2].proposed || false; }
      links++;
      doc.edges.forEach(function (e) { e._line = edgeLine(e); });
    }
    return links;
  }
  E._comps = function () {
    var comp = components(), groups = {};
    doc.edges.forEach(function (e) { var c = comp.find(e.a); groups[c] = groups[c] || { n: 0, kinds: {} }; groups[c].n++; groups[c].kinds[e.kind] = 1; });
    return { mainSize: groups[comp.main] && groups[comp.main].n, count: Object.keys(groups).length,
             biggest: Object.keys(groups).map(function (k) { return [groups[k].n, Object.keys(groups[k].kinds).join('+')]; }).sort(function (a, b) { return b[0] - a[0]; }).slice(0, 6) };
  };
  function edgeLineFromJson(e, d) { var prev = doc; doc = d; var l = edgeLine(e); doc = prev; return l; }
  function acceptProposal() { if (!E.proposal) return; snapshot(); history[history.length - 1] = E.proposal.base; doc.edges.forEach(function (e) { delete e.proposed; }); E.proposal = null; changed('Proposal accepted and saved'); }
  function discardProposal() { if (!E.proposal) return; doc = JSON.parse(E.proposal.base); E.proposal = null; changed('Proposal discarded — nothing changed'); }

  function mergeNodes(from, into) {
    doc.edges.forEach(function (e) { if (e.a === from) e.a = into; if (e.b === from) e.b = into; });
    delete doc.nodes[from];
  }
  /** drop zero-length edges and duplicates left after merging junctions */
  function cleanupEdges() {
    var seen = {};
    doc.edges = doc.edges.filter(function (e) {
      if (e.a === e.b && !e.mid.length) return false;
      var k = [e.a, e.b].sort().join('|') + '|' + e.mid.length;
      if (!e.mid.length && seen[k]) return false;
      seen[k] = true; return true;
    });
    removeOrphanNodes();
  }
  function deleteSelection() {
    if (!sel) return;
    if (sel.type === 'surface') { snapshot(); var gone = sel.s; doc.surfaces = doc.surfaces.filter(function (s) { return s !== gone; }); sel = null; return changed('Surface removed'); }
    snapshot();
    if (sel.type === 'node') {
      var id = sel.id, inc = doc.edges.filter(function (e) { return e.a === id || e.b === id; });
      if (inc.length === 2 && inc[0].kind === inc[1].kind) {   // a bend between two roads: join them into one
        var e1 = inc[0], e2 = inc[1];
        var p1 = (e1.b === id ? e1.mid : e1.mid.slice().reverse()), far1 = e1.b === id ? e1.a : e1.b;
        var p2 = (e2.a === id ? e2.mid : e2.mid.slice().reverse()), far2 = e2.a === id ? e2.b : e2.a;
        var n = doc.nodes[id];
        e1.a = far1; e1.b = far2; e1.mid = p1.concat([[n.lat, n.lng]], p2);
        doc.edges = doc.edges.filter(function (e) { return e !== e2; });
        delete doc.nodes[id];
      } else {
        doc.edges = doc.edges.filter(function (e) { return inc.indexOf(e) < 0; });
        delete doc.nodes[id]; removeOrphanNodes();
      }
      sel = null; var v0 = validate();
      return changed(v0.floating.length ? 'Junction removed — ' + v0.floating.length + ' piece(s) now disconnected (orange)' : 'Junction removed');
    }
    if (sel.type === 'edge') {
      doc.edges = doc.edges.filter(function (e) { return e !== sel.e; });
      removeOrphanNodes();
      sel = null;
      var v = validate();
      changed(v.floating.length ? 'Road deleted — ' + v.floating.length + ' piece(s) are now disconnected (shown in orange): connect them or press “Remove disconnected”.' : 'Road deleted');
    } else if (sel.type === 'building') {
      doc.buildings = doc.buildings.filter(function (b) { return b !== sel.b; });
      sel = null; changed('Building deleted');
    }
  }
  function transformBuilding(b, fn) { b.ring = b.ring.map(function (p) { var q = fn(toM(p[0], p[1])); return toLL(q[0], q[1]); }); var c = centroid(bPoly(b)); b.center = toLL(c[0], c[1]); b.ringOverride = true; }
  function legalPlacement(b) { var pr = buildingProblems(b); return !pr.roads.length && !pr.buildings.length && bPoly(b).every(function (p) { return inCampus(p, 2); }); }
  E._debug = function () { return lastValidation && lastValidation.summary; };
  /** put a building at the nearest legal spot (shortest move), or report failure */
  function settleBuilding(b, maxM) {
    if (legalPlacement(b)) return true;
    var orig = JSON.stringify(b.ring);
    for (var d = 1; d <= (maxM || 20); d++) {
      for (var a = 0; a < 360; a += 15) {
        var dx = d * Math.cos(a * Math.PI / 180), dy = d * Math.sin(a * Math.PI / 180);
        b.ring = JSON.parse(orig); transformBuilding(b, function (p) { return [p[0] + dx, p[1] + dy]; });
        if (legalPlacement(b)) return true;
      }
    }
    b.ring = JSON.parse(orig); transformBuilding(b, function (p) { return p; });
    return false;
  }

  // ---------- rendering ----------
  function payload() {
    var roads = [], streets = [], paths = [];
    doc.edges.forEach(function (e) {
      var ll = edgeLine(e).map(function (p) { return toLL(p[0], p[1]); });
      (e.kind === 'primary' ? roads : e.kind === 'street' ? streets : paths).push(ll);
    });
    return Object.assign({}, base, { roads: roads, streets: streets, paths: paths, buildings: doc.buildings, surfaces: doc.surfaces || [], elevation: doc.elevation || base.elevation });
  }
  function redraw() { if (window.__view) window.__view.redraw(); }
  function changed(msg, terrainOnly) {
    var v0 = validate();
    // HARD RULE: roads may never overlap. Any change that produces an overlap is undone immediately.
    // only a change that ADDS an overlap is refused (an overlap already in the map must not block other edits)
    var prevOv = E._ovCount || 0; E._ovCount = v0.overlaps.length;
    if (v0.overlaps.length > prevOv && history.length && !E.allowOverlapLoad) {
      doc = JSON.parse(history.pop()); future = [];
      E._ovCount = validate().overlaps.length;
      window.__view.setData(Object.assign(payload(), { spots: E.showSpots ? base.spots : [] }));
      sel = null; renderPanel(); redraw();
      return toast('Error: that change would make roads overlap — refused (overlaps are not allowed).', true);
    }
    if (terrainOnly) window.__view.refreshTerrain();   // only the ground moved: no full rebuild
    else window.__view.setData(Object.assign(payload(), { spots: E.showSpots ? base.spots : [] }));
    if (msg) toast(msg);
    $('ed-proposal').style.display = E.proposal ? 'block' : 'none';
    if (E.proposal) { $('ed-status').textContent = 'Proposal — NOT saved until you press Accept'; return; }
    dirty = true; clearTimeout(saveT); saveT = setTimeout(save, 600);
    $('ed-status').textContent = 'Saving…';
  }
  function save() {
    CampusBackend.saveDoc(toServer())
      .then(function (r) { dirty = false; $('ed-status').textContent = 'Kept in this browser · ' + new Date().toLocaleTimeString(); })
      .catch(function (err) { $('ed-status').textContent = '⚠ NOT saved: ' + String(err.message || err).slice(0, 120); toast('Not saved: ' + String(err.message || err).slice(0, 160), true); });
  }

  E.render = function (ctx, api) {
    if (!E.active || !doc) return;
    var v = lastValidation || { overlaps: [], floating: [], onRoad: [], clash: [] };
    var S = function (p) { var ll = toLL(p[0], p[1]); return api.toScreen(ll[0], ll[1]); };
    function strokeLine(pts, color, w, dash) {
      ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash || []); ctx.beginPath();
      pts.forEach(function (p, i) { var s = S(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); });
      ctx.stroke(); ctx.setLineDash([]);
    }
    function fillPoly(poly, color, stroke) {
      ctx.beginPath(); poly.forEach(function (p, i) { var s = S(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); ctx.closePath();
      if (color) { ctx.fillStyle = color; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
    }
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (campusPoly) {   // read-only area: dimmed
      ctx.beginPath(); ctx.rect(-10, -10, innerWidth + 20, innerHeight + 20);
      campusPoly.forEach(function (p, i) { var q = S(p); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); }); ctx.closePath();
      ctx.fillStyle = 'rgba(5,10,8,0.45)'; ctx.fill('evenodd');
    }
    if (E.proposal) {
      E.proposal.removed.forEach(function (l) { strokeLine(l, 'rgba(239,68,68,0.85)', 4, [7, 6]); });
      doc.edges.forEach(function (e) { if (e.proposed) strokeLine(edgeLine(e), 'rgba(250,204,21,0.85)', 7); });
    }
    v.overlaps.forEach(function (e) { strokeLine(edgeLine(e), 'rgba(239,68,68,0.9)', 6); });
    v.floating.forEach(function (e) { strokeLine(edgeLine(e), 'rgba(249,115,22,0.95)', 6, [6, 4]); });
    v.onRoad.concat(v.clash).forEach(function (b) { fillPoly(bPoly(b), 'rgba(239,68,68,0.35)', '#ef4444'); });
    // junction dots: when zoomed in, or for the selected road
    var showAll = tool !== 'terrain' && api.metersPerPixel() < 0.7;   // junction dots are not needed while landscaping
    var selNodes = sel && sel.type === 'edge' ? [sel.e.a, sel.e.b] : [];
    Object.keys(doc.nodes).forEach(function (id) {
      if (!showAll && selNodes.indexOf(id) < 0) return;
      var n = doc.nodes[id], s = api.toScreen(n.lat, n.lng);
      if (s[0] < -10 || s[1] < -10 || s[0] > innerWidth + 10 || s[1] > innerHeight + 10) return;
      ctx.fillStyle = '#5fb37c'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(s[0], s[1], 3.5, 0, 7); ctx.fill(); ctx.stroke();
    });
    if (sel && sel.type === 'node' && doc.nodes[sel.id]) {
      var sn0 = api.toScreen(doc.nodes[sel.id].lat, doc.nodes[sel.id].lng);
      ctx.strokeStyle = '#5fb37c'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(sn0[0], sn0[1], 9, 0, 7); ctx.stroke();
    }
    if (sel && sel.type === 'edge') {
      strokeLine(edgeLine(sel.e), 'rgba(95,179,124,0.85)', 7);
      sel.e.mid.forEach(function (p) { var s = api.toScreen(p[0], p[1]); ctx.fillStyle = '#fff'; ctx.strokeStyle = '#5fb37c'; ctx.lineWidth = 2; ctx.beginPath(); ctx.rect(s[0] - 4, s[1] - 4, 8, 8); ctx.fill(); ctx.stroke(); });
    }
    if (sel && sel.type === 'building') {
      var poly = drag && drag.ghost ? drag.ghost : bPoly(sel.b), ok = drag && drag.ghost ? drag.ok : true;
      fillPoly(poly, ok ? 'rgba(95,179,124,0.25)' : 'rgba(239,68,68,0.35)', ok ? '#5fb37c' : '#ef4444');
      var h = handles(poly);
      var rs = S(h.rot), ss = S(h.scale);
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#5fb37c'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(rs[0], rs[1], 7, 0, 7); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.rect(ss[0] - 6, ss[1] - 6, 12, 12); ctx.fill(); ctx.stroke();
    }
    if (drag && drag.edgeGhost) strokeLine(drag.edgeGhost, drag.ok ? 'rgba(95,179,124,0.9)' : 'rgba(239,68,68,0.9)', 6);
    if (sel && sel.type === 'surface' && (doc.surfaces || []).indexOf(sel.s) >= 0) {
      var sp0 = sPoly(sel.s); fillPoly(sp0, 'rgba(56,189,248,0.12)', '#38bdf8');
      sp0.forEach(function (q, i) {
        var q2 = sp0[(i + 1) % sp0.length], mp = S([(q[0] + q2[0]) / 2, (q[1] + q2[1]) / 2]);   // "+" handle: drag to add a corner
        ctx.fillStyle = 'rgba(56,189,248,0.9)'; ctx.beginPath(); ctx.arc(mp[0], mp[1], 4.5, 0, 7); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(mp[0] - 2.5, mp[1]); ctx.lineTo(mp[0] + 2.5, mp[1]); ctx.moveTo(mp[0], mp[1] - 2.5); ctx.lineTo(mp[0], mp[1] + 2.5); ctx.stroke();
      });
      sp0.forEach(function (q, i) { var s1 = S(q), on = sel.corner === i, r = on ? 6 : 4; ctx.fillStyle = on ? '#38bdf8' : '#fff'; ctx.strokeStyle = on ? '#fff' : '#38bdf8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.rect(s1[0] - r, s1[1] - r, 2 * r, 2 * r); ctx.fill(); ctx.stroke(); });
    }
    if (tool === 'building') {
      if (bDraft) {
        var frD = bFrame(bDraft.angle), all = bDraft.rects.concat(bDraft.cur ? [bDraft.cur] : []);
        all.forEach(function (r) { fillPoly(rectPoly(r).map(frD.from), 'rgba(56,189,248,0.18)', 'rgba(56,189,248,0.6)'); });
        var ol = draftOutline();
        if (ol && ol.ring) { fillPoly(ol.ring, 'rgba(56,189,248,0.25)', '#38bdf8');
          var cA = S(centroid(ol.ring)), txtB = Math.round(area(ol.ring)) + ' m² · Enter to finish'; ctx.font = '600 12px system-ui'; var twB = ctx.measureText(txtB).width;
          ctx.fillStyle = 'rgba(15,20,26,0.92)'; ctx.fillRect(cA[0] - twB / 2 - 8, cA[1] - 11, twB + 16, 22); ctx.fillStyle = '#e0f2fe'; ctx.textAlign = 'center'; ctx.fillText(txtB, cA[0], cA[1] + 4); ctx.textAlign = 'left'; }
        else if (ol && ol.pieces) { var cB = S(E.hoverM || [0, 0]); ctx.font = '600 12px system-ui'; ctx.fillStyle = '#fecaca'; ctx.fillText('pieces must touch', cB[0] + 14, cB[1] - 14); }
      }
      if (E.hoverM) {   // compass of the building grid
        var hc = S(E.hoverM), ag = -(bDraft ? bDraft.angle : (E.buildingAngle || 0));
        ctx.strokeStyle = 'rgba(56,189,248,0.7)'; ctx.lineWidth = 1.5;
        [0, Math.PI / 2].forEach(function (o) { ctx.beginPath(); ctx.moveTo(hc[0] - 10 * Math.cos(ag + o), hc[1] - 10 * Math.sin(ag + o)); ctx.lineTo(hc[0] + 10 * Math.cos(ag + o), hc[1] + 10 * Math.sin(ag + o)); ctx.stroke(); });
      }
    }
    if (tool === 'surface') {
      var cur = E.hoverM || null, shp = draftShape(cur), st0 = stypeOf(surfaceType);
      if (shp && shp.length >= 2) {
        var okS = shp.every(function (q) { return inCampus(q, 2); });
        fillPoly(shp, okS ? st0.swatch + '66' : 'rgba(248,113,113,0.35)', okS ? st0.swatch : '#f87171');
        if (draftS && draftS.shape === 'polygon') draftS.pts.forEach(function (q, i) { var s1 = S(q); ctx.fillStyle = i ? '#fff' : st0.swatch; ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(s1[0], s1[1], i ? 4 : 6, 0, 7); ctx.fill(); ctx.stroke(); });
        if (cur) { var a2 = Math.round(polyArea(shp)), cs1 = S(cur), txt2 = st0.label + ' · ' + a2 + ' m²' + (okS ? (shp.length >= 3 && surfaceClash(shp, null) ? ' — replaces what is under it' : '') : ' — outside the campus');
          ctx.font = '600 12px system-ui'; var tw2 = ctx.measureText(txt2).width; ctx.fillStyle = 'rgba(15,20,26,0.92)'; ctx.fillRect(cs1[0] + 14, cs1[1] - 30, tw2 + 16, 22); ctx.fillStyle = okS ? '#e0f2fe' : '#fecaca'; ctx.fillText(txt2, cs1[0] + 22, cs1[1] - 15); }
      } else if (cur) { var c2 = S(cur); ctx.strokeStyle = st0.swatch; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(c2[0], c2[1], 6, 0, 7); ctx.stroke(); }
    }
    if ((tool === 'bulldoze' || tool === 'upgrade' || tool === 'zone') && E.hoverT) {
      var col = tool === 'bulldoze' ? 'rgba(248,113,113,0.95)' : 'rgba(56,189,248,0.95)';
      if (tool === 'zone') { var zt = typeOf(zoneKind); fillPoly(bPoly(E.hoverT.b), zt.swatch + '88', zt.swatch); }
      else if (E.hoverT.type === 'edge') strokeLine(edgeLine(E.hoverT.e), col, 9);
      else if (E.hoverT.type === 'surface') fillPoly(sPoly(E.hoverT.s), 'rgba(248,113,113,0.35)', '#f87171');
      else fillPoly(bPoly(E.hoverT.b), 'rgba(248,113,113,0.4)', '#f87171');
    }
    if (isDraw(tool)) {
      var hov = E.hover, kind = tool, wDraw = kind === 'path' ? 3 : kind === 'primary' ? 8 : 6;
      if (draft && hov) {
        var st = draft.nodes[0].m, ghost, c = draft.ctrlPending, ac = mode === 'freeform' ? autoCtrl(st, hov.m, draft.prevDir) : null;
        if (mode === 'curved' && c) ghost = [st].concat(bezier(st, c, hov.m, 14), [hov.m]);
        else if (ac) ghost = [st].concat(bezier(st, ac, hov.m, 14), [hov.m]);
        else ghost = [st, hov.m];
        var bad = dist(st, hov.m) < 1 ? null : !inCampus(hov.m, 5) && !(hov.snap && hov.snap.node) ? 'outside the campus' : segmentProblem({ line: ghost }, kind);
        if (!bad && !draft.nodes[0].snap && !hov.snap && doc.edges.length && !(mode === 'curved' && !c)) bad = 'start or end it on a road';
        if (hov.guide) { var gd = unit([hov.m[0] - st[0], hov.m[1] - st[1]]); strokeLine([[st[0] - gd[0] * 400, st[1] - gd[1] * 400], [st[0] + gd[0] * 400, st[1] + gd[1] * 400]], 'rgba(56,189,248,0.35)', 1, [4, 6]); }
        strokeLine(ghost, bad ? 'rgba(248,113,113,0.85)' : 'rgba(56,189,248,0.8)', wDraw + 3);
        strokeLine(ghost, bad ? 'rgba(254,202,202,0.9)' : 'rgba(224,242,254,0.95)', Math.max(1.5, wDraw - 3));
        // readout: length + angle to the road it leaves
        var L = 0; for (var q = 1; q < ghost.length; q++) L += dist(ghost[q - 1], ghost[q]);
        var out = unit([ghost[1][0] - ghost[0][0], ghost[1][1] - ghost[0][1]]), refs = refDirs(), angTxt = '';
        if (refs.length && L > 1) { var a = Math.min.apply(null, refs.map(function (r) { return angDeg(r, out); })); angTxt = '  ·  ' + Math.round(a) + '°'; }
        var hs = S(hov.m), txt = Math.round(L) + ' m' + angTxt + (bad ? '  —  ' + bad : '');
        ctx.font = '600 12px system-ui'; var tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(15,20,26,0.92)'; ctx.strokeStyle = bad ? '#f87171' : 'rgba(56,189,248,0.7)'; ctx.lineWidth = 1;
        ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(hs[0] + 14, hs[1] - 30, tw + 16, 22, 6); else ctx.rect(hs[0] + 14, hs[1] - 30, tw + 16, 22); ctx.fill(); ctx.stroke();
        ctx.fillStyle = bad ? '#fecaca' : '#e0f2fe'; ctx.fillText(txt, hs[0] + 22, hs[1] - 15);
        if (c) { var cs = S(c), s0 = S(st); ctx.strokeStyle = 'rgba(56,189,248,0.5)'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(s0[0], s0[1]); ctx.lineTo(cs[0], cs[1]); ctx.lineTo(hs[0], hs[1]); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = '#fff'; ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.rect(cs[0] - 4, cs[1] - 4, 8, 8); ctx.fill(); ctx.stroke(); }
      }
      if (draft) { var sd = S(draft.nodes[0].m); ctx.fillStyle = '#38bdf8'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sd[0], sd[1], 6, 0, 7); ctx.fill(); ctx.stroke(); }
      if (hov) { // cursor / snap indicator
        var hs2 = S(hov.m);
        ctx.strokeStyle = hov.snap ? (hov.snap.node ? '#34d399' : '#38bdf8') : hov.guide ? '#7dd3fc' : 'rgba(255,255,255,0.8)'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(hs2[0], hs2[1], hov.snap ? 9 : 5, 0, 7); ctx.stroke();
      }
    }
    var mpp = api.metersPerPixel(), gap = 70 * mpp;
    var arrows = function (line, color) {
      var acc = gap / 2;
      for (var i = 1; i < line.length; i++) {
        var a = line[i - 1], b = line[i], L = dist(a, b);
        while (acc < L) {
          var t = acc / L, p = S([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]), q = S([a[0] + (b[0] - a[0]) * Math.min(1, t + 0.01), a[1] + (b[1] - a[1]) * Math.min(1, t + 0.01)]);
          var ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
          ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(ang); ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(6, 0); ctx.lineTo(-4, -4.5); ctx.lineTo(-2, 0); ctx.lineTo(-4, 4.5); ctx.closePath(); ctx.fill(); ctx.restore();
          acc += gap;
        }
        acc -= L;
      }
    };
    if (mpp < 3 && tool !== 'terrain') doc.edges.forEach(function (e) { if (e.oneway && e.kind !== 'path') arrows(edgeLine(e), sel && sel.type === 'edge' && sel.e === e ? '#ffffff' : 'rgba(95,179,124,0.95)'); });
    if (draft && roadDir === 'one' && draft.kind !== 'path') { try { draftSegments().forEach(function (sg) { arrows(sg.line, 'rgba(255,255,255,0.9)'); }); } catch (_) { /* draft not ready */ } }
    if (tool === 'terrain') drawTerrainTool(ctx, S, api);
    ctx.restore();
  };
  var contourCache = { key: '', minor: null, major: null }, terrainVer = 0;
  function drawTerrainTool(ctx, S, api) {
    var g = tGrid(); if (!g) return; var ev = g.ev, H = ev.grid;
    var cm = window.__view.camera(), ckey = [cm.x, cm.y, cm.z, cm.bearing, cm.pitch, innerWidth, innerHeight, terrainVer].join('|');
    if (ckey === contourCache.key && contourCache.ev === ev) {   // camera and ground unchanged: reuse the contour lines
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(220,222,218,0.16)'; ctx.stroke(contourCache.minor);
      ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(220,222,218,0.42)'; ctx.stroke(contourCache.major);
      return drawBrush(ctx, S, api, g);
    }
    // contour lines every 2 m (every 10 m stronger) — marching squares over the visible cells
    var sm = function (x, y) { var q = toLL(x, y); return api.toScreen(q[0], q[1]); };
    var tl = mAt(0, 0), br = mAt(innerWidth, innerHeight), tr2 = mAt(innerWidth, 0), bl = mAt(0, innerHeight);
    var xs = [tl[0], br[0], tr2[0], bl[0]], ys = [tl[1], br[1], tr2[1], bl[1]];
    var c0 = Math.max(0, Math.floor((Math.min.apply(null, xs) - g.X[0]) / g.dx)), c1 = Math.min(ev.cols - 2, Math.ceil((Math.max.apply(null, xs) - g.X[0]) / g.dx));
    var r0 = Math.max(0, Math.floor((g.Y[0] - Math.max.apply(null, ys)) / g.dy)), r1 = Math.min(ev.rows - 2, Math.ceil((g.Y[0] - Math.min.apply(null, ys)) / g.dy));
    var step = 2, minor = new Path2D(), major = new Path2D();
    for (var r = r0; r <= r1; r++) for (var c = c0; c <= c1; c++) {
      var i = r * ev.cols + c, h = [H[i], H[i + 1], H[i + ev.cols + 1], H[i + ev.cols]], P = [[g.X[c], g.Y[r]], [g.X[c + 1], g.Y[r]], [g.X[c + 1], g.Y[r + 1]], [g.X[c], g.Y[r + 1]]];
      var lo = Math.min.apply(null, h), hi = Math.max.apply(null, h);
      for (var lv = Math.ceil(lo / step) * step; lv < hi; lv += step) {
        var pts = [];
        for (var k = 0; k < 4; k++) { var a = h[k], b = h[(k + 1) % 4]; if ((a < lv) !== (b < lv)) { var t = (lv - a) / (b - a), A = P[k], B = P[(k + 1) % 4]; pts.push(sm(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t)); } }
        var path = lv % 10 === 0 ? major : minor;
        for (var q = 0; q + 1 < pts.length; q += 2) { path.moveTo(pts[q][0], pts[q][1]); path.lineTo(pts[q + 1][0], pts[q + 1][1]); }
      }
    }
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(220,222,218,0.16)'; ctx.stroke(minor);
    ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(220,222,218,0.42)'; ctx.stroke(major);
    contourCache = { key: ckey, ev: ev, minor: minor, major: major };
    drawBrush(ctx, S, api, g);
  }
  function drawBrush(ctx, S, api, g) {
    var ev = g.ev, H = ev.grid;
    if (TR.slopeA) { var a0 = S(TR.slopeA.m); ctx.fillStyle = '#5fb37c'; ctx.beginPath(); ctx.arc(a0[0], a0[1], 6, 0, 7); ctx.fill();
      if (TR.hover) { var h0 = S(TR.hover); ctx.setLineDash([6, 5]); ctx.strokeStyle = '#5fb37c'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(a0[0], a0[1]); ctx.lineTo(h0[0], h0[1]); ctx.stroke(); ctx.setLineDash([]); } }
    if (!TR.hover) return;
    var cpos = S(TR.hover), rad = TR.size / api.metersPerPixel(), ok = inCampus(TR.hover, 30);
    var ring = function (R) { ctx.beginPath(); for (var a = 0; a <= 48; a++) { var t = a / 48 * Math.PI * 2, q = S([TR.hover[0] + Math.cos(t) * R, TR.hover[1] + Math.sin(t) * R]); if (a) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); } ctx.stroke(); };
    ctx.strokeStyle = ok ? (TR.stroke ? '#ffffff' : '#5fb37c') : '#f87171'; ctx.lineWidth = 2;
    ring(TR.size);
    ctx.globalAlpha = 0.35; ring(TR.size / 2); ctx.globalAlpha = 1;
    ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.arc(cpos[0], cpos[1], 2.5, 0, 7); ctx.fill();
    var hh = heightAt(TR.hover), o = null;
    if (hh != null) {
      var fc = Math.round((TR.hover[0] - g.X[0]) / g.dx), fr = Math.round((g.Y[0] - TR.hover[1]) / g.dy);
      if (fc >= 0 && fc < ev.cols && fr >= 0 && fr < ev.rows) o = g.orig[fr * ev.cols + fc];
      var dz = o == null ? 0 : H[fr * ev.cols + fc] - o, txt = hh.toFixed(1) + ' m' + (Math.abs(dz) >= 0.1 ? '  (' + (dz > 0 ? '+' : '') + dz.toFixed(1) + ')' : '');
      ctx.font = '600 12px system-ui'; var tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(18,19,20,0.9)'; ctx.fillRect(cpos[0] + rad * 0.7 + 8, cpos[1] - 10, tw + 12, 20);
      ctx.fillStyle = '#e7e6e2'; ctx.fillText(txt, cpos[0] + rad * 0.7 + 14, cpos[1] + 4);
    }
  }
  function handles(poly) {
    var c = centroid(poly), far = poly.reduce(function (a, p) { return dist(p, c) > dist(a, c) ? p : a; }, poly[0]);
    var dir = [far[0] - c[0], far[1] - c[1]], L = Math.hypot(dir[0], dir[1]) || 1;
    var top = poly.reduce(function (a, p) { return p[1] > a[1] ? p : a; }, poly[0]);
    return { c: c, rot: [c[0], top[1] + 8], scale: [far[0] + dir[0] / L * 3, far[1] + dir[1] / L * 3] };
  }

  // ---------- panel ----------
  function kbd(k) { return '<kbd>' + k + '</kbd>'; }
  /** text from the map data (names, numbers) must never be read as HTML */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hintHtml(items) { return items.map(function (it) { return '<span class="k">' + it[0] + ' ' + it[1] + '</span>'; }).join(''); }
  function renderCtx() {
    var el = $('ed-sel'), t = '';
    if (isDraw(tool)) {
      var name = '<b>' + KIND_NAME[tool] + ' · ' + mode[0].toUpperCase() + mode.slice(1) + '</b>';
      if (tool !== 'path') name += '<span class="k zchip' + (roadDir === 'two' ? ' on' : '') + '" data-dir="two">Two-way</span><span class="k zchip' + (roadDir === 'one' ? ' on' : '') + '" data-dir="one">One-way ' + kbd('O') + '</span>';
      if (!draft) t = name + hintHtml([[kbd('Click'), 'set start point'], [kbd('Right-click'), 'exit tool'], [kbd('Tab'), 'mode'], [kbd('G'), 'snapping ' + (snapOn ? 'on' : 'off')]]);
      else if (mode === 'curved' && !draft.ctrlPending) t = name + hintHtml([[kbd('Click'), 'set bend point'], [kbd('Right-click'), 'cancel start'], [kbd('Shift'), '15° steps'], [kbd('Alt'), 'no snap']]);
      else t = name + hintHtml([[kbd('Click'), 'build segment'], [kbd('Right-click'), draft.ctrlPending ? 'remove bend point' : 'stop building'], [kbd('Shift'), '15° steps'], [kbd('Alt'), 'no snap']]) + (E.lastBuilt ? '<span class="k" style="color:#34d399">' + E.lastBuilt + '</span>' : '');
    } else if (tool === 'bulldoze') t = '<b>Bulldoze</b>' + hintHtml([[kbd('Click'), 'remove road / building'], [kbd('Drag'), 'remove several'], [kbd('Right-click'), 'exit tool'], [kbd('Ctrl+Z'), 'undo']]);
    else if (tool === 'building') t = '<b>New building</b>' + hintHtml([[kbd('Drag'), 'draw a rectangle'], ['more rectangles', 'join into one building'], [kbd('Q E'), 'turn the grid (' + Math.round(-(E.buildingAngle || 0) * 180 / Math.PI) + '°)'], [kbd('Enter'), 'finish'], [kbd('Right-click'), 'undo last rectangle']]);
    else if (tool === 'surface') t = '<b>Surfaces</b>' + STYPES().map(function (ty, i) {
        return '<span class="k zchip' + (ty.id === surfaceType ? ' on' : '') + '" data-sf="' + ty.id + '"><i style="background:' + ty.swatch + '"></i>' + ty.label + ' ' + kbd((i + 1) % 10) + '</span>'; }).join('')
        + ['polygon', 'rect', 'circle', 'edit'].map(function (sh) { return '<span class="k zchip' + (sh === surfaceShape ? ' on' : '') + '" data-sh="' + sh + '">' + { polygon: '⬠ Polygon', rect: '▭ Rectangle', circle: '◯ Circle', edit: '✋ Edit areas' }[sh] + '</span>'; }).join('')
        + hintHtml(draftS ? [[kbd(draftS.shape === 'polygon' ? 'Click' : 'Click'), draftS.shape === 'polygon' ? 'add point · click the first point or Enter to close' : draftS.shape === 'rect' ? 'opposite corner' : 'radius'], [kbd('Right-click'), draftS.shape === 'polygon' ? 'remove last point' : 'cancel']]
          : surfaceShape === 'edit' ? [[kbd('Click'), 'select an area (roads & buildings ignored)'], [kbd('Drag +'), 'add a corner'], [kbd('] ['), 'grow / shrink 2 m']]
          : [[kbd('Click'), surfaceShape === 'polygon' ? 'start an area' : surfaceShape === 'rect' ? 'first corner' : 'centre'], [kbd('Tab'), 'shape · ✋ edit areas']]);
    else if (tool === 'zone') t = '<b>Building type</b>' + TYPES().map(function (ty, i) {
        return '<span class="k zchip' + (ty.id === zoneKind ? ' on' : '') + '" data-z="' + ty.id + '"><i style="background:' + ty.swatch + '"></i>' + ty.label + ' ' + kbd(i + 1) + '</span>'; }).join('')
        + hintHtml([[kbd('Click / drag'), 'paint buildings'], [kbd('Right-click'), 'exit']]);
    else if (tool === 'terrain') t = '<b>Landscaping</b>' + TMODES.map(function (x, i) { return '<span class="k zchip' + (x[0] === TR.mode ? ' on' : '') + '" data-tm="' + x[0] + '" title="' + x[2] + '">' + x[1] + ' ' + kbd(i + 1) + '</span>'; }).join('')
        + '<span class="k">Size <input type="range" class="tr-size" min="12" max="160" step="2" value="' + TR.size + '"> <b class="tr-sv">' + TR.size + ' m</b> ' + kbd('[ ]') + '</span>'
        + '<span class="k">Strength <input type="range" class="tr-str" min="0.1" max="1" step="0.1" value="' + TR.strength + '"> <b class="tr-tv">' + Math.round(TR.strength * 100) + '%</b> ' + kbd(', .') + '</span>'
        + hintHtml([[kbd('Middle-drag'), 'rotate & tilt'], [kbd('WASD QE RF'), 'camera']]) + hintHtml(TR.mode === 'shift' ? [[kbd('Hold left'), 'raise'], [kbd('Hold right'), 'lower']] : TR.mode === 'slope' ? [[kbd('Click'), TR.slopeA ? 'start set ✓ — hold to brush the ramp' : 'set the start point'], [kbd('Shift+click'), 'move the start']] : [[kbd('Hold left'), TR.mode === 'level' ? 'flatten to the starting height' : 'smooth']]);
    else if (tool === 'upgrade') t = '<b>Upgrade → ' + KIND_NAME[roadKind] + '</b>' + hintHtml([[kbd('Click'), 'change road type'], [kbd('Right-click'), 'downgrade a road one step'], [kbd('1 2 3'), 'pick type'], [kbd('Esc'), 'exit tool']]);
    else if (!sel) t = '<b>Move</b>' + hintHtml([[kbd('Click'), 'select road, junction or building'], [kbd('Drag'), 'move / bend'], [kbd('W A S D'), 'pan'], [kbd('Wheel'), 'zoom']]);
    else if (sel.type === 'surface') t = '<b>' + stypeOf(sel.s.type).label + '</b>' + hintHtml([[kbd('Drag'), 'move'], [kbd('Drag corner'), 'reshape'], [kbd('Drag +'), 'add a corner'], [kbd('Click corner + Del'), 'delete corner'], [kbd('Right-click corner'), 'delete corner'], [kbd('Del'), sel.corner >= 0 ? 'delete corner' : 'delete surface']]);
    else if (sel.type === 'node') t = '<b>Junction</b>' + hintHtml([[kbd('Drag'), 'move'], ['drop on a junction/road', 'connects'], [kbd('Del'), 'remove'], [kbd('Right-click'), 'deselect']]);
    else if (sel.type === 'edge') t = '<b>' + KIND_NAME[sel.e.kind] + (sel.e.oneway ? ' · one-way' : '') + '</b>' + hintHtml([[kbd('Drag'), 'bend'], [kbd('O'), sel.e.kind === 'path' ? 'footpaths are two-way' : sel.e.oneway ? 'reverse direction' : 'make one-way'], [kbd('Del'), 'delete'], [kbd('Right-click'), 'deselect']]);
    else t = '<b>' + esc(sel.b.number && sel.b.name ? sel.b.number + ' · ' + sel.b.name : sel.b.name || (sel.b.number ? 'Building ' + sel.b.number : 'Unnamed building')) + '</b>' + hintHtml([[kbd('Drag'), 'move'], [kbd('Q E'), 'rotate'], [kbd('+ −'), 'size'], [kbd('PgUp PgDn'), 'floors'], [kbd('Del'), 'delete']]);
    el.innerHTML = t;
    el.querySelectorAll('[data-dir]').forEach(function (c) { c.onclick = function () { setRoadDir(c.dataset.dir); }; });
    el.querySelectorAll('[data-tm]').forEach(function (c) { c.onclick = function () { TR.mode = c.dataset.tm; TR.slopeA = null; renderPanel(); redraw(); }; });
    var trs = el.querySelector('.tr-size'), trt = el.querySelector('.tr-str');
    if (trs) trs.oninput = function () { TR.size = +trs.value; el.querySelector('.tr-sv').textContent = TR.size + ' m'; redraw(); };
    if (trt) trt.oninput = function () { TR.strength = +trt.value; el.querySelector('.tr-tv').textContent = Math.round(TR.strength * 100) + '%'; };
    el.querySelectorAll('[data-z]').forEach(function (c) { c.onclick = function () { zoneKind = c.dataset.z; renderPanel(); }; });
    el.querySelectorAll('[data-sf]').forEach(function (c) { c.onclick = function () { surfaceType = c.dataset.sf; renderPanel(); redraw(); }; });
    el.querySelectorAll('[data-sh]').forEach(function (c) { c.onclick = function () { surfaceShape = c.dataset.sh; draftS = null; renderPanel(); redraw(); }; });
  }
  function area(poly) { var a = 0; for (var i = 0; i < poly.length; i++) { var p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }
  function renderInspector() {
    var el = $('ed-insp'); el.innerHTML = '';
    document.body.classList.toggle('has-sel', !!sel && !(sel.type === 'node' && !doc.nodes[sel.id]));   // the selection card on the right
    if (sel && sel.type === 'surface') {
      var s0 = sel.s, hh = document.createElement('h5'); hh.innerHTML = 'Surface <span>' + Math.round(polyArea(sPoly(s0))) + ' m²</span>'; el.appendChild(hh);
      var tg = document.createElement('div'); tg.className = 'typegrid';
      STYPES().forEach(function (ty) {
        var bt = document.createElement('button'); bt.className = s0.type === ty.id ? 'on' : '';
        bt.innerHTML = '<i style="background:' + ty.swatch + '"></i>'; bt.appendChild(document.createTextNode(ty.label));
        bt.onclick = function () { if (s0.type === ty.id) return; snapshot(); s0.type = ty.id; surfaceType = ty.id; changed('Surface → ' + ty.label); };
        tg.appendChild(bt);
      });
      el.appendChild(tg);
      var gl = document.createElement('div'); gl.className = 'bf-lab'; gl.style.marginTop = '10px'; gl.textContent = 'Size — grows into free ground only'; el.appendChild(gl);
      var gr = document.createElement('div'); gr.className = 'btnrow'; gr.style.marginTop = '4px';
      [['+2 m', 2], ['+5 m', 5], ['+20 m', 20], ['Fill gap', 80], ['−2 m', -2], ['−5 m', -5]].forEach(function (x) {
        var b = document.createElement('button'); b.textContent = x[0]; b.title = x[1] === 80 ? 'Grow into all the empty ground around it (up to 80 m)' : (x[1] > 0 ? 'Grow ' : 'Shrink ') + Math.abs(x[1]) + ' m all around';
        b.onclick = function () { growSurface(s0, x[1]); }; gr.appendChild(b); });
      el.appendChild(gr);
      var hint = document.createElement('div'); hint.className = 'ed-muted'; hint.style.marginTop = '6px'; hint.textContent = 'Drag the area to move it · drag a corner to reshape · drag a “+” to add a corner · click a corner then Del (or right-click it) to delete it · ] / [ grow / shrink 2 m.'; el.appendChild(hint);
      var dr = document.createElement('div'); dr.className = 'btnrow';
      var dc = document.createElement('button'); dc.textContent = sel.corner >= 0 ? 'Delete corner  (Del)' : 'Delete corner — click one first'; dc.disabled = !(sel.corner >= 0) || s0.ring.length <= 3; dc.onclick = function () { deleteCorner(sel.corner); }; dr.appendChild(dc);
      var db0 = document.createElement('button'); db0.className = 'danger'; db0.textContent = 'Delete surface'; db0.onclick = function () { sel.corner = -1; deleteSelection(); }; dr.appendChild(db0); el.appendChild(dr);
      return;
    }
    if (!sel || (sel.type === 'node' && !doc.nodes[sel.id])) { el.innerHTML = '<h5>Selection</h5><div class="ed-muted">Nothing selected — with Move (V), click a road, junction or building.</div>'; return; }
    var h = document.createElement('h5'), rows = [], extra = [];
    if (sel.type === 'edge') {
      var L = 0, l = edgeLine(sel.e); for (var i = 1; i < l.length; i++) L += dist(l[i - 1], l[i]);
      h.textContent = 'Road segment'; rows = [['Type', KIND_NAME[sel.e.kind]], ['Length', Math.round(L) + ' m'], ['Shape', sel.e.smooth || sel.e.mid.length ? 'curved' : 'straight']];
      var seg = document.createElement('div'); seg.className = 'seg';
      ['primary', 'street', 'path'].forEach(function (k) { var b = document.createElement('button'); b.textContent = KIND_NAME[k]; b.className = sel.e.kind === k ? 'on' : '';
        b.onclick = function () { if (sel.e.kind === k) return; snapshot(); sel.e.kind = k; if (k === 'path') delete sel.e.oneway; changed('Changed to ' + KIND_NAME[k]); }; seg.appendChild(b); });
      extra.push(seg);
      rows.push(['Direction', sel.e.kind === 'path' ? 'two-way (footpath)' : sel.e.oneway ? 'one-way' : 'two-way']);
      if (sel.e.kind !== 'path') {
        var dseg = document.createElement('div'); dseg.className = 'seg';
        [['two', 'Two-way'], ['one', 'One-way']].forEach(function (d) { var b = document.createElement('button'); b.textContent = d[1]; b.className = (!!sel.e.oneway === (d[0] === 'one')) ? 'on' : '';
          b.onclick = function () { if (!!sel.e.oneway === (d[0] === 'one')) return; setOneway(sel.e, d[0] === 'one'); }; dseg.appendChild(b); });
        extra.push(dseg);
        if (sel.e.oneway) { var rv = document.createElement('div'); rv.className = 'btnrow'; var rb = document.createElement('button'); rb.textContent = 'Reverse direction  (O)';
          rb.onclick = function () { snapshot(); reverseEdge(sel.e); changed('Direction reversed'); }; rv.appendChild(rb); extra.push(rv); }
      }
    } else if (sel.type === 'node') {
      var deg = doc.edges.filter(function (e) { return e.a === sel.id || e.b === sel.id; }).length;
      h.textContent = 'Junction'; rows = [['Roads meeting here', deg], ['Kind', deg === 1 ? 'dead end (cul-de-sac)' : deg === 2 ? 'bend' : 'intersection']];
    } else {
      var b0 = sel.b;
      var form = buildingForm(b0, {
        onSave: function (v) { snapshot(); b0.number = v.number; b0.name = v.name; b0.kind = v.kind; zoneKind = v.kind; changed('Saved ' + ([v.number, v.name].filter(Boolean).join(' · ')) + ' — ' + typeOf(v.kind).label); },
        extraButton: { label: 'Save & next ›', onClick: function () { selectBuilding(nextUnnamed(b0), true); } },
      });
      el.appendChild(form); h = null; rows = [];
      var sh = document.createElement('div'); sh.className = 'bf-lab'; sh.style.marginTop = '12px'; sh.textContent = 'Shape & floors'; extra.push(sh);
      var fl = document.createElement('div'); fl.className = 'btnrow'; fl.style.marginTop = '4px';
      var sqb = document.createElement('button'); sqb.textContent = '⊞ Square it up'; sqb.title = 'Make every corner a right angle (buildings are made of squares)'; sqb.onclick = function () { squareUp(sel.b); }; fl.appendChild(sqb);
      [['− Floor', 'PageDown'], ['+ Floor', 'PageUp'], ['⟲ 5°', 'q'], ['⟳ 5°', 'e'], ['Smaller', '-'], ['Larger', '+']].forEach(function (x) {
        var b = document.createElement('button'); b.textContent = x[0]; b.onclick = function () { key({ key: x[1], target: document.body, preventDefault: function () {} }); }; fl.appendChild(b); });
      extra.push(fl);
    }
    if (h) el.appendChild(h);
    rows.forEach(function (r) { var d = document.createElement('div'); d.className = 'row'; d.innerHTML = '<span></span><b></b>'; d.firstChild.textContent = r[0]; d.lastChild.textContent = r[1]; el.appendChild(d); });
    extra.forEach(function (b) { el.appendChild(b); });
    var del = document.createElement('div'); del.className = 'btnrow'; var db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Delete  (Del)'; db.onclick = deleteSelection; del.appendChild(db); el.appendChild(del);
  }
  function renderPanel() {
    var v = lastValidation; if (!v) return;
    $('ed-checks').innerHTML = '';
    [['No overlapping roads', v.overlaps.length === 0, v.overlaps.length + ' overlapping — not allowed', v.overlaps[0] && { type: 'edge', e: v.overlaps[0] }],
     ['Every road connected', v.floating.length === 0, v.floating.length + ' disconnected piece(s)', v.floating[0] && { type: 'edge', e: v.floating[0] }],
     ['No building on a road or path', v.onRoad.length === 0, v.onRoad.map(function (b) { return b.id; }).join(', '), v.onRoad[0] && { type: 'building', b: v.onRoad[0] }],
     ['No overlapping buildings', v.clash.length === 0, v.clash.map(function (b) { return b.id; }).join(', '), v.clash[0] && { type: 'building', b: v.clash[0] }],
     ['Every building has a number or name', !nextUnnamed(null), doc.buildings.filter(function (b) { return !b.name && !b.number; }).length + ' still missing both', nextUnnamed(null) && { type: 'building', b: nextUnnamed(null) }]
    ].forEach(function (row) {
      var d = document.createElement('div'); d.className = 'chk ' + (row[1] ? 'good' : 'bad');
      d.innerHTML = '<i></i><div><span></span><small></small></div>';
      d.querySelector('span').textContent = row[0]; if (!row[1]) d.querySelector('small').textContent = row[2];
      if (!row[1] && row[3]) { d.title = 'Click to select the first problem'; d.onclick = function () { setTool('select'); sel = row[3]; renderPanel(); redraw(); }; }
      $('ed-checks').appendChild(d);
    });
    $('ed-fixb').disabled = !v.onRoad.length && !v.clash.length;
    $('ed-rmfloat').disabled = !v.floating.length;
    $('ed-undo').disabled = !history.length; $('ed-redo').disabled = !future.length;
    document.querySelectorAll('#ed-dock [data-tool]').forEach(function (b) { b.classList.toggle('on', b.dataset.tool === tool || (tool === 'upgrade' && b.dataset.tool === roadKind)); });
    document.querySelectorAll('#ed-dock [data-mode]').forEach(function (b) { b.classList.toggle('on', b.dataset.mode === mode); b.disabled = !isDraw(tool); });
    $('ed-snap').classList.toggle('on', snapOn);
    document.querySelectorAll('#ed-dock [data-dir]').forEach(function (b) { b.classList.toggle('on', b.dataset.dir === roadDir); b.disabled = !(isDraw(tool) && tool !== 'path'); });
    renderCtx(); renderInspector(); renderBuildingsSummary();
  }
  function renderBuildingsSummary() {
    var el = $('ed-bsum'); if (!el) return;
    var named = doc.buildings.filter(function (b) { return b.name || b.number; }).length, cnt = {};
    doc.buildings.forEach(function (b) { var k = normKind(b.kind); cnt[k] = (cnt[k] || 0) + 1; });
    el.innerHTML = '<h5>Buildings <span>' + named + ' / ' + doc.buildings.length + ' with a number or name</span></h5><div class="namebar"><i style="width:' + Math.round(100 * named / Math.max(1, doc.buildings.length)) + '%"></i></div>';
    var lg = document.createElement('div'); lg.className = 'legend';
    TYPES().forEach(function (ty) {
      var r = document.createElement('button'); r.title = 'Paint buildings as ' + ty.label;
      r.innerHTML = '<i style="background:' + ty.swatch + '"></i><span></span><b>' + (cnt[ty.id] || 0) + '</b>'; r.querySelector('span').textContent = ty.label;
      r.onclick = function () { zoneKind = ty.id; setTool('zone'); };
      lg.appendChild(r);
    });
    el.appendChild(lg);
    var nb = document.createElement('div'); nb.className = 'ed-act'; nb.style.marginTop = '8px';
    var b1 = document.createElement('button'); b1.className = 'wide'; b1.textContent = named < doc.buildings.length ? 'Next building missing a number/name  (N)' : 'Every building has a number or name ✓';
    b1.disabled = named >= doc.buildings.length; b1.onclick = function () { selectBuilding(nextUnnamed(sel && sel.b), true); };
    nb.appendChild(b1); el.appendChild(nb);
  }
  function toast(msg, bad) {
    var t = $('ed-toast'); t.textContent = msg; t.className = 'ed-toast show' + (bad ? ' bad' : '');
    clearTimeout(t._t); t._t = setTimeout(function () { t.className = 'ed-toast'; }, bad ? 4500 : 2500);
  }

  // ---------- input ----------
  var ov = null;
  function local(e) { var r = ov.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  function mAt(X, Y) { var v = window.__view, ll = tool === 'terrain' && v.toLatLngGround ? v.toLatLngGround(X, Y) : v.toLatLng(X, Y); return toM(ll.lat, ll.lng); }
  function snapAt(X, Y, ev) {
    if (!snapOn || (ev && ev.altKey)) return null;    // snapping off / Alt = place freely
    var n = nearestNodeScreen(X, Y, 14); if (n) return { node: n, m: nodeM(n) };
    var h = nearestEdgeScreen(X, Y, 10); if (h) { var p = mAt(X, Y), line = edgeLine(h.e), best = null, bd = Infinity;
      for (var i = 0; i < line.length - 1; i++) { var r = segDist(p, line[i], line[i + 1]); if (r[0] < bd) { bd = r[0]; best = [line[i][0] + (line[i + 1][0] - line[i][0]) * r[1], line[i][1] + (line[i + 1][1] - line[i][1]) * r[1]]; } }
      return { edge: h.e, m: best }; }
    return null;
  }
  /** directions (unit, outward) of the roads at the current start point + the previous segment */
  function refDirs() {
    if (!draft || !draft.nodes.length) return [];
    var st = draft.nodes[draft.nodes.length - 1], out = [], sn = st.snap;
    if (draft.prevDir) out.push(draft.prevDir);
    if (sn && sn.node) doc.edges.forEach(function (e) {
      if (e.a !== sn.node && e.b !== sn.node) return;
      var l = edgeLine(e), p = e.a === sn.node ? [l[0], l[1]] : [l[l.length - 1], l[l.length - 2]];
      out.push(unit([p[1][0] - p[0][0], p[1][1] - p[0][1]]));
    });
    else if (sn && sn.edge) { var l = edgeLine(sn.edge), bi = 0, bd = Infinity;
      for (var i = 0; i < l.length - 1; i++) { var r = segDist(st.m, l[i], l[i + 1]); if (r[0] < bd) { bd = r[0]; bi = i; } }
      out.push(unit([l[bi + 1][0] - l[bi][0], l[bi + 1][1] - l[bi][1]])); }
    return out;
  }
  /** where the next point goes: snapped to a junction/road, else to a 90°/straight guide (snapping on), Shift = 15° steps */
  function placeAt(X, Y, ev) {
    var sn = snapAt(X, Y, ev);
    if (sn) return { m: sn.m, snap: sn };
    var m = mAt(X, Y);
    var prev = draft && draft.nodes.length ? (draft.ctrlPending || draft.nodes[draft.nodes.length - 1].m) : null;
    if (!prev) return { m: m, snap: null };
    var ang = Math.atan2(m[1] - prev[1], m[0] - prev[0]), L = dist(m, prev), guide = null;
    if (ev && ev.shiftKey) { var step = Math.PI / 12; ang = Math.round(ang / step) * step; L = Math.round(L); guide = { a: ang }; }
    else if (snapOn && !(ev && ev.altKey) && !draft.ctrlPending) {
      refDirs().forEach(function (d) {
        var a0 = Math.atan2(d[1], d[0]);
        for (var k = 0; k < 4; k++) { var a = a0 + k * Math.PI / 2, diff = Math.abs(Math.atan2(Math.sin(ang - a), Math.cos(ang - a)));
          if (diff < 5 * Math.PI / 180 && (!guide || diff < guide.diff)) guide = { a: a, diff: diff }; }
      });
      if (guide) { ang = guide.a; L = Math.round(L); }
    }
    if (guide) m = [prev[0] + L * Math.cos(ang), prev[1] + L * Math.sin(ang)];
    return { m: m, snap: null, guide: !!guide };
  }
  /** freeform: a bend point that continues the previous segment's direction smoothly */
  function autoCtrl(a, b, dir) {
    var v = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(v[0], v[1]);
    if (!dir || L < 1 || (v[0] * dir[0] + v[1] * dir[1]) / L < 0.15) return null;   // turning back: straight segment
    return [a[0] + dir[0] * L * 0.5, a[1] + dir[1] * L * 0.5];
  }
  function stepBack() {   // right-click / Esc / Backspace
    if (draftS) { if (draftS.shape === 'polygon' && draftS.pts.length > 1) draftS.pts.pop(); else draftS = null; renderPanel(); return redraw(); }
    if (bDraft) { bDraft.rects.pop(); if (!bDraft.rects.length) bDraft = null; renderPanel(); return redraw(); }
    if (draft && draft.ctrlPending) draft.ctrlPending = null;
    else if (draft) draft = null;
    else if (tool !== 'select') return setTool('select');
    else sel = null;
    renderPanel(); redraw();
  }
  function hoverTarget(p) {
    if (tool === 'zone') { var bz = buildingAtScreen(p[0], p[1]); return bz ? { type: 'building', b: bz } : null; }
    var h = nearestEdgeScreen(p[0], p[1], 10); if (h) return { type: 'edge', e: h.e };
    if (tool === 'bulldoze') { var b = buildingAtScreen(p[0], p[1]); if (b) return { type: 'building', b: b }; var sf = surfaceAt(mAt(p[0], p[1])); if (sf) return { type: 'surface', s: sf }; }
    return null;
  }
  /** bulldoze / upgrade whatever is under the cursor (one undo step per press-drag) */
  function applyTool(p) {
    var t = hoverTarget(p); if (!t) return;
    if (tool === 'zone') {
      if (normKind(t.b.kind) === zoneKind && t.b.kind === zoneKind) return;
      if (!drag.snapped) { snapshot(); drag.snapped = true; }
      t.b.kind = zoneKind; drag.count = (drag.count || 0) + 1; changed(); return;
    }
    if (tool === 'bulldoze') {
      if (!drag.snapped) { snapshot(); drag.snapped = true; }
      if (t.type === 'edge') { doc.edges = doc.edges.filter(function (e) { return e !== t.e; }); removeOrphanNodes(); }
      else if (t.type === 'surface') doc.surfaces = doc.surfaces.filter(function (s) { return s !== t.s; });
      else doc.buildings = doc.buildings.filter(function (b) { return b !== t.b; });
      sel = null; drag.count = (drag.count || 0) + 1; E.hoverT = null; changed();
    } else if (tool === 'upgrade' && t.e.kind !== roadKind) {
      var line = edgeLine(t.e), hit = doc.buildings.filter(function (b) { return roadKind === 'path' ? pathEnters(bPoly(b), line) : polyHitsLine(bPoly(b), line, HALF[roadKind] * 0.9); });
      if (hit.length) return toast('Can’t upgrade — a ' + KIND_NAME[roadKind].toLowerCase() + ' here would run over ' + hit.map(function (b) { return b.id; }).join(', ') + '.', true);
      if (!drag.snapped) { snapshot(); drag.snapped = true; }
      t.e.kind = roadKind; drag.count = (drag.count || 0) + 1; changed();
    }
  }
  function capture(e) { try { ov.setPointerCapture(e.pointerId); } catch (_) { /* synthetic/pen edge cases */ } }
  function down(e) {
    if (!E.active) return;
    var p = local(e), v = window.__view;
    if (e.button === 1 || (tool === 'terrain' && e.button === 0 && e.altKey)) { e.preventDefault(); drag = { rot: true, last: p }; capture(e); return; }   // middle-drag (landscaping: also Alt+drag) = rotate / tilt
    if (E.space) { drag = { pan: true, last: p }; capture(e); return; }                                      // Space+drag = pan
    if (tool === 'terrain' && (e.button === 0 || (e.button === 2 && TR.mode === 'shift'))) return terrainDown(e, p);
    if (e.button === 2 && !drag) { drag = { rpan: true, last: p, start: p, moved: false, ev: { button: 2, clientX: e.clientX, clientY: e.clientY } }; capture(e); return; }
    return downButtons(e, p);
  }
  function downButtons(e, p) {
    var v = window.__view;
    if (e.button === 2 && tool === 'upgrade') {   // upgrade tool: right-click a road = downgrade it one step (main road → street → footpath)
      var tg = hoverTarget(p);
      if (tg && tg.type === 'edge') {
        var down = { primary: 'street', street: 'path' }[tg.e.kind];
        if (!down) return toast('A footpath is already the smallest road.', true);
        snapshot(); tg.e.kind = down; if (down === 'path') delete tg.e.oneway;
        return changed('Downgraded to ' + KIND_NAME[down].toLowerCase());
      }
      return stepBack();
    }
    if (e.button === 2) { var ci = cornerAt(p); if (ci >= 0) return deleteCorner(ci); stepBack(); return; }                                          // right-click = step back / deselect / leave tool
    if (e.button !== 0) return;
    capture(e);
    if (isDraw(tool)) {
      var pt = placeAt(p[0], p[1], e);
      if (!inCampus(pt.m, 5) && !(pt.snap && pt.snap.node)) { outsideToast(); return; }
      if (!draft) { draft = { kind: tool, nodes: [pt], prevDir: null }; renderPanel(); redraw(); return; }       // 1st click: start point
      var start = draft.nodes[0];
      if (dist(pt.m, draft.ctrlPending || start.m) < 1) return;                                                  // same spot twice
      if (mode === 'curved' && !draft.ctrlPending) { draft.ctrlPending = pt.m; renderPanel(); redraw(); return; } // curved: bend point
      var ctrlWas = draft.ctrlPending;
      pt.ctrl = mode === 'freeform' ? autoCtrl(start.m, pt.m, draft.prevDir) : (ctrlWas || null);
      draft.ctrlPending = null; draft.nodes.push(pt);
      if (!commitDraft(true) && draft && draft.nodes.length > 1) { draft.nodes.pop(); draft.ctrlPending = ctrlWas; }  // refused: nothing changes
      renderPanel(); redraw(); return;
    }
    if (tool === 'bulldoze' || tool === 'upgrade' || tool === 'zone') { drag = { tool: true }; applyTool(p); return; }
    if (tool === 'building') {
      var bm = mAt(p[0], p[1]);
      if (!inCampus(bm, 2)) return outsideToast();
      if (!bDraft) bDraft = { angle: E.buildingAngle || 0, rects: [] };
      var fr = bFrame(bDraft.angle), lp = fr.to(bm);
      bDraft.cur = [snapHalf(lp[0]), snapHalf(lp[1]), snapHalf(lp[0]), snapHalf(lp[1])];
      drag = { bdraw: true }; renderPanel(); redraw(); return;
    }
    if (tool === 'surface' && surfaceShape === 'edit') { if (!surfaceSelectDown(p)) { sel = null; drag = { pan: true, last: p }; renderPanel(); redraw(); } return; }
    if (tool === 'surface') {
      var sm = snapSurface(p[0], p[1], null, e);
      if (!inCampus(sm, 2)) return outsideToast();
      if (!draftS) { sel = null; draftS = { shape: surfaceShape, pts: [sm] }; renderPanel(); redraw(); return; }
      if (draftS.shape !== 'polygon') return finishSurface(sm);
      var f0 = window.__view.toScreen.apply(null, toLL(draftS.pts[0][0], draftS.pts[0][1]));
      if (draftS.pts.length >= 3 && Math.hypot(f0[0] - p[0], f0[1] - p[1]) < 12) return finishSurface(null);   // clicked the first point: close
      draftS.pts.push(sm); renderPanel(); redraw(); return;
    }
    // select tool
    if (sel && sel.type === 'surface') {   // drag a corner of the selected surface
      var sp = sPoly(sel.s);
      for (var si = 0; si < sp.length; si++) { var ss2 = window.__view.toScreen.apply(null, toLL(sp[si][0], sp[si][1])); if (Math.hypot(ss2[0] - p[0], ss2[1] - p[1]) < 9) { snapshot(); drag = { surf: sel.s, vi: si, orig: JSON.stringify(sel.s.ring) }; return; } }
      for (var mi = 0; mi < sp.length; mi++) {   // midpoint of an edge: drag to add a corner there
        var qa = sp[mi], qb = sp[(mi + 1) % sp.length], mid2 = [(qa[0] + qb[0]) / 2, (qa[1] + qb[1]) / 2], ms2 = window.__view.toScreen.apply(null, toLL(mid2[0], mid2[1]));
        if (Math.hypot(ms2[0] - p[0], ms2[1] - p[1]) < 8) { snapshot(); var orig2 = JSON.stringify(sel.s.ring); sel.s.ring.splice(mi + 1, 0, toLL(mid2[0], mid2[1])); drag = { surf: sel.s, vi: mi + 1, orig: orig2, inserted: true }; return; }
      }
    }
    if (sel && sel.type === 'building') {
      var h = handles(bPoly(sel.b)), rs = v.toScreen.apply(null, toLL(h.rot[0], h.rot[1])), ss = v.toScreen.apply(null, toLL(h.scale[0], h.scale[1]));
      if (Math.hypot(rs[0] - p[0], rs[1] - p[1]) < 10) { drag = { b: sel.b, mode: 'rotate', start: p, orig: JSON.stringify(sel.b.ring), c: h.c, a0: Math.atan2(mAt(p[0], p[1])[1] - h.c[1], mAt(p[0], p[1])[0] - h.c[0]) }; return; }
      if (Math.hypot(ss[0] - p[0], ss[1] - p[1]) < 10) { drag = { b: sel.b, mode: 'scale', start: p, orig: JSON.stringify(sel.b.ring), c: h.c, d0: dist(mAt(p[0], p[1]), h.c) }; return; }
    }
    if (sel && sel.type === 'edge') {
      for (var i = 0; i < sel.e.mid.length; i++) { var s = v.toScreen(sel.e.mid[i][0], sel.e.mid[i][1]); if (Math.hypot(s[0] - p[0], s[1] - p[1]) < 8) { drag = { e: sel.e, mode: 'mid', idx: i, orig: JSON.stringify(sel.e) }; return; } }
    }
    var node = nearestNodeScreen(p[0], p[1], 9);
    if (node) { sel = { type: 'node', id: node }; drag = { node: node, mode: 'node', orig: JSON.stringify(doc.nodes[node]), start: p }; renderPanel(); redraw(); return; }
    var b = buildingAtScreen(p[0], p[1]);
    var hit = nearestEdgeScreen(p[0], p[1], 12);
    if (hit && (!b || (sel && sel.type === 'edge' && sel.e === hit.e))) {
      sel = { type: 'edge', e: hit.e }; drag = { e: hit.e, mode: 'bend', start: p, orig: JSON.stringify(hit.e), moved: false }; renderPanel(); redraw(); return;
    }
    if (b) { sel = { type: 'building', b: b }; drag = { b: b, mode: 'move', start: mAt(p[0], p[1]), orig: JSON.stringify(b.ring) }; renderPanel(); redraw(); return; }
    var sfHit = surfaceAt(mAt(p[0], p[1]));
    if (sfHit) { sel = { type: 'surface', s: sfHit }; snapshot(); drag = { surf: sfHit, vi: -1, start: mAt(p[0], p[1]), orig: JSON.stringify(sfHit.ring) }; renderPanel(); redraw(); return; }
    sel = null; drag = { pan: true, last: p }; renderPanel(); redraw();
  }
  function move(e) {
    if (!E.active) return;
    var p = local(e);
    if (drag && drag.rot) { window.__view.orbit(p[0] - drag.last[0], tool === 'terrain' ? p[1] - drag.last[1] : 0); drag.last = p; if (tool === 'terrain') { TR.hover = null; redraw(); } return; }
    if (drag && drag.rpan) { if (Math.hypot(p[0] - drag.start[0], p[1] - drag.start[1]) > 5) drag.moved = true; if (drag.moved) window.__view.panBy(p[0] - drag.last[0], p[1] - drag.last[1]); drag.last = p; return; }
    if (tool === 'terrain') { TR.hover = mAt(p[0], p[1]); redraw(); return; }
    if (isDraw(tool) && !drag) { E.hover = placeAt(p[0], p[1], e); redraw(); return; }
    if (tool === 'building') {
      if (drag && drag.bdraw && bDraft && bDraft.cur) { var lp2 = bFrame(bDraft.angle).to(mAt(p[0], p[1])); bDraft.cur[2] = snapHalf(lp2[0]); bDraft.cur[3] = snapHalf(lp2[1]); }
      E.hoverM = mAt(p[0], p[1]); redraw(); return;
    }
    if (tool === 'surface' && !drag && surfaceShape !== 'edit') { E.hoverM = snapSurface(p[0], p[1], null, e); redraw(); return; }
    if (drag && drag.surf) {
      var mm = drag.vi >= 0 ? snapSurface(p[0], p[1], drag.surf, e) : mAt(p[0], p[1]), orig = JSON.parse(drag.orig);
      if (drag.vi >= 0) drag.surf.ring[drag.vi] = toLL(mm[0], mm[1]);
      else drag.surf.ring = orig.map(function (q) { var qm = toM(q[0], q[1]); return toLL(qm[0] + mm[0] - drag.start[0], qm[1] + mm[1] - drag.start[1]); });
      drag.moved = true; window.__view.setData(payload()); redraw(); return;
    }
    if (tool === 'bulldoze' || tool === 'upgrade' || tool === 'zone') { E.hoverT = hoverTarget(p); if (drag && drag.tool) applyTool(p); redraw(); return; }
    if (!drag) return;
    if (drag.pan) { window.__view.panBy(p[0] - drag.last[0], p[1] - drag.last[1]); drag.last = p; return; }
    var m = mAt(p[0], p[1]);
    if (drag.b) {
      var ring = JSON.parse(drag.orig).map(function (q) { return toM(q[0], q[1]); }), ghost;
      if (drag.mode === 'move') ghost = ring.map(function (q) { return [q[0] + m[0] - drag.start[0], q[1] + m[1] - drag.start[1]]; });
      else if (drag.mode === 'rotate') { var a = Math.atan2(m[1] - drag.c[1], m[0] - drag.c[0]) - drag.a0, ca = Math.cos(a), sa = Math.sin(a);
        ghost = ring.map(function (q) { var dx = q[0] - drag.c[0], dy = q[1] - drag.c[1]; return [drag.c[0] + dx * ca - dy * sa, drag.c[1] + dx * sa + dy * ca]; }); }
      else { var f = Math.max(0.3, Math.min(3, dist(m, drag.c) / (drag.d0 || 1))); ghost = ring.map(function (q) { return [drag.c[0] + (q[0] - drag.c[0]) * f, drag.c[1] + (q[1] - drag.c[1]) * f]; }); }
      var pr = buildingProblems(drag.b, ghost);
      drag.ghost = ghost; drag.ok = !pr.roads.length && !pr.buildings.length && ghost.every(function (q) { return inCampus(q, 2); });
      redraw(); return;
    }
    if (drag.mode === 'node') { var ll = toLL(m[0], m[1]); doc.nodes[drag.node] = { lat: ll[0], lng: ll[1] }; drag.moved = true; window.__view.setData(payload()); return; }
    if (drag.mode === 'mid') { drag.e.mid[drag.idx] = toLL(m[0], m[1]); drag.e.smooth = true; window.__view.setData(payload()); return; }
    if (drag.mode === 'bend') {
      if (!drag.moved && Math.hypot(p[0] - drag.start[0], p[1] - drag.start[1]) < 5) return;
      if (!drag.moved) { // insert a shape point where the road was grabbed
        var shape = edgeShape(drag.e), sm = mAt(drag.start[0], drag.start[1]), best = { d: Infinity, i: 0 };
        for (var i = 0; i < shape.length - 1; i++) { var r = segDist(sm, shape[i], shape[i + 1]); if (r[0] < best.d) best = { d: r[0], i: i }; }
        drag.e.mid.splice(best.i, 0, toLL(m[0], m[1])); drag.idx = best.i; drag.e.smooth = true; drag.moved = true; drag.mode = 'mid';
      }
    }
  }
  function up(e) {
    if (!E.active || !drag) return;
    var d = drag; drag = null;
    if (d.pan || d.rot) return;
    if (d.terrain) return terrainUp();
    if (d.rpan) { if (!d.moved) downButtons(d.ev, d.start); return; }
    if (d.bdraw) {
      if (bDraft && bDraft.cur) {
        var r0 = bDraft.cur; bDraft.cur = null;
        if (Math.abs(r0[2] - r0[0]) >= 1 && Math.abs(r0[3] - r0[1]) >= 1) bDraft.rects.push(r0); else toast('Drag to draw a rectangle (at least 1 × 1 m).', true);
      }
      renderPanel(); redraw(); return;
    }
    if (d.surf) {
      if (!d.moved) { if (d.inserted) d.surf.ring = JSON.parse(d.orig); history.pop(); if (sel && sel.type === 'surface') sel.corner = d.vi >= 0 && !d.inserted ? d.vi : -1; renderPanel(); redraw(); return; }
      if (!sPoly(d.surf).every(function (q) { return inCampus(q, 2); })) { d.surf.ring = JSON.parse(d.orig); history.pop(); changed(); return outsideToast(); }
      if (surfaceClash(sPoly(d.surf), d.surf)) { var orig3 = d.orig, s3 = d.surf; return paintSurface(d.surf, 'Surface updated (neighbours were cut around it)', function () { s3.ring = JSON.parse(orig3); history.pop(); changed(); }); }
      return changed();
    }
    if (d.tool) { if (d.count) toast((tool === 'bulldoze' ? 'Bulldozed ' : tool === 'zone' ? typeOf(zoneKind).label + ': ' : 'Upgraded ') + d.count + ' item' + (d.count > 1 ? 's' : '') + ' · Ctrl+Z to undo'); return; }
    if (d.b && d.ghost) {
      snapshot();
      var g = d.ghost;
      d.b.ring = g.map(function (q) { return toLL(q[0], q[1]); }); transformBuilding(d.b, function (q) { return q; });
      if (!legalPlacement(d.b)) {
        if (settleBuilding(d.b, 15)) changed('Moved to the nearest spot that isn’t on a road or another building');
        else { history.pop(); d.b.ring = JSON.parse(d.orig); transformBuilding(d.b, function (q) { return q; }); changed(); toast('Can’t place it there — it would sit on a road or another building.', true); }
      } else changed();
      return;
    }
    if (d.mode === 'node' && d.moved) {   // dropped on another junction or a road = connect
      var pnow = local(e), other = null, bd = 14, v = window.__view;
      Object.keys(doc.nodes).forEach(function (id) { if (id === d.node) return; var n = doc.nodes[id], s = v.toScreen(n.lat, n.lng), dd = Math.hypot(s[0] - pnow[0], s[1] - pnow[1]); if (dd < bd) { bd = dd; other = id; } });
      if (other) { snapshotPrev(d); mergeNodes(d.node, other); cleanupEdges(); sel = { type: 'node', id: other }; return changed('Junctions connected'); }
      var hitE = nearestEdgeScreen(pnow[0], pnow[1], 10);
      if (hitE && hitE.e.a !== d.node && hitE.e.b !== d.node) { snapshotPrev(d); var nid = splitEdge(hitE.e, nodeM(d.node)); mergeNodes(d.node, nid); cleanupEdges(); sel = { type: 'node', id: nid }; return changed('Connected to the road'); }
    }
    if (d.mode === 'node' || d.mode === 'mid') {
      if (!d.moved && d.mode === 'node') return;
      var leaves = d.mode === 'node' ? !inCampus(nodeM(d.node)) : !lineInCampus(edgeLine(d.e));
      if (leaves) {
        if (d.mode === 'node') doc.nodes[d.node] = JSON.parse(d.orig); else { var o0 = JSON.parse(d.orig); d.e.mid = o0.mid; d.e.smooth = o0.smooth; }
        changed(); return outsideToast();
      }
      var touched = doc.edges.filter(function (q) { return d.mode === 'mid' ? q === d.e : (q.a === d.node || q.b === d.node); });
      doc.edges.forEach(function (q) { q._line = edgeLine(q); });
      var bad = touched.some(function (q) { return edgeOverlaps(q, doc.edges); });
      var hitB = touched.some(function (q) { return doc.buildings.some(function (b) { return polyHitsLine(bPoly(b), q._line, HALF[q.kind] * 0.9); }); });
      if (bad || hitB) {
        if (d.mode === 'node') doc.nodes[d.node] = JSON.parse(d.orig); else { var o = JSON.parse(d.orig); d.e.mid = o.mid; d.e.smooth = o.smooth; }
        changed(); toast(bad ? 'Refused — the road would overlap another road.' : 'Refused — the road would run over a building.', true);
      } else { snapshotPrev(d); changed(); }
    }
  }
  function snapshotPrev(d) { /* the doc was edited live during the drag; store the pre-drag state for undo */
    var cur = JSON.stringify(doc);
    if (d.mode === 'node') { var n = doc.nodes[d.node]; doc.nodes[d.node] = JSON.parse(d.orig); history.push(JSON.stringify(doc)); doc.nodes[d.node] = n; }
    else { var copy = JSON.parse(cur), o = JSON.parse(d.orig), idx = doc.edges.indexOf(d.e); copy.edges[idx].mid = o.mid; copy.edges[idx].smooth = o.smooth; history.push(JSON.stringify(copy)); }
    future = [];
  }
  function setMode(m) { mode = m; if (draft) draft.ctrlPending = null; renderPanel(); redraw(); }
  function panTick() {
    var dx = 0, dy = 0, sp = 14;
    if (held.w) dy += sp; if (held.s) dy -= sp; if (held.a) dx += sp; if (held.d) dx -= sp;
    if (!(dx || dy) || !E.active) { panning = false; return; }
    window.__view.panBy(dx, dy); requestAnimationFrame(panTick);
  }
  function key(e) {
    if (!E.active || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    var k = e.key, kl = (k || '').toLowerCase();
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();  // keys must not click toolbar buttons
    if (k === ' ') { E.space = true; e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && kl === 'z') { e.shiftKey ? redo() : undo(); e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && kl === 'y') { redo(); e.preventDefault(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (tool === 'building' && k === 'Enter') { e.preventDefault(); return finishBuilding(); }
    if (k === 'Enter' && draftS && draftS.shape === 'polygon') { e.preventDefault(); return finishSurface(null); }
    if (k === 'Enter' && sel && sel.type === 'building' && document.querySelector('#ed-insp .bform')) { e.preventDefault(); document.querySelector('#ed-insp .bform').focusFirst(); return; }
    if (k === 'Enter') { e.preventDefault(); draft = null; renderPanel(); return redraw(); }
    if (k === 'Escape' || (k === 'Backspace' && draft)) { e.preventDefault(); return stepBack(); }
    if ((k === 'Delete' || k === 'Backspace') && sel && sel.type === 'surface' && sel.corner >= 0) { e.preventDefault(); return deleteCorner(sel.corner); }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return deleteSelection(); }
    if (tool === 'terrain') {
      if ((kl.length === 1 && 'wasdqerf'.indexOf(kl) >= 0) || /^Arrow/.test(k)) return;   // handled by the 3D camera
      if (/^[1-4]$/.test(k)) { TR.mode = TMODES[+k - 1][0]; TR.slopeA = null; renderPanel(); return redraw(); }
      if (k === ']' || k === '[') { TR.size = Math.max(12, Math.min(160, Math.round(TR.size * (k === ']' ? 1.2 : 1 / 1.2)))); renderPanel(); return redraw(); }
      if (k === '.' || k === ',') { TR.strength = Math.max(0.1, Math.min(1, Math.round((TR.strength + (k === '.' ? 0.1 : -0.1)) * 10) / 10)); return renderPanel(); }
      if (k === 'Tab') { e.preventDefault(); var ti = TMODES.findIndex(function (x) { return x[0] === TR.mode; }); TR.mode = TMODES[(ti + 1) % 4][0]; TR.slopeA = null; renderPanel(); return redraw(); }
    }
    if (k === 'Tab' && tool === 'surface') { e.preventDefault(); var shs = ['polygon', 'rect', 'circle', 'edit']; surfaceShape = shs[(shs.indexOf(surfaceShape) + 1) % 4]; draftS = null; renderPanel(); return redraw(); }
    if (k === 'Tab') { e.preventDefault(); var ms = ['straight', 'curved', 'freeform']; return setMode(ms[(ms.indexOf(mode) + (e.shiftKey ? 2 : 1)) % 3]); }
    if (kl.length === 1 && 'wasd'.indexOf(kl) >= 0) { held[kl] = true; if (!panning) { panning = true; requestAnimationFrame(panTick); } e.preventDefault(); return; }
    if (sel && sel.type === 'building' && tool === 'select' && kl === 'enter') { var bi = $('ed-bname'); if (bi) { e.preventDefault(); bi.focus(); bi.select(); } return; }
    if (sel && sel.type === 'building' && tool === 'select') {
      var b = sel.b, c = centroid(bPoly(b)), op = null;
      if (kl === 'q' || kl === 'e') { var a = (kl === 'q' ? 5 : -5) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
        op = function (q) { var dx = q[0] - c[0], dy = q[1] - c[1]; return [c[0] + dx * ca - dy * sa, c[1] + dx * sa + dy * ca]; }; }
      if (k === '+' || k === '=' || k === '-' || k === '_') { var f = (k === '-' || k === '_') ? 0.95 : 1.05; op = function (q) { return [c[0] + (q[0] - c[0]) * f, c[1] + (q[1] - c[1]) * f]; }; }
      var arrows = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      if (arrows[k]) { var dv = arrows[k]; op = function (q) { return [q[0] + dv[0], q[1] + dv[1]]; }; if (e.preventDefault) e.preventDefault(); }
      if (k === 'PageUp' || k === 'PageDown') { snapshot(); b.levels = Math.max(1, Math.min(12, (b.levels || 2) + (k === 'PageUp' ? 1 : -1))); e.preventDefault(); return changed(b.levels + ' floors'); }
      if (op) {
        snapshot(); var orig = JSON.stringify(b.ring); transformBuilding(b, op);
        if (!legalPlacement(b)) { b.ring = JSON.parse(orig); transformBuilding(b, function (q) { return q; }); history.pop(); return toast('Refused — it would touch a road or another building.', true); }
        return changed();
      }
    }
    var arr = { ArrowUp: [0, 60], ArrowDown: [0, -60], ArrowLeft: [60, 0], ArrowRight: [-60, 0] };
    if (arr[k]) { e.preventDefault(); return window.__view.panBy(arr[k][0], arr[k][1]); }
    if (kl === 'o') {
      if (sel && sel.type === 'edge') { if (sel.e.kind === 'path') return toast('Footpaths are always two-way.', true); if (!sel.e.oneway) return setOneway(sel.e, true); snapshot(); reverseEdge(sel.e); return changed('Direction reversed'); }
      return setRoadDir(roadDir === 'one' ? 'two' : 'one');
    }
    if (kl === 'v' || kl === 'm') return setTool('select');
    if (kl === 'b') return setTool('bulldoze');
    if (kl === 't') return setTool('zone');
    if (kl === 'l') return setTool('surface');
    if (kl === 'k') return setTool('building');
    if (kl === 'h') return setTool('terrain');
    if (tool === 'building' && (kl === 'q' || kl === 'e')) { E.buildingAngle = (E.buildingAngle || 0) + (kl === 'q' ? 1 : -1) * Math.PI / 36; if (bDraft) bDraft.angle = E.buildingAngle; renderPanel(); return redraw(); }
    if ((k === ']' || k === '[') && sel && sel.type === 'surface') { e.preventDefault(); return growSurface(sel.s, k === ']' ? 2 : -2); }
    if (tool === 'surface' && /^[0-9]$/.test(k)) { surfaceType = STYPES()[k === '0' ? 9 : +k - 1].id; renderPanel(); return redraw(); }
    if (kl === 'n') return selectBuilding(nextUnnamed(sel && sel.b), true);
    if (tool === 'zone' && /^[1-8]$/.test(k)) { zoneKind = TYPES()[+k - 1].id; return renderPanel(); }
    if (kl === 'u') return setTool('upgrade');
    if (kl === 'r') return setTool(roadKind);
    if (kl === 'p') return setTool('path');
    if (k === '1' || k === '2' || k === '3') { var kk = ['primary', 'street', 'path'][+k - 1]; roadKind = kk; return tool === 'upgrade' ? renderPanel() : setTool(kk); }
    if (kl === 'g') { snapOn = !snapOn; toast('Snapping ' + (snapOn ? 'on' : 'off')); renderPanel(); return redraw(); }
    if (kl === 'c') return setMode(mode === 'curved' ? 'straight' : 'curved');
    if (kl === 'f') return setMode(mode === 'freeform' ? 'straight' : 'freeform');
  }
  function setTool(t) {
    if (isDraw(t)) roadKind = t;
    tool = t; draft = null; draftS = null; bDraft = null; E.hover = null; E.hoverT = null; E.hoverM = null; E.lastBuilt = null;
    if (t !== 'select' && !(t === 'surface' && sel && sel.type === 'surface')) sel = null;
    TR.slopeA = null; TR.stroke = null;
    if (window.__view) window.__view.setOptions({ flat: t !== 'terrain' });   // landscaping happens in 3D (rotate, tilt, fly), the other tools in a flat plan
    ov.style.cursor = t === 'terrain' ? 'none' : t === 'select' ? 'default' : t === 'building' ? 'crosshair' : t === 'bulldoze' ? 'not-allowed' : (t === 'upgrade' || t === 'zone') ? 'pointer' : 'crosshair';
    renderPanel(); redraw();
  }

  // ---------- lifecycle ----------
  E.start = function () {
    ov = $('ed-overlay');
    return Promise.all([CampusBackend.loadDoc(), CampusBackend.loadData()]).then(function (res) {
      base = res[1];
      if (base.center) { lat0 = base.center.lat; lng0 = base.center.lng; mLng = 111320 * Math.cos(lat0 * Math.PI / 180); }
      campusPoly = (base.boundary || []).length > 2 ? base.boundary.map(function (p) { return toM(p[0], p[1]); }) : null;
      doc = fromServer(res[0]); history = []; future = []; sel = null; draft = null;
      var v1 = validate(); E._ovCount = v1.overlaps.length;
      if (v1.overlaps.length) toast('This map contains ' + v1.overlaps.length + ' overlapping roads — fix them first (red). New overlaps are refused.', true);
      E.active = true; document.body.classList.add('editing');
      window.__view.setOptions({ flat: true });   // edit in a flat plan view; 3D comes back when you leave
      setTool('select');
      changed();
      clearTimeout(saveT); $('ed-status').textContent = 'Editing (autosave on)';
    });
  };
  E.deselect = function () { if (!E.active) return; sel = null; renderPanel(); redraw(); };
  E.stop = function () { document.body.classList.remove('has-sel'); E.active = false; document.body.classList.remove('editing'); draft = null; sel = null; window.__view.setOptions({ flat: false }); redraw(); };
  E.isDirty = function () { return dirty; };
  E.getTool = function () { return tool; };
  E.setTool = function (t) { if (E.active) setTool(t); };
  E.reload = function () { if (!E.active) return Promise.resolve(); return CampusBackend.loadDoc().then(function (d) { doc = fromServer(d); history = []; future = []; sel = null; draft = null; changed(); clearTimeout(saveT); }); };
  E.selectBuildingById = function (id) { var b = (doc.buildings || []).filter(function (x) { return x.id === id; })[0]; if (b) { setTool('select'); sel = { type: 'building', b: b }; renderPanel(); redraw(); } };

  document.addEventListener('DOMContentLoaded', function () {
    ov = $('ed-overlay');
    ov.addEventListener('pointerdown', down);
    ov.addEventListener('pointermove', move);
    ov.addEventListener('pointerup', up);
    ov.addEventListener('dblclick', function (e) {
      if (tool === 'select' && sel && sel.type === 'surface' && sel.s.ring.length > 3) {
        var pq = local(e), sp3 = sPoly(sel.s);
        for (var di = 0; di < sp3.length; di++) { var sd = window.__view.toScreen.apply(null, toLL(sp3[di][0], sp3[di][1])); if (Math.hypot(sd[0] - pq[0], sd[1] - pq[1]) < 9) { snapshot(); sel.s.ring.splice(di, 1); return changed('Corner removed'); } }
      }
      if (tool !== 'select' || !sel || sel.type !== 'building') return; var f = document.querySelector('#ed-insp .bform'); if (f) f.focusFirst(); });
    ov.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    ov.addEventListener('wheel', function (e) { e.preventDefault(); var p = local(e); window.__view.zoomAt(Math.exp(-e.deltaY * 0.0015), p[0], p[1]); }, { passive: false });
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', function (e) { if (e.key === ' ') E.space = false; delete held[(e.key || '').toLowerCase()]; });
    window.addEventListener('blur', function () { held = {}; E.space = false; });
    ov.addEventListener('pointerleave', function () { E.hover = null; E.hoverT = null; redraw(); });
    document.querySelectorAll('#ed-dock [data-tool]').forEach(function (b) { b.onclick = function () {
      var t = b.dataset.tool; if (isDraw(t) && tool === 'upgrade') { roadKind = t; return renderPanel(); } setTool(t); }; });
    document.querySelectorAll('#ed-dock [data-mode]').forEach(function (b) { b.onclick = function () { setMode(b.dataset.mode); }; });
    document.querySelectorAll('#ed-dock [data-dir]').forEach(function (b) { b.onclick = function () { setRoadDir(b.dataset.dir); }; });
    $('ed-snap').onclick = function () { snapOn = !snapOn; renderPanel(); };
    $('ed-undo').onclick = undo; $('ed-redo').onclick = redo;
    $('ed-fixb').onclick = function () {
      snapshot(); var v = validate(), fixed = 0, failed = [];
      v.onRoad.concat(v.clash).forEach(function (b) { if (settleBuilding(b, 25)) fixed++; else failed.push(b.id); });
      changed(fixed + ' building(s) moved off roads' + (failed.length ? '; could not place: ' + failed.join(', ') : ''));
    };
    if ($('ed-paint')) $('ed-paint').onclick = function () { E.loadPaintProposal(); };
    $('ed-accept').onclick = acceptProposal;
    $('ed-discard').onclick = discardProposal;
    $('ed-rmfloat').onclick = function () {
      snapshot(); var v = validate(), gone = v.floating.length;
      doc.edges = doc.edges.filter(function (e) { return v.floating.indexOf(e) < 0; }); removeOrphanNodes();
      changed(gone + ' disconnected piece(s) removed');
    };
  });
})();
