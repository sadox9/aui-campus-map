/*
 * Background thread (a second CPU core) for the heavy work after each edit: comparing your work with the official map
 * (what changed) and checking it against the map rules. Keeps the page smooth while you edit.
 */
/* global CampusRules */
var params = new URL(self.location.href).searchParams;
importScripts('rules.js' + (params.get('v') ? '?v=' + params.get('v') : ''));
var base = null, beforeKeys = null;
function problemsOf(changes) {
  if (!CampusRules.countChanges(changes)) return [];
  if (!beforeKeys) beforeKeys = new Set(CampusRules.problems(base).map(function (p) { return p.key; }));   // the official map's own problems: once
  return CampusRules.check(base, changes, beforeKeys);
}
self.onmessage = function (e) {
  var m = e.data;
  try {
    if (m.type === 'base') { base = m.base; beforeKeys = null; return; }
    if (m.type === 'save') {
      var changes = CampusRules.makeChanges(base, m.doc);
      self.postMessage({ id: m.id, changes: changes, problems: problemsOf(changes) });
    } else if (m.type === 'check') {
      self.postMessage({ id: m.id, changes: m.changes, problems: m.changes ? problemsOf(m.changes) : [] });
    }
  } catch (err) { self.postMessage({ id: m.id, error: String(err && err.message || err) }); }
};
