# Cloud phone v2.1.0 — verification

Date: 2026-12-06 (Asia/Shanghai).

## Change from the local release

The cloud entry is `index.cloud.js`. It has no loopback URL, local proxy, Node runtime or extension requirement on the user's device. Model listing posts to the current Tavern host's `/api/backends/chat-completions/status`; generation posts to its `/generate` route. Both use the selected phone profile and fresh host CSRF/session credentials. GitHub only serves static code.

The unchanged upstream phone artifact is backed up under `upstream/index.original.js`. Its SHA-256 is `4114f63d851b1c4b96c0be8faf629c98d90675b39027d18d9f5cc5836244581d`. Existing `index.tavern.js` is preserved in the GitHub repository.

## Tests

Run `node build.cjs` then `npm test`. Tests execute the actual generated model-loader, selection handlers and chat function; runtime tests mock the Tavern server. They cover true model IDs, model-list formats, HTTP and embedded errors, CSRF rotation, relay and profile changes, stale/concurrent responses, SSE parsing, user Stop signals and error redaction.

The upstream model GET was verified during local development and returned two actual model IDs; the original upstream OPTIONS returned 403 without the required CORS response headers. These earlier observations identify the browser-direct problem, not a live test through the user's cloud host.

## Publication checks

The publisher scans an explicit allowlist for credential patterns before creating Git blobs. The GitHub token is supplied only through a temporary process environment variable. The script adds an atomic non-force commit and a version tag; it does not change repository visibility or overwrite the legacy entry.

After publishing, the public HTTPS script is fetched and compared byte-for-byte with the local release. The final GitHub commit and deployment status are recorded in local `publish/publish-result.json`; no credentials are recorded there.

## Remaining boundary

The user's actual cloud Tavern URL/session has not been supplied. End-to-end mounting, server egress and a real paid generation in that host have not been exercised. The cloud host must expose the standard custom OpenAI-compatible status and generation routes. Original Tavern Helper/Vue/lodash/YAML dependencies remain; third-party images/fonts/music remain network resources.
