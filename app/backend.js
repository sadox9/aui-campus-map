/*
 * The website's "engine": loads the map from this repository, keeps your work in your browser, and sends proposals.
 * Everything runs in the browser except "Propose", which goes through a tiny relay that opens the review request
 * (a GitHub pull request) for you — see relay/.
 */
window.CampusBackend = (function () {
  'use strict';
  var CFG = window.CAMPUS_MAP_CONFIG || {};
  var CENTER = { lat: 33.539454, lng: -5.106426 };
  var DRAFT_KEY = 'aui-campus-map:draft:v1';
  var R = window.CampusRules, PC = window.polygonClipping;
  var loaded = null, base = null, mapJson = null, extras = null, changes = null, listeners = [];
  // ---------- background thread: diff + rule checks off the main thread ----------
  var worker = null, jobs = {}, jobId = 0, lastProblems = [], pendingSave = null, saving = false;
  function startWorker() {
    if (typeof Worker === 'undefined') return;
    try {
      var rs = [].slice.call(document.scripts).filter(function (s) { return /rules\.js/.test(s.src); })[0], v = rs && (rs.src.split('v=')[1] || '');
      worker = new Worker('app/check-worker.js' + (v ? '?v=' + v : ''));
      worker.onmessage = function (e) { var j = jobs[e.data.id]; delete jobs[e.data.id]; if (j) (e.data.error ? j.reject(new Error(e.data.error)) : j.resolve(e.data)); };
      worker.onerror = function () { worker = null; };   // fall back to the main thread
      worker.postMessage({ type: 'base', base: base });
    } catch (e) { worker = null; }
  }
  function ask(msg) { return new Promise(function (resolve, reject) { msg.id = ++jobId; jobs[msg.id] = { resolve: resolve, reject: reject }; worker.postMessage(msg); }); }
  function recheck() {   // after Load / Start over / page load with a draft
    if (!worker) { lastProblems = changes && R.countChanges(changes) ? R.check(base, changes) : []; emit(); return Promise.resolve(); }
    return ask({ type: 'check', changes: changes }).then(function (r) { lastProblems = r.problems; emit(); });
  }

  function getJson(p) {   // gives up after 20 s so a hanging server shows the "not available" screen instead of an endless wait
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null, t = ctl && setTimeout(function () { ctl.abort(); }, 20000);
    return fetch(p, { cache: 'no-cache', signal: ctl ? ctl.signal : undefined }).then(function (r) {
      if (!r.ok) throw new Error(p + ': ' + r.status);
      return r.json();
    }).then(function (j) { clearTimeout(t); if (!j || typeof j !== 'object') throw new Error(p + ': empty'); return j; }, function (e) { clearTimeout(t); throw e; });
  }
  function load() {
    loaded = loaded || Promise.all(['data/campus-map.json', 'data/campus-buildings.json', 'data/campus-boundary.json', 'data/campus-elevation.json'].map(getJson)).then(function (r) {
      mapJson = r[0];
      base = { network: r[0].network, buildings: r[1].buildings, surfaces: r[0].surfaces || [], boundary: r[2].boundary, elevation: r[3] };
      extras = { elevation: r[3] };
      try { var d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); if (d && d.format === 1) changes = d; } catch (e) { /* no draft */ }
      startWorker();
      if (changes) recheck();
      return base;
    });
    loaded.catch(function () { loaded = null; });
    return loaded;
  }
  // always a COPY: the editor changes its document in place, the official map must never change
  function current() { return changes && R.countChanges(changes) ? R.applyChanges(base, changes).data : JSON.parse(JSON.stringify(base)); }
  function emit() { listeners.forEach(function (f) { try { f(changes); } catch (e) { console.error(e); } }); }

  // ---------- surfaces: paint (takes the ground) / grow & shrink — same behaviour as the desktop editor ----------
  var LAT0 = CENTER.lat, LNG0 = CENTER.lng, ML = 110574, MG = 111320 * Math.cos((LAT0 * Math.PI) / 180);
  var M = function (p) { return [(p[1] - LNG0) * MG, (p[0] - LAT0) * ML]; }, LL = function (q) { return [+(LAT0 + q[1] / ML).toFixed(7), +(LNG0 + q[0] / MG).toFixed(7)]; };
  var ringM = function (r) { var x = r.map(M); x.push(x[0]); return x; };
  var open = function (r) { return r.slice(0, r.length - 1); };
  var polyArea = function (r) { return R.area(open(r)); };
  var mpArea = function (mp) { return mp.reduce(function (a, poly) { return a + polyArea(poly[0]) - poly.slice(1).reduce(function (h, hole) { return h + polyArea(hole); }, 0); }, 0); };
  function noHoles(poly) {
    if (poly.length < 2) return [poly[0]];
    var hole = poly[1], hx = hole.reduce(function (a, p) { return a + p[0]; }, 0) / hole.length, xs = poly[0].map(function (p) { return p[0]; }), ys = poly[0].map(function (p) { return p[1]; });
    var minx = Math.min.apply(null, xs) - 1, maxx = Math.max.apply(null, xs) + 1, miny = Math.min.apply(null, ys) - 1, maxy = Math.max.apply(null, ys) + 1;
    var box = function (a, b) { return [[[a, miny], [b, miny], [b, maxy], [a, maxy], [a, miny]]]; };
    var out = [];
    [PC.intersection(poly, box(minx, hx)), PC.intersection(poly, box(hx, maxx))].forEach(function (mp) { mp.forEach(function (p) { if (polyArea(p[0]) > 1) out = out.concat(noHoles(p)); }); });
    return out;
  }
  function buffer(ring, d) {   // Minkowski-style: the shape ± a band of d metres along every edge and corner
    var pts = open(ring), parts = [];
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, nx = (-dy / L) * Math.abs(d), ny = (dx / L) * Math.abs(d);
      parts.push([[[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny], [a[0] + nx, a[1] + ny]]]);
      var oct = []; for (var k = 0; k <= 8; k++) { var t = (k / 8) * Math.PI * 2 + Math.PI / 8; oct.push([a[0] + Math.abs(d) * Math.cos(t), a[1] + Math.abs(d) * Math.sin(t)]); }
      parts.push([oct]);
    }
    var band = PC.union.apply(null, parts);
    return d > 0 ? PC.union([ring], band) : PC.difference([ring], band);
  }
  function surfaceOp(req) {
    var list = req.surfaces, out = [];
    if (req.grow) {
      var target = list.filter(function (s) { return s.id === req.grow.id; })[0], T = ringM(target.ring), before = polyArea(T);
      var G = buffer(T, +req.grow.meters);
      if (req.campus) G = PC.intersection(G, [ringM(req.campus)]);
      list.forEach(function (s) { if (s.id !== target.id) G = PC.difference(G, [ringM(s.ring)]); });
      var pieces = [];
      G.forEach(function (poly) { noHoles(poly).forEach(function (r) { if (polyArea(r) >= 2) pieces.push(r); }); });
      if (!pieces.length) return { surfaces: list, note: 'nothing left' };
      pieces.sort(function (a, b) { return mpArea(PC.intersection([b], [T])) - mpArea(PC.intersection([a], [T])); });
      out = list.filter(function (s) { return s.id !== target.id; });
      pieces.forEach(function (r, i) { out.push({ id: i ? 's' + Math.random().toString(36).slice(2, 8) : target.id, type: target.type, ring: open(r).map(LL) }); });
      return { surfaces: out, area: Math.round(pieces.reduce(function (a, r) { return a + polyArea(r); }, 0)), before: Math.round(before) };
    }
    var P = ringM(req.paint.ring);
    list.forEach(function (s) {
      if (s.id === req.paint.id) return;
      var S = ringM(s.ring), cut = PC.intersection([S], [P]);
      if (!cut.length || mpArea(cut) < 0.5) { out.push(s); return; }
      var first = true;
      PC.difference([S], [P]).forEach(function (poly) {
        noHoles(poly).forEach(function (r) {
          if (polyArea(r) < 2) return;
          out.push({ id: first ? s.id : 's' + Math.random().toString(36).slice(2, 8), type: s.type, ring: open(r).map(LL) }); first = false;
        });
      });
    });
    out.push({ id: req.paint.id, type: req.paint.type, ring: req.paint.ring });
    return { surfaces: out };
  }

  return {
    center: CENTER,
    /** renderer payload: the map with your draft applied */
    loadData: function () {
      return load().then(function () {
        var d = current();
        return Object.assign({}, mapJson, { center: CENTER, boundary: base.boundary, buildings: d.buildings, network: d.network, surfaces: d.surfaces, elevation: d.elevation, spots: [] });
      });
    },
    /** editor document: { network, buildings, surfaces } with your draft applied */
    loadDoc: function () { return load().then(function () { var d = current(); return { network: d.network, buildings: d.buildings, surfaces: d.surfaces, elevation: d.elevation }; }); },
    /** called by the editor after every change: keep only what differs from the official map */
    saveDoc: function (doc) {
      return load().then(function () {
        var edited = { network: doc.network, buildings: doc.buildings, surfaces: doc.surfaces || [], elevation: doc.elevation || base.elevation };
        var store = function () { if (R.countChanges(changes)) localStorage.setItem(DRAFT_KEY, JSON.stringify(changes)); else localStorage.removeItem(DRAFT_KEY); emit(); };
        if (!worker) {
          changes = R.makeChanges(base, edited); lastProblems = R.countChanges(changes) ? R.check(base, changes) : []; store();
          return { ok: true, saved: 'browser' };
        }
        // one save at a time; if more edits arrive meanwhile, only the newest is sent next
        return new Promise(function (resolve, reject) {
          pendingSave = { doc: edited, resolve: resolve, reject: reject };
          (function next() {
            if (saving || !pendingSave) return;
            var job = pendingSave; pendingSave = null; saving = true;
            ask({ type: 'save', doc: job.doc }).then(function (r) { changes = r.changes; lastProblems = r.problems; store(); job.resolve({ ok: true, saved: 'browser' }); },
              function (err) { job.reject(err); }).then(function () { saving = false; next(); });
          })();
        });
      });
    },
    surfaceOp: function (req) { return Promise.resolve().then(function () { return surfaceOp(req); }); },
    base: function () { return base; },
    changes: function () { return changes; },
    onChange: function (f) { listeners.push(f); },
    summary: function () { return R.summarize(changes, base); },
    count: function () { return R.countChanges(changes); },
    /** problems your work would create (worked out in the background after each change) */
    problems: function () { return changes && R.countChanges(changes) ? lastProblems : []; },
    discard: function () { changes = null; lastProblems = []; localStorage.removeItem(DRAFT_KEY); emit(); },
    /** your work as a file (to continue later or on another computer) */
    exportFile: function () { return JSON.stringify(Object.assign({ app: 'aui-campus-map' }, changes || R.makeChanges(base, base)), null, 1); },
    importFile: function (text) {
      var d = JSON.parse(text);
      if (d.format !== 1 || !d.ops) throw new Error('This is not an AUI campus map file.');
      changes = d; localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); emit(); recheck();
    },
    /** send your work for review — returns { number, url } */
    propose: function (meta) {
      if (!CFG.relayUrl) return Promise.reject(new Error('Proposals are not switched on yet (no relay configured).'));
      return fetch(CFG.relayUrl.replace(/\/$/, '') + '/propose', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: meta.title, note: meta.note || '', name: meta.name || '', changes: changes, summary: R.summarize(changes, base) }),
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Could not send the proposal'); return j; }); }, function () {
        // the browser blocked or could not reach the relay (offline, or a page the relay does not accept proposals from)
        var live = /.github.io$/.test(location.hostname);
        throw new Error(live ? 'Could not reach the proposal service — check your connection and try again. Your work is safe in this browser.'
          : 'Proposals can only be sent from the published map (sadox9.github.io/aui-campus-map). Save your work, open it there with Load, and propose from there.');
      });
    },
  };
})();
