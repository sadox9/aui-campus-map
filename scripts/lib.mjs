// Shared helpers for the repository scripts (Node 20+, no dependencies).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
export const Rules = require(path.join(ROOT, 'app/rules.js'));
export const Elevation = require(path.join(ROOT, 'scripts/elevation.cjs'));
const P = (f) => path.join(ROOT, 'data', f);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** the official map, in the shape the rules work on */
export function loadMap() {
  const map = readJson(P('campus-map.json'));
  const buildings = readJson(P('campus-buildings.json'));
  const boundary = readJson(P('campus-boundary.json')).boundary;
  const elevation = readJson(P('campus-elevation.json'));
  return { map, buildingsFile: buildings, elevationText: JSON.stringify(elevation), data: { network: map.network, buildings: buildings.buildings, surfaces: map.surfaces || [], boundary, elevation } };
}
export function saveMap(loaded, data) {
  loaded.map.network = data.network;
  loaded.map.surfaces = data.surfaces;
  loaded.buildingsFile.buildings = data.buildings;
  fs.writeFileSync(P('campus-map.json'), JSON.stringify(loaded.map));
  fs.writeFileSync(P('campus-buildings.json'), JSON.stringify(loaded.buildingsFile, null, 1));
  if (data.elevation && JSON.stringify(data.elevation) !== loaded.elevationText) fs.writeFileSync(P('campus-elevation.json'), JSON.stringify(data.elevation));
}
/** a proposal file: must look like a map change */
export function readProposal(file) {
  const c = readJson(file);
  const ok = (x) => Array.isArray(x);
  if (!c || c.format !== 1 || !c.ops || !['buildings', 'surfaces'].every((k) => c.ops[k] && ok(c.ops[k].upsert) && ok(c.ops[k].delete)) || !c.ops.roads || !ok(c.ops.roads.add) || !ok(c.ops.roads.remove))
    throw new Error(path.basename(file) + ' is not a valid map change file');
  return c;
}
export const proposalFiles = () => (fs.existsSync(path.join(ROOT, 'proposals')) ? fs.readdirSync(path.join(ROOT, 'proposals')) : [])
  .filter((f) => f.endsWith('.json')).sort().map((f) => path.join(ROOT, 'proposals', f));
