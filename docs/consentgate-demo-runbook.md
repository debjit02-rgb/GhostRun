# ConsentGate Private Demo Runbook (Step 12)

**Owner:** Debjit Jashu · **Status:** Private internal rehearsal guide · **Revision:** branch `dev` @ `71156d4` (+ uncommitted ConsentGate modules under `site/consentgate/`, `tests/consentgate-*`, `docs/consentgate-*`)

> **Scope notice:** This runbook exercises **local synthetic fixtures only**. It does **not** demonstrate live peer hosting, live LLM inference, real ordering, payments, or production browser isolation.

## Exact Commands (Offline, Zero External Dependencies)

Prerequisite: Node.js `>=22` (tested on `v24.21.0`). No internet, Ollama, `node_modules/`, or Chrome required.

```sh
node tests/consentgate-demo.mjs
node --test tests/consentgate-*.test.js
```

## Visible Checkpoints & Expected vs. Observed Outcomes

| Checkpoint | Expected | Observed (`tests/consentgate-demo.mjs`) |
| --- | --- | --- |
| **1. Locality + Express + Address requested** | PrintHub `₹305`, QuickBind `₹325`, illustrative estimate `₹320`, `DENY / PROFILE_RESTRICTED`, 0 address reads | Exact match (`addressReads: 0`, `isDenial: true`) |
| **2. Fallback → PrintHub pickup → Reject** | Prompt `"Approve simulated pickup at PrintHub for ₹305?"`, `outcome: 'REJECTED'`, 0 confirmations | Exact match (`confirmations: 0`, `outcome: 'REJECTED'`) |
| **3. Fresh run → Approve once → Export JSON** | 1 simulated confirmation, `outcome: 'SIMULATED_SUCCESS'`, receipt matches ordered history, zero markers/locality values | Exact match (`confirmations: 1`, `receiptEvents: 13`, single `REQUIRE_APPROVAL` at `seq: 10`, `SYNTH_DEMO_ADDR_000` & `ZONE_A` absent) |
| **4. Contrast: `pickup` profile** | No location/zone fields, offers `pickup` only, 0 address reads | Exact match (`deliveryEstimateFields: []`, `fallbackOptions: ['pickup']`, `addressReads: 0`) |
| **5. Contrast: `delivery` profile** | Unselected peer (`quickbind`) denied (`WRONG_RECIPIENT`, 0 reads); selected peer (`printhub`) permitted (1 synthetic `ADDR_SYNTH_1` read, raw label excluded) | Exact match (`addressReads: ['printhub']`, `confirmations: 0`) |

## Reset Instructions & Offline Fallback

- **Reset:** Every execution of `node tests/consentgate-demo.mjs` starts from clean in-memory state (`createAuditSink` + fresh `createAgentLensBridge` per scenario); nothing is written to disk or `localStorage`.
- **Offline fallback:** If live services, Wi-Fi, Ollama, or teammates' UI screens are unavailable during presentation, run `node tests/consentgate-demo.mjs` directly and show the saved example receipt [docs/consentgate-receipt-example.json](consentgate-receipt-example.json). State explicitly that it is an offline synthetic fixture run.

## 45-Second Speaking Script

> "I chose **Locality only** with **Express** printing. Both independent synthetic networks quote — PrintHub ₹305 and QuickBind ₹325 — while delivery estimates stay labeled as illustrative. When PrintHub asks for a full address, ConsentGate blocks the read before any provider is touched. You can see the refusal right in AgentLens. I can still choose pickup at PrintHub. First I reject it — zero confirmations happen. On a fresh run I approve this exact simulated quote once, and the exported receipt records the earlier refusal, my pickup fallback, and one simulated success. No real address, order, or payment ever occurs. Right now this runs on local synthetic fixtures; live host and peer wiring are tracked separately."

## Personal Data Check

All demo runs assert absence of: synthetic marker `SYNTH_DEMO_ADDR_000`, locality value `ZONE_A`, email addresses (`@`), and 10-digit phone numbers across serialized summary and receipt JSON.

## Manual Checks Still Needed (Not Covered Here)

- Commit/review ConsentGate files on `dev` with the team before submission freeze.
- Modak: wire `site/app.js` (`window.ghostrunAuthorizeModel`, `engine.onConsent`, direct comparison via `guards.invokeTool`).
- Joydeep: confirm `express` (`+₹35`), `locality_estimate`, `request_address`, and `mock_confirm` peer schemas.
- Sayan: connect Permission Studio, Simulation Lab, Decision Centre, and Audit Vault screens to `createAgentLensBridge`.
- Team: run `npm ci`, `npm run build`, `npm test`, `npm run fixtures`, browser tests, and deployed HTTPS `check_site.mjs`.
