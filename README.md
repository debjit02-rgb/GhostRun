# GhostRun

GhostRun runs portable Neuro SAN networks in the browser. The development workspace connects to two independent local print services, compares synthetic quotes against a budget and exposes execution events.

Built for Cognizant’s Open Agentic Web Challenge.

## Run the browser workspace

Install Git and Node.js 22 or newer. The first build downloads a pinned copy of the [Cognizant runtime and checker](https://github.com/cognizant-ai-labs/agentic-web/tree/a5efcf59148eebb7f37a97874532f9f6d03637df).

```sh
npm ci
npm run build
npm test
npm start
```

Open [GhostRun](http://127.0.0.1:8310/). Select **Compare partner quotes** and approve contact with [PrintHub](http://127.0.0.1:8311/) and [QuickBind](http://127.0.0.1:8312/). This path reads live synthetic rates through the two action bridges without using a model. Delivery costs ₹320 at both shops, so a ₹300 budget excludes both.

For agent chat, choose **Use local Qwen** with Ollama running locally and `qwen2.5:7b-instruct` installed, or configure a provider in the model settings. Try “What can the current profile share?” and “Compare both print shops for pickup.” Model responses can vary. Check quoted amounts against the direct comparison.

Use fictional data only. The provider receives chat history and tool results. The structured job limits fields and the message filter catches some common personal details. Free text can still contain sensitive information. No payment or ordering tools are included.

See [runtime and integration notes](ARCHITECTURE.md) for checks, event contracts and deployment settings.

## Try the offline handbook

1. Open the [GhostRun Project Handbook](./GhostRun_Project_Handbook.html) and select **Download raw file** on GitHub.
2. Open the downloaded HTML file in your browser. No installation, server, or API key is required.
3. Go to **Simulation Lab**, choose **Pickup**, select **Request full address**, and run the dry-run.
4. Switch to **Home delivery** with the same request. Compare the permission decision in the event log.

For standard printing and binding, PrintHub quotes ₹270 for pickup and QuickBind quotes ₹290. Both estimate ₹320 for delivery. The example shows why a user might compare pickup options without sharing a home address.

**Demo status** — The handbook uses synthetic prices and scripted events. It runs locally, makes no agent or model calls, and sends no addresses, orders, or payments. Checklist progress stays in each browser and does not sync across the team.

## Architecture

| Component | Purpose |
| --- | --- |
| AgentLens | Show the network of agents, their tools, and observed events. |
| GhostRun runtime | Discover manifests, resolve portable Neuro SAN networks, and coordinate approved work in the browser. |
| ConsentGate | Check data access, model context, and tool requests against the user's permissions. Record denials and approved alternatives. |
| Pact | Coordinate independent sites such as PrintHub and QuickBind through supported actions. |

## Team

| Member | Focus |
| --- | --- |
| Debjit Modak | Agentic AI, core architecture, and runtime integration |
| Sayan Sekh | Frontend, UI/UX, and AgentLens |
| Debjit Jashu | ConsentGate, security, and simulation |
| Joydeep Mondal | Pact, PrintHub, QuickBind, and cross-site integration |

The handbook includes the team checklists, responsibility matrix, roadmap, MVP scope, and success criteria.
