/*
 * Campus 3D — a tiny, dependency-free canvas renderer for the AUI campus.
 * One source for web (inline script) and mobile (WebView). Data: OpenStreetMap footprints
 * (© OpenStreetMap contributors, ODbL) + our own traced buildings; elevation from AWS Terrain Tiles.
 *
 *   var view = window.mountCampus3D(canvas, data, { dark, selectedId, onSelect(id, what), afterDraw(ctx, api) });
 *
 * Camera: position (x,y in metres), zoom (px per metre), bearing (map rotation) and pitch (tilt).
 *   - Map mode (default): drag pans; the camera tilts automatically as you zoom in.
 *   - Roam mode (view.setRoam(true)): drag orbits (left/right = rotate, up/down = tilt), right-drag or
 *     Shift+drag pans, wheel zooms, keys W/A/S/D or arrows move, Q/E rotate, R/F tilt.
 * Buildings are extruded (floors × 3.2 m) on the terrain (×1.6 exaggeration) and drawn back-to-front.
 * Redraws only when something changes.
 */
(function () {
  'use strict';
  var M_LAT = 110574;

  var BUILDING_TYPES = [
    { id: 'ACADEMIC', label: 'Academic', light: '#bcd8c5', dark: '#2f6b52', swatch: '#0e5a3e' },
    { id: 'ADMIN', label: 'Administrative', light: '#f1dc9c', dark: '#7a6224', swatch: '#e9a919' },
    { id: 'RESIDENCE', label: 'Residential', light: '#efc2a6', dark: '#7d4a32', swatch: '#c2683f' },
    { id: 'CATERING', label: 'Catering', light: '#efb3c2', dark: '#87354f', swatch: '#c23b62' },
    { id: 'SPORTS', label: 'Sports', light: '#b7d5ed', dark: '#2d5d80', swatch: '#2f7fbf' },
    { id: 'MULTIUSE', label: 'Multi-use', light: '#d5c6ee', dark: '#5b4a86', swatch: '#7a5cc4' },
    { id: 'RELIGIOUS', label: 'Religious', light: '#eadcb8', dark: '#6e5a33', swatch: '#b08a3e' },
    { id: 'UTILITY', label: 'Utility', light: '#cfd6df', dark: '#3e4855', swatch: '#64748b' },
  ];
  // Ground surfaces painted in the editor (looks only). pattern = texture drawn on top of the fill.
  var SURFACE_TYPES = [
    { id: 'park', label: 'Park / greenery', light: '#cfe2c4', dark: '#12301f', swatch: '#2f6b45', pattern: '' },
    { id: 'plaza', label: 'Plaza / paving', light: '#e6dfcf', dark: '#3b3a33', swatch: '#cfc6b0', pattern: 'tiles' },
    { id: 'grass', label: 'Grass', light: '#cde3b0', dark: '#1f3f27', swatch: '#7fb069', pattern: 'blades' },
    { id: 'forest', label: 'Forest', light: '#a7c796', dark: '#132d1d', swatch: '#3f7d4e', pattern: 'trees' },
    { id: 'dirt', label: 'Dirt', light: '#dcc6a2', dark: '#3e3426', swatch: '#a8875a', pattern: 'speckle' },
    { id: 'gravel', label: 'Gravel', light: '#d8d5ce', dark: '#35373b', swatch: '#a3a09a', pattern: 'dots' },
    { id: 'garden', label: 'Garden / flowers', light: '#cbe2b2', dark: '#22412b', swatch: '#d77ca8', pattern: 'flowers' },
    { id: 'pitch', label: 'Sports pitch', light: '#b9dca6', dark: '#173d27', swatch: '#4f9d5d', pattern: 'stripes' },
    { id: 'parking', label: 'Parking', light: '#d3d1cb', dark: '#2a2d30', swatch: '#6b7280', pattern: 'stalls' },
    { id: 'water', label: 'Water', light: '#a9d3ea', dark: '#13344c', swatch: '#4a9fd1', pattern: 'waves' },
  ];
  var patternCache = {};
  function surfacePattern(ctx, type, dark) {
    var key = type.id + (dark ? 'd' : 'l');
    if (patternCache[key] !== undefined) return patternCache[key];
    if (typeof document === 'undefined') return (patternCache[key] = null);
    var N = 32, cv = document.createElement('canvas'); cv.width = cv.height = N;
    var g = cv.getContext('2d'), seed = 7;
    var rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    var ink = dark ? 'rgba(255,255,255,' : 'rgba(0,0,0,';
    if (type.pattern === 'tiles') { g.strokeStyle = ink + '0.10)'; g.lineWidth = 1; g.strokeRect(0.5, 0.5, 16, 16); g.strokeRect(16.5, 16.5, 16, 16); g.strokeRect(16.5, 0.5, 16, 16); g.strokeRect(0.5, 16.5, 16, 16); }
    else if (type.pattern === 'blades') { g.strokeStyle = dark ? 'rgba(140,200,120,0.25)' : 'rgba(60,110,40,0.22)'; g.lineWidth = 1; for (var i = 0; i < 14; i++) { var x = rnd() * N, y = rnd() * N; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - 0.5) * 2, y - 3); g.stroke(); } }
    else if (type.pattern === 'trees') { for (var t = 0; t < 4; t++) { var tx = (t % 2) * 16 + 4 + rnd() * 8, ty = Math.floor(t / 2) * 16 + 4 + rnd() * 8, r = 4 + rnd() * 2;
        g.fillStyle = dark ? 'rgba(0,0,0,0.35)' : 'rgba(30,70,40,0.30)'; g.beginPath(); g.arc(tx + 1, ty + 1.5, r, 0, 7); g.fill();
        g.fillStyle = dark ? 'rgba(80,140,90,0.45)' : 'rgba(90,150,90,0.55)'; g.beginPath(); g.arc(tx, ty, r, 0, 7); g.fill();
        g.fillStyle = dark ? 'rgba(140,200,140,0.25)' : 'rgba(255,255,255,0.25)'; g.beginPath(); g.arc(tx - 1.2, ty - 1.2, r * 0.45, 0, 7); g.fill(); } }
    else if (type.pattern === 'speckle') { for (var k = 0; k < 26; k++) { g.fillStyle = ink + (0.06 + rnd() * 0.1) + ')'; g.fillRect(rnd() * N, rnd() * N, 1.5, 1.5); } }
    else if (type.pattern === 'dots') { for (var q = 0; q < 30; q++) { g.fillStyle = ink + (0.08 + rnd() * 0.12) + ')'; g.beginPath(); g.arc(rnd() * N, rnd() * N, 0.6 + rnd() * 0.9, 0, 7); g.fill(); } }
    else if (type.pattern === 'flowers') { var cols = ['#f472b6', '#facc15', '#ffffff', '#c084fc', '#fb7185']; for (var f = 0; f < 9; f++) { g.fillStyle = cols[f % cols.length]; g.globalAlpha = dark ? 0.55 : 0.8; g.beginPath(); g.arc(rnd() * N, rnd() * N, 1.3, 0, 7); g.fill(); } g.globalAlpha = 1; }
    else if (type.pattern === 'stripes') { g.fillStyle = dark ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.22)'; g.fillRect(0, 0, 16, 32); }
    else if (type.pattern === 'stalls') { g.strokeStyle = dark ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.85)'; g.lineWidth = 1.2; for (var sx = 0; sx < 32; sx += 8) { g.beginPath(); g.moveTo(sx + 0.5, 2); g.lineTo(sx + 0.5, 13); g.moveTo(sx + 0.5, 19); g.lineTo(sx + 0.5, 30); g.stroke(); } g.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)'; g.beginPath(); g.moveTo(0, 16); g.lineTo(32, 16); g.stroke(); }
    else if (type.pattern === 'waves') { g.strokeStyle = dark ? 'rgba(160,210,240,0.18)' : 'rgba(255,255,255,0.45)'; g.lineWidth = 1; for (var w2 = 0; w2 < 3; w2++) { var wy = 6 + w2 * 11; g.beginPath(); g.moveTo(2 + w2 * 5, wy); g.quadraticCurveTo(8 + w2 * 5, wy - 3, 14 + w2 * 5, wy); g.stroke(); } }
    return (patternCache[key] = ctx.createPattern(cv, 'repeat'));
  }
  var KIND_ALIAS = { SERVICE: 'ADMIN', FOOD: 'CATERING', LANDMARK: 'MULTIUSE', WORSHIP: 'RELIGIOUS' };
  function roofsFor(which) { var o = {}; BUILDING_TYPES.forEach(function (t) { o[t.id] = t[which]; }); Object.keys(KIND_ALIAS).forEach(function (k) { o[k] = o[KIND_ALIAS[k]]; }); return o; }

  var THEMES = {
    light: {
      bg: '#efe9db', campus: '#e3ecd6', green: '#cfe2c4', water: '#a9d3ea', pitch: '#b8dca7', parking: '#e4dfd2',
      road: '#ffffff', roadCase: '#d8cdb3', street: '#fbf8f1', path: '#bba98a', boundary: '#0e5a3e',
      roof: roofsFor('light'),
      wallDark: 0.62, wallLight: 0.82, shadeK: 1.6, shadeAlpha: 0.55,
      town: '#e2dccd', townEdge: 'rgba(90,80,60,0.18)', waterway: '#8cc4e2', place: '#5b6b63', placeMajor: '#2a3a32', route: '#2563eb', routeCase: '#ffffff',
      edge: 'rgba(40,60,50,0.35)', label: '#21332b', labelHalo: 'rgba(255,255,255,0.85)', shadow: 'rgba(30,40,30,0.18)', sky: '#dfe9ef',
    },
    dark: {
      bg: '#0b1a14', campus: '#0f241a', green: '#12301f', water: '#12324a', pitch: '#163a26', parking: '#18241f',
      road: '#3a4d44', roadCase: '#0b1611', street: '#2a3b33', path: '#3c5247', boundary: '#7fcaa5',
      roof: roofsFor('dark'),
      wallDark: 0.55, wallLight: 0.75, shadeK: 2.2, shadeAlpha: 0.7,
      town: '#1a2a23', townEdge: 'rgba(255,255,255,0.06)', waterway: '#1d4a66', place: '#8fa59a', placeMajor: '#d7e7df', route: '#60a5fa', routeCase: '#0b1611',
      edge: 'rgba(0,0,0,0.45)', label: '#e6f2ec', labelHalo: 'rgba(6,16,12,0.85)', shadow: 'rgba(0,0,0,0.35)', sky: '#0d1d24',
    },
  };

  function shade(hex, f) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgb(' + Math.round(((n >> 16) & 255) * f) + ',' + Math.round(((n >> 8) & 255) * f) + ',' + Math.round((n & 255) * f) + ')';
  }
  /** simple ear-clipping triangulation of a polygon [[x,y],…] → index triples (handles concave, rectilinear shapes) */
  function triangulate(pts) {
    var n = pts.length; if (n < 3) return [];
    var idx = [], area = 0, i, res = [];
    for (i = 0; i < n; i++) { idx.push(i); var q = pts[(i + 1) % n]; area += pts[i][0] * q[1] - q[0] * pts[i][1]; }
    var ccw = area > 0, cross = function (a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); };
    var inTri = function (p, a, b, c) { var d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p); return ccw ? d1 > 0 && d2 > 0 && d3 > 0 : d1 < 0 && d2 < 0 && d3 < 0; };
    for (var guard = 0; idx.length > 3 && guard < 10000; guard++) {
      var cut = false;
      for (i = 0; i < idx.length; i++) {
        var ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length], A = pts[ia], B = pts[ib], C = pts[ic], cr = cross(A, B, C);
        if (Math.abs(cr) < 1e-9) { idx.splice(i, 1); cut = true; break; }   // straight run: drop the middle point
        if (ccw ? cr < 0 : cr > 0) continue;                                 // reflex corner
        var hit = false;
        for (var j = 0; j < idx.length && !hit; j++) { var k = idx[j]; if (k !== ia && k !== ib && k !== ic && inTri(pts[k], A, B, C)) hit = true; }
        if (hit) continue;
        res.push(ia, ib, ic); idx.splice(i, 1); cut = true; break;
      }
      if (!cut) break;
    }
    if (idx.length === 3) res.push(idx[0], idx[1], idx[2]);
    return res;
  }
  function hexRgb(h) { if (!h || h[0] !== '#') return [0.5, 0.5, 0.5]; var n = parseInt(h.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }

  /**
   * WebGL scene for the tilted 3D view: the terrain as a solid surface carrying the map's ground (lawns, plazas, roads, paths)
   * lit per pixel, and the buildings as meshes. The GPU's depth buffer decides what is in front — hills hide what is behind them.
   */
  function makeSceneGL(c) {
    var gl = null;
    try { gl = c.getContext('webgl', { alpha: true, premultipliedAlpha: true, depth: true, antialias: true }) || c.getContext('experimental-webgl'); } catch (e) { gl = null; }
    if (!gl) return null;
    var PROJ = 'uniform vec2 cam; uniform vec2 rot; uniform float z, K, T, ex, base, W, H;'
      + 'vec4 project(vec2 xy, float zh){ float dx=xy.x-cam.x, dy=xy.y-cam.y; float xr=dx*rot.x-dy*rot.y, yr=dx*rot.y+dy*rot.x;'
      + ' float sx=W*0.5+xr*z, sy=H*0.5-yr*z*K-zh*z*T; return vec4(sx/W*2.0-1.0, 1.0-sy/H*2.0, clamp((yr*T-zh*K)/12000.0,-1.0,1.0), 1.0); }';
    var VS_T = 'attribute vec3 a; attribute vec2 g; uniform vec4 box; varying float vs; varying vec2 uv;' + PROJ
      + 'void main(){ gl_Position=project(a.xy,(a.z-base)*ex); uv=vec2((a.x-box.x)/box.z,(box.y-a.y)/box.z);'
      + ' vec3 n=normalize(vec3(-g.x*ex,-g.y*ex,1.0)); vs=dot(n, vec3(-0.5,0.5,0.70710678))-0.70710678; }';
    var FS_T = 'precision mediump float; varying float vs; varying vec2 uv; uniform sampler2D tex; uniform float alpha, dk;'
      + 'void main(){ vec3 col=texture2D(tex,uv).rgb;'
      + ' if(vs<0.0) col*=1.0-min(0.55,-vs*1.6); else col=mix(col, vec3(1.0,0.972,0.882), min(dk>0.5?0.14:0.26, vs*(dk>0.5?0.6:1.0)));'
      + ' gl_FragColor=vec4(col*alpha, alpha); }';
    var VS_B = 'attribute vec2 xy; attribute vec2 hz; attribute vec3 col; varying vec3 vc;' + PROJ
      + 'void main(){ gl_Position=project(xy,(hz.x-base)*ex+hz.y); vc=col; }';
    var FS_B = 'precision mediump float; varying vec3 vc; void main(){ gl_FragColor=vec4(vc,1.0); }';
    function sh(type, src) { var o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; }
    function program(vs, fs, uniforms) {
      var p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link');
      var u = {}; uniforms.forEach(function (n) { u[n] = gl.getUniformLocation(p, n); }); return { p: p, u: u };
    }
    var COMMON = ['cam', 'rot', 'z', 'K', 'T', 'ex', 'base', 'W', 'H'], PT, PB;
    try { PT = program(VS_T, FS_T, COMMON.concat(['box', 'tex', 'alpha', 'dk'])); PB = program(VS_B, FS_B, COMMON); } catch (e) { return null; }
    var aniso = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    var maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
    var tv = gl.createBuffer(), ti = gl.createBuffer(), tCount = 0, tVerts = null, tE = null;
    var tex = gl.createTexture(), box = [0, 0, 1], hasTex = false;
    var bv = gl.createBuffer(), bCount = 0, lv = gl.createBuffer(), lCount = 0, rv = gl.createBuffer(), rCount = 0;
    function common(P, p) {
      gl.uniform2f(P.u.cam, p.x, p.y); gl.uniform2f(P.u.rot, p.cb, p.sb); gl.uniform1f(P.u.z, p.z); gl.uniform1f(P.u.K, p.K); gl.uniform1f(P.u.T, p.T);
      gl.uniform1f(P.u.ex, p.ex); gl.uniform1f(P.u.base, p.base); gl.uniform1f(P.u.W, p.W); gl.uniform1f(P.u.H, p.H);
    }
    function attr(P, name, size, stride, offset) { var l = gl.getAttribLocation(P.p, name); if (l < 0) return; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset); }
    var api = {
      maxTex: maxTex,
      uploadTerrain: function (E) {
        if (!E || E.rows * E.cols > 65535) { tCount = 0; return; }
        var rows = E.rows, cols = E.cols, g = E.g, at = function (r, cc) { return g[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, cc))]; };
        if (!tVerts || tVerts.length !== rows * cols * 5) tVerts = new Float32Array(rows * cols * 5);
        for (var r = 0; r < rows; r++) for (var cc = 0; cc < cols; cc++) {   // x, y, height, slope east, slope north
          var i = (r * cols + cc) * 5;
          tVerts[i] = E.x0 + cc * E.dx; tVerts[i + 1] = E.y0 - r * E.dy; tVerts[i + 2] = at(r, cc);
          tVerts[i + 3] = (at(r, cc + 1) - at(r, cc - 1)) / (2 * E.dx); tVerts[i + 4] = (at(r - 1, cc) - at(r + 1, cc)) / (2 * E.dy);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, tv); gl.bufferData(gl.ARRAY_BUFFER, tVerts, gl.DYNAMIC_DRAW);
        if (tE !== E || !tCount) {
          var idx = new Uint16Array((rows - 1) * (cols - 1) * 6), k = 0;
          for (r = 0; r < rows - 1; r++) for (cc = 0; cc < cols - 1; cc++) { var a = r * cols + cc, b = a + 1, d = a + cols, e = d + 1; idx[k++] = a; idx[k++] = d; idx[k++] = b; idx[k++] = b; idx[k++] = d; idx[k++] = e; }
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ti); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); tCount = idx.length;
        }
        tE = E;
      },
      /** the map's ground drawn top-down into a texture: { canvas, x0, yT, side } */
      uploadGround: function (gr) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, gr.canvas);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1));
        box = [gr.x0, gr.yT, gr.side]; hasTex = true;
      },
      /** building meshes: roofs + walls down to the terrain at every corner; selected / hovered roofs lighter */
      uploadBuildings: function (list, E, th, selId, hovId) {
        var v = [], ln = [], dark = th.wallDark, light = th.wallLight;
        var push = function (arr, x, y, h, extra, col) { arr.push(x, y, h, extra, col[0], col[1], col[2]); };
        list.forEach(function (b) {
          var rc = hexRgb(th.roof[b.kind] || th.roof.ACADEMIC), sel = b.id === selId, hov = !sel && b.id === hovId;
          var roof = rc.map(function (x) { return Math.min(1, x * (sel ? 1.32 : hov ? 1.14 : 1)); }), top = b.base + E.base, n = b.pts.length;
          triangulate(b.pts).forEach(function (i) { var p = b.pts[i]; push(v, p[0], p[1], top, b.h, roof); });
          for (var k = 0; k < n; k++) {
            var p1 = b.pts[k], p2 = b.pts[(k + 1) % n];
            var nx = b.ccw ? p2[1] - p1[1] : p1[1] - p2[1], ny = b.ccw ? p1[0] - p2[0] : p2[0] - p1[0], L = Math.hypot(nx, ny) || 1;
            var lit = dark + (light - dark) * (0.5 + 0.5 * nx / L), wc = rc.map(function (x) { return x * lit; }), wb = wc.map(function (x) { return x * 0.84; });
            var g1 = E.raw(p1[0], p1[1]), g2 = E.raw(p2[0], p2[1]);
            push(v, p1[0], p1[1], g1, 0, wb); push(v, p2[0], p2[1], g2, 0, wb); push(v, p2[0], p2[1], top, b.h, wc);
            push(v, p1[0], p1[1], g1, 0, wb); push(v, p2[0], p2[1], top, b.h, wc); push(v, p1[0], p1[1], top, b.h, wc);
            var lc = sel ? [0.56, 0.88, 0.67] : hov ? [0.9, 0.92, 0.9] : rc.map(function (x) { return x * 0.45; });
            push(ln, p1[0], p1[1], top, b.h, lc); push(ln, p2[0], p2[1], top, b.h, lc);
          }
        });
        gl.bindBuffer(gl.ARRAY_BUFFER, bv); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.DYNAMIC_DRAW); bCount = v.length / 7;
        gl.bindBuffer(gl.ARRAY_BUFFER, lv); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ln), gl.DYNAMIC_DRAW); lCount = ln.length / 7;
      },
      /**
       * roads & paths as slightly raised strips that follow the terrain, with darker curb sides (a little depth instead of
       * paint on the ground). groups: [{ lines, width, lift, top:[r,g,b], side:[r,g,b], dash }]; only inside the terrain area.
       */
      uploadRoads: function (groups, E) {
        var v = [], X0 = E.x0, X1 = E.x0 + (E.cols - 1) * E.dx, Y1 = E.y0, Y0 = E.y0 - (E.rows - 1) * E.dy;
        var inside = function (p) { return p[0] > X0 + 2 && p[0] < X1 - 2 && p[1] > Y0 + 2 && p[1] < Y1 - 2; };
        var push = function (x, y, h, extra, col) { v.push(x, y, h, extra, col[0], col[1], col[2]); };
        var strip = function (pts, w, lift, top, side) {   // one continuous strip (resampled every ~6 m so it never cuts through a bump)
          var P = [];
          for (var i = 0; i < pts.length - 1; i++) { var a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 6));
            for (var k = 0; k < n; k++) P.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); }
          P.push(pts[pts.length - 1]);
          if (P.length < 2) return;
          var Lp = [], Rp = [], hw = w / 2;
          for (i = 0; i < P.length; i++) {
            var pa = P[Math.max(0, i - 1)], pb = P[Math.min(P.length - 1, i + 1)], dx = pb[0] - pa[0], dy = pb[1] - pa[1], L2 = Math.hypot(dx, dy) || 1;
            var nx = -dy / L2, ny = dx / L2;
            Lp.push([P[i][0] + nx * hw, P[i][1] + ny * hw]); Rp.push([P[i][0] - nx * hw, P[i][1] - ny * hw]);
          }
          for (i = 0; i < P.length - 1; i++) {
            var l1 = Lp[i], l2 = Lp[i + 1], r1 = Rp[i], r2 = Rp[i + 1];
            var hl1 = E.raw(l1[0], l1[1]), hl2 = E.raw(l2[0], l2[1]), hr1 = E.raw(r1[0], r1[1]), hr2 = E.raw(r2[0], r2[1]);
            push(l1[0], l1[1], hl1, lift, top); push(r1[0], r1[1], hr1, lift, top); push(r2[0], r2[1], hr2, lift, top);
            push(l1[0], l1[1], hl1, lift, top); push(r2[0], r2[1], hr2, lift, top); push(l2[0], l2[1], hl2, lift, top);
            // curbs: both sides, from the ground up to the surface
            push(l1[0], l1[1], hl1, 0, side); push(l2[0], l2[1], hl2, 0, side); push(l2[0], l2[1], hl2, lift, side);
            push(l1[0], l1[1], hl1, 0, side); push(l2[0], l2[1], hl2, lift, side); push(l1[0], l1[1], hl1, lift, side);
            push(r1[0], r1[1], hr1, 0, side); push(r2[0], r2[1], hr2, lift, side); push(r2[0], r2[1], hr2, 0, side);
            push(r1[0], r1[1], hr1, 0, side); push(r1[0], r1[1], hr1, lift, side); push(r2[0], r2[1], hr2, lift, side);
          }
          // round caps at both ends: pieces meeting at an angle join without wedge-shaped gaps
          [P[0], P[P.length - 1]].forEach(function (cp) {
            var N = Math.max(8, Math.min(16, Math.round(hw * 3))), prev = null;
            for (var s2 = 0; s2 <= N; s2++) {
              var ang = s2 / N * Math.PI * 2, q = [cp[0] + Math.cos(ang) * hw, cp[1] + Math.sin(ang) * hw], hq = E.raw(q[0], q[1]);
              if (prev) {
                var hc = E.raw(cp[0], cp[1]);
                push(cp[0], cp[1], hc, lift, top); push(prev[0], prev[1], prev[2], lift, top); push(q[0], q[1], hq, lift, top);   // top only: no curb lip at joints
              }
              prev = [q[0], q[1], hq];
            }
          });
        };
        groups.forEach(function (gp) {
          gp.lines.forEach(function (line) {
            // keep only the parts inside the terrain area
            var runs = [], cur = [];
            line.forEach(function (p) { if (inside(p)) cur.push(p); else { if (cur.length > 1) runs.push(cur); cur = []; } });
            if (cur.length > 1) runs.push(cur);
            runs.forEach(function (run) {
              if (!gp.dash) return strip(run, gp.width, gp.lift, gp.top, gp.side);
              var on = true, left = gp.dash, seg = [run[0]];   // footpaths: short raised dashes
              for (var i = 1; i < run.length; i++) {
                var a = run[i - 1], b = run[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t = 0;
                while (L - t > left) { t += left; var q = [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]; if (on) { seg.push(q); strip(seg, gp.width, gp.lift, gp.top, gp.side); } seg = [q]; on = !on; left = gp.dash; }
                left -= L - t; if (on) seg.push(b); else seg = [b];
              }
              if (on && seg.length > 1) strip(seg, gp.width, gp.lift, gp.top, gp.side);
            });
          });
        });
        gl.bindBuffer(gl.ARRAY_BUFFER, rv); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.DYNAMIC_DRAW); rCount = v.length / 7;
      },
      resize: function (w, h) { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } },
      clear: function () { gl.viewport(0, 0, c.width, c.height); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); },
      draw: function (p) {
        api.clear();
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
        // buildings first (opaque), then their outlines, then the ground — so a hill in front covers what is behind it
        if (bCount) {
          gl.useProgram(PB.p); common(PB, p); gl.disable(gl.BLEND); gl.depthMask(true);
          gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
          gl.bindBuffer(gl.ARRAY_BUFFER, bv); attr(PB, 'xy', 2, 28, 0); attr(PB, 'hz', 2, 28, 8); attr(PB, 'col', 3, 28, 16);
          gl.drawArrays(gl.TRIANGLES, 0, bCount);
          gl.disable(gl.POLYGON_OFFSET_FILL);
          if (lCount) { gl.bindBuffer(gl.ARRAY_BUFFER, lv); attr(PB, 'xy', 2, 28, 0); attr(PB, 'hz', 2, 28, 8); attr(PB, 'col', 3, 28, 16); gl.drawArrays(gl.LINES, 0, lCount); }
        }
        if (rCount) {   // roads & paths (raised strips)
          gl.useProgram(PB.p); common(PB, p); gl.disable(gl.BLEND); gl.depthMask(true);
          gl.bindBuffer(gl.ARRAY_BUFFER, rv); attr(PB, 'xy', 2, 28, 0); attr(PB, 'hz', 2, 28, 8); attr(PB, 'col', 3, 28, 16);
          gl.drawArrays(gl.TRIANGLES, 0, rCount);
        }
        if (tCount && hasTex) {
          gl.useProgram(PT.p); common(PT, p);
          gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(p.alpha >= 0.999);
          gl.uniform4f(PT.u.box, box[0], box[1], box[2], 0); gl.uniform1f(PT.u.alpha, p.alpha); gl.uniform1f(PT.u.dk, p.dark ? 1 : 0);
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(PT.u.tex, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, tv); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ti);
          var la = gl.getAttribLocation(PT.p, 'a'), lg = gl.getAttribLocation(PT.p, 'g');
          gl.enableVertexAttribArray(la); gl.vertexAttribPointer(la, 3, gl.FLOAT, false, 20, 0);
          gl.enableVertexAttribArray(lg); gl.vertexAttribPointer(lg, 2, gl.FLOAT, false, 20, 12);
          gl.drawElements(gl.TRIANGLES, tCount, gl.UNSIGNED_SHORT, 0);
          gl.depthMask(true);
        }
        // attribute slots are shared between the two programs: switch them off again
        for (var i = 0; i < 4; i++) gl.disableVertexAttribArray(i);
      },
      destroy: function () { var x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); },
    };
    return api;
  }
  function pointInPoly(x, y, pts) {
    var c = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }

  window.campusBuildingTypes = BUILDING_TYPES;
  window.campusSurfaceTypes = SURFACE_TYPES;

  /**
   * Shortest route on the map's road network.
   *   campusRoute(data, {lat, lng}, {lat, lng}, 'walk' | 'car') -> { coords: [[lat, lng]…], meters, minutes } | null
   * walk: every road and footpath, both ways (4.8 km/h). car: main roads and streets only, one-way streets respected
   * (main roads 50 km/h, streets 30 km/h). Start/end snap to the nearest usable road.
   */
  var routeCache = { data: null, g: {} };
  function routeGraph(data, mode) {
    if (routeCache.data !== data) routeCache = { data: data, g: {} };
    if (routeCache.g[mode]) return routeCache.g[mode];
    var net = data.network || { nodes: [], edges: [] }, c0 = data.center || { lat: 33.539, lng: -5.1063 };
    var mLng = 111320 * Math.cos((c0.lat * Math.PI) / 180), P = function (p) { return [(p[1] - c0.lng) * mLng, (p[0] - c0.lat) * M_LAT]; };
    var adj = {}, edges = [];
    var SPEED = mode === 'car' ? { primary: 50, street: 30 } : { primary: 4.8, street: 4.8, path: 4.8 };
    net.edges.forEach(function (e) {
      if (!SPEED[e.kind] || !e.coords || e.coords.length < 2) return;
      if (e.restricted || (mode !== 'car' && e.noFoot)) return;
      var pts = e.coords.map(P), len = 0;
      for (var i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      var sec = len / (SPEED[e.kind] / 3.6), E = { e: e, pts: pts, len: len, sec: sec, fwdOnly: mode === 'car' && !!e.oneway };
      edges.push(E);
      (adj[e.from] = adj[e.from] || []).push({ to: e.to, E: E, rev: false });
      if (!E.fwdOnly) (adj[e.to] = adj[e.to] || []).push({ to: e.from, E: E, rev: true });
    });
    return (routeCache.g[mode] = { adj: adj, edges: edges, P: P, mLng: mLng, c0: c0 });
  }
  function snapToRoad(G, p) {
    var best = null;
    G.edges.forEach(function (E) {
      for (var i = 0; i < E.pts.length - 1; i++) {
        var a = E.pts[i], b = E.pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
        var t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
        var q = [a[0] + t * dx, a[1] + t * dy], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!best || d < best.d) best = { d: d, E: E, i: i, q: q };
      }
    });
    if (!best) return null;
    var E = best.E, before = 0;   // distance along the edge to the snapped point
    for (var k = 0; k < best.i; k++) before += Math.hypot(E.pts[k + 1][0] - E.pts[k][0], E.pts[k + 1][1] - E.pts[k][1]);
    before += Math.hypot(best.q[0] - E.pts[best.i][0], best.q[1] - E.pts[best.i][1]);
    best.f = E.len ? before / E.len : 0;
    return best;
  }
  window.campusRoute = function (data, from, to, mode) {
    mode = mode === 'car' ? 'car' : 'walk';
    var G = routeGraph(data, mode), A = snapToRoad(G, G.P([from.lat, from.lng])), B = snapToRoad(G, G.P([to.lat, to.lng]));
    if (!A || !B) return null;
    var cost = function (E, frac) { return (mode === 'car' ? E.sec : E.len) * frac; };
    // virtual start "S" and end "T" on their edges
    var dist = { S: 0 }, prev = {}, heap = [[0, 'S']], done = {};
    var push = function (d, n) { heap.push([d, n]); var i = heap.length - 1; while (i > 0) { var p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; } };
    var pop = function () { var top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; var i = 0; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m; } } return top; };
    var relax = function (u, v, d, how) { if (dist[v] === undefined || d < dist[v]) { dist[v] = d; prev[v] = { u: u, how: how }; push(d, v); } };
    heap = []; push(0, 'S');
    var startEdges = function () {   // from S along its edge to either end
      relax('S', A.E.e.to, cost(A.E, 1 - A.f), { E: A.E, from: A.f, to: 1 });
      if (!A.E.fwdOnly) relax('S', A.E.e.from, cost(A.E, A.f), { E: A.E, from: A.f, to: 0 });
      if (A.E === B.E && (B.f >= A.f || !A.E.fwdOnly)) relax('S', 'T', cost(A.E, Math.abs(B.f - A.f)), { E: A.E, from: A.f, to: B.f });
    };
    var first = true;
    while (heap.length) {
      var top = pop(), d = top[0], u = top[1];
      if (done[u]) continue; done[u] = true;
      if (u === 'T') break;
      if (first) { first = false; startEdges(); continue; }
      (G.adj[u] || []).forEach(function (a) { relax(u, a.to, d + cost(a.E, 1), { E: a.E, from: a.rev ? 1 : 0, to: a.rev ? 0 : 1 }); });
      if (String(u) === String(B.E.e.from)) relax(u, 'T', d + cost(B.E, B.f), { E: B.E, from: 0, to: B.f });
      if (String(u) === String(B.E.e.to) && !B.E.fwdOnly) relax(u, 'T', d + cost(B.E, 1 - B.f), { E: B.E, from: 1, to: B.f });
    }
    if (dist.T === undefined) return null;
    // rebuild the line
    var part = function (E, f0, f1) {
      var out = [], L = E.len, acc = 0, at = function (f) { var t = f * L, s = 0; for (var i = 0; i < E.pts.length - 1; i++) { var seg = Math.hypot(E.pts[i + 1][0] - E.pts[i][0], E.pts[i + 1][1] - E.pts[i][1]); if (s + seg >= t || i === E.pts.length - 2) { var k = seg ? (t - s) / seg : 0; return [E.pts[i][0] + (E.pts[i + 1][0] - E.pts[i][0]) * k, E.pts[i][1] + (E.pts[i + 1][1] - E.pts[i][1]) * k]; } s += seg; } return E.pts[E.pts.length - 1]; };
      out.push(at(f0));
      for (var i = 1; i < E.pts.length - 1; i++) { acc += Math.hypot(E.pts[i][0] - E.pts[i - 1][0], E.pts[i][1] - E.pts[i - 1][1]); var f = L ? acc / L : 0; if ((f > Math.min(f0, f1)) && (f < Math.max(f0, f1))) out.push(E.pts[i]); }
      if (f1 < f0) { var mid = out.slice(1).reverse(); out = [out[0]].concat(mid); }
      out.push(at(f1));
      return out;
    };
    var chain = [], n = 'T', meters = 0, secs = 0;
    while (n !== 'S') { var pv = prev[n]; chain.unshift(pv.how); n = pv.u; }
    var pts = [];
    chain.forEach(function (h) { var seg = part(h.E, h.from, h.to); pts = pts.length ? pts.concat(seg.slice(1)) : seg; var fr = Math.abs(h.to - h.from); meters += h.E.len * fr; secs += h.E.sec * fr; });
    var walkTo = A.d + B.d;   // to/from the road
    meters += walkTo; secs += walkTo / (4.8 / 3.6);
    var toLL = function (p) { return [G.c0.lat + p[1] / M_LAT, G.c0.lng + p[0] / G.mLng]; };
    return { coords: [[from.lat, from.lng]].concat(pts.map(toLL), [[to.lat, to.lng]]), meters: Math.round(meters), minutes: Math.max(1, Math.round(secs / 60)), mode: mode };
  };

  /**
   * campusRouter — shortest routes on the map network with four algorithms (same graph, same answers):
   *   'dijkstra'  textbook Dijkstra (binary heap)
   *   'astar'     A* with the straight-line distance (or time at top speed) as heuristic
   *   'bidir'     bidirectional Dijkstra
   *   'ch'        Contraction Hierarchies (what OSRM / GraphHopper use): a one-off preprocessing adds shortcuts
   *               along a node order; a query is then a tiny bidirectional search that only goes "up" the order.
   * campusRouter.route(data, from, to, mode, algo) -> { coords, meters, minutes, settled, algo } | null
   * campusRouter.benchmark(data, from, to, mode)   -> { results: [{algo, label, ms, settled, meters}], chPrepMs }
   * Start/end snap to the nearest junction usable in that mode (walk: everything; car: roads, one-ways respected).
   */
  var CR = (function () {
    var cache = { data: null, g: {} };
    function Heap() { this.k = []; this.v = []; }
    Heap.prototype.push = function (key, val) {
      var k = this.k, v = this.v, i = k.length; k.push(key); v.push(val);
      while (i > 0) { var p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    };
    Heap.prototype.pop = function () {
      var k = this.k, v = this.v, topV = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
      if (n) {
        var i = 0;
        for (;;) { var l = 2 * i + 1, r = l + 1, m = i, mk = lk;
          if (l < n && k[l] < mk) { m = l; mk = k[l]; } if (r < n && k[r] < mk) { m = r; mk = k[r]; }
          if (m === i) break; k[i] = k[m]; v[i] = v[m]; i = m; }
        k[i] = lk; v[i] = lv;
      }
      return topV;
    };
    Heap.prototype.top = function () { return this.k.length ? this.k[0] : Infinity; };
    Heap.prototype.size = function () { return this.k.length; };

    function graph(data, mode) {
      if (cache.data !== data) cache = { data: data, g: {} };
      if (cache.g[mode]) return cache.g[mode];
      var net = data.network || { nodes: [], edges: [] }, c0 = data.center || { lat: 33.539, lng: -5.1063 };
      var mLng = 111320 * Math.cos((c0.lat * Math.PI) / 180), P = function (p) { return [(p[1] - c0.lng) * mLng, (p[0] - c0.lat) * M_LAT]; };
      var idx = {}, xy = [], ids = [];
      var node = function (id) { if (idx[id] === undefined) { idx[id] = xy.length; ids.push(id); xy.push(null); } return idx[id]; };
      net.nodes.forEach(function (n) { xy[node(n.id)] = P([n.lat, n.lng]); });
      var SPEED = mode === 'car' ? { primary: 50, street: 30 } : { primary: 4.8, street: 4.8, path: 4.8 };
      var arcs = {};
      // costs are TIMES in both modes and depend on the direction (elevation):
      //   walk: Tobler's hiking function per 10 m (precomputed as e.wf / e.wb), else 4.8 km/h
      //   car : road speed, slowed on climbs (+3 × average uphill grade, at most +60 %)
      var add = function (a, b, w, E, rev) { var k = a + '>' + b, o = arcs[k]; if (!o || w < o.w) arcs[k] = { a: a, b: b, w: w, E: E, rev: rev }; };
      net.edges.forEach(function (e) {
        if (!SPEED[e.kind] || !e.coords || e.coords.length < 2) return;
        if (e.restricted || (mode === 'walk' && e.noFoot)) return;   // military zones, private roads, no-pedestrian roads
        var a = node(e.from), b = node(e.to); if (a === b) return;
        var pts = e.coords.map(P), len = 0;
        for (var i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        var base = len / (SPEED[e.kind] / 3.6), upF = e.up || 0, upB = e.down || 0, L1 = Math.max(len, 1);
        var E = { pts: pts, len: len, upF: upF, upB: upB,
          secF: mode === 'car' ? base * Math.min(1.6, 1 + 3 * upF / L1) : (e.wf || base),
          secB: mode === 'car' ? base * Math.min(1.6, 1 + 3 * upB / L1) : (e.wb || base) };
        if (!xy[a]) xy[a] = pts[0]; if (!xy[b]) xy[b] = pts[pts.length - 1];
        add(a, b, E.secF, E, false); if (!(mode === 'car' && e.oneway)) add(b, a, E.secB, E, true);
      });
      var n = xy.length, fwd = [], bwd = [];
      for (var i = 0; i < n; i++) { fwd.push([]); bwd.push([]); if (!xy[i]) xy[i] = [0, 0]; }
      Object.keys(arcs).forEach(function (k) { var o = arcs[k]; fwd[o.a].push(o.b, o.w); bwd[o.b].push(o.a, o.w); });
      // start/end only snap onto the largest strongly connected part (every junction reaches every other one, one-ways
      // included): stray OSM fragments and one-way dead ends would otherwise make routes impossible. Kosaraju, iterative.
      var order = [], seen = new Uint8Array(n), inMain = new Uint8Array(n);
      for (var r0 = 0; r0 < n; r0++) {
        if (seen[r0]) continue; var st = [r0, 0]; seen[r0] = 1;
        while (st.length) { var u = st[st.length - 2], j = st[st.length - 1], adj = fwd[u];
          if (j < adj.length) { st[st.length - 1] = j + 2; var v = adj[j]; if (!seen[v]) { seen[v] = 1; st.push(v, 0); } }
          else { order.push(u); st.length -= 2; } }
      }
      var comp = new Int32Array(n).fill(-1), sizes = [];
      for (var oi = order.length - 1; oi >= 0; oi--) {
        var s0 = order[oi]; if (comp[s0] >= 0) continue; var c = sizes.length, cnt = 0, stack = [s0]; comp[s0] = c;
        while (stack.length) { var x = stack.pop(); cnt++; var bb = bwd[x]; for (var jj = 0; jj < bb.length; jj += 2) if (comp[bb[jj]] < 0) { comp[bb[jj]] = c; stack.push(bb[jj]); } }
        sizes.push(cnt);
      }
      var big = 0; for (var ci = 1; ci < sizes.length; ci++) if (sizes[ci] > sizes[big]) big = ci;
      for (var q3 = 0; q3 < n; q3++) inMain[q3] = comp[q3] === big ? 1 : 0;
      return (cache.g[mode] = { mode: mode, n: n, xy: xy, fwd: fwd, bwd: bwd, arcs: arcs, P: P, mLng: mLng, c0: c0, vmax: mode === 'car' ? 50 / 3.6 : 6 / 3.6, ch: null, inMain: inMain });
    }
    function snap(G, p) {
      var best = -1, bd = Infinity;
      for (var i = 0; i < G.n; i++) { if (!G.inMain[i]) continue; var d = Math.hypot(G.xy[i][0] - p[0], G.xy[i][1] - p[1]); if (d < bd) { bd = d; best = i; } }
      return best < 0 ? null : { i: best, d: bd };
    }
    function trace(prev, s, t) { var path = [t]; while (path[0] !== s) { var p = prev[path[0]]; if (p < 0) return null; path.unshift(p); } return path; }

    // ---- 1) Dijkstra / 2) A* (same loop; A* adds the heuristic) ----
    function oneWay(G, s, t, astar) {
      var n = G.n, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), done = new Uint8Array(n), h = new Heap(), settled = 0;
      var tx = G.xy[t][0], ty = G.xy[t][1], H = astar ? function (v) { return Math.hypot(G.xy[v][0] - tx, G.xy[v][1] - ty) / G.vmax; } : function () { return 0; };
      dist[s] = 0; h.push(H(s), s);
      while (h.size()) {
        var u = h.pop(); if (done[u]) continue; done[u] = 1; settled++;
        if (u === t) break;
        var a = G.fwd[u];
        for (var j = 0; j < a.length; j += 2) { var v = a[j], d = dist[u] + a[j + 1]; if (d < dist[v]) { dist[v] = d; prev[v] = u; h.push(d + H(v), v); } }
      }
      return dist[t] === Infinity ? null : { path: trace(prev, s, t), cost: dist[t], settled: settled };
    }
    // ---- 3) bidirectional Dijkstra ----
    function bidir(G, s, t) {
      var n = G.n, dF = new Float64Array(n).fill(Infinity), dB = new Float64Array(n).fill(Infinity), pF = new Int32Array(n).fill(-1), pB = new Int32Array(n).fill(-1);
      var sF = new Uint8Array(n), sB = new Uint8Array(n), hF = new Heap(), hB = new Heap(), best = Infinity, meet = -1, settled = 0;
      dF[s] = 0; dB[t] = 0; hF.push(0, s); hB.push(0, t);
      while (hF.size() || hB.size()) {
        if (hF.top() + hB.top() >= best) break;
        var fwdTurn = hF.top() <= hB.top();
        var h = fwdTurn ? hF : hB, D = fwdTurn ? dF : dB, O = fwdTurn ? dB : dF, Pp = fwdTurn ? pF : pB, S = fwdTurn ? sF : sB, adj = fwdTurn ? G.fwd : G.bwd;
        var u = h.pop(); if (S[u]) continue; S[u] = 1; settled++;
        var a = adj[u];
        for (var j = 0; j < a.length; j += 2) {
          var v = a[j], d = D[u] + a[j + 1];
          if (d < D[v]) { D[v] = d; Pp[v] = u; h.push(d, v); }
          if (O[v] < Infinity && d + O[v] < best) { best = d + O[v]; meet = v; }
        }
        if (O[u] < Infinity && D[u] + O[u] < best) { best = D[u] + O[u]; meet = u; }
      }
      if (meet < 0) return null;
      var left = trace(pF, s, meet), right = [meet]; while (right[right.length - 1] !== t) right.push(pB[right[right.length - 1]]);
      return { path: left.concat(right.slice(1)), cost: best, settled: settled };
    }
    // ---- 4) Contraction Hierarchies ----
    function buildCH(G) {
      var t0 = (typeof performance !== 'undefined' ? performance : Date).now(), n = G.n;
      var outM = [], inM = [];
      for (var i = 0; i < n; i++) { outM.push(new Map()); inM.push(new Map()); }
      Object.keys(G.arcs).forEach(function (k) { var o = G.arcs[k]; outM[o.a].set(o.b, { w: o.w, mid: -1 }); inM[o.b].set(o.a, { w: o.w, mid: -1 }); });
      var contracted = new Uint8Array(n), rank = new Int32Array(n), deleted = new Int32Array(n), order = 0;
      // witness search: is there a path u -> w avoiding v that is no longer than the shortcut?
      var wDist = new Float64Array(n).fill(Infinity), touched = [];
      function witness(u, skip, maxW) {
        for (var q = 0; q < touched.length; q++) wDist[touched[q]] = Infinity; touched = [u]; wDist[u] = 0;
        var h = new Heap(), settled = 0; h.push(0, u);
        while (h.size() && settled < 60) {
          var x = h.pop(), dx = wDist[x]; if (dx > maxW) break; settled++;
          outM[x].forEach(function (o, y) {
            if (y === skip || contracted[y]) return;
            var d = dx + o.w; if (d < wDist[y]) { if (wDist[y] === Infinity) touched.push(y); wDist[y] = d; h.push(d, y); }
          });
        }
      }
      function shortcuts(v, apply) {
        var count = 0;
        inM[v].forEach(function (iu, u) {
          if (contracted[u]) return;
          var maxW = 0, targets = [];
          outM[v].forEach(function (ow, w) { if (contracted[w] || w === u) return; var c = iu.w + ow.w; targets.push([w, c]); if (c > maxW) maxW = c; });
          if (!targets.length) return;
          witness(u, v, maxW);
          targets.forEach(function (tg) {
            if (wDist[tg[0]] <= tg[1]) return;   // a witness path exists: no shortcut needed
            count++;
            if (apply) { var ex = outM[u].get(tg[0]); if (!ex || tg[1] < ex.w) { outM[u].set(tg[0], { w: tg[1], mid: v }); inM[tg[0]].set(u, { w: tg[1], mid: v }); } }
          });
        });
        return count;
      }
      function prio(v) {
        var deg = 0; inM[v].forEach(function (o, u) { if (!contracted[u]) deg++; }); outM[v].forEach(function (o, w) { if (!contracted[w]) deg++; });
        return shortcuts(v, false) - deg + deleted[v];   // edge difference + "deleted neighbours" (spreads contraction evenly)
      }
      var pq = new Heap();
      for (var v0 = 0; v0 < n; v0++) pq.push(prio(v0), v0);
      var shortcutsAdded = 0;
      while (pq.size()) {
        var v = pq.pop(); if (contracted[v]) continue;
        var p = prio(v);
        if (pq.size() && p > pq.top()) { pq.push(p, v); continue; }   // lazy update
        shortcutsAdded += shortcuts(v, true);
        contracted[v] = 1; rank[v] = order++;
        inM[v].forEach(function (o, u) { deleted[u]++; }); outM[v].forEach(function (o, w) { deleted[w]++; });
      }
      // query graphs: forward goes up the order; backward goes up on reversed edges
      var up = [], dn = [];
      for (var a = 0; a < n; a++) { up.push([]); dn.push([]); }
      for (var u = 0; u < n; u++) outM[u].forEach(function (o, w) { if (rank[w] > rank[u]) up[u].push(w, o.w); else dn[w].push(u, o.w); });
      var ms = (typeof performance !== 'undefined' ? performance : Date).now() - t0;
      return { up: up, dn: dn, outM: outM, rank: rank, prepMs: ms, shortcuts: shortcutsAdded };
    }
    function chQuery(G, s, t) {
      var C = G.ch || (G.ch = buildCH(G)), n = G.n;
      var dF = new Float64Array(n).fill(Infinity), dB = new Float64Array(n).fill(Infinity), pF = new Int32Array(n).fill(-1), pB = new Int32Array(n).fill(-1);
      var sF = new Uint8Array(n), sB = new Uint8Array(n), hF = new Heap(), hB = new Heap(), best = Infinity, meet = -1, settled = 0;
      dF[s] = 0; dB[t] = 0; hF.push(0, s); hB.push(0, t);
      while (hF.size() || hB.size()) {
        if (hF.top() >= best && hB.top() >= best) break;
        var fwdTurn = hB.top() >= best || (hF.top() < best && hF.top() <= hB.top());
        var h = fwdTurn ? hF : hB, D = fwdTurn ? dF : dB, O = fwdTurn ? dB : dF, Pp = fwdTurn ? pF : pB, S = fwdTurn ? sF : sB, adj = fwdTurn ? C.up : C.dn;
        var u = h.pop(); if (S[u]) continue; S[u] = 1; settled++;
        if (O[u] < Infinity && D[u] + O[u] < best) { best = D[u] + O[u]; meet = u; }
        var a = adj[u];
        for (var j = 0; j < a.length; j += 2) { var v = a[j], d = D[u] + a[j + 1]; if (d < D[v]) { D[v] = d; Pp[v] = u; h.push(d, v); } }
      }
      if (meet < 0) return null;
      var left = trace(pF, s, meet), right = [meet]; while (right[right.length - 1] !== t) right.push(pB[right[right.length - 1]]);
      var hops = left.concat(right.slice(1)), path = [hops[0]];
      var unpack = function (a, b) { var o = C.outM[a].get(b); if (!o || o.mid < 0) { path.push(b); return; } unpack(a, o.mid); unpack(o.mid, b); };
      for (var k = 0; k < hops.length - 1; k++) unpack(hops[k], hops[k + 1]);
      return { path: path, cost: best, settled: settled };
    }
    var ALGOS = { dijkstra: function (G, s, t) { return oneWay(G, s, t, false); }, astar: function (G, s, t) { return oneWay(G, s, t, true); }, bidir: bidir, ch: chQuery };
    var LABEL = { dijkstra: 'Dijkstra', astar: 'A* (straight-line heuristic)', bidir: 'Bidirectional Dijkstra', ch: 'Contraction Hierarchies (OSRM)' };
    function ends(data, from, to, mode) {
      var G = graph(data, mode === 'car' ? 'car' : 'walk'), A = snap(G, G.P([from.lat, from.lng])), B = snap(G, G.P([to.lat, to.lng]));
      return A && B ? { G: G, A: A, B: B } : null;
    }
    function toRoute(G, r, A, B, from, to, algo) {
      var pts = [], meters = 0, secs = 0, climb = 0;
      for (var k = 0; k < r.path.length - 1; k++) {
        var o = G.arcs[r.path[k] + '>' + r.path[k + 1]]; if (!o) continue;
        var seg = o.rev ? o.E.pts.slice().reverse() : o.E.pts;
        pts = pts.length ? pts.concat(seg.slice(1)) : seg.slice(); meters += o.E.len;
        secs += o.rev ? o.E.secB : o.E.secF; climb += o.rev ? o.E.upB : o.E.upF;
      }
      var walk = A.d + B.d; meters += walk; secs += walk / (4.8 / 3.6);
      var toLL = function (p) { return [G.c0.lat + p[1] / M_LAT, G.c0.lng + p[0] / G.mLng]; };
      return { coords: [[from.lat, from.lng]].concat(pts.map(toLL), [[to.lat, to.lng]]), meters: Math.round(meters), minutes: Math.max(1, Math.round(secs / 60)), climb: Math.round(climb), settled: r.settled, algo: algo, mode: G.mode };
    }
    var now = function () { return (typeof performance !== 'undefined' ? performance : Date).now(); };
    return {
      algorithms: LABEL,
      /** build the graphs + Contraction Hierarchies up front (so the first route is as fast as the others) */
      prepare: function (data) { ['walk', 'car'].forEach(function (md) { var G = graph(data, md); if (!G.ch) G.ch = buildCH(G); }); },
      route: function (data, from, to, mode, algo) {
        algo = ALGOS[algo] ? algo : 'ch';
        var e = ends(data, from, to, mode); if (!e) return null;
        var r = e.A.i === e.B.i ? { path: [e.A.i], cost: 0, settled: 1 } : ALGOS[algo](e.G, e.A.i, e.B.i);
        return r ? toRoute(e.G, r, e.A, e.B, from, to, algo) : null;
      },
      benchmark: function (data, from, to, mode) {
        var e = ends(data, from, to, mode); if (!e) return null;
        var t0 = now(); if (!e.G.ch) e.G.ch = buildCH(e.G); var prep = e.G.ch.prepMs || now() - t0;
        var results = Object.keys(ALGOS).map(function (k) {
          var r = ALGOS[k](e.G, e.A.i, e.B.i), runs = 0, t = now();   // repeat for ≥ 60 ms so tiny times are measurable
          while (now() - t < 60 || runs < 5) { ALGOS[k](e.G, e.A.i, e.B.i); runs++; }
          var ms = (now() - t) / runs, rr = r ? toRoute(e.G, r, e.A, e.B, from, to, k) : null;
          return { algo: k, label: LABEL[k], ms: ms, settled: r ? r.settled : 0, meters: rr ? rr.meters : null, runs: runs };
        });
        return { results: results, chPrepMs: prep, chShortcuts: e.G.ch.shortcuts, nodes: e.G.n };
      },
    };
  })();
  window.campusRouter = CR;

  window.mountCampus3D = function (canvas, data, opts) {
    opts = opts || {};
    var mctx = canvas.getContext('2d'), ctx = mctx;
    var cache = document.createElement('canvas'), cctx = cache.getContext('2d'), version = 0, lastKey = '';   // frame cache (top layer)
    // layers above the ground canvas: smooth terrain shading on the GPU, then buildings / labels / overlays
    var glc = document.createElement('canvas'), top = document.createElement('canvas'), tctx = top.getContext('2d');
    [glc, top].forEach(function (c) { c.style.position = 'fixed'; c.style.pointerEvents = 'none'; c.setAttribute('aria-hidden', 'true'); });
    if (canvas.parentNode) { canvas.parentNode.insertBefore(top, canvas.nextSibling); canvas.parentNode.insertBefore(glc, top); }
    var TG = makeSceneGL(glc);   // null when WebGL is not available: everything is drawn in 2D as before
    var glState = {}, terrainVer = 0, groundCanvas = null;
    var groundSize = TG && TG.maxTex >= 8192 ? 4096 : 2048;   // fixed per device: quality changes never rebuild the ground image
    var prewarmT = 0;
    /** build the GPU scene while the page is idle, so switching to 3D finds it ready (no spike) */
    function prewarm() {
      if (!TG || prewarmT) return;
      var run = function () { prewarmT = 0; if (!destroyed && world && world.E) syncGL(); };
      prewarmT = window.requestIdleCallback ? requestIdleCallback(run, { timeout: 1500 }) : setTimeout(run, 400);
    }
    /** the map's ground (lawns, plazas, sports, parking, roads, paths, campus edge) drawn top-down for the GPU terrain */
    function buildGround(size) {
      var E = world.E, x0 = E.x0, yT = E.y0, side = Math.max((E.cols - 1) * E.dx, (E.rows - 1) * E.dy);
      var cv = groundCanvas || (groundCanvas = document.createElement('canvas')); cv.width = cv.height = size;
      var g = cv.getContext('2d'), k = size / side;
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = theme.bg; g.fillRect(0, 0, size, size);
      g.setTransform(k, 0, 0, -k, -x0 * k, yT * k);   // world metres → texture pixels (north up)
      g.lineJoin = 'round'; g.lineCap = 'round';
      var trace = function (r, close) { if (!r.length) return; g.moveTo(r[0][0], r[0][1]); for (var i = 1; i < r.length; i++) g.lineTo(r[i][0], r[i][1]); if (close) g.closePath(); };
      var fillL = function (list, col) { if (!list.length) return; g.fillStyle = col; g.beginPath(); list.forEach(function (r) { trace(r, true); }); g.fill(); };
      var strokeL = function (list, col, w, dash) { if (!list.length) return; g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash || []); g.beginPath(); list.forEach(function (r) { trace(r, false); }); g.stroke(); g.setLineDash([]); };
      if (world.boundary.length) fillL([world.boundary], theme.campus);
      fillL(world.townBuildings, theme.town); fillL(world.green, theme.green); fillL(world.water, theme.water); strokeL(world.waterways, theme.waterway, 3);
      var dk = theme === THEMES.dark;
      world.surfaces.forEach(function (r) { var ty = SURFACE_TYPES.filter(function (t) { return t.id === r.type; })[0] || SURFACE_TYPES[0]; fillL([r], dk ? ty.dark : ty.light); });
      fillL(world.pitches, theme.pitch); fillL(world.parking, theme.parking);
      strokeL(world.paths, 'rgba(0,0,0,0.16)', 2.6);   // soft shadow along footpaths
      strokeL(world.streets, 'rgba(0,0,0,0.22)', 8.4); strokeL(world.roads, 'rgba(0,0,0,0.22)', 10.6);   // and along roads
      strokeL(world.streets, 'rgba(0,0,0,0.18)', 6.6); strokeL(world.roads, 'rgba(0,0,0,0.18)', 8.8);
      if (world.boundary.length) { g.strokeStyle = theme.boundary; g.lineWidth = 1.2; g.setLineDash([5, 5]); g.beginPath(); trace(world.boundary, true); g.stroke(); g.setLineDash([]); }
      return { canvas: cv, x0: x0, yT: yT, side: side };
    }
    /** upload to the GPU only what changed: terrain heights, the ground image, the building meshes */
    function syncGL() {
      var E = world.E, size = groundSize, sameWorld = glState.world === world;
      if (!sameWorld || glState.tver !== terrainVer) TG.uploadTerrain(E);
      if (!sameWorld || glState.theme !== theme || glState.size !== size) TG.uploadGround(buildGround(size));
      if (!sameWorld || glState.theme !== theme || glState.tver !== terrainVer) {
        var c3 = function (h) { return hexRgb(h); }, dk = theme === THEMES.dark, mul = function (c, f) { return c.map(function (x) { return Math.min(1, x * f); }); };
        TG.uploadRoads([
          { lines: world.paths, width: 1.4, lift: 0.14, top: c3(theme.path), side: mul(c3(theme.path), 0.55), dash: 2.2 },
          { lines: world.streets, width: 5.4, lift: 0.28, top: c3(theme.street), side: dk ? mul(c3(theme.street), 0.45) : mul(c3(theme.roadCase), 0.8) },
          { lines: world.roads, width: 7.2, lift: 0.34, top: c3(theme.road), side: dk ? mul(c3(theme.road), 0.45) : mul(c3(theme.roadCase), 0.75) },
        ], E);
      }
      if (!sameWorld || glState.theme !== theme || glState.tver !== terrainVer || glState.sel !== selectedId || glState.hov !== hoverId) TG.uploadBuildings(world.buildings, E, theme, selectedId, hoverId);
      glState = { world: world, theme: theme, tver: terrainVer, size: size, sel: selectedId, hov: hoverId };
    }
    var theme = THEMES[opts.dark ? 'dark' : 'light'];
    var selectedId = opts.selectedId || null;
    var me = null;
    var W = 0, H = 0, dpr = 1;
    var world;
    var cam = { x: 0, y: 0, z: 1, min: 0.5, max: 14, bearing: 0, pitch: 0.8 };
    var roam = false;
    var dirty = true, raf = 0, destroyed = false;

    // ---------- data → local metres (x east, y north) ----------
    function build(d) {
      var lat0 = d.center ? d.center.lat : 33.539, lng0 = d.center ? d.center.lng : -5.1063;
      var mLng = 111320 * Math.cos((lat0 * Math.PI) / 180);
      var P = function (p) { return [(p[1] - lng0) * mLng, (p[0] - lat0) * M_LAT]; };
      var rings = function (list) { return (list || []).map(function (r) { return r.map(P); }); };
      if (!d.roads && d.network) {   // road layers derived from the network (the API sends the network only)
        var lay = { primary: [], street: [], path: [] };
        d.network.edges.forEach(function (e) { if (lay[e.kind]) lay[e.kind].push(e.coords); });
        d = Object.assign({}, d, { roads: lay.primary, streets: lay.street, paths: lay.path });
      }
      var w = {
        P: P,
        unP: function (x, y) { return { lat: lat0 + y / M_LAT, lng: lng0 + x / mLng }; },
        boundary: d.boundary ? d.boundary.map(P) : [],
        green: rings(d.green), water: rings(d.water), pitches: rings(d.pitches), parking: rings(d.parking),
        roads: rings(d.roads), streets: rings(d.streets), paths: rings(d.paths),
        surfaces: (d.surfaces || []).map(function (sf) { var r = sf.ring.map(P); r.type = sf.type; return r; }),
        restricted: (d.restricted || []).map(function (z) { var r = z.ring.map(P); r.kind = z.kind; r.name = z.name; return r; }),
        oneways: ((d.network && d.network.edges) || []).filter(function (e) { return e.oneway && e.kind !== 'path'; }).map(function (e) { return e.coords.map(P); }),
        closedRoads: ((d.network && d.network.edges) || []).filter(function (e) { return e.restricted || e.noFoot; }).map(function (e) { var r = e.coords.map(P); r.all = !!e.restricted; return r; }),
        townBuildings: rings(d.townBuildings), waterways: (d.waterways || []).map(function (wy) { return wy.coords.map(P); }),
        places: (d.places || []).map(function (pl) { var p = P([pl.lat, pl.lng]); return { name: pl.name, kind: pl.kind, rank: pl.rank || 6, x: p[0], y: p[1] }; }),
        route: null,
        buildings: (d.buildings || []).map(function (b) {
          var pts = b.ring.map(P), cx = 0, cy = 0;
          pts.forEach(function (p) { cx += p[0]; cy += p[1]; });
          var area = 0;
          for (var i = 0; i < pts.length; i++) { var a = pts[i], c = pts[(i + 1) % pts.length]; area += a[0] * c[1] - c[0] * a[1]; }
          return { id: b.id, name: b.name, number: b.number || null, kind: b.kind || 'ACADEMIC', h: Math.max(1, b.levels || 2) * 3.2, pts: pts, c: [cx / pts.length, cy / pts.length], ccw: area > 0 };
        }),
        spots: (d.spots || []).map(function (s) { var p = P([s.lat, s.lng]); return { id: s.id, name: s.name, icon: s.icon, color: s.color, x: p[0], y: p[1] }; }),
      };
      w.E = null;
      if (d.elevation && d.elevation.grid) {
        var ev = d.elevation, nw = P([ev.bbox.n, ev.bbox.w]), se = P([ev.bbox.s, ev.bbox.e]);
        var E = { x0: nw[0], y0: nw[1], dx: (se[0] - nw[0]) / (ev.cols - 1), dy: (nw[1] - se[1]) / (ev.rows - 1), rows: ev.rows, cols: ev.cols, g: ev.grid };
        var at = function (r, c) { return E.g[Math.min(E.rows - 1, Math.max(0, r)) * E.cols + Math.min(E.cols - 1, Math.max(0, c))]; };
        E.raw = function (x, y) {
          var fc = (x - E.x0) / E.dx, fr = (E.y0 - y) / E.dy, c = Math.floor(fc), r = Math.floor(fr), a = fc - c, b2 = fr - r;
          return at(r, c) * (1 - a) * (1 - b2) + at(r, c + 1) * a * (1 - b2) + at(r + 1, c) * (1 - a) * b2 + at(r + 1, c + 1) * a * b2;
        };
        E.base = E.raw(0, 0);
        var az = (315 * Math.PI) / 180, alt = Math.PI / 4, lx = Math.sin(az) * Math.cos(alt), ly = Math.cos(az) * Math.cos(alt), lz = Math.sin(alt);
        E.lods = {};
        E.cellsAt = function (k) {   // terrain cells k×k grid cells wide (built on first use)
          if (E.lods[k]) return E.lods[k];
          var out = [], DX = E.dx * k, DY = E.dy * k;
          for (var r = 0; r < E.rows - 1; r += k) for (var c = 0; c < E.cols - 1; c += k) {
            var r1 = Math.min(E.rows - 1, r + k), c1 = Math.min(E.cols - 1, c + k), w = (c1 - c) * E.dx, hgt = (r1 - r) * E.dy;
            var zx = ((at(r, c1) + at(r1, c1)) - (at(r, c) + at(r1, c))) / (2 * w);
            var zy = ((at(r, c) + at(r, c1)) - (at(r1, c) + at(r1, c1))) / (2 * hgt);
            var x = E.x0 + c * E.dx, y = E.y0 - r * E.dy;
            out.push({ pts: [[x, y], [x + w, y], [x + w, y - hgt], [x, y - hgt]], c: [x + w / 2, y - hgt / 2], shade: (-zx * lx - zy * ly + lz) / Math.hypot(zx, zy, 1) });
          }
          return (E.lods[k] = out);
        };
        E.makeBitmap = function () {   // flat-view hill shading image (also rebuilt after landscaping)
          if (typeof document === 'undefined') return;
          var cv = E.bitmap || document.createElement('canvas'); cv.width = E.cols; cv.height = E.rows;
          var cx2 = cv.getContext('2d'), img = cx2.createImageData(E.cols, E.rows);
          for (var rr = 0; rr < E.rows; rr++) for (var cc = 0; cc < E.cols; cc++) {
            var gx = (at(rr, cc + 1) - at(rr, cc - 1)) / (2 * E.dx), gy = (at(rr - 1, cc) - at(rr + 1, cc)) / (2 * E.dy);
            var sh = (-gx * lx - gy * ly + lz) / Math.hypot(gx, gy, 1) - 0.72, o = (rr * E.cols + cc) * 4;
            if (sh < 0) { img.data[o + 3] = Math.min(255, -sh * 420); } else { img.data[o] = 255; img.data[o + 1] = 250; img.data[o + 2] = 235; img.data[o + 3] = Math.min(255, sh * 260); }
          }
          cx2.putImageData(img, 0, 0); E.bitmap = cv;
        };
        E.makeBitmap();
        w.E = E;
      }
      w.computeBases = function () { w.buildings.forEach(function (b) {
        if (!w.E) { b.base = 0; return; }
        var hi = w.E.raw(b.c[0], b.c[1]);
        for (var i = 0; i < b.pts.length; i++) {   // corners and edge midpoints
          var p = b.pts[i], q = b.pts[(i + 1) % b.pts.length];
          hi = Math.max(hi, w.E.raw(p[0], p[1]), w.E.raw((p[0] + q[0]) / 2, (p[1] + q[1]) / 2));
        }
        b.base = hi - w.E.base;
      }); };
      w.computeBases();
      var xs = [], ys = [];
      (w.boundary.length ? w.boundary : [].concat.apply([], w.buildings.map(function (b) { return b.pts; }))).forEach(function (p) { xs.push(p[0]); ys.push(p[1]); });
      w.bounds = xs.length ? [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)] : [-300, -300, 300, 300];
      // bounding box per line/area (skip what is off screen) and the extent of everything (town included)
      var ext = w.bounds.slice();
      ['green', 'water', 'pitches', 'parking', 'roads', 'streets', 'paths', 'townBuildings', 'waterways', 'surfaces', 'restricted', 'oneways'].forEach(function (k) {
        w[k].forEach(function (r) {
          var a = Infinity, b = Infinity, c = -Infinity, e = -Infinity;
          for (var i = 0; i < r.length; i++) { var p = r[i]; if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > e) e = p[1]; }
          r.bb = [a, b, c, e];
          if (a < ext[0]) ext[0] = a; if (b < ext[1]) ext[1] = b; if (c > ext[2]) ext[2] = c; if (e > ext[3]) ext[3] = e;
        });
      });
      w.extent = ext;
      return w;
    }

    // ---------- camera ----------
    // terrain height exaggeration in 3D (opts.exaggeration, default ×3 so the hills read clearly)
    function exag() { var x = +opts.exaggeration; return x > 0 ? Math.min(8, x) : 3; }
    var T = 0, K = 1, cb = 1, sb = 0, view = { x0: -1e9, x1: 1e9, y0: -1e9, y1: 1e9 };
    function unprojRaw(X, Y) {
      var k = Math.max(0.3, 1 - 0.45 * T), c = Math.cos(cam.bearing), sn = Math.sin(cam.bearing);
      var xr = (X - W / 2) / cam.z, yr = -(Y - H / 2) / (cam.z * k);
      return [cam.x + xr * c + yr * sn, cam.y - xr * sn + yr * c];
    }
    function visible(r) {
      var b = r.bb; if (!b) return true;
      if (b[2] < view.x0 || b[0] > view.x1 || b[3] < view.y0 || b[1] > view.y1) return false;
      if (T > 0.05) {   // tilted 3D: the view reaches the horizon — only draw what is reasonably close to the camera
        var dx = Math.max(b[0] - cam.x, 0, cam.x - b[2]), dy = Math.max(b[1] - cam.y, 0, cam.y - b[3]);
        if (dx * dx + dy * dy > view.far * view.far) return false;
      }
      return true;
    }
    function autoTilt() { var t = (cam.z - 1.6) / 2.4; t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }
    function updateCam() {
      T = opts.flat ? 0 : roam ? cam.pitch : autoTilt();   // flat = top-down (editing)
      if (!roam && world && world.bounds) {   // only Al Akhawayn is 3D: away from the campus the map eases back to flat 2D
        var bb = world.bounds, ox = Math.max(bb[0] - cam.x, 0, cam.x - bb[2]), oy = Math.max(bb[1] - cam.y, 0, cam.y - bb[3]), out = Math.hypot(ox, oy);
        T *= Math.max(0, Math.min(1, 1 - (out - 60) / 160));
      }
      if (world) { // visible area in world metres (for skipping off-screen lines/areas)
        var c1 = unprojRaw(0, -H * 0.6), c2 = unprojRaw(W, -H * 0.6), c3 = unprojRaw(0, H), c4 = unprojRaw(W, H), mg = 60 / Math.max(cam.z, 0.01);
        view.x0 = Math.min(c1[0], c2[0], c3[0], c4[0]) - mg; view.x1 = Math.max(c1[0], c2[0], c3[0], c4[0]) + mg;
        view.y0 = Math.min(c1[1], c2[1], c3[1], c4[1]) - mg; view.y1 = Math.max(c1[1], c2[1], c3[1], c4[1]) + mg;
        view.far = Math.max(350, (2.4 * Math.max(W, H)) / Math.max(cam.z, 0.01));
      }
      K = Math.max(0.3, 1 - 0.45 * T);
      cb = Math.cos(cam.bearing); sb = Math.sin(cam.bearing);
    }
    function terrainOn() { return !!(world.E && opts.terrain !== false); }
    function ze(x, y) { return terrainOn() ? (world.E.raw(x, y) - world.E.base) * exag() : 0; }
    /** world (x, y, height above ground-or-base) → screen. base given = flat building base, else follows terrain */
    function proj(x, y, h, base) {
      var dx = x - cam.x, dy = y - cam.y;
      var xr = dx * cb - dy * sb, yr = dx * sb + dy * cb;
      var z = (h || 0) + (base == null ? ze(x, y) : base);
      return [W / 2 + xr * cam.z, H / 2 - yr * cam.z * K - z * cam.z * T];
    }
    /** depth along the viewing direction: larger = farther */
    function depth(x, y) { return (x - cam.x) * sb + (y - cam.y) * cb; }
    function unproj(X, Y) {
      var xr = (X - W / 2) / cam.z, yr = -(Y - H / 2) / (cam.z * K);
      return [cam.x + xr * cb + yr * sb, cam.y - xr * sb + yr * cb];
    }
    /** screen → the point on the terrain under it (tilted 3D): refine the flat answer with the ground height there */
    function unprojGround(X, Y) {
      var p = unproj(X, Y);
      if (!terrainOn() || T < 0.02) return p;
      for (var i = 0; i < 8; i++) { var q = unproj(X, Y + ze(p[0], p[1]) * cam.z * T); if (Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) < 0.05) return q; p = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; }
      return p;
    }
    function fit(pad) {
      var b = world.bounds, p = pad == null ? 24 : pad;
      cam.x = (b[0] + b[2]) / 2; cam.y = (b[1] + b[3]) / 2; cam.bearing = 0;
      cam.z = Math.min((W - 2 * p) / Math.max(1, b[2] - b[0]), (H - 2 * p) / Math.max(1, b[3] - b[1]));
      var ex = world.extent || b, span = Math.max(ex[2] - ex[0], ex[3] - ex[1]) / Math.max(1, Math.max(b[2] - b[0], b[3] - b[1]));
      cam.min = cam.z * Math.min(0.6, 0.9 / Math.max(1, span)); cam.max = Math.max(cam.z * 16, 10);
      clampPan();
    }
    function clampPan() {
      var b = world.extent || world.bounds, m = 200;
      cam.x = Math.min(b[2] + m, Math.max(b[0] - m, cam.x));
      cam.y = Math.min(b[3] + m, Math.max(b[1] - m, cam.y));
    }

    // ---------- drawing helpers ----------
    function path(pts, h, base, close) {
      ctx.beginPath();
      for (var i = 0; i < pts.length; i++) {
        var s = proj(pts[i][0], pts[i][1], h, base);
        if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]);
      }
      if (close) ctx.closePath();
    }
    function addPath(pts, close) {
      for (var i = 0; i < pts.length; i++) { var s = proj(pts[i][0], pts[i][1], 0); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }
      if (close) ctx.closePath();
    }
    function fillAll(list, color) { ctx.fillStyle = color; list.forEach(function (r) { if (!visible(r)) return; ctx.beginPath(); addPath(r, true); ctx.fill(); }); }
    function strokeAll(list, color, width, dash) {   // one path per style: much faster with the whole town
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []);
      ctx.beginPath(); list.forEach(function (r) { if (visible(r)) addPath(r, false); }); ctx.stroke();
      ctx.setLineDash([]);
    }
    var shadeCache = {}, shadeTheme = null;
    function shadeLevel(lv) { if (shadeTheme !== theme) { shadeCache = {}; shadeTheme = theme; } return shadeCache[lv] || (shadeCache[lv] = shade(theme.bg, Math.max(0.55, 1 - lv / 16 * 0.45))); }
    var stats = { ms: 0, lod: 1, quality: 0 };
    // adaptive quality (slow computers): the renderer watches its own frame time and steps detail down / up
    var QUALITY = [
      { maxCells: 2500, overlay: true, shadows: true, scale: 1 },      // full
      { maxCells: 1200, overlay: true, shadows: true, scale: 1 },
      { maxCells: 700, overlay: false, shadows: false, scale: 0.85 },
      { maxCells: 400, overlay: false, shadows: false, scale: 0.7 },   // weakest machines
    ];
    var qLevel = opts.quality != null ? opts.quality : 0, qAuto = opts.quality == null, qEma = 0, qCount = 0, Q = QUALITY[qLevel];
    function adaptQuality(ms) {
      if (!qAuto) return;
      qEma = qEma ? qEma * 0.85 + ms * 0.15 : ms; qCount++;
      if (qCount < 12) return;   // decide every dozen full frames, with hysteresis
      var next = qLevel;
      if (qEma > 22 && qLevel < QUALITY.length - 1) next = qLevel + 1;
      else if (qEma < 7 && qLevel > 0) next = qLevel - 1;
      qCount = 0;
      if (next !== qLevel) { qLevel = next; Q = QUALITY[qLevel]; stats.quality = qLevel; qEma = 0; resize(); }
    }
    function onScreen(x, y, r) { var s = proj(x, y, 0); var m = r * cam.z + 150; return s[0] > -m && s[0] < W + m && s[1] > -m - 300 && s[1] < H + m; }

    function draw() {
      raf = 0;
      if (!dirty || destroyed) return;
      dirty = false;
      var tDraw = performance.now();
      updateCam();
      // redraw the map only if the camera or the data changed; otherwise reuse the cached frame (editor overlays, brush, hover)
      var key = cam.x + '|' + cam.y + '|' + cam.z + '|' + cam.bearing + '|' + T + '|' + W + '|' + H + '|' + dpr + '|' + version, needBase = key !== lastKey;
      if (needBase) {
      lastKey = key; ctx = mctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = theme.bg; ctx.fillRect(0, 0, W, H);
      if (T > 0.6) { // a hint of sky at the horizon when looking far
        var g = ctx.createLinearGradient(0, 0, 0, H * 0.45);
        g.addColorStop(0, theme.sky); g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = Math.min(1, (T - 0.6) * 2); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H * 0.45); ctx.globalAlpha = 1;
      }
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      var tOn = terrainOn();

      // Terrain surface (back to front) so hills hide what's behind them
      var cells = null;
      if (tOn && T > 0.02 && !TG) {
        // level of detail: coarser grid when cells get tiny on screen, or when too many would be visible (wide tilted views)
        var lod = 1; while (lod < 8 && world.E.dx * lod * cam.z < 7) lod *= 2;
        for (;;) {
          var all = world.E.cellsAt(lod), m = 40 * lod; cells = [];
          for (var ci = 0; ci < all.length; ci++) if (onScreen(all[ci].c[0], all[ci].c[1], m)) cells.push(all[ci]);
          if (cells.length <= Q.maxCells || lod >= 8) break;
          lod *= 2;
        }
        stats.lod = lod; stats.cells = cells.length;
        for (var di = 0; di < cells.length; di++) cells[di].dk = depth(cells[di].c[0], cells[di].c[1]);   // depth once per cell, not per comparison
        cells.sort(function (a, b) { return b.dk - a.dk; });
        // back to front (hills hide what is behind them); neighbours with the same shade go into one path → far fewer fills
        var curLv = null, run = null, flush = function () { if (run) { ctx.fillStyle = curLv; ctx.fill(run); ctx.strokeStyle = curLv; ctx.lineWidth = 0.8; ctx.stroke(run); } };
        cells.forEach(function (cell) {
          var d = cell.shade - 0.72, lv = d < 0 ? Math.round(-d * 0.9 / 0.45 * 16) : 0;
          var col = lv ? shadeLevel(lv) : theme.bg;
          if (col !== curLv) { flush(); curLv = col; run = new Path2D(); }
          var q = cell.pts; for (var i = 0; i < 4; i++) { var sp = proj(q[i][0], q[i][1], 0); if (i) run.lineTo(sp[0], sp[1]); else run.moveTo(sp[0], sp[1]); } run.closePath();
        });
        flush();
      }
      if (world.boundary.length) { ctx.fillStyle = theme.campus; path(world.boundary, 0, null, true); ctx.fill(); }
      if (world.townBuildings.length && cam.z > 0.35) {   // town: flat outlines only, no 3D
        ctx.fillStyle = theme.town; ctx.beginPath(); world.townBuildings.forEach(function (r) { if (visible(r)) addPath(r, true); }); ctx.fill();
        if (cam.z > 1.2) { ctx.strokeStyle = theme.townEdge; ctx.lineWidth = 0.8; ctx.stroke(); }
      }
      fillAll(world.green, theme.green); fillAll(world.water, theme.water);
      strokeAll(world.waterways, theme.waterway, Math.max(1.2, Math.min(4, cam.z * 1.5)));
      // painted ground surfaces: colour, plus a texture that moves and scales with the map when zoomed in
      if (world.surfaces.length) {
        var darkT = theme === THEMES.dark, o0 = proj(0, 0, 0, 0), ps = Math.max(0.5, Math.min(2.5, cam.z / 2.2));
        world.surfaces.forEach(function (r) {
          if (!visible(r)) return;
          var ty = SURFACE_TYPES.filter(function (t) { return t.id === r.type; })[0] || SURFACE_TYPES[0];
          ctx.beginPath(); addPath(r, true); ctx.fillStyle = darkT ? ty.dark : ty.light; ctx.fill();
          var pat = null;   // minimalist: plain colours only (textures switched off)
          if (pat) {
            if (pat.setTransform && typeof DOMMatrix !== 'undefined') pat.setTransform(new DOMMatrix([ps * Math.cos(cam.bearing), -ps * Math.sin(cam.bearing), ps * Math.sin(cam.bearing), ps * Math.cos(cam.bearing), o0[0], o0[1]]));
            ctx.fillStyle = pat; ctx.fill();
          }
        });
      } fillAll(world.pitches, theme.pitch); fillAll(world.parking, theme.parking);
      if (tOn && T > 0.02 && cells && Q.overlay) {   // 3D: light & shadow over the ground colours, so hills (and landscaping) read on campus too
        var fade = Math.min(1, (T - 0.02) / 0.2), dk = theme === THEMES.dark;
        var buckets = {};   // batched by shade level: a handful of fills instead of thousands
        cells.forEach(function (cell) {
          var d = cell.shade - 0.72, lv = d < 0 ? -Math.min(12, Math.round(-d * 1.3 / 0.5 * 12)) : Math.min(6, Math.round(Math.min(1, d * (dk ? 0.5 : 0.9) / (dk ? 0.16 : 0.28)) * 6));
          if (!lv) return;
          var p = buckets[lv] || (buckets[lv] = new Path2D()), q = cell.pts;
          for (var i = 0; i < q.length; i++) { var sp = proj(q[i][0], q[i][1], 0); if (i) p.lineTo(sp[0], sp[1]); else p.moveTo(sp[0], sp[1]); }
          p.closePath();
        });
        Object.keys(buckets).forEach(function (k) {
          var lv = +k;
          ctx.fillStyle = lv < 0 ? 'rgba(0,0,0,' + (-lv / 12 * 0.5 * fade).toFixed(3) + ')' : 'rgba(255,248,225,' + (lv / 6 * (dk ? 0.16 : 0.28) * fade).toFixed(3) + ')';
          ctx.fill(buckets[k]);
        });
      }
      if (tOn && T < 0.15 && world.E.bitmap) { // flat view: smooth hillshade image, mapped with the camera's rotation/scale
        var E0 = world.E;
        var p0 = proj(E0.x0 - E0.dx / 2, E0.y0 + E0.dy / 2, 0, 0), p1 = proj(E0.x0 + E0.dx * (E0.cols - 0.5), E0.y0 + E0.dy / 2, 0, 0), p2 = proj(E0.x0 - E0.dx / 2, E0.y0 - E0.dy * (E0.rows - 0.5), 0, 0);
        ctx.save(); ctx.globalAlpha = (1 - T / 0.15) * theme.shadeAlpha * Math.max(0, Math.min(1, (cam.z - 0.55) / 0.5));   // fades out when you zoom out over the town ctx.imageSmoothingEnabled = true;
        ctx.setTransform(dpr * (p1[0] - p0[0]) / E0.cols, dpr * (p1[1] - p0[1]) / E0.cols, dpr * (p2[0] - p0[0]) / E0.rows, dpr * (p2[1] - p0[1]) / E0.rows, dpr * p0[0], dpr * p0[1]);
        ctx.drawImage(E0.bitmap, 0, 0);
        ctx.restore();
      }
      var zw = Math.max(0.6, Math.min(2.2, cam.z / 2)), Z = cam.z * (1 - 0.35 * T);   // px per metre (narrower when tilted)
      var wPrimary = Math.max(1.6, 7.2 * Z), wStreet = Math.max(1.1, 5.4 * Z), wPath = Math.max(0.7, 1.8 * Z);
      strokeAll(world.paths, theme.path, wPath, [Math.max(2, 2.5 * zw), Math.max(2, 2.5 * zw)]);
      strokeAll(world.streets, theme.roadCase, wStreet + 1.2); strokeAll(world.roads, theme.roadCase, wPrimary + 1.4);
      strokeAll(world.streets, theme.street, wStreet); strokeAll(world.roads, theme.road, wPrimary);
      if (world.boundary.length) { ctx.strokeStyle = theme.boundary; ctx.lineWidth = 1.6; ctx.setLineDash([6, 6]); path(world.boundary, 0, null, true); ctx.stroke(); ctx.setLineDash([]); }
      // one-way streets: small arrows in the allowed direction when zoomed in
      var arrowFade = Math.max(0, Math.min(1, (cam.z - 1.6) / 0.4)) * Math.max(0, Math.min(1, (0.3 - T) / 0.12));
      if (arrowFade > 0.02) {
        ctx.fillStyle = theme === THEMES.dark ? 'rgba(230,240,235,' + (0.55 * arrowFade).toFixed(3) + ')' : 'rgba(40,60,50,' + (0.5 * arrowFade).toFixed(3) + ')';
        world.oneways.forEach(function (r) {
          if (!visible(r)) return;
          var acc = 0, next = 14 / cam.z;
          for (var i = 1; i < r.length; i++) {
            var a = r[i - 1], b = r[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
            while (acc + L >= next) {
              var t = (next - acc) / L, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, p = proj(x, y, 0), q = proj(x + (b[0] - a[0]) / L, y + (b[1] - a[1]) / L, 0);
              var ang = Math.atan2(q[1] - p[1], q[0] - p[0]), s2 = 3.2;
              ctx.beginPath(); ctx.moveTo(p[0] + Math.cos(ang) * s2 * 1.4, p[1] + Math.sin(ang) * s2 * 1.4);
              ctx.lineTo(p[0] + Math.cos(ang + 2.5) * s2, p[1] + Math.sin(ang + 2.5) * s2); ctx.lineTo(p[0] + Math.cos(ang - 2.5) * s2, p[1] + Math.sin(ang - 2.5) * s2); ctx.closePath(); ctx.fill();
              next += 60 / cam.z;
            }
            acc += L;
          }
        });
      }
      // no-go zones (military etc.) + closed roads — shown only when switched on (routes avoid them either way)
      // ---- GPU: smooth terrain light & shadow over the ground ----
      var glScene = !!(TG && tOn && T > 0.02 && world.E);   // tilted 3D on the GPU: solid ground + buildings with real depth
      if (TG) {
        if (glScene) {
          syncGL();
          var ga = opts.groundOpacity == null ? 1 : Math.max(0.15, Math.min(1, +opts.groundOpacity));
          TG.draw({ x: cam.x, y: cam.y, cb: cb, sb: sb, z: cam.z * dpr, K: K, T: T, ex: exag(), base: world.E.base, W: W * dpr, H: H * dpr, alpha: ga, dark: theme === THEMES.dark });
        } else TG.clear();
      }
      // ---- top layer (cached): restricted zones, route, buildings, labels ----
      ctx = cctx; cctx.setTransform(1, 0, 0, 1, 0, 0); cctx.clearRect(0, 0, cache.width, cache.height); cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (opts.showRestricted) world.closedRoads.forEach(function (r) {
        if (!visible(r)) return;
        ctx.strokeStyle = r.all ? 'rgba(220,38,38,0.9)' : 'rgba(234,88,12,0.9)'; ctx.lineWidth = Math.max(2.5, 4 * zw); ctx.setLineDash([6, 4]);
        ctx.beginPath(); addPath(r, false); ctx.stroke(); ctx.setLineDash([]);
      });
      if (opts.showRestricted) world.restricted.forEach(function (r) {
        if (!visible(r)) return;
        ctx.beginPath(); addPath(r, true); ctx.fillStyle = 'rgba(220,38,38,0.10)'; ctx.fill();
        ctx.strokeStyle = 'rgba(220,38,38,0.65)'; ctx.lineWidth = 1.4; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
        if (cam.z > 0.8) {
          var cx = 0, cy = 0; r.forEach(function (p) { cx += p[0]; cy += p[1]; }); var c3 = proj(cx / r.length, cy / r.length, 0);
          var lab = (r.kind === 'military' ? 'Military area' : 'Restricted area') + ' · no access';
          ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.lineWidth = 3; ctx.strokeStyle = theme.labelHalo; ctx.strokeText(lab, c3[0], c3[1]); ctx.fillStyle = '#dc2626'; ctx.fillText(lab, c3[0], c3[1]);
        }
      });
      if (world.route && world.route.length > 1) {   // shortest route
        ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.strokeStyle = theme.routeCase; ctx.lineWidth = Math.max(5, 7 * zw); ctx.beginPath(); addPath(world.route, false); ctx.stroke();
        ctx.strokeStyle = theme.route; ctx.lineWidth = Math.max(3, 4.5 * zw); ctx.beginPath(); addPath(world.route, false); ctx.stroke();
        [world.route[0], world.route[world.route.length - 1]].forEach(function (p, i) {
          var q = proj(p[0], p[1], 0); ctx.fillStyle = i ? theme.route : '#fff'; ctx.strokeStyle = theme.route; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(q[0], q[1], 6, 0, 7); ctx.fill(); ctx.stroke();
        });
      }

      // Buildings, far to near
      var bs = world.buildings.filter(function (b) { return onScreen(b.c[0], b.c[1], 80); });
      bs.sort(function (a, b) { return depth(b.c[0], b.c[1]) - depth(a.c[0], a.c[1]); });
      if (!glScene) {
      if (T > 0.02 && Q.shadows) {
        ctx.fillStyle = theme.shadow;
        bs.forEach(function (b) {
          var bz = tOn ? b.base * exag() : 0;
          path(b.pts.map(function (p) { return [p[0] + b.h * 0.35 * T, p[1] - b.h * 0.2 * T]; }), 0, bz, true); ctx.fill();
        });
      }
      bs.forEach(function (b) {
        var roof = theme.roof[b.kind] || theme.roof.ACADEMIC, sel = b.id === selectedId, bz = tOn ? b.base * exag() : 0;
        if (T > 0.02) {
          var n = b.pts.length, walls = [];
          for (var k = 0; k < n; k++) {
            var p1 = b.pts[k], p2 = b.pts[(k + 1) % n];
            var nx = b.ccw ? p2[1] - p1[1] : p1[1] - p2[1], ny = b.ccw ? p1[0] - p2[0] : p2[0] - p1[0];
            if (nx * sb + ny * cb > 0) continue; // faces away from the camera
            walls.push([p1, p2, nx / (Math.hypot(nx, ny) || 1)]);
          }
          walls.sort(function (a, c) { return depth((c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2) - depth((a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2); });
          walls.forEach(function (wl) {
            var lit = theme.wallDark + (theme.wallLight - theme.wallDark) * (0.5 + 0.5 * wl[2]);
            var a = proj(wl[0][0], wl[0][1], 0, bz), c = proj(wl[1][0], wl[1][1], 0, bz), d = proj(wl[1][0], wl[1][1], b.h, bz), e = proj(wl[0][0], wl[0][1], b.h, bz);
            if (tOn) {   // foundation: from the ground at each corner up to the floor level (slopes)
              var g1 = proj(wl[0][0], wl[0][1], 0), g2 = proj(wl[1][0], wl[1][1], 0);
              if (Math.abs(g1[1] - a[1]) > 0.5 || Math.abs(g2[1] - c[1]) > 0.5) {
                // same colour as the walls, darkening a touch towards the ground
                var gr = ctx.createLinearGradient((a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (g1[0] + g2[0]) / 2, (g1[1] + g2[1]) / 2);
                gr.addColorStop(0, shade(roof, lit)); gr.addColorStop(1, shade(roof, lit * 0.82));
                ctx.fillStyle = ctx.strokeStyle = gr; ctx.lineWidth = 1;
                ctx.beginPath(); ctx.moveTo(g1[0], g1[1]); ctx.lineTo(g2[0], g2[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(a[0], a[1]); ctx.closePath(); ctx.fill(); ctx.stroke();
              }
            }
            ctx.fillStyle = ctx.strokeStyle = shade(roof, lit); ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.lineTo(e[0], e[1]); ctx.closePath(); ctx.fill(); ctx.stroke();
          });
        }
        var hov = !sel && b.id === hoverId;
        ctx.fillStyle = sel ? shade(roof, 1.32) : hov ? shade(roof, 1.14) : roof;
        path(b.pts, b.h, bz, true); ctx.fill();
        ctx.strokeStyle = sel ? '#8fe0ab' : hov ? 'rgba(255,255,255,0.55)' : theme.edge; ctx.lineWidth = sel ? 2.5 : hov ? 1.4 : 0.8; ctx.stroke();
      });
      }

      // Labels — "39 · Name", "Name" or "Bldg 39"; moved below a meetup pin instead of sitting under it
      var pr = Math.max(7, Math.min(13, 5 + cam.z * 1.4)), pinBoxes = world.spots.map(function (s) {
        var p = proj(s.x, s.y, 0); return [p[0] - pr - 2, p[1] - pr * 3.3 - 2, p[0] + pr + 2, p[1] + 3, p[1]]; });
      var placed = [];
      if (cam.z > (opts.showIds ? 1.2 : 2.2)) {
        ctx.font = '600 ' + Math.round(Math.min(13, 8 + cam.z * 0.8)) + 'px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        // stable labels: names shown last frame keep their place, then bigger buildings — no blinking while the camera turns
        var shownNow = {};
        bs.slice().sort(function (a, c) {
          var la = labelShown[a.id] ? 1 : 0, lc = labelShown[c.id] ? 1 : 0;
          return lc - la || footprint(c) - footprint(a);
        }).forEach(function (b) {
          var text = b.number && b.name ? b.number + ' · ' + b.name : b.name ? b.name : b.number ? 'Bldg ' + b.number : opts.showIds ? b.id : '';
          if (!text) return;
          var s = proj(b.c[0], b.c[1], b.h, tOn ? b.base * exag() : 0), w = ctx.measureText(text).width + 8;
          s = [s[0], s[1]];
          for (var pi = 0; pi < pinBoxes.length; pi++) { var pb = pinBoxes[pi];
            if (s[0] + w / 2 > pb[0] && s[0] - w / 2 < pb[2] && s[1] + 8 > pb[1] && s[1] - 8 < pb[3]) { s[1] = pb[4] + 13; } }
          for (var i = 0; i < placed.length; i++) { var q = placed[i]; if (Math.abs(q[0] - s[0]) < (q[2] + w) / 2 && Math.abs(q[1] - s[1]) < 16) return; }
          placed.push([s[0], s[1], w]); shownNow[b.id] = 1;
          ctx.lineWidth = 3; ctx.strokeStyle = theme.labelHalo; ctx.strokeText(text, s[0], s[1]);
          ctx.fillStyle = theme.label; ctx.fillText(text, s[0], s[1]);
        });
      }

      if (shownNow) labelShown = shownNow;
      // Town place names (outside the campus): towns/districts first, then landmarks, then the rest as you zoom in
      if (world.places.length) {
        var maxRank = cam.z < 0.5 ? 2 : cam.z < 1 ? 3 : cam.z < 2 ? 5 : 6, cbx = world.bounds;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        var tplaced = placed || [];
        world.places.forEach(function (pl) {
          if (pl.rank > maxRank) return;
          if (pl.x > cbx[0] && pl.x < cbx[2] && pl.y > cbx[1] && pl.y < cbx[3]) return;
          if (pl.x < view.x0 || pl.x > view.x1 || pl.y < view.y0 || pl.y > view.y1) return;
          var big = pl.rank <= 2, fs = big ? 15 : pl.rank <= 3 ? 12.5 : 11;
          ctx.font = (big ? '700 ' : pl.rank <= 3 ? '600 ' : '500 ') + fs + 'px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
          var sp = proj(pl.x, pl.y, 0), tw = ctx.measureText(pl.name).width + 8;
          for (var i = 0; i < tplaced.length; i++) { var q = tplaced[i]; if (Math.abs(q[0] - sp[0]) < (q[2] + tw) / 2 && Math.abs(q[1] - sp[1]) < 16) return; }
          tplaced.push([sp[0], sp[1], tw]);
          var ty = sp[1];
          if (!big && pl.kind !== 'place') { ctx.fillStyle = theme.place; ctx.beginPath(); ctx.arc(sp[0], sp[1], 2.5, 0, 7); ctx.fill(); ty = sp[1] - 10; }
          ctx.lineWidth = 3; ctx.strokeStyle = theme.labelHalo; ctx.strokeText(pl.name, sp[0], ty);
          ctx.fillStyle = big || pl.rank <= 3 ? theme.placeMajor : theme.place; ctx.fillText(pl.name, sp[0], ty);
        });
      }

      // Pins
      var r = Math.max(7, Math.min(13, 5 + cam.z * 1.4));
      var spots = world.spots.slice().sort(function (a, b) { return depth(b.x, b.y) - depth(a.x, a.y); });
      if (cam.z < 0.7) spots = [];   // zoomed out over the town: campus pins would only pile up
      spots.forEach(function (s) { if (s.id !== selectedId) drawPin(s, r, false); });
      var selSpot = world.spots.find(function (s) { return s.id === selectedId; });
      if (selSpot) drawPin(selSpot, r, true);

      }
      ctx = tctx;
      tctx.setTransform(1, 0, 0, 1, 0, 0); tctx.clearRect(0, 0, top.width, top.height); tctx.drawImage(cache, 0, 0); tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stats.cached = !needBase; stats.ms = performance.now() - tDraw; stats.frames = (stats.frames || 0) + 1;
      if (needBase && T > 0.02) adaptQuality(stats.ms);   // only 3D frames say anything about the machine
      if (opts.afterDraw) opts.afterDraw(ctx, api);
      if (me) {
        var mp = world.P([me.lat, me.lng]), ms = proj(mp[0], mp[1], 0);
        ctx.fillStyle = 'rgba(37,99,235,0.22)'; ctx.beginPath(); ctx.arc(ms[0], ms[1], 14, 0, 7); ctx.fill();
        ctx.fillStyle = '#2563eb'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(ms[0], ms[1], 6, 0, 7); ctx.fill(); ctx.stroke();
      }
    }
    function drawPin(s, r, sel) {
      // symmetric teardrop: two tangent lines from the tip to a circle, a white disc with the icon centred in it
      var p = proj(s.x, s.y, 0), X = p[0], Y = p[1], R = sel ? r * 1.4 : r, top = Y - R * 2.3;
      var al = Math.acos(R / (Y - top)), a1 = Math.PI / 2 + al, a2 = Math.PI / 2 - al;
      ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.beginPath(); ctx.ellipse(X, Y, R * 0.55, R * 0.2, 0, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X + R * Math.cos(a1), top + R * Math.sin(a1));
      ctx.arc(X, top, R, a1, a2 + Math.PI * 2, false); ctx.closePath();
      ctx.fillStyle = sel ? '#e9a919' : s.color; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1.5, R * 0.16); ctx.lineJoin = 'round'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(X, top, R * 0.66, 0, 7); ctx.fill();
      if (s.icon) { ctx.font = Math.round(R * 0.9) + 'px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.icon, X, top + R * 0.06); }
      if (sel && s.name) {
        ctx.font = '700 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
        var w = ctx.measureText(s.name).width + 14, bx = X - w / 2, by = top - R - 30;
        ctx.fillStyle = theme === THEMES.dark ? '#14271f' : '#ffffff'; ctx.strokeStyle = '#e9a919'; ctx.lineWidth = 1.5;
        ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(bx, by, w, 22, 11); else ctx.rect(bx, by, w, 22); ctx.fill(); ctx.stroke();
        ctx.fillStyle = theme.label; ctx.textBaseline = 'middle'; ctx.fillText(s.name, X, by + 11);
      }
    }
    function invalidate() { version++; requestDraw(); }
    function requestDraw() { dirty = true; if (!raf) raf = requestAnimationFrame(draw); }

    // ---------- size ----------
    var fitted = false;
    function resize() {
      var rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2) * Q.scale;   // lower internal resolution on the weakest machines
      W = rect.width; H = rect.height;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      cache.width = canvas.width; cache.height = canvas.height; lastKey = '';
      top.width = canvas.width; top.height = canvas.height;
      if (TG) TG.resize(canvas.width, canvas.height);
      [glc, top].forEach(function (c) { c.style.left = rect.left + 'px'; c.style.top = rect.top + 'px'; c.style.width = rect.width + 'px'; c.style.height = rect.height + 'px'; });
      if (!fitted) { fit(); fitted = true; focusSelected(false); }
      requestDraw();
    }
    var ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(canvas); else window.addEventListener('resize', resize);

    // ---------- interaction ----------
    function zoomAt(f, X, Y) {
      updateCam();
      var before = unproj(X, Y);
      cam.z = Math.min(cam.max, Math.max(cam.min, cam.z * f));
      updateCam();
      var after = unproj(X, Y);
      cam.x += before[0] - after[0]; cam.y += before[1] - after[1];
      clampPan(); requestDraw();
    }
    function panBy(ddx, ddy) {
      updateCam();
      var xr = -ddx / cam.z, yr = ddy / (cam.z * K);
      cam.x += xr * cb + yr * sb; cam.y += -xr * sb + yr * cb;
      clampPan(); requestDraw();
    }
    function manual() { if (!roam) { cam.pitch = T; roam = true; } }   // city-builder controls: the first rotate/tilt takes over the camera
    function orbit(ddx, ddy) {
      if (opts.flat) { cam.bearing += ddx * 0.006; requestDraw(); return; }
      manual();
      cam.bearing += ddx * 0.006;
      cam.pitch = Math.min(1.35, Math.max(0, cam.pitch + ddy * 0.004));
      requestDraw();
    }
    var pointers = new Map(), start = null, moved = 0, mode = 'pan';
    function local(e) { var r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    canvas.style.touchAction = 'none';
    canvas.addEventListener('contextmenu', function (e) { if (roam || opts.cityControls) e.preventDefault(); });
    canvas.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); });   // no browser auto-scroll on middle click
    canvas.addEventListener('pointerdown', function (e) {
      if (opts.pan === false) return;
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* some pens / touch screens / synthetic events */ }
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 1) {
        start = local(e); moved = 0;
        mode = opts.cityControls ? (e.button === 1 || (e.button === 0 && e.altKey) ? 'orbit' : 'pan')   // middle-drag / Alt+drag rotate & tilt, left/right-drag pan
             : roam && !(e.button === 2 || e.shiftKey) ? 'orbit' : 'pan';
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      var prev = pointers.get(e.pointerId), cur = local(e);
      if (pointers.size === 1) {
        var ddx = cur[0] - prev[0], ddy = cur[1] - prev[1];
        if (mode === 'orbit') orbit(ddx, ddy); else panBy(ddx, ddy);
        moved += Math.abs(ddx) + Math.abs(ddy);
      } else if (pointers.size === 2) {
        var other = null; pointers.forEach(function (v, k) { if (k !== e.pointerId) other = v; });
        var d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]), d1 = Math.hypot(cur[0] - other[0], cur[1] - other[1]);
        if (d0 > 0) zoomAt(d1 / d0, (cur[0] + other[0]) / 2, (cur[1] + other[1]) / 2);
        if (roam) { // two-finger twist rotates
          var a0 = Math.atan2(prev[1] - other[1], prev[0] - other[0]), a1 = Math.atan2(cur[1] - other[1], cur[0] - other[0]);
          cam.bearing += a1 - a0;
        }
        panBy((cur[0] - prev[0]) / 2, (cur[1] - prev[1]) / 2);
        moved += 99;
      }
      pointers.set(e.pointerId, cur);
    });
    function up(e) { if (pointers.size === 1 && moved < 8 && start) tap(start[0], start[1]); pointers.delete(e.pointerId); }
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', function (e) { pointers.delete(e.pointerId); });
    canvas.addEventListener('wheel', function (e) { e.preventDefault(); var p = local(e); zoomAt(Math.exp(-e.deltaY * 0.0015), p[0], p[1]); }, { passive: false });
    canvas.addEventListener('dblclick', function (e) { var p = local(e); zoomAt(2, p[0], p[1]); });

    // keyboard roaming (smooth, frame-based)
    var keys = {}, keyRaf = 0, lastT = 0;
    function onKey(e) {
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (!(roam || opts.cityControls) || opts.flat) { if (e.type === 'keydown') return; }
      if (e.type === 'keydown' && (e.ctrlKey || e.metaKey || e.altKey)) return;
      var k = (e.key || '').toLowerCase();
      if (!/^(w|a|s|d|q|e|r|f|arrowup|arrowdown|arrowleft|arrowright)$/.test(k)) return;
      keys[k] = e.type === 'keydown'; e.preventDefault();
      if (!keyRaf) { lastT = performance.now(); keyRaf = requestAnimationFrame(keyStep); }
    }
    function keyStep(now) {
      var dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
      var speed = 260 / cam.z * dt * 3; // ~constant on-screen speed
      var f = (keys.w || keys.arrowup ? 1 : 0) - (keys.s || keys.arrowdown ? 1 : 0);
      var s = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);
      if (f || s) { cam.x += (s * cb + f * sb) * speed; cam.y += (-s * sb + f * cb) * speed; clampPan(); }
      if (keys.q) cam.bearing -= 1.2 * dt; if (keys.e) cam.bearing += 1.2 * dt;
      if (keys.r || keys.f) manual();
      if (keys.r) cam.pitch = Math.min(1.35, cam.pitch + 0.8 * dt); if (keys.f) cam.pitch = Math.max(0, cam.pitch - 0.8 * dt);
      requestDraw();
      var any = Object.keys(keys).some(function (k) { return keys[k]; });
      keyRaf = any && !destroyed ? requestAnimationFrame(keyStep) : 0;
    }
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey);

    var hoverId = null, hoverRaf = 0, hoverXY = null, labelShown = {};
    function footprint(b) { if (b._fp == null) { var a = 0, p = b.pts; for (var i = 0; i < p.length; i++) { var q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } b._fp = Math.abs(a / 2); } return b._fp; }
    function pickBuilding(X, Y) {
      var bs = world.buildings.slice().sort(function (a, b) { return depth(a.c[0], a.c[1]) - depth(b.c[0], b.c[1]); }); // nearest first
      for (var i = 0; i < bs.length; i++) {
        var b = bs[i], bz = terrainOn() ? b.base * exag() : 0;
        if (pointInPoly(X, Y, b.pts.map(function (p) { return proj(p[0], p[1], b.h, bz); }))) return b.id;
      }
      return null;
    }
    canvas.addEventListener('pointermove', function (e) {   // hover highlight (mouse only, not while dragging)
      if (e.pointerType !== 'mouse' || pointers.size || opts.hover === false) return;
      hoverXY = local(e);
      if (!hoverRaf) hoverRaf = requestAnimationFrame(function () {
        hoverRaf = 0; if (!hoverXY || destroyed) return; updateCam();
        var id = pickBuilding(hoverXY[0], hoverXY[1]);
        if (id !== hoverId) { hoverId = id; canvas.style.cursor = id ? 'pointer' : ''; invalidate(); }
      });
    });
    canvas.addEventListener('pointerleave', function () { hoverXY = null; if (hoverId) { hoverId = null; canvas.style.cursor = ''; invalidate(); } });
    function tap(X, Y) {
      updateCam();
      var r = Math.max(7, Math.min(13, 5 + cam.z * 1.4)) * 1.6, best = null, bd = Infinity;
      world.spots.forEach(function (s) { var p = proj(s.x, s.y, 0), d = Math.min(Math.hypot(p[0] - X, p[1] - r * 2.3 - Y), Math.hypot(p[0] - X, p[1] - r - Y)); if (d < r * 1.4 && d < bd) { bd = d; best = s; } });
      if (best) { selectedId = best.id; invalidate(); if (opts.onSelect) opts.onSelect(best.id, 'spot'); return; }
      var id = pickBuilding(X, Y);
      selectedId = id; invalidate();   // the clicked building lights up; clicking empty ground clears it
      if (opts.onSelect) opts.onSelect(id, id ? 'building' : 'none');
    }
    function focusSelected(animate) {
      var s = world.spots.find(function (q) { return q.id === selectedId; });
      if (!s) return;
      var tz = Math.max(cam.z, Math.min(cam.max, 4.5));
      if (!animate) { cam.x = s.x; cam.y = s.y; cam.z = tz; requestDraw(); return; }
      var fx = cam.x, fy = cam.y, fz = cam.z, t0 = performance.now();
      (function step(now) {
        var t = Math.min(1, (now - t0) / 450), e = t * t * (3 - 2 * t);
        cam.x = fx + (s.x - fx) * e; cam.y = fy + (s.y - fy) * e; cam.z = fz + (tz - fz) * e;
        requestDraw(); if (t < 1 && !destroyed) requestAnimationFrame(step);
      })(t0);
    }
    function animateTo(target, ms) {
      var from = { bearing: cam.bearing, pitch: cam.pitch, z: cam.z }, t0 = performance.now();
      (function step(now) {
        var t = Math.min(1, (now - t0) / (ms || 500)), e = t * t * (3 - 2 * t);
        Object.keys(target).forEach(function (k) { cam[k] = from[k] + (target[k] - from[k]) * e; });
        requestDraw(); if (t < 1 && !destroyed) requestAnimationFrame(step);
      })(t0);
    }

    var api = {
      toLatLng: function (X, Y) { updateCam(); var p = unproj(X, Y); return world.unP(p[0], p[1]); },
      toLatLngGround: function (X, Y) { updateCam(); var p = unprojGround(X, Y); return world.unP(p[0], p[1]); },
      toScreen: function (lat, lng) { var p = world.P([lat, lng]); return proj(p[0], p[1], 0); },
      metersPerPixel: function () { return 1 / cam.z; },
    };
    world = build(data);
    resize();
    prewarm();
    return {
      toLatLng: api.toLatLng,
      toLatLngGround: api.toLatLngGround,
      toScreen: api.toScreen,
      metersPerPixel: api.metersPerPixel,
      redraw: function () { requestDraw(); },
      zoomAt: function (f, X, Y) { zoomAt(f, X, Y); },
      panBy: function (dx, dy) { panBy(dx, dy); },
      setData: function (d) { var r = world && world.route; world = build(d); world.route = r; invalidate(); prewarm(); },
      /** landscaping: the elevation grid was edited in place — refresh only what depends on it */
      refreshTerrain: function () { var E = world.E; if (!E) return; E.lods = {}; E.makeBitmap(); world.computeBases(); terrainVer++; invalidate(); },
      /** draw a route: [[lat, lng], …] or null */
      setRoute: function (coords) { world.route = coords && coords.length > 1 ? coords.map(world.P) : null; invalidate(); },
      select: function (id) { selectedId = id; focusSelected(true); invalidate(); },
      /** highlight a building (or null) without moving the camera */
      highlight: function (id) { selectedId = id; invalidate(); },
      setMe: function (p) { me = p; invalidate(); },
      setDark: function (dark) { theme = THEMES[dark ? 'dark' : 'light']; invalidate(); },
      zoom: function (f) { zoomAt(f, W / 2, H / 2); },
      setOptions: function (o) { for (var k in o) opts[k] = o[k]; invalidate(); },
      /** free 3D camera on/off; entering roam starts from a nice oblique view */
      setRoam: function (on) {
        roam = !!on;
        if (roam) { cam.pitch = Math.max(0.7, autoTilt()); animateTo({ pitch: 0.95, z: Math.max(cam.z, 3) }, 600); }
        requestDraw();
      },
      northUp: function () { animateTo({ bearing: 0 }, 400); },
      orbit: function (dx, dy) { orbit(dx, dy); },
      /** back to the automatic camera, looking straight down, north up */
      topView: function () { if (!roam) { cam.pitch = T; roam = true; } animateTo({ bearing: 0, pitch: 0 }, 450); },
      isManual: function () { return roam; },
      /** last frame: draw time (ms, excluding the editor overlay), frames drawn, terrain level of detail */
      stats: function () { stats.gpu = !!TG; return stats; },
      /** 'auto' (default) or a fixed level 0 (full) … 3 (lightest) */
      setQuality: function (q) { qAuto = q === 'auto'; if (!qAuto) { qLevel = Math.max(0, Math.min(QUALITY.length - 1, q)); Q = QUALITY[qLevel]; stats.quality = qLevel; } resize(); },
      camera: function () { return { x: cam.x, y: cam.y, z: cam.z, bearing: cam.bearing, pitch: T, roam: roam }; },
      reset: function () { roam = false; fit(); requestDraw(); },
      destroy: function () {
        destroyed = true; if (ro) ro.disconnect(); if (raf) cancelAnimationFrame(raf);
        if (TG) TG.destroy(); [glc, top].forEach(function (c) { if (c.parentNode) c.parentNode.removeChild(c); });
        window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey);
      },
    };
  };
})();
