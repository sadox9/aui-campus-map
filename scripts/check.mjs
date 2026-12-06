#!/usr/bin/env node
/**
 * Checks proposals against the map rules and prints a report (Markdown) for the review page.
 *   node scripts/check.mjs [proposal files…]          (default: every file in proposals/)
 *   --changed-files=<list.txt>  also fail if the proposal touches anything outside proposals/
 * Exit code 1 when a proposal would break a rule.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Rules, loadMap, readProposal, proposalFiles, ROOT } from './lib.mjs';

const args = process.argv.slice(2);
const changedList = args.find((a) => a.startsWith('--changed-files='));
let files = args.filter((a) => !a.startsWith('--')).map((f) => path.resolve(ROOT, f));
if (!files.length) files = proposalFiles();
const out = ['## 🗺️ Map rules check', ''];
let failed = false;

if (changedList) {
  const changed = fs.readFileSync(changedList.split('=')[1], 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  const other = changed.filter((f) => !f.startsWith('proposals/'));
  if (other.length) { failed = true; out.push('❌ **This proposal also changes files outside `proposals/`** — only map change files can be proposed:', '', ...other.map((f) => '- `' + f + '`'), ''); }
}
if (!files.length) out.push('No map change files in this proposal.');
const { data } = loadMap();
for (const f of files) {
  let c;
  try { c = readProposal(f); } catch (e) { failed = true; out.push('❌ ' + e.message, ''); continue; }
  const title = c.proposal && c.proposal.title ? ' — ' + c.proposal.title : '';
  const problems = Rules.check(data, c);
  out.push('### `' + path.basename(f) + '`' + title, '', '**' + Rules.summarize(c, data) + '**', '');
  if (!problems.length) out.push('✅ Follows all the map rules.', '');
  else {
    failed = true;
    out.push('❌ ' + problems.length + ' problem(s):', '');
    problems.slice(0, 30).forEach((p) => out.push('- ' + p.message + (p.where ? ` ([view](https://www.openstreetmap.org/?mlat=${p.where[0]}&mlon=${p.where[1]}#map=19/${p.where[0]}/${p.where[1]}))` : '')));
    out.push('');
  }
}
out.push(failed ? '_Please fix the problems above (or ask the contributor to) before merging._' : '_Merging this applies it to the map automatically._');
console.log(out.join('\n'));
process.exit(failed ? 1 : 0);
