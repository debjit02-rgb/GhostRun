# GhostRun

GhostRun runs a portable Neuro SAN agent network in the visitor’s browser. Its first use case is comparing print and binding quotes. A visitor chooses pickup or delivery, sets a budget in rupees and can ask the agent to explain which offers fit.

**Core architecture and agent runtime · Debjit Modak**

Cognizant Open Agentic Web Challenge

[Quick start](#quick-start) · [Agent network](#agent-network) · [Integration tests](#integration-tests) · [Architecture](ARCHITECTURE.md) · [Project handbook](GhostRun_Project_Handbook.html)

## What runs today

The default build produces one GhostRun site. It loads a manifest, compiles the network, registers three read-only tools and lets the visitor select a model. You can ask about the current job without connecting a print shop.

| Capability | Standalone build | With partner connections |
| --- | --- | --- |
| Read the current job and budget | Available | Available |
| Run agent chat | Requires a configured model | Requires a configured model |
| Discover remote agents | No peers configured by default | Resolves configured network names |
| Compare quotes directly | Disabled without providers | Reads each compatible provider after confirmation |
| Place orders or accept payment | Unavailable | Unavailable in the supplied test setup |

The [offline handbook](GhostRun_Project_Handbook.html) records the team plan and includes a separate scripted simulation. Its checklist and countdown do not measure runtime readiness.

## Quick start

Use Node.js 22 or newer, npm and Git. The first build needs internet access to fetch the [pinned upstream runtime](https://github.com/cognizant-ai-labs/agentic-web/tree/a5efcf59148eebb7f37a97874532f9f6d03637df). Chrome is needed for the browser tests.

```sh
git clone https://github.com/debjit02-rgb/GhostRun.git
cd GhostRun
npm ci
npm run build
npm test
npm start
```

Open [GhostRun on port 8420](http://127.0.0.1:8420/). The **Agent manifest** link opens the generated network entry. Seeing “No partner origins configured” is expected on a fresh checkout.

### Run a first conversation

1. Select **Use local Qwen** if Ollama is running with `qwen2.5:7b-instruct` installed. Alternatively, use the model settings to configure a supported provider.
2. Change the budget from ₹300 to ₹417.
3. Ask “What budget is set for this job?” The agent should call `website_job` and report ₹417.
4. Change the fulfilment method, start a new chat and ask which method is selected. Review the runtime events below the chat.

The local selector targets `http://127.0.0.1:11434/v1` on the same computer and is available only on the two development host URLs. Switching models reloads the page. Set your budget after the reload.

**Use fictional information only.** The selected provider can receive messages, chat history and tool results. The core exposes an authorization hook for integration. Without that hook, model requests proceed under the selected provider settings. Keep credentials out of source files, URLs, chat messages and shared traces.

## Agent network

The [network definition](networks/ghostrun.network.json) describes four agents. The model decides which delegation to use on each turn.

```mermaid
flowchart TD
  User[Browser chat] --> Main[Main orchestrator]
  Main --> Intent[Intent understanding]
  Main --> Discovery[Network discovery]
  Main --> Decision[Comparison and decision]
  Main --> Job[Read job settings]
  Intent --> Job
  Discovery --> Registry[List configured partners]
  Discovery -. approved connection .-> Peers[External networks]
  Decision --> Rank[Rank quotes against budget]
```

| Agent | Responsibility | Grounding |
| --- | --- | --- |
| `main_orchestrator` | Answer simple job questions and coordinate comparisons | Current job and specialist replies |
| `intent_understanding` | Interpret budget and fulfilment constraints | `website_job` |
| `network_discovery` | Identify linked providers and request available rates | `website_list_partners` and configured network references |
| `comparison_decision` | Explain eligible offers, ties and missing quotes | `website_compare_quotes` |

### How a comparison works

The direct comparison button follows a fixed path independent of chat. After confirmation, GhostRun resolves the provider networks and reads their quote actions concurrently. Each response must match the requested provider, carry the synthetic flag and contain a positive whole-rupee INR amount for the selected method.

The ranking function sorts offers by amount and includes every lowest-priced offer within budget. A missing provider is shown separately. A result from a single responding provider covers only that provider. Chat can vary by model and can supply incorrect values to a tool. Use the direct result to verify amounts.

## Integration tests

A separate fixture build exercises cross-origin calls on loopback. It places synthetic data and minimal test bridges in `test-dist/`. None of those provider implementations ship in the default GhostRun output.

```sh
npm run fixtures
```

Open [the test host](http://127.0.0.1:8410/) and select **Compare partner quotes**. The test providers use ports 8411 and 8412. The figures below are test data for a 100-page job.

| Method | Budget | PrintHub | QuickBind | Expected result |
| --- | ---: | ---: | ---: | --- |
| Pickup | ₹300 | ₹270 | ₹290 | PrintHub |
| Pickup | ₹269 | ₹270 | ₹290 | No eligible quote |
| Delivery | ₹300 | ₹320 | ₹320 | No eligible quote |
| Delivery | ₹320 | ₹320 | ₹320 | Both tie |

### Verification commands

Run these from the repository root in another terminal. Keep the relevant server running.

| Command | Prerequisites | Evidence |
| --- | --- | --- |
| `npm test` | Default build | Input validation, ranking, model authorization hook, caller routing and network validation |
| `npm run check` | Default server and Chrome | Upstream scripted Stage 1 file and page checks |
| `node tests/host.mjs` | Default server, Chrome and local Qwen | Main agent reads the modified budget |
| `node tests/interoperability.mjs` | Fixture server and Chrome | Scripted agent delegation, model routing, rejected networks and redirects |
| `node tests/browser.mjs` | Fixture server and Chrome | Declining contact, price ranking, ties and offline fallback |
| `node tests/inference.mjs` | Default build and local Qwen | Standalone model client comparison |
| `node tests/live.mjs` | Fixture server, Chrome and local Qwen | Each peer session runs separately with real inference |

The scripted check skips the official real-provider exchange. The local inference checks cover specific prompts. Public deployment, live partner compatibility and the full submission check remain unverified.

### Challenge scope

Review the [official requirements](https://cognizant-agenticweb.devpost.com/rules) and [host verification notes](ARCHITECTURE.md#challenge-verification) before submission. A public repository alone does not serve the required browser application. Deploy the generated host and check its HTTPS URL separately.

## Connect independent networks

Set one or both origin variables before building. Replace the example values with HTTPS origins you control or have approved. Use no trailing slash or path.

```sh
PRINTHUB_ORIGIN=https://print.example QUICKBIND_ORIGIN=https://bind.example npm run build
npm start
```

The build injects these origins and network references into the host manifest and graph. It does not create or deploy the external services. See the [integration contract](ARCHITECTURE.md) for the expected response format, event stream and deployment checks.

## Repository guide

| Path | Contents |
| --- | --- |
| [build.mjs](build.mjs) | Runtime revision, network assembly, manifest and link generation |
| [serve.mjs](serve.mjs) | Loopback server for default or fixture builds |
| [networks/](networks/) | GhostRun portable network source |
| [site/app.js](site/app.js) | Runtime boot, provider selection, event forwarding and peer coordination |
| [site/core.js](site/core.js) | Job validation, ranking and model integration hook |
| [site/site-actions.js](site/site-actions.js) | Read-only tools available to agents |
| [tests/](tests/) | Unit, browser, model and integration checks |
| [tests/fixtures/](tests/fixtures/) | Test-only partner definitions and sample quote action |

## Ownership

Debjit Modak owns the host architecture, manifest, browser runtime, model routing and orchestration. The following are separate team workstreams.

| Lead | Integration boundary |
| --- | --- |
| Sayan Sekh | Frontend and AgentLens consume runtime events |
| Debjit Jashu | ConsentGate, permission profiles, simulation and audit decisions |
| Joydeep Mondal | Pact and independently hosted partner networks |

## Troubleshooting

- **No partners appear.** Check whether you opened port 8420 or 8410. Rebuild after changing provider origins.
- **Local inference fails.** Check that Ollama is running, the model name matches exactly and the browser can reach the local endpoint.
- **A partner is unavailable.** Check its network name, published manifest, cross-origin headers and read bridge. A missing quote never counts as zero.
- **The build reports a revision mismatch.** Compare the upstream checkout with the pinned revision in `build.mjs`. Preserve any local edits before replacing a dependency checkout.
