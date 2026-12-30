# ConsentGate Runtime Wiring & Open Integration Issues (Step 04)

**Owner:** Debjit Jashu · **Status:** Guard adapter verified locally with injected fakes only. Teammate-owned runtime files have **not** been modified.

## ConsentGate Guard Surface

`createConsentGateGuards({getRun, modelClient, dataProvider, toolInvoker, sink})` in `site/consentgate/guards.js` keeps injected providers private and exposes:
- `dispatchModel({proposal, context})` — reads fresh `getRun()`, refuses raw prompts/history/tool replies/`full_address`/extra nested keys, builds outbound context from approved typed values (`service`, `budget`, optional `zone`, validated `quote_summaries`).
- `readData({proposal})` — delegates to `readProtectedAddress` with fresh `getRun()`. Skips omitted/empty requests as `NOT_REQUESTED` outside `evaluatePolicy`.
- `invokeTool({proposal, transform})` — runs `transform` first, validates and evaluates policy on the final post-transform proposal with fresh `getRun()`, preserves `REQUIRE_APPROVAL` for `mock_confirm` (zero invocations until Step 07), validates `quote` responses against `validateQuoteResponse`, and validates confirmed invariants for `locality_estimate`/`fulfilment_preview` via `validateAdvisoryPeerResponse` (stripping unconfirmed keys and enforcing `binding: false`).

## Unguarded Paths & Call-Site Changes for Modak (Open Integration Issues)

| # | Current Call Site | Issue (Unguarded Path) | Recommended Owner Change |
| --- | --- | --- | --- |
| 1 | `site/app.js:29-33` | `window.ghostrunAuthorizeModel` defaults to `return true` (fail-open) and receives only `input.messages` with no run/action/purpose context. | Replace default with fail-closed ConsentGate check using fresh trusted run state and `dispatchModel` typed context (never pass raw history or `full_address`). |
| 2 | `site/app.js:61-70` | Direct comparison calls `engine.resolveRemote` + `engine.actions.execute` with inline predicate `items => items.every(x => x.effect==='read' && x.origin===origin)`, bypassing ConsentGate policy & audit sink. | Route direct peer calls through `guards.invokeTool` with validated `{boundary:'tool', peer, action:'quote', purpose:'quote_comparison', ...}`. |
| 3 | `site/app.js:25` | `engine.onConsent` is **unset** on the host page (only set in `tests/interoperability.mjs:44`), leaving chat-driven cross-origin peer delegation ungated by ConsentGate. | Install `engine.onConsent` delegating to ConsentGate with fresh trusted run state and peer origin verification. |
| 4 | `site/site-actions.js:7-16`, `site/bridge/bridge-actions.js:1-8` | Chat-driven host tools (`website_job`, `website_list_partners`, `website_compare_quotes`) execute directly without passing through `connectRouter` or ConsentGate. | Wrap registered tool `execute` handlers through `guards.invokeTool` (or trusted read guard) and keep `bridge-actions.js` restricted to approved read-only synthetic data. |
| 5 | `site/core.js:19-41` | `connectRouter` wraps `engine.top.llm` and internal `engine._compile` only; cannot inspect retries inside un-fetched `.upstream/runtime/{llm,runner}.js`, and upstream `trace` bus may hold private data (`ARCHITECTURE.md:25`). | Verify retry/secondary dispatch sites inside `.upstream/` once fetched, emit ConsentGate events via `createEventBusAdapter(window)`, and keep upstream raw trace out of AgentLens / receipts. |
| 6 | `site/app.js:38-43,73` | `form.oninput` increments `run` counter to suppress stale `#result` display, **without aborting in-flight peer calls**; `button.disabled = false` runs before `if (current !== run) return`. | Replace counter with a trusted run store + `AbortController` so superseded runs cancel pending work and cannot unlock a newer run's UI controls. |
| 7 | `tests/fixtures/site-actions.js:1-9` | Joydeep's fixture declares optional `service: enum['standard']` while `site/app.js:65` sends `{}`. | Confirm `service: 'standard' \| 'express'` with Joydeep and align caller arguments. |

## Verification Scope

Step 04 guards are tested solely with local injected test doubles in `tests/consentgate-guards.test.js`. No live model, network, or peer adapter calls were executed.

## Known Messages-Only Adapter Limitation (`runtime-adapter.js`)

`authorizeModelMessages(messages, typedContext)` evaluates policy against trusted run state, validates an optional `typedContext` argument by reusing `buildSafeModelContext` from `guards.js`, enforces valid message shape (`role` and `content`), rejects forbidden structured keys (`full_address`, `address`, real-effect flags, and `zone` on `pickup`), and checks string content for `full_address`, `ZONE_A`/`ZONE_B` (on `pickup`), and caller-supplied `forbiddenModelTokens`.

Because `site/core.js` `connectRouter(engine, emit, authorize)` passes only `input.messages` (no typed purpose/field envelope and no snapshot replacement before `chat(input)`), this adapter **cannot** provide comprehensive sensitive-data protection: paraphrased, encoded, obfuscated, or unlabelled sensitive data—or objects whose `toJSON()` mutates between authorization and transport—cannot be fully prevented at this hook. `guards.dispatchModel` remains the authoritative typed-context boundary.
