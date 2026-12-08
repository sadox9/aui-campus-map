# AUI Campus Map — community edition

The open map of **Al Akhawayn University in Ifrane**: buildings, roads, paths, green spaces — in 3D on campus,
with Ifrane around it and walking / driving directions that know the hills and the one-way streets.

**Anyone can improve it from the website — no account, no code.** Open the map, press **✏️ Edit**, change what's
missing or wrong, and press **✉️ Propose**. A maintainer reviews every proposal before it goes on the map.

👉 **Website:** https://sadox9.github.io/aui-campus-map/
👉 **How to contribute:** [CONTRIBUTING.md](CONTRIBUTING.md)

---

## How it works (for maintainers)

```
 website (GitHub Pages)  ──✉️ Propose──▶  relay (Cloudflare Worker)  ──▶  pull request with proposals/<id>.json
                                                                              │  automatic check (map rules) posted on it
                                                                              ▼  you merge  (or close)
                                                    "Apply accepted proposals" merges it into data/ ──▶ website updates
```

| Folder | What's in it |
|---|---|
| `index.html`, `app/` | The website: viewer + editor (plain JavaScript, no build step) |
| `app/rules.js` | The map rules + change files — used by the website **and** the automatic checks |
| `data/` | The map: `campus-map.json` (roads, Ifrane, areas…), `campus-buildings.json`, `campus-boundary.json`, elevation |
| `proposals/` | Incoming change files (one per proposal); emptied automatically after merging |
| `scripts/` | `check.mjs` (rules report), `apply.mjs` (merge accepted proposals), `elevation.cjs` (climb/descent for routing) |
| `relay/` | The Cloudflare Worker that turns "Propose" into a pull request — setup in [relay/README.md](relay/README.md) |
| `.github/workflows/` | Check proposals · apply after merge · publish the website |

**Reviewing:** each proposal is a pull request titled *Map proposal: …* with the contributor's description and an
automatic **Map rules check** comment. To see it on the map, download the proposal file and use **📂 Load** on the website.
Merge to accept; close to decline.

**Map rules** (enforced in the editor and again by the check): only the campus can be edited · new buildings are made of
squares/rectangles (right angles only, the whole building can be rotated) · campus roads never run on top of each other ·
painted areas never overlap (they can share borders) · no building on a road or path · nothing outside the campus.

**Run it locally:** any static server, e.g. `python -m http.server` in this folder, then open http://localhost:8000.
Checks: `node scripts/check.mjs proposals/<file>.json`.

## Data & licences

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the
  [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/); community additions are published under the same licence.
  See [DATA_LICENSE.md](DATA_LICENSE.md).
- Elevation: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (NASA SRTM and others).
- Software: © 2026 sadox9 — [Shared Use License](LICENSE): free to use, change and share non-commercially; ownership stays with the author. Third-party parts: see [NOTICE](NOTICE).
- “Al Akhawayn University”, “AUI” and the AUI logo are trademarks of Al Akhawayn University in Ifrane. This project is not endorsed by the university.
- Using the website means accepting its [Terms of Use](TERMS.md).
