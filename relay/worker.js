/**
 * Proposal relay — a tiny Cloudflare Worker between the website and GitHub.
 *
 * Visitors don't need a GitHub account: the website POSTs their change file here, and the relay (holding a token that
 * can only touch this one repository) opens a review request: branch + proposals/<id>.json + pull request.
 *
 *   POST /propose  { title, note?, name?, summary?, changes }  ->  { number, url }
 *
 * Settings (wrangler.toml [vars] + one secret):
 *   REPO            owner/name of the map repository, e.g. "sadox9/aui-campus-map"
 *   BRANCH          branch the map lives on (default "main")
 *   ALLOWED_ORIGIN  the website's address, e.g. "https://sadox9.github.io" (requests from elsewhere are refused)
 *   GITHUB_TOKEN    secret: fine-grained token with Contents + Pull requests (read & write) on REPO only
 * Optional KV binding RATE: limits each visitor to 5 proposals per hour.
 */
const MAX_BYTES = 512 * 1024;

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = { 'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] || '', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method !== 'POST' || url.pathname !== '/propose') return reply(404, { error: 'Not found' });
    if (allowed.length && !allowed.includes(origin)) return reply(403, { error: 'Proposals can only be sent from the map website.' });

    // ---- input ----
    const text = await req.text();
    if (text.length > MAX_BYTES) return reply(413, { error: 'This proposal is too big — please split it into smaller ones.' });
    let p; try { p = JSON.parse(text); } catch { return reply(400, { error: 'Could not read the proposal.' }); }
    const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/@/g, '@​').trim().slice(0, n);   // no control chars, no @mentions
    const title = clean(p.title, 90), name = clean(p.name, 60), note = String(p.note || '').replace(/@/g, '@​').slice(0, 2000), summary = clean(p.summary, 300);
    const c = p.changes;
    const isList = (x) => Array.isArray(x);
    if (title.length < 4) return reply(400, { error: 'Please describe what you changed.' });
    if (!c || c.format !== 1 || !c.ops || !c.ops.buildings || !c.ops.surfaces || !c.ops.roads
        || ![c.ops.buildings.upsert, c.ops.buildings.delete, c.ops.surfaces.upsert, c.ops.surfaces.delete, c.ops.roads.add, c.ops.roads.remove].every(isList))
      return reply(400, { error: 'This does not look like a map change.' });
    if (c.ops.terrain != null && (typeof c.ops.terrain !== 'object' || !isList(c.ops.terrain.set) || !c.ops.terrain.set.every((x) => isList(x) && x.length === 2 && Number.isInteger(x[0]) && Number.isFinite(x[1]))))
      return reply(400, { error: 'This does not look like a map change.' });
    const terrainN = c.ops.terrain ? c.ops.terrain.set.length : 0;
    const total = c.ops.buildings.upsert.length + c.ops.buildings.delete.length + c.ops.surfaces.upsert.length + c.ops.surfaces.delete.length + c.ops.roads.add.length + c.ops.roads.remove.length + terrainN;
    if (!total) return reply(400, { error: 'There are no changes to propose.' });

    // ---- rate limit (optional KV) ----
    if (env.RATE) {
      const ip = req.headers.get('CF-Connecting-IP') || 'unknown', key = 'r:' + ip + ':' + new Date().toISOString().slice(0, 13);
      const n = +(await env.RATE.get(key)) || 0;
      if (n >= 5) return reply(429, { error: 'You sent several proposals in a short time — please try again in an hour.' });
      await env.RATE.put(key, String(n + 1), { expirationTtl: 3700 });
    }

    // ---- GitHub: branch + file + pull request ----
    const repo = env.REPO, base = env.BRANCH || 'main';
    const gh = async (path, init = {}) => {
      const r = await fetch('https://api.github.com/repos/' + repo + path, { ...init, headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'aui-campus-map-relay', 'X-GitHub-Api-Version': '2022-11-28', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('GitHub ' + r.status + ' on ' + path + ': ' + (j.message || ''));
      return j;
    };
    try {
      const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12) + '-' + crypto.randomUUID().slice(0, 6);
      const head = await gh('/git/ref/heads/' + base);
      await gh('/git/refs', { method: 'POST', body: JSON.stringify({ ref: 'refs/heads/proposal/' + id, sha: head.object.sha }) });
      const file = JSON.stringify({ ...c, proposal: { id, title, name: name || null, note: note || null, received: new Date().toISOString() } }, null, 1);
      const bytes = new TextEncoder().encode(file);
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      await gh('/contents/proposals/' + id + '.json', { method: 'PUT', body: JSON.stringify({ message: 'Proposal: ' + title, content: btoa(bin), branch: 'proposal/' + id }) });
      const body = [
        '**' + (summary || 'Map changes') + '**', '',
        name ? 'Proposed by: ' + name : 'Proposed anonymously', '',
        note ? '> ' + note.split('\n').join('\n> ') : '_No note._', '',
        '---', 'Sent from the community map website. The automatic check below tells you whether it follows the map rules; merging applies it to the map.',
      ].join('\n');
      const pr = await gh('/pulls', { method: 'POST', body: JSON.stringify({ title: 'Map proposal: ' + title, head: 'proposal/' + id, base, body, maintainer_can_modify: true }) });
      await gh('/issues/' + pr.number + '/labels', { method: 'POST', body: JSON.stringify({ labels: ['proposal'] }) }).catch(() => {});
      return reply(200, { number: pr.number, url: pr.html_url });
    } catch (e) {
      console.error(e);
      return reply(502, { error: 'Could not send the proposal right now — please try again later.' });
    }
  },
};
