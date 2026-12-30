# ConsentGate Integration Matrix & Handoff Diffs (Step 09)

**Owner:** Debjit Jashu · **Status:** Local controlled integration verified against Modak's real `connectRouter()` (`site/core.js`) and Joydeep's verified standard quote schema. No teammate-owned files were edited.

## Actual vs. Stubbed / Unwired Components

| Component | Status | Evidence / Notes |
| --- | --- | --- |
| `site/core.js` `connectRouter` | **ACTUAL (tested)** | Imported directly in `tests/consentgate-integration.test.js`; blocks host + compiled peer `llm.chat` when `authorizeModelMessages` returns `false`. Messages-only hook cannot catch paraphrased/encoded/unlabelled sensitive data or `toJSON()` mutation between check and transport; `guards.dispatchModel` is the authoritative typed-context boundary. |
| `site/app.js` `window.ghostrunAuthorizeModel` | **UNWIRED (gap)** | Defaults to `return true` (fail-open) in `site/app.js:29-33`. Not yet set to `integration.authorizeModelMessages`. |
| `site/app.js` `engine.onConsent` | **UNWIRED (gap)** | Unset on host page (only wired in `tests/interoperability.mjs:44`). Adapter `handlePeerConsent` matches its verified contract. |
| `site/app.js` direct comparison (`engine.actions.execute`) | **UNWIRED (gap)** | `site/app.js:61-70` calls peers directly with inline read+origin predicate, bypassing ConsentGate guards and audit sink. |
| `site/site-actions.js` & `site/bridge/bridge-actions.js` | **UNWIRED (gap)** | Chat-driven host tools execute directly without passing through `connectRouter` or ConsentGate. |
| `.upstream/` runtime (`runner.js`, `engine.js`, `llm.js`) | **MISSING LOCALLY** | Not fetched in this checkout; internal retry paths, `slyData`, and raw trace handling remain uninspected. |
| `printhub` / `quickbind` `quote` (`standard`: `270`/`290`/`320`) | **VERIFIED SCHEMA, LOCAL TRANSPORT** | Matches `tests/fixtures/site-actions.js` 5-field response shape; tested via local controlled transport (no `test-dist/` server running). |
| `express` (`+₹35`), `locality_estimate`, `request_address`, `mock_confirm` | **STUBBED / PROPOSED** | Not present in `tests/fixtures/site-actions.js`; awaiting confirmation from Joydeep. |
| Protected address provider | **STUBBED (synthetic)** | Injected in-memory synthetic provider returning `ADDR_SYNTH_1`; no real personal data. |
| Permission Studio / Simulation Lab / Decision Centre / Audit Vault UI | **NOT BUILT** | Owned by Sayan; `site/index.html` still has only `#mode`, `#budget`, `#log`, and `#agent-app`. |
| HTTPS deployment & official live conformance | **NOT VERIFIED** | Requires deployed HTTPS URL, live peers, and official checker outside `.upstream/`. |

## Minimal Handoff Diff Descriptions

### For Debjit Modak (`site/app.js`)
1. Initialize `createRuntimeIntegration(...)` with trusted run state getter/setter, `engine.top.manifest.allowed_peers`, and `createEventBusAdapter(window)` sink.
2. Replace fail-open fallback in `site/app.js:29-33` so `window.ghostrunAuthorizeModel = integration.authorizeModelMessages` (and fail closed if unset).
3. Install `engine.onConsent = integration.handlePeerConsent` right after `boot(...)` (`site/app.js:25`).
4. Route `#job` direct comparison (`site/app.js:61-70`) through `integration.compareQuotes` (backed by `guards.invokeTool`) and abort superseded in-flight calls via `AbortController`.

### For Joydeep Mondal (`tests/fixtures/site-actions.js`)
1. Extend `quote` `inputSchema.properties.service.enum` from `['standard']` to `['standard', 'express']` (optional `quoteId`, `fixtureVersion` in response) and align `site/app.js:65` empty `{}` call.
2. Add synthetic mock handlers (or confirm separate action IDs) for `locality_estimate`, `request_address` (schema only, no raw PII), and `mock_confirm` (simulation-only).

### For Sayan Sekh (`site/index.html` / AgentLens)
1. Subscribe to `ghostrun:event` (extended allowlisted shape from `site/consentgate/audit.js`) and render `NOT_REQUESTED` distinctly from `DENY`.
2. Wire Permission Studio (`profile`, `service`, `requestAddress`), Decision Centre (`approval.requestApproval` / `decideApproval` using `approvalId` + `summary.prompt`), and Audit Vault (`exportRunReceipt` matching `docs/consentgate-receipt-example.json`).
