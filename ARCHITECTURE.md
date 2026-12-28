# GhostRun runtime

## Request flow

```mermaid
flowchart TD
  A[Browser] --> B[Main orchestrator]
  B --> C[Intent understanding]
  C --> D[Profile and budget]
  B --> E[Network discovery]
  E --> F[Approved PrintHub network]
  E --> G[Approved QuickBind network]
  F --> H[PrintHub read bridge]
  G --> I[QuickBind read bridge]
  B --> J[Comparison and decision]
  J --> K[Budget ranking]
```

The graph describes available delegations. The model chooses calls. The separate comparison button uses a deterministic path through the same provider bridges. It only accepts positive integer INR quotes marked synthetic and matching the requested provider. A failed partner is listed separately. Ties preserve both names.

The build takes the pinned upstream runtime unchanged, including its license, and emits three independent static folders. Each publishes `agent-manifest.json`, `links.json`, a portable network definition, and an action bridge. GhostRun imports only the two configured partner networks by default. The runtime obtains the model route from the caller. Never put keys in a manifest, source file or URL.

## Team interfaces

- **AgentLens** can subscribe to `window.addEventListener('ghostrun:event', ({detail}) => …)`. Each detail contains a string `type` and Unix milliseconds `time`. Examples include `model.request`, `model.denied` and `printhub.quote`. This stream omits messages and credentials. Treat raw runtime traces as private.
- **ConsentGate** can extend `site/core.js` at the structured context and outbound message checks. The current adapter wraps compiled model clients, including linked networks. Recheck the internal compile hook on runtime upgrades. Pickup omits locality. Locality adds a fictional district while keeping pickup pricing. Delivery uses a synthetic estimate. Full addresses remain disabled. The prototype has no production data-loss prevention, approval receipts or write tools.
- **Pact** partners publish network names `printhub` and `quickbind`. Their read-only `quote` action accepts an empty object or a standard service selection. Return, for example, `{"provider":"printhub","pickup":270,"delivery":320,"currency":"INR","synthetic":true}`. Only public synthetic reads are shared. The bridge runs in a separate frame with default state and cannot see the visitor's form.

## Verification

With the three sites running, use another terminal. Chrome is required for browser checks.

```sh
node tests/browser.mjs
npm run check
```

The first checks consent refusal, comparisons, budget limits, ties and partial availability. The second runs the upstream scripted Stage 1 page and file checks locally. It skips the official real-provider request. With local Ollama and Qwen available, run these additional checks.

```sh
node tests/inference.mjs
node tests/live.mjs
```

The live test invokes each resolved peer through its browser session. It exercises real inference and synthetic provider data. It does not guarantee that a model will delegate correctly for every free-form prompt.

## Deployment

Host the contents of each partner folder at a separate HTTPS origin root. Set both `PRINTHUB_ORIGIN` and `QUICKBIND_ORIGIN` to those origins without trailing slashes and run `npm run build` again. Publish the contents of `dist/ghostrun` at the host root. Allow cross-origin reads of the public manifests, links and networks, serve modules with JavaScript MIME types and permit bridge framing. Do not expose the local development server. Before submission run `node .upstream/conformance/check_site.mjs https://YOUR-HOST/` with the chosen provider's conformance key configured privately. A local scripted pass does not certify a public deployment.
