/*
 * AUI Campus Map — the workspace: menus, panels, camera controls, Explore / Edit, Save / Load / Propose,
 * routes, the project overview and the interactive tutorial.
 */
(function () {
  'use strict';
  // never run inside someone else's frame (click-jacking)
  if (window.top !== window.self) { try { window.top.location = window.self.location; } catch (e) { document.documentElement.style.display = 'none'; } return; }
  // ---------- "map not available" screen: without the map there is nothing else to show ----------
  function showUnavailable(err) {
    if (window.console) console.error('Map not available:', err);
    var el = document.getElementById('unavailable'); if (!el) return;
    document.body.classList.add('map-down'); el.style.display = 'flex';
    var d = document.getElementById('ua-detail'); if (d) d.textContent = navigator.onLine === false ? 'You seem to be offline.' : '';
    var b = document.getElementById('ua-retry'); if (b) b.onclick = function () { location.reload(); };
  }
  if (!window.CampusBackend || !window.mountCampus3D || !window.CampusRules) { document.addEventListener('DOMContentLoaded', function () { showUnavailable(new Error('scripts missing')); }); showUnavailable(new Error('scripts missing')); return; }
  var view = null, data = null;
  var state = { showIds: true, terrain: true, exag: 3, nogo: false, dark: true, ground: 1 };
  var $ = function (id) { return document.getElementById(id); };
  var B = window.CampusBackend;
  var LS = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };

  // ---------- building info card ----------
  function info(id, what) {
    if (what === 'none') { $('info').style.display = 'none'; return; }
    if (what !== 'building') return;
    var b = data.buildings.find(function (x) { return x.id === id; }), el = $('info');
    el.innerHTML = '';
    var h = document.createElement('h3'); h.textContent = b.number && b.name ? b.number + ' · ' + b.name : b.name || (b.number ? 'Building ' + b.number : 'Unnamed building'); el.appendChild(h);
    var t = (window.campusBuildingTypes || []).filter(function (x) { return x.id === b.kind; })[0];
    [['Type', t ? t.label : b.kind], ['Floors', b.levels || 2], ['Footprint', (b.areaM2 || '—') + ' m²']].forEach(function (r) { var d = document.createElement('div'); d.innerHTML = '<span class="k"></span> <code></code>'; d.firstChild.textContent = r[0] + ':'; d.lastChild.textContent = r[1]; el.appendChild(d); });
    var lat = 0, lng = 0; b.ring.forEach(function (p) { lat += p[0]; lng += p[1]; }); lat /= b.ring.length; lng /= b.ring.length;
    var row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;margin-top:12px;flex-wrap:wrap';
    var rt = document.createElement('button'); rt.textContent = 'Route here';
    rt.onclick = function () { el.style.display = 'none'; setRouting(true); route.b = { lat: lat, lng: lng, label: h.textContent }; $('rto').value = h.textContent; routeStep(); };
    row.appendChild(rt);
    var btn = document.createElement('button'); btn.textContent = 'Edit this building'; btn.className = 'primary';
    btn.onclick = function () { el.style.display = 'none'; view.highlight(null); startEdit().then(function () { window.CampusEditor.selectBuildingById(id); }); };
    var cl = document.createElement('button'); cl.textContent = 'Close'; cl.addEventListener('click', function () { view.highlight(null); }); cl.onclick = function () { el.style.display = 'none'; };
    row.appendChild(btn); row.appendChild(cl); el.appendChild(row); el.style.display = 'block';
    tutEvent('building-info');
  }

  // ---------- map ----------
  function mount() {
    if (view) view.destroy();
    var c = $('c'), fresh = c.cloneNode(); c.replaceWith(fresh);
    view = window.mountCampus3D(fresh, data, { dark: state.dark, showIds: state.showIds, terrain: state.terrain, exaggeration: state.exag, showRestricted: state.nogo, groundOpacity: state.ground, onSelect: info, cityControls: true,
      afterDraw: function (ctx, api) { var t = performance.now(); if (window.CampusEditor) window.CampusEditor.render(ctx, api); perfFrame(performance.now() - t); updateCompass(); } });
    window.__view = view;
    if (perf.on) instrument(fresh);
  }
  // ---------- performance overlay (` key, or View → Performance overlay): FPS, frame time, draw calls ----------
  var perf = { on: false, calls: 0, lastCalls: 0, times: [], el: null };
  function instrument(canvas) {
    var ctx = canvas.getContext('2d'); if (ctx.__counted) return; ctx.__counted = true;
    ['fill', 'stroke', 'fillText', 'strokeText', 'drawImage', 'fillRect'].forEach(function (k) { var o = ctx[k]; ctx[k] = function () { perf.calls++; return o.apply(ctx, arguments); }; });
  }
  function perfFrame(overlayMs) {
    if (!perf.on) return;
    var now = performance.now(), st = view.stats();
    perf.times.push(now); while (perf.times.length && perf.times[0] < now - 1000) perf.times.shift();
    perf.lastCalls = perf.calls; perf.calls = 0; if (!st.cached) perf.ms = st.ms + overlayMs; perf.lod = st.lod; perf.q = st.quality;
  }
  function perfTick() {
    if (!perf.on) return;
    var now = performance.now(); while (perf.times.length && perf.times[0] < now - 1000) perf.times.shift();
    var idle = !perf.times.length || now - perf.times[perf.times.length - 1] > 250;
    perf.el.innerHTML = '<b>' + (idle ? 'idle' : perf.times.length + ' fps') + '</b><span>renders</span><i>on demand</i><span>capacity</span><i>' + (perf.ms ? Math.min(240, Math.round(1000 / Math.max(perf.ms, 0.1))) + ' fps' : '—') + '</i><span>frame</span><i>' + (perf.ms || 0).toFixed(1) + ' ms</i><span>draw calls</span><i>' + perf.lastCalls + '</i><span>terrain</span><i>' + (perf.lod ? '×' + perf.lod : '—') + '</i><span>detail</span><i>' + ['full', 'high', 'medium', 'low'][perf.q || 0] + '</i>';
    perf.el.className = 'perf' + (perf.ms > 16.7 ? ' slow' : '');
    setTimeout(perfTick, 250);
  }
  function togglePerf() {
    perf.on = !perf.on; $('mv-perf').classList.toggle('on', perf.on);
    if (!perf.el) { perf.el = document.createElement('div'); document.body.appendChild(perf.el); }
    perf.el.style.display = perf.on ? '' : 'none';
    if (perf.on) { instrument($('c')); perfTick(); view.redraw(); }
  }
  function load() { return B.loadData().then(function (d) { data = d; mount(); }); }
  function updateCompass() {
    if (!view) return;
    var c = view.camera(), deg = c.bearing * 180 / Math.PI;
    $('cring').style.transform = 'rotate(' + (-deg) + 'deg)';
    var dirs = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'], d = ((deg % 360) + 360) % 360;
    var txt = dirs[Math.round(d / 45) % 8] + ' · ' + (c.pitch < 0.05 ? 'top view' : Math.round(c.pitch * 57.3) + '° tilt');
    if ($('cam-read').textContent !== txt) $('cam-read').textContent = txt;
  }
  function sync() {
    document.body.classList.toggle('dark', true);
    [['ids', 'o-ids', 'mv-ids', state.showIds], ['terrain', 'o-terrain', 'mv-terrain', state.terrain], ['nogo', 'o-nogo', 'mv-nogo', state.nogo], ['dark', null, 'mv-dark', state.dark]].forEach(function (r) {
      $(r[0]).classList.toggle('on', r[3]); if (r[1]) $(r[1]).classList.toggle('on', r[3]); $(r[2]).classList.toggle('on', r[3]);
    });
    $('exagwrap').style.opacity = state.terrain ? 1 : 0.4; $('groundwrap').style.opacity = state.terrain ? 1 : 0.4;
  }
  function toggleIds() { state.showIds = !state.showIds; sync(); view.setOptions({ showIds: state.showIds }); }
  function toggleTerrain() { state.terrain = !state.terrain; sync(); view.setOptions({ terrain: state.terrain }); }
  function toggleNogo() { state.nogo = !state.nogo; sync(); view.setOptions({ showRestricted: state.nogo }); }
  function toggleDark() { state.dark = !state.dark; sync(); view.setDark(state.dark); }
  $('ids').onclick = $('o-ids').onclick = $('mv-ids').onclick = toggleIds;
  $('terrain').onclick = $('o-terrain').onclick = $('mv-terrain').onclick = toggleTerrain;
  $('nogo').onclick = $('o-nogo').onclick = $('mv-nogo').onclick = toggleNogo;
  $('dark').onclick = $('mv-dark').onclick = toggleDark;
  $('ground').oninput = function () { state.ground = +this.value; $('groundv').textContent = Math.round(state.ground * 100) + '%'; view.setOptions({ groundOpacity: state.ground }); };
  $('exag').oninput = function () { state.exag = +this.value; $('exagv').textContent = '×' + this.value; view.setOptions({ exaggeration: state.exag }); tutEvent('relief'); };
  function whole() { view.reset(); }
  function topView() { view.topView(); }
  function tilt3d() { if (window.CampusEditor && window.CampusEditor.active) return toast('3D is available in Explore.'); view.setRoam(true); tutEvent('rotate'); }
  $('flat').onclick = $('tb-whole').onclick = $('mv-whole').onclick = whole;
  $('topview').onclick = $('tb-top').onclick = $('mv-top').onclick = topView;
  $('tilt3d').onclick = $('tb-3d').onclick = $('mv-3d').onclick = tilt3d;
  $('compass').onclick = function () { view.northUp(); };
  $('zin').onclick = function () { view.zoom(1.5); }; $('zout').onclick = function () { view.zoom(1 / 1.5); };
  function togglePanels() { document.body.classList.toggle('dock-hidden'); $('mv-panels').classList.toggle('on', !document.body.classList.contains('dock-hidden')); }
  $('mv-panels').onclick = togglePanels;
  if ($('sel-close')) $('sel-close').onclick = function () { window.CampusEditor.deselect(); };
  $('mv-perf').onclick = togglePerf;
  document.querySelectorAll('.pnl > h4').forEach(function (h) { h.onclick = function () { h.parentNode.classList.toggle('closed'); }; });

  // ---------- menus ----------
  document.querySelectorAll('[data-menu]').forEach(function (m) {
    var b = m.querySelector('button');
    b.onclick = function (e) { e.stopPropagation(); var was = m.classList.contains('open'); closeMenus(); if (!was) m.classList.add('open'); };
    b.onmouseenter = function () { if (document.querySelector('[data-menu].open') && !m.classList.contains('open')) { closeMenus(); m.classList.add('open'); } };
    m.querySelector('.drop').addEventListener('click', function () { closeMenus(); });
  });
  function closeMenus() { document.querySelectorAll('[data-menu].open').forEach(function (x) { x.classList.remove('open'); }); }
  document.addEventListener('pointerdown', function (e) { if (!e.target.closest('[data-menu]')) closeMenus(); });
  document.querySelectorAll('button').forEach(function (b) { b.addEventListener('click', function () { b.blur(); }); });
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove('show'); }, 3500); }

  // ---------- Explore / Edit ----------
  function startEdit() {
    var ed = window.CampusEditor;
    if (ed.active) return Promise.resolve();
    if (document.body.classList.contains('routing')) setRouting(false);
    view.topView();
    $('info').style.display = 'none';
    return ed.start().then(function () { $('edit').classList.add('on'); $('m-explore').classList.remove('on'); $('tb-label').textContent = 'Editor'; refreshWork(); tutEvent('edit'); });
  }
  function stopEdit() {
    var ed = window.CampusEditor; if (!ed.active) return;
    ed.stop(); $('edit').classList.remove('on'); $('m-explore').classList.add('on'); $('tb-label').textContent = 'Explore';
    load().then(refreshWork);   // show the map with your work applied
  }
  function editClick() {
    if (innerWidth < 900 && !window.__smallNoted) { window.__smallNoted = true; toast('Tip: editing works best on a computer (mouse + keyboard). Exploring works everywhere.'); }
    startEdit();
  }
  $('edit').onclick = $('tb-edit').onclick = $('go-edit').onclick = editClick;
  $('m-explore').onclick = stopEdit;
  function editTool(t) { startEdit().then(function () { window.CampusEditor.setTool(t); }); }
  $('mt-building').onclick = function () { editTool('building'); };
  $('mt-terrain').onclick = function () { editTool('terrain'); };
  $('mt-surface').onclick = function () { editTool('surface'); };
  $('mt-roads').onclick = function () { editTool('street'); };
  $('tb-inspect').onclick = function () { if (document.body.classList.contains('routing')) setRouting(false); };

  // ---------- dialogs ----------
  function show(id) { $(id).classList.add('show'); } function hide(id) { $(id).classList.remove('show'); }
  $('help').onclick = $('mh-about').onclick = function () { show('m-welcome'); };
  $('ctl-btn').onclick = $('mh-controls').onclick = function () { show('m-controls'); };
  $('c-ok').onclick = function () { hide('m-controls'); };
  $('h-ok').onclick = function () { hide('m-help'); };
  $('h-overview').onclick = function () { hide('m-help'); show('m-welcome'); };
  // touch-only devices (phones, tablets): make the "computer + mouse" note stand out
  var touchOnly = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches);
  if (touchOnly) $('wl-device').classList.add('warn');
  $('mm-ok').onclick = function () { hide('m-mobile'); try { sessionStorage.setItem('aui-campus-map:mobile-ok', '1'); } catch (e) {} nextIntro(); };
  // ---------- terms of use: agree before you start (again whenever the terms change) ----------
  var TERMS_VERSION = '1.0';
  function termsAccepted() { return LS.get('aui-campus-map:terms') === TERMS_VERSION; }
  function showTerms(gate) { $('m-terms').classList.toggle('gate', !!gate); $('tm-check').checked = false; $('tm-accept').disabled = true; show('m-terms'); $('m-terms').querySelector('.tm-body').scrollTop = 0; }
  $('tm-check').onchange = function () { $('tm-accept').disabled = !this.checked; };
  $('tm-accept').onclick = function () { if (!$('tm-check').checked) return; LS.set('aui-campus-map:terms', TERMS_VERSION); hide('m-terms'); $('m-terms').classList.remove('gate'); nextIntro(); };
  $('tm-close').onclick = function () { if (!$('m-terms').classList.contains('gate')) hide('m-terms'); };
  $('copy-btn').onclick = function () { showTerms(false); };
  /** first-visit sequence: phone notice → welcome (with the one-line terms agreement until it is accepted) */
  function nextIntro() {
    var mobileOk = false; try { mobileOk = sessionStorage.getItem('aui-campus-map:mobile-ok') === '1'; } catch (e) {}
    if (touchOnly && !mobileOk) return show('m-mobile');
    var need = !termsAccepted();
    $('m-welcome').classList.toggle('needs-terms', need); $('wl-agree').checked = false; syncAgree();
    if (need || LS.get('aui-campus-map:seen-welcome') !== '2') show('m-welcome');
  }
  function syncAgree() { var block = $('m-welcome').classList.contains('needs-terms') && !$('wl-agree').checked; $('wl-tut').disabled = $('wl-explore').disabled = block; }
  $('wl-agree').onchange = syncAgree;
  $('wl-terms-link').onclick = function (e) { e.preventDefault(); showTerms(false); };
  function acceptFromWelcome() { if ($('m-welcome').classList.contains('needs-terms')) { if (!$('wl-agree').checked) return false; LS.set('aui-campus-map:terms', TERMS_VERSION); $('m-welcome').classList.remove('needs-terms'); } return true; }
  $('wl-explore').onclick = function () { if (!acceptFromWelcome()) return; hide('m-welcome'); LS.set('aui-campus-map:seen-welcome', '2'); };
  $('wl-tut').onclick = function () { if (!acceptFromWelcome()) return; hide('m-welcome'); LS.set('aui-campus-map:seen-welcome', '2'); startTutorial(); };
  $('go-tut').onclick = $('mh-tutorial').onclick = function () { startTutorial(); };
  $('mh-reset').onclick = function () {   // reset this device's welcome / tour state (your work is kept)
    try { localStorage.removeItem('aui-campus-map:seen-welcome'); localStorage.removeItem('aui-campus-map:seen-help'); localStorage.removeItem('aui-campus-map:terms'); sessionStorage.removeItem('aui-campus-map:mobile-ok'); } catch (e) {}
    location.reload();
  };

  // ---------- Your work: summary, checks, Save / Load / Propose ----------
  function refreshWork() {
    var n = B.count(), probs = n ? B.problems() : [];
    $('w-sum').textContent = n ? B.summary() : 'No changes yet.';
    var c = $('w-checks'); c.innerHTML = '';
    if (n) {
      if (!probs.length) c.innerHTML = '<span class="ok">Passes all map rules</span>';
      else {
        var s = document.createElement('span'); s.className = 'bad'; s.textContent = 'Fix before proposing:'; c.appendChild(s);
        var ul = document.createElement('ul'); ul.style.margin = '4px 0'; ul.style.padding = '0';
        probs.slice(0, 6).forEach(function (p) { var li = document.createElement('li'); li.className = 'bad'; li.textContent = p.message; li.title = 'Show me'; li.onclick = function () { if (p.where) { var s0 = view.toScreen(p.where[0], p.where[1]), cv = $('c').getBoundingClientRect(); view.panBy(cv.width / 2 - s0[0], cv.height / 2 - s0[1]); } }; ul.appendChild(li); });
        c.appendChild(ul);
      }
    }
    var canPropose = n && !probs.length;
    $('w-propose').disabled = $('top-propose').disabled = $('mf-propose').disabled = !canPropose;
    $('w-save').disabled = $('mf-save').disabled = !n; $('mf-reset').disabled = !n;
    $('unfinished').style.display = n && !(window.CampusEditor && window.CampusEditor.active) ? 'block' : 'none';
  }
  B.onChange(function () { clearTimeout(refreshWork.t); refreshWork.t = setTimeout(refreshWork, 250); tutEvent('changed'); });
  function saveFile() {
    if (!B.count()) return toast('Nothing to save yet — make a change first.');
    var blob = new Blob([B.exportFile()], { type: 'application/json' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'aui-campus-map-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  $('w-save').onclick = $('mf-save').onclick = saveFile;
  $('w-load').onclick = $('mf-load').onclick = function () { $('w-file').click(); };
  $('w-file').onchange = function () {
    var f = this.files && this.files[0]; if (!f) return; this.value = '';
    f.text().then(function (t) { B.importFile(t); return window.CampusEditor.active ? window.CampusEditor.reload() : load(); }).then(function () { refreshWork(); toast('Your saved work is open.'); })
      .catch(function (e) { alertBox('Could not open that file: ' + e.message); });
  };
  function reset() {
    if (!B.count()) return;
    if (!confirm('Start over? This removes all your changes from this browser (files you saved are kept).')) return;
    B.discard(); (window.CampusEditor.active ? window.CampusEditor.reload() : load()).then(refreshWork);
  }
  $('w-reset').onclick = $('mf-reset').onclick = reset;
  function alertBox(msg) { $('p-err').textContent = ''; $('d-msg').textContent = msg; $('d-link').style.display = 'none'; $('m-done').querySelector('h3').textContent = 'Hmm…'; show('m-done'); }
  function openPropose() {
    var n = B.count(), probs = n ? B.problems() : [];
    if (!n) return toast('Nothing to propose yet — make a change first.');
    if (probs.length) return toast('Fix the problems listed under “Your work” first.');
    $('p-sum').textContent = B.summary() + '.'; $('p-err').textContent = ''; show('m-propose'); setTimeout(function () { $('p-title').focus(); }, 50);
  }
  $('w-propose').onclick = $('top-propose').onclick = $('mf-propose').onclick = openPropose;
  $('p-cancel').onclick = function () { hide('m-propose'); };
  $('p-send').onclick = function () {
    var title = $('p-title').value.trim();
    if (title.length < 4) { $('p-err').textContent = 'Please describe what you changed (a few words).'; return; }
    $('p-send').disabled = true; $('p-err').textContent = 'Sending…';
    B.propose({ title: title, note: $('p-note').value.trim(), name: $('p-name').value.trim() }).then(function (r) {
      hide('m-propose');
      $('m-done').querySelector('h3').textContent = 'Proposal sent';
      $('d-msg').textContent = 'Proposal #' + r.number + ' is waiting for review.';
      $('d-link').style.display = r.url ? '' : 'none'; if (r.url) $('d-link').href = r.url;
      show('m-done');
      B.discard(); (window.CampusEditor.active ? window.CampusEditor.reload() : load()).then(refreshWork);
    }).catch(function (e) { $('p-err').textContent = e.message; }).then(function () { $('p-send').disabled = false; });
  };
  $('d-ok').onclick = function () { hide('m-done'); };

  // ---------- keyboard (workspace-level) ----------
  document.addEventListener('keydown', function (e) {
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    var editing = window.CampusEditor && window.CampusEditor.active;
    if ($('m-terms').classList.contains('show') && e.key === 'Escape') { hide('m-terms'); return; }
    if ($('m-welcome').classList.contains('needs-terms') && $('m-welcome').classList.contains('show')) { if (e.key === 'Escape') e.preventDefault(); return; }   // agree first
    if (e.key === 'Escape') { var open = document.querySelectorAll('.modal.show'); if (open.length) { open.forEach(function (m) { m.classList.remove('show'); }); return; } closeMenus(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); return saveFile(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); return $('w-file').click(); }
    if (editing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Home') { e.preventDefault(); whole(); }
    else if (e.key.toLowerCase() === 't') topView();
    else if (e.key === 'Tab') { e.preventDefault(); togglePanels(); }
    else if (e.key === '`') togglePerf();
  });

  // ---------- Route: shortest path on the road network (walk / car) ----------
  var route = { a: null, b: null, mode: 'walk', algo: 'ch' };
  function routePlaces() {
    var out = [], seen = {};
    var add = function (label, lat, lng) { if (!label || seen[label]) return; seen[label] = 1; out.push({ label: label, lat: lat, lng: lng }); };
    (data.buildings || []).forEach(function (b) {
      var lat = 0, lng = 0; b.ring.forEach(function (p) { lat += p[0]; lng += p[1]; }); lat /= b.ring.length; lng /= b.ring.length;
      if (b.number) add('Bldg ' + b.number + (b.name ? ' · ' + b.name : ''), lat, lng);
      if (b.name) add(b.name + (b.number ? ' (Bldg ' + b.number + ')' : ''), lat, lng);
    });
    (data.spots || []).forEach(function (sp) { add(sp.name, sp.lat, sp.lng); });
    (data.places || []).forEach(function (p) { add(p.name, p.lat, p.lng); });
    return out;
  }
  var placeList = [];
  function fillPlaces() {
    placeList = routePlaces(); var dl = $('rplaces'); dl.innerHTML = '';
    placeList.forEach(function (p) { var o = document.createElement('option'); o.value = p.label; dl.appendChild(o); });
    var sel = $('ralgo'); sel.innerHTML = '';
    var L = window.campusRouter ? window.campusRouter.algorithms : {};
    Object.keys(L).reverse().forEach(function (k) { var o = document.createElement('option'); o.value = k; o.textContent = L[k] + (k === 'ch' ? ' — fastest' : ''); sel.appendChild(o); });
    sel.value = route.algo;
  }
  function pickPlace(input, which) {
    var v = input.value.trim().toLowerCase(); if (!v) return;
    var p = placeList.filter(function (x) { return x.label.toLowerCase() === v; })[0] || placeList.filter(function (x) { return x.label.toLowerCase().indexOf(v) >= 0; })[0];
    if (!p) { $('rstep').textContent = 'No place called “' + input.value + '”.'; return; }
    input.value = p.label; route[which] = { lat: p.lat, lng: p.lng, label: p.label }; routeStep();
  }
  function routeStep() {
    var st = $('rstep'), res = $('rres'); $('rbench').innerHTML = '';
    if (!route.a) { st.textContent = 'Pick a start (search, or click the map).'; res.innerHTML = ''; view.setRoute(null); return; }
    if (!route.b) { st.textContent = 'Now pick the destination.'; res.innerHTML = ''; view.setRoute([[route.a.lat, route.a.lng], [route.a.lat, route.a.lng]]); return; }
    var t0 = performance.now(), r = window.campusRouter.route(data, route.a, route.b, route.mode, route.algo), ms = performance.now() - t0;
    if (!r) { st.textContent = 'No route found between these points' + (route.mode === 'car' ? ' by car.' : '.'); res.innerHTML = ''; view.setRoute(null); return; }
    view.setRoute(r.coords); tutEvent('route');
    var km = r.meters >= 1000 ? (r.meters / 1000).toFixed(1) + ' km' : r.meters + ' m';
    res.innerHTML = '<div class="res"></div><div class="meta"></div>'; res.firstChild.textContent = r.minutes + ' min ';
    var sm = document.createElement('small'); sm.textContent = '· ' + km + (route.mode === 'car' ? ' by car' : ' on foot') + (r.climb >= 3 ? ' · ↑ ' + r.climb + ' m climb' : ''); res.firstChild.appendChild(sm);
    res.lastChild.textContent = window.campusRouter.algorithms[r.algo] + ' · ' + r.settled + ' junctions explored · ' + (ms < 1 ? (ms * 1000).toFixed(0) + ' µs' : ms.toFixed(1) + ' ms');
    st.textContent = 'Click the map to start a new route, or search new places.';
  }
  function bench() {
    if (!route.a || !route.b) { $('rstep').textContent = 'Pick a start and a destination first.'; return; }
    var r = window.campusRouter.benchmark(data, route.a, route.b, route.mode); if (!r) return;
    var max = Math.max.apply(null, r.results.map(function (x) { return x.ms; })), best = Math.min.apply(null, r.results.map(function (x) { return x.ms; }));
    var fmt = function (ms) { return ms < 1 ? (ms * 1000).toFixed(0) + ' µs' : ms.toFixed(2) + ' ms'; };
    var html = '<table><tr><td></td><td class="n">per route</td><td class="n">explored</td><td class="n">length</td></tr>';
    r.results.slice().sort(function (x, y) { return x.ms - y.ms; }).forEach(function (x) {
      html += '<tr class="' + (x.ms === best ? 'win' : '') + '"><td>' + x.label.replace(/ \(.*\)/, '') + '<div class="rbar" style="width:' + Math.max(4, 100 * x.ms / max).toFixed(0) + '%"></div></td><td class="n">' + fmt(x.ms) + '</td><td class="n">' + x.settled + '</td><td class="n">' + (x.meters == null ? '—' : x.meters + ' m') + '</td></tr>';
    });
    html += '</table><div class="note">Each algorithm ran many times on this route; all find the same length. Contraction Hierarchies prepares the ' + r.nodes + '-junction network once (' + r.chPrepMs.toFixed(0) + ' ms, ' + r.chShortcuts + ' shortcuts).</div>';
    $('rbench').innerHTML = '<div class="bench">' + html + '</div>';
  }
  $('rfrom').addEventListener('change', function () { pickPlace(this, 'a'); });
  $('rto').addEventListener('change', function () { pickPlace(this, 'b'); });
  ['rfrom', 'rto'].forEach(function (id) { $(id).addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Enter') pickPlace(this, id === 'rfrom' ? 'a' : 'b'); }); });
  $('ralgo').addEventListener('change', function () { route.algo = this.value; routeStep(); });
  $('rbenchbtn').onclick = bench;
  function setRouting(on) {
    document.body.classList.toggle('routing', on); $('route').classList.toggle('on', on); $('tb-inspect').classList.toggle('on', !on);
    if (on) {
      if (window.CampusEditor && window.CampusEditor.active) stopEdit();
      $('pnl-route').classList.remove('closed');
      route.a = route.b = null; $('rfrom').value = ''; $('rto').value = ''; fillPlaces(); routeStep();
      setTimeout(function () { window.campusRouter.prepare(data); }, 30);
    } else { view.setRoute(null); }
  }
  $('route').onclick = $('mt-route').onclick = function () { setRouting(!document.body.classList.contains('routing')); };
  $('rclose').onclick = function () { setRouting(false); };
  $('rclear').onclick = function () { route.a = route.b = null; $('rfrom').value = ''; $('rto').value = ''; routeStep(); };
  document.querySelectorAll('#rpanel [data-mode]').forEach(function (b) { b.onclick = function () {
    route.mode = b.dataset.mode; document.querySelectorAll('#rpanel [data-mode]').forEach(function (x) { x.classList.toggle('on', x === b); }); routeStep(); }; });
  (function () {   // click = place a point, drag = pan, middle-drag = rotate, wheel = zoom
    var ov = $('route-ov'), down = null;
    var loc = function (e) { var r = ov.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    ov.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    ov.addEventListener('pointerdown', function (e) { var p = loc(e); down = { x: p[0], y: p[1], lx: p[0], ly: p[1], moved: false, rot: e.button === 1 || e.altKey, btn: e.button }; ov.setPointerCapture(e.pointerId); if (e.button === 1) e.preventDefault(); });
    ov.addEventListener('pointermove', function (e) {
      if (!down) return; var p = loc(e);
      if (Math.hypot(p[0] - down.x, p[1] - down.y) > 4) down.moved = true;
      if (down.moved) { if (down.rot) view.orbit(p[0] - down.lx, p[1] - down.ly); else view.panBy(p[0] - down.lx, p[1] - down.ly); down.lx = p[0]; down.ly = p[1]; }
    });
    ov.addEventListener('pointerup', function (e) {
      if (!down) return; var d = down; down = null; if (d.moved || d.btn !== 0) return;
      var p = view.toLatLng(d.x, d.y);
      if (!route.a || route.b) { route.a = p; route.b = null; $('rfrom').value = 'Point on the map'; $('rto').value = ''; } else { route.b = p; $('rto').value = 'Point on the map'; }
      routeStep();
    });
    ov.addEventListener('wheel', function (e) { e.preventDefault(); var p = loc(e); view.zoomAt(Math.exp(-e.deltaY * 0.0015), p[0], p[1]); }, { passive: false });
    window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && document.body.classList.contains('routing')) setRouting(false); });
  })();

  // =====================================================================================
  // Interactive tutorial — each step waits until you have actually done the thing
  // =====================================================================================
  var tut = { i: -1, done: false, base: null, events: {} };
  function tutEvent(name) { tut.events[name] = (tut.events[name] || 0) + 1; }
  function cam() { return view ? view.camera() : { x: 0, y: 0, z: 1, bearing: 0, pitch: 0 }; }
  var ED = function () { return window.CampusEditor || {}; };
  var STEPS = [
    { title: 'Quick tour', target: null,
      body: 'A few short steps. Each one waits until you try it — or press <b>Next</b>.' },
    { title: 'Move around', target: '#c', free: true,
      body: 'Drag with the left or right mouse button.', todo: 'Drag the map',
      start: function () { var c = cam(); tut.base = [c.x, c.y]; }, check: function () { var c = cam(); return Math.hypot(c.x - tut.base[0], c.y - tut.base[1]) > 25; } },
    { title: 'Zoom', target: '#c', free: true,
      body: 'Scroll to zoom. Close in, the campus rises into 3D.', todo: 'Zoom in or out',
      start: function () { tut.base = cam().z; }, check: function () { return Math.abs(Math.log(cam().z / tut.base)) > 0.35; } },
    { title: 'Rotate & tilt', target: '#c', free: true,
      body: 'Hold the <b>middle button</b> and drag: sideways turns, up/down tilts. Laptop: <kbd>Alt</kbd> + drag.', todo: 'Rotate the camera',
      start: function () { var c = cam(); tut.base = [c.bearing, c.pitch]; }, check: function () { var c = cam(); return Math.abs(c.bearing - tut.base[0]) > 0.3 || Math.abs(c.pitch - tut.base[1]) > 0.15; } },
    { title: 'Fly with the keyboard', target: '#c', free: true,
      body: '<kbd>WASD</kbd> moves, <kbd>QE</kbd> turns, <kbd>RF</kbd> tilts.', todo: 'Move with the keyboard',
      start: function () { var c = cam(); tut.base = [c.x, c.y, c.bearing]; }, check: function () { var c = cam(); return Math.hypot(c.x - tut.base[0], c.y - tut.base[1]) > 25 || Math.abs(c.bearing - tut.base[2]) > 0.3; } },
    { title: 'The navigator', target: '#pnl-nav',
      body: 'Click the compass to face north. <b>Whole campus</b> resets the view; <b>Top view</b> looks straight down.' },
    { title: 'Look up a building', target: '#c', free: true,
      body: 'Click a building to see what it is.', todo: 'Click a building',
      start: function () { tut.events['building-info'] = 0; }, check: function () { return tut.events['building-info'] > 0; } },
    { title: 'Layers & relief', target: '#optbar',
      body: 'The options bar follows what you are doing. <b>Relief</b> exaggerates the hills in 3D.', todo: 'Move the Relief slider',
      start: function () { tut.events.relief = 0; }, check: function () { return tut.events.relief > 0; } },
    { title: 'Directions', target: '#route',
      body: '<b>Route</b> finds the quickest way on foot or by car, with one-way streets and hills accounted for.', optional: true },
    { title: 'Switch to editing', target: '#edit',
      body: 'Press <b>Edit</b>, top right. The map goes flat and the tools appear at the bottom.', todo: 'Press Edit',
      check: function () { return !!ED().active; } },
    { title: 'Draw a building', target: '[data-tool="building"]',
      body: '<b>Building</b> (<kbd>K</kbd>): drag rectangles on empty ground — they join into one. <kbd>QE</kbd> turns the grid, <kbd>Enter</kbd> finishes.', todo: 'Draw a building',
      start: function () { tut.base = (B.changes() && B.changes().ops.buildings.upsert.length) || 0; }, check: function () { var c = B.changes(); return !!c && c.ops.buildings.upsert.length > tut.base; } },
    { title: 'Landscaping', target: '[data-tool="terrain"]',
      body: '<b>Landscaping</b> (<kbd>H</kbd>): hold left to raise, right to lower. Level, Soften, Slope, size and strength are in the options bar. Lines are 2 m contours.', todo: 'Reshape some ground',
      check: function () { var c = B.changes(); return !!c && window.CampusRules.terrainSet(c.ops).length > 0; } },
    { title: 'Roads & one-way streets', target: '[data-dir="one"]',
      body: 'Pick <b>Street</b> (<kbd>2</kbd>) and click to draw. <b>One-way</b> (<kbd>O</kbd>) makes new roads one-way in the direction you draw. Select a road to switch it or reverse it.' },
    { title: 'Undo', target: '#ed-undo',
      body: '<kbd>Ctrl Z</kbd> undoes, <kbd>Ctrl Y</kbd> redoes. <b>Move</b> (<kbd>V</kbd>) selects, drags, rotates (<kbd>QE</kbd>) and deletes (<kbd>Del</kbd>).' },
    { title: 'Your work', target: '#pnl-work',
      body: 'Changes autosave in this browser and are checked here. <b>Save</b> downloads a file; <b>Load</b> reopens it.' },
    { title: 'Propose it', target: '#top-propose',
      body: 'Describe your change and send it. It goes live once a maintainer accepts it.' },
    { title: 'Done', target: null, last: true,
      body: 'Tutorial edits are only in this browser. Keep or clear them. The tour and controls are under <b>Help</b>.' },
  ];
  function startTutorial() {
    ['m-welcome', 'm-help', 'm-controls'].forEach(hide);
    tut.i = -1; tut.events = {}; $('tut').style.display = 'block'; go(0);
  }
  function endTutorial() {
    tut.i = -1; $('tut').style.display = 'none'; $('tut-shade').style.display = 'none'; clearInterval(tut.timer);
    LS.set('aui-campus-map:seen-welcome', '2');
  }
  function go(i) {
    tut.i = i; var s = STEPS[i]; tut.done = !s.check;
    if (s.start) s.start();
    $('tut-title').textContent = s.title; $('tut-count').textContent = (i + 1) + ' / ' + STEPS.length;
    $('tut-prog').style.width = Math.round(100 * (i + 1) / STEPS.length) + '%';
    $('tut-body').innerHTML = s.body + (s.todo ? '<div class="todo" id="tut-todo">' + s.todo + '</div>' : '');
    $('tut-back').style.visibility = i ? 'visible' : 'hidden';
    if (s.last) { $('tut-next').textContent = 'Keep edits'; $('tut-quit').textContent = B.count() ? 'Clear edits' : 'Close'; }
    else { $('tut-next').textContent = s.check ? 'Skip step' : 'Next'; $('tut-quit').textContent = 'End tour'; }
    $('tut-next').classList.toggle('wait', !!s.check);
    place(); clearInterval(tut.timer); tut.timer = setInterval(tick, 200);
  }
  function tick() {
    if (tut.i < 0) return; var s = STEPS[tut.i];
    place();
    if (s.check && !tut.done && s.check()) {
      tut.done = true; var t = $('tut-todo'); if (t) t.classList.add('done');
      $('tut-next').textContent = 'Next'; $('tut-next').classList.remove('wait');
      setTimeout(function () { if (STEPS[tut.i] === s) go(tut.i + 1); }, 1100);
    }
  }
  function place() {
    var s = STEPS[tut.i], sh = $('tut-shade'), box = $('tut'), el = s.target && document.querySelector(s.target);
    var r = el && el.getBoundingClientRect();
    if (r && r.width) {
      sh.style.display = 'block'; sh.classList.toggle('free', !!(s.free || s.check));   // steps where you act: outline only, nothing greyed out
      var pad = s.free ? -6 : 4;
      sh.style.left = (r.left - pad) + 'px'; sh.style.top = (r.top - pad) + 'px'; sh.style.width = (r.width + pad * 2) + 'px'; sh.style.height = (r.height + pad * 2) + 'px';
    } else sh.style.display = 'none';
    var W = 340, Hh = box.offsetHeight || 200, x, y;
    if (!r || !r.width || s.free) { x = r && r.width ? r.left + r.width - W - 20 : (innerWidth - W) / 2; y = r && r.width ? r.top + 20 : (innerHeight - Hh) / 2; }
    else {   // beside the target if it fits, otherwise above it (bottom tool bar), otherwise below — never on top of it
      x = r.right + 16; y = r.top;
      if (x + W > innerWidth - 10 || y + Hh > innerHeight - 10) { x = r.left + r.width / 2 - W / 2; y = r.top - Hh - 16; if (y < 10) y = r.bottom + 16; }
    }
    box.style.left = Math.max(10, Math.min(innerWidth - W - 10, x)) + 'px'; box.style.top = Math.max(10, Math.min(innerHeight - Hh - 10, y)) + 'px';
  }
  $('tut-next').onclick = function () { if (STEPS[tut.i].last) return endTutorial(); go(Math.min(STEPS.length - 1, tut.i + 1)); };
  $('tut-back').onclick = function () { go(Math.max(0, tut.i - 1)); };
  $('tut-quit').onclick = function () {
    if (STEPS[tut.i].last && B.count()) { B.discard(); (window.CampusEditor.active ? window.CampusEditor.reload() : load()).then(refreshWork); }
    endTutorial();
  };
  addEventListener('resize', function () { if (tut.i >= 0) place(); });

  // ---------- sliders: fill the track up to the handle (Chrome has no native "progress" part) ----------
  function fillRange(r) { var lo = +r.min || 0, hi = r.max === '' ? 100 : +r.max; r.style.setProperty('--fill', (100 * (+r.value - lo) / ((hi - lo) || 1)) + '%'); }
  document.addEventListener('input', function (e) { if (e.target.type === 'range') fillRange(e.target); });
  new MutationObserver(function () { document.querySelectorAll('input[type=range]').forEach(fillRange); }).observe(document.body, { childList: true, subtree: true });
  document.querySelectorAll('input[type=range]').forEach(fillRange);

  // ---------- start ----------
  sync();
  load().then(function () {
    refreshWork();
    nextIntro();   // phone notice (every visit on phones), terms (until agreed), welcome (first visit)
  }).catch(function (e) { showUnavailable(e); });
})();
