# ConsentGate Contracts (Step 01 — Proposed)

**Owner:** Debjit Jashu · **Status:** Local proposal only (awaiting confirmation from Modak, Sayan and Joydeep)

This document defines the ConsentGate-owned schemas, trusted local registry, safe event shape, pending approval view and exact differences vs. the current GhostRun checkout (`71156d4`).

## Modules

- `site/consentgate/registry.js` — enums (`PROFILES`, `BOUNDARIES`, `PEERS`, `SERVICES`, `MODES`, `PURPOSES`, `EFFECTS`, `REASONS`, `FIELD_TYPES`), `REAL_EFFECT_ACTIONS`, and `resolveActionClass(...)`.
- `site/consentgate/contracts.js` — strict validators reusing `context()` from `site/core.js`:
  - `validateTrustedRun(raw)` (trusted runtime state; never built from proposals)
  - `validateProposal(raw)` (untrusted request envelope; rejects unknown/nested keys, missing/invalid `purpose`, and caller-supplied approval/override flags)
  - `validateQuoteResponse(raw, expectedPeer)`
  - `validateAdvisoryPeerResponse(raw, expectedPeer)` (validates confirmed invariants — `provider`, `synthetic: true`, `binding: false`, forbidden flags, and types of optional `currency`/`service`/`mode`/`zone`/`deliveryEstimate` — and strips unconfirmed fields for `locality_estimate` and `fulfilment_preview` until Joydeep confirms their full schemas)
  - `validateDecision(raw)`
  - `validateSafeEvent(raw)` / `buildSafeEvent(input)`
  - `validatePendingApproval(raw)` / `buildPendingApproval({run, peer, quoteId, amount, currency})`
- `tests/consentgate-fixtures.js` — synthetic sample payloads per teammate (kept separate from Joydeep's `tests/fixtures/`).

## Verified Repo Contracts vs. Proposed ConsentGate Extensions

| Surface | Verified in checkout (`71156d4`) | Proposed ConsentGate contract | Exact difference |
| --- | --- | --- | --- |
| Job context | `site/core.js` `context(mode, budget)` → `{mode: 'pickup'\|'delivery', budget: 1..100000, pages: 100}` | Reused inside `validateTrustedRun` plus separate `profile: 'pickup'\|'locality'\|'delivery'`, `service: 'standard'\|'express'`, `id`, `revision`, `selectedPeer`, `selectedQuoteId`, `simulation: true`, `fixtureVersion` | Adds permission profile, service tier and run tracking without altering `mode` or `site/core.js` |
| Peer IDs | `build.mjs`, `site/core.js`, `tests/fixtures/`: `'printhub'`, `'quickbind'` | Same `PEERS`; adds local `HOST_ACTOR = 'ghostrun'` for `model` boundary only | No new partner IDs |
| `quote` input | `tests/fixtures/site-actions.js`: `{service?: 'standard'}`; `site/app.js:65` sends `{}` | `payload: {service?: 'standard'\|'express'}` | Extends enum with `'express'` (unconfirmed with Joydeep); keeps `{}` valid |
| `quote` response | `{provider, pickup, delivery, currency: 'INR', synthetic: true}` (`270`/`290` pickup, `320` delivery) | Same 5 required fields, optional `service`, `quoteId`, `fixtureVersion`; rejects unknown keys and non-positive/non-integer INR amounts | Express (`305`/`325`/`355`) and `quoteId`/`fixtureVersion` are **PROPOSED** only |
| Other actions | None in runtime or fixtures | `model_compare` (`model`), `locality_estimate` (`tool`), `request_address` (`data`), `fulfilment_preview` (`tool`), `mock_confirm` (`tool`, `requiresApproval: true`) | New local registry entries; `REAL_EFFECT_ACTIONS` rejected with `REAL_EFFECT_FORBIDDEN` |
| Model auth hook | `window.ghostrunAuthorizeModel(messages)` in `site/app.js` (fail-open `true` if unset) | `validateProposal` with `boundary: 'model'`, `action: 'model_compare'`, `fields` labels only | Adds run/purpose metadata; fail-closed policy comes in Step 02–04 |
| Event stream | `ghostrun:event` `{type, time}` (`site/app.js:6-13`) | Keeps `type` + `time`; adds allowlisted `seq`, `runId`, `stage`, `boundary`, `action`, `peer`, `fieldLabels`, `effect`, `reason`, `outcome`, `simulation: true` | Extends shape with non-sensitive audit fields |
| Approval UI | Native `confirm(...)` on direct quote comparison; `engine.onConsent` unset in `site/app.js` | `buildPendingApproval` snapshot bound to `runId`, `revision`, `profile`, `peer`, `quoteId`, `service`, `mode`, `amount`, `currency`, `fixtureVersion`, deterministic `prompt` | Replaces ad-hoc dialog with structured one-use approval view |
| `GhostRun_Project_Handbook.html` `sim()` | Shows `Delivery estimate: ₹320` on `pickup`; prints `DENIED` when `address === 'no'`; mentions locality on `pickup` | Separate `NOT_REQUESTED` reason; `ZONE_A`/`ZONE_B` restricted by profile in Step 02 | Audit semantics stay truthful (not yet wired to UI) |

## Teammate Sample Payloads

See `TEAMMATE_SAMPLES` in `tests/consentgate-fixtures.js`:
- **Modak (runtime):** `trustedRun`, `requestAddress` proposal, expected `DENY / PROFILE_RESTRICTED` decision.
- **Sayan (AgentLens & UI):** `safeEvent` for Audit Vault, `pendingApprovalInput` → `"Approve simulated pickup at PrintHub for ₹305?"` for Decision Centre.
- **Joydeep (Pact & peers):** verified standard quote vs. proposed express quote and proposed action list.

## Compatibility Questions (Open)

1. **Debjit Modak (runtime):** Should `site/app.js` keep `ghostrun:event` with the extended allowlisted fields, and where will `model_compare`, tool execution, and `engine.onConsent` pass trusted run context into ConsentGate instead of `messages`-only fail-open?
2. **Sayan Sekh (UI / AgentLens):** Do Permission Studio, Simulation Lab, Decision Centre and Audit Vault accept the `safeEvent` and `pendingApproval` field names above, and should `NOT_REQUESTED` render distinctly from `DENY`?
3. **Joydeep Mondal (Pact & peers):** Will `printhub` and `quickbind` extend `quote` to accept `service: 'standard' | 'express'` (with `₹305`/`₹325`/`₹355` express totals, `quoteId`, `fixtureVersion`), and what exact schemas/error codes will `locality_estimate`, `request_address`, `fulfilment_preview` and `mock_confirm` use?
