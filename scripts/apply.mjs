#!/usr/bin/env node
/**
 * Applies accepted proposals to the map: every file in proposals/ is merged into data/ (in name order), roads get
 * their elevation for routing, and the applied files are removed. Run automatically after a merge.
 *   node scripts/apply.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { Rules, Elevation, loadMap, saveMap, readProposal, proposalFiles } from './lib.mjs';

const files = proposalFiles();
if (!files.length) { console.log('Nothing to apply.'); process.exit(0); }
const loaded = loadMap();
let data = loaded.data;
for (const f of files) {
  const c = readProposal(f);
  const before = Rules.summarize(c, data);
  const res = Rules.applyChanges(data, c);
  data = res.data;
  console.log('applied', path.basename(f) + ':', before, res.warnings.length ? '(' + res.warnings.join('; ') + ')' : '');
  fs.unlinkSync(f);
}
Elevation.setOverride(data.elevation);
const n = Elevation.annotate(data.network.edges);
console.log('elevation for', n, 'roads');
const left = Rules.problems(data);
if (left.length) console.warn('note: the map now has', left.length, 'rule problem(s):', [...new Set(left.map((p) => p.rule))].join(', '));
saveMap(loaded, data);
console.log('map updated:', data.buildings.length, 'buildings,', data.network.edges.length, 'roads,', data.surfaces.length, 'areas');
