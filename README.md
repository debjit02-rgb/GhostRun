# GhostRun

**Inspect. Simulate. Decide.**

GhostRun is a proposed browser tool for inspecting how agents from different websites work together. Before approving an action, a user should be able to see which agents are involved, what information they request, and what happens if access is denied.

Built for Cognizant’s Open Agentic Web Challenge.

## Try the offline handbook

1. Open the [GhostRun Project Handbook](./GhostRun_Project_Handbook.html) and select **Download raw file** on GitHub.
2. Open the downloaded HTML file in your browser. No installation, server, or API key is required.
3. Go to **Simulation Lab**, choose **Pickup**, select **Request full address**, and run the dry-run.
4. Switch to **Home delivery** with the same request. Compare the permission decision in the event log.

For standard printing and binding, PrintHub quotes ₹270 for pickup and QuickBind quotes ₹290. Both estimate ₹320 for delivery. The example shows why a user might compare pickup options without sharing a home address.

**Demo status** — The handbook uses synthetic prices and scripted events. It runs locally, makes no agent or model calls, and sends no addresses, orders, or payments. Checklist progress stays in each browser and does not sync across the team.

## Planned architecture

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
