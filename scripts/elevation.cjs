/**
 * Elevation for routing (all of Ifrane).
 *   node scripts/elevation.cjs [--rebuild]                 -> builds data/ifrane-dem.json (if missing) and annotates the map network
 *   require('./route_elevation.cjs').annotate(edges)       -> used by the editor server on every save
 *
 * Each road gets: up / down (metres climbed / descended walking it from `from` to `to`) and
 * wf / wb (walking seconds forward / backward, Tobler's hiking function on 10 m steps:
 * speed = 6·e^(−3.5·|slope + 0.05|) km/h — fastest on a gentle downhill, slow on steep slopes either way).
 * Source: AWS Terrain Tiles (Terrarium; NASA SRTM and others), no API key.
 */
const fs = require('fs');
const path = require('path');
const DEM_FILE = path.join(__dirname, '../data/ifrane-dem.json');
const BBOX = { s: 33.500, w: -5.145, n: 33.556, e: -5.075 };   // Ifrane + margin
const Z = 15, STEP = 15;

let dem = null;
function loadDem() {
  if (!dem && fs.existsSync(DEM_FILE)) dem = JSON.parse(fs.readFileSync(DEM_FILE, 'utf8'));
  return dem;
}
let override = null;   // the campus terrain (reshaped by landscaping) is used inside its own area
function setOverride(grid) { override = grid && grid.grid ? grid : null; }
function sampleGrid(d, lat, lng) {
  const fc = ((lng - d.bbox.w) / (d.bbox.e - d.bbox.w)) * (d.cols - 1), fr = ((d.bbox.n - lat) / (d.bbox.n - d.bbox.s)) * (d.rows - 1);
  const c = Math.max(0, Math.min(d.cols - 2, Math.floor(fc))), r = Math.max(0, Math.min(d.rows - 2, Math.floor(fr))), a = Math.min(1, Math.max(0, fc - c)), b = Math.min(1, Math.max(0, fr - r));
  const g = (rr, cc) => d.grid[rr * d.cols + cc];
  return g(r, c) * (1 - a) * (1 - b) + g(r, c + 1) * a * (1 - b) + g(r + 1, c) * (1 - a) * b + g(r + 1, c + 1) * a * b;
}
function elevAt(lat, lng) {
  if (override && lat <= override.bbox.n && lat >= override.bbox.s && lng >= override.bbox.w && lng <= override.bbox.e) return sampleGrid(override, lat, lng);
  const d = loadDem(); if (!d) return null;
  const fc = ((lng - d.bbox.w) / (d.bbox.e - d.bbox.w)) * (d.cols - 1), fr = ((d.bbox.n - lat) / (d.bbox.n - d.bbox.s)) * (d.rows - 1);
  const c = Math.max(0, Math.min(d.cols - 2, Math.floor(fc))), r = Math.max(0, Math.min(d.rows - 2, Math.floor(fr))), a = Math.min(1, Math.max(0, fc - c)), b = Math.min(1, Math.max(0, fr - r));
  const g = (rr, cc) => d.grid[rr * d.cols + cc];
  return g(r, c) * (1 - a) * (1 - b) + g(r, c + 1) * a * (1 - b) + g(r + 1, c) * (1 - a) * b + g(r + 1, c + 1) * a * b;
}
const tobler = (slope) => (6 * Math.exp(-3.5 * Math.abs(slope + 0.05))) / 3.6;   // m/s
/** add up / down / wf / wb to each road (in place); returns how many were annotated */
function annotate(edges) {
  if (!loadDem()) return 0;
  let n = 0;
  for (const e of edges) {
    const c = e.coords; if (!c || c.length < 2) continue;
    // resample every ~10 m
    const pts = [];
    for (let i = 1; i < c.length; i++) {
      const dy = (c[i][0] - c[i - 1][0]) * 110574, dx = (c[i][1] - c[i - 1][1]) * 111320 * Math.cos((c[i][0] * Math.PI) / 180), L = Math.hypot(dx, dy), k = Math.max(1, Math.ceil(L / 10));
      for (let j = i === 1 ? 0 : 1; j <= k; j++) pts.push([c[i - 1][0] + ((c[i][0] - c[i - 1][0]) * j) / k, c[i - 1][1] + ((c[i][1] - c[i - 1][1]) * j) / k, L / k]);
    }
    let up = 0, down = 0, wf = 0, wb = 0, prev = elevAt(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const z = elevAt(pts[i][0], pts[i][1]), dz = z - prev, run = pts[i][2] || 0.01;
      if (dz > 0) up += dz; else down -= dz;
      wf += run / tobler(dz / run); wb += run / tobler(-dz / run);
      prev = z;
    }
    e.up = Math.round(up * 10) / 10; e.down = Math.round(down * 10) / 10; e.wf = Math.round(wf * 10) / 10; e.wb = Math.round(wb * 10) / 10;
    n++;
  }
  return n;
}

async function buildDem() {
  let sharp; try { sharp = require('sharp'); } catch { throw new Error('Rebuilding the elevation needs the sharp package: npm i sharp'); }
  const tx = (lng) => ((lng + 180) / 360) * 2 ** Z;
  const ty = (lat) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** Z; };
  const x0 = Math.floor(tx(BBOX.w)), x1 = Math.floor(tx(BBOX.e)), y0 = Math.floor(ty(BBOX.n)), y1 = Math.floor(ty(BBOX.s));
  const tiles = new Map();
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`);
    if (!r.ok) throw new Error(`tile ${x}/${y}: ${r.status}`);
    const { data, info } = await sharp(Buffer.from(await r.arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    tiles.set(`${x}/${y}`, { data, w: info.width });
  }
  const sample = (lat, lng) => {
    const fx = tx(lng), fy = ty(lat), px = (fx - Math.floor(fx)) * 256, py = (fy - Math.floor(fy)) * 256, t = tiles.get(`${Math.floor(fx)}/${Math.floor(fy)}`);
    const at = (u, v) => { u = Math.min(255, Math.max(0, u)); v = Math.min(255, Math.max(0, v)); const i = (v * t.w + u) * 3; return t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768; };
    const u = Math.floor(px - 0.5), v = Math.floor(py - 0.5), a = px - 0.5 - u, b = py - 0.5 - v;
    return at(u, v) * (1 - a) * (1 - b) + at(u + 1, v) * a * (1 - b) + at(u, v + 1) * (1 - a) * b + at(u + 1, v + 1) * a * b;
  };
  const mLng = 111320 * Math.cos((((BBOX.s + BBOX.n) / 2) * Math.PI) / 180);
  const cols = Math.round(((BBOX.e - BBOX.w) * mLng) / STEP) + 1, rows = Math.round(((BBOX.n - BBOX.s) * 110574) / STEP) + 1;
  let grid = [];
  for (let r = 0; r < rows; r++) { const lat = BBOX.n - (r / (rows - 1)) * (BBOX.n - BBOX.s); for (let c = 0; c < cols; c++) grid.push(sample(lat, BBOX.w + (c / (cols - 1)) * (BBOX.e - BBOX.w))); }
  for (let pass = 0; pass < 2; pass++) {   // SRTM is ~30 m data: smooth the terracing
    const src = grid.slice();
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { let s = 0, n = 0; for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) { s += src[rr * cols + cc]; n++; } } grid[r * cols + c] = s / n; }
  }
  grid = grid.map((v) => Math.round(v * 10) / 10);
  fs.writeFileSync(DEM_FILE, JSON.stringify({ attribution: 'Elevation: AWS Terrain Tiles (NASA SRTM and others)', bbox: BBOX, rows, cols, step: STEP, grid }));
  dem = null;
  return { rows, cols, tiles: tiles.size, min: grid.reduce((a, v) => Math.min(a, v), Infinity), max: grid.reduce((a, v) => Math.max(a, v), -Infinity) };
}

module.exports = { annotate, elevAt, setOverride };

if (require.main === module) (async () => {
  if (!fs.existsSync(DEM_FILE) || process.argv.includes('--rebuild')) { const r = await buildDem(); console.log(`ifrane-dem.json: ${r.rows}×${r.cols} samples every ${STEP} m from ${r.tiles} tiles, ${r.min.toFixed(0)}–${r.max.toFixed(0)} m`); }
  const MAP = path.join(__dirname, '../data/campus-map.json');
  const m = JSON.parse(fs.readFileSync(MAP, 'utf8'));
  const n = annotate(m.network.edges);
  fs.writeFileSync(MAP, JSON.stringify(m));
  const steep = m.network.edges.filter((e) => e.up + e.down > 0).map((e) => { let L = 0; for (let i = 1; i < e.coords.length; i++) L += Math.hypot((e.coords[i][0] - e.coords[i - 1][0]) * 110574, (e.coords[i][1] - e.coords[i - 1][1]) * 92800); return Math.max(e.up, e.down) / Math.max(L, 1); });
  console.log(`${n} roads annotated with climb/descent and walking times · steepest average grade ${(steep.reduce((a, v) => Math.max(a, v), 0) * 100).toFixed(0)} % · roads steeper than 8 %: ${steep.filter((g) => g > 0.08).length}`);
})().catch((e) => { console.error(e); process.exit(1); });
