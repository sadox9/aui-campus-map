# Proposal relay

The website's **✉️ Propose** button sends the visitor's changes here; the relay opens a review request
(a pull request with `proposals/<id>.json`) on the map repository. Visitors never need a GitHub account.

It is a free [Cloudflare Worker](https://developers.cloudflare.com/workers/). One-time setup (maintainer only):

1. **Create a token** on GitHub → Settings → Developer settings → *Fine-grained tokens* → *Generate new token*:
   - Repository access: **only** `aui-campus-map`
   - Permissions: **Contents: Read and write**, **Pull requests: Read and write** (nothing else)
2. **Deploy** (needs a free Cloudflare account; run inside this `relay/` folder):
   ```sh
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN      # paste the token when asked
   npx wrangler deploy                       # prints the relay address, e.g. https://aui-campus-map-relay.<you>.workers.dev
   ```
3. **Switch proposals on** in the website: put that address in `app/config.js` (`relayUrl`) and commit.

Check `wrangler.toml`: `REPO` must be the map repository and `ALLOWED_ORIGIN` the website address
(`https://<owner>.github.io`). Optional: the `RATE` KV namespace limits each visitor to 5 proposals per hour.

The token can only create branches, files and pull requests in this one repository. Nothing reaches the map
until a maintainer merges the pull request.
