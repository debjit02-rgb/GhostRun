# GhostRun host integration

## Runtime lifecycle

1. The build copies the pinned Cognizant browser runtime with its license and emits a static host in `out/ghostrun/`. It generates `agent-manifest.json`, `links.json`, `partners.js` and `ghostrun.network.json`.
2. The browser loads the declared front agent, validates the graph and registers the host tools. The user selects the model provider. A linked network uses the caller’s route.
3. Direct comparison requests resolve each approved origin and network name, then locate its read-only quote action. The browser invokes the bridge with an empty object. Job fields stay on the host for this direct comparison.
4. Each response is validated independently. Budget and fulfilment changes invalidate pending display results. The action itself may still finish.

## Model routing

A trusted integration can install `window.ghostrunAuthorizeModel(messages)` before starting chat. It may return a promise. Only an explicit boolean true from an installed callback allows the model client to proceed. A rejection or exception stops that call. With no callback installed, the runtime uses the visitor's provider settings directly.

This callback receives model messages. It does not authorize tool calls, inspect the entire HTTP request or enforce a production privacy policy. The adapter wraps the initial client and clients returned by the pinned engine's internal `_compile` method. Recheck that hook when updating the upstream revision.

## Events

```js
window.addEventListener('ghostrun:event', ({ detail }) => {
  console.log(detail.time, detail.type)
})
```

Events carry a Unix timestamp in milliseconds and a type such as `model.request`, `model.denied` or `printhub.quote`. The page retains the most recent 80 entries in its visible list. The separate upstream trace may contain private data.

## Partner contract

The host recognizes `printhub` and `quickbind`. Each configured HTTPS origin publishes the matching network and exposes a read-only `quote` action through its action bridge. A compatible synthetic response looks like this.

```json
{"provider":"printhub","pickup":270,"delivery":320,"currency":"INR","synthetic":true}
```

The test bridges accept public reads of synthetic data only. The host’s own read bridge runs in a separate frame with default job settings. Its responses do not expose a visitor’s active form.

## Publishing the host

Build with approved partner origins. Serve only the contents of `out/ghostrun/` at an HTTPS origin root. Allow cross-origin reads of the manifest, links and network files. Serve JavaScript modules with the correct media type and permit bridge framing for intended callers. Keep development servers and test output private.

Run the upstream check against the deployed URL using the chosen provider’s conformance credential in the local environment.

```sh
node .upstream/conformance/check_site.mjs https://your-host.example/
```

Review the actual model exchange and test each external peer separately. The local scripted check covers neither public hosting nor partner availability.

## Challenge verification

The host targets the [Cognizant MVP specification](https://github.com/cognizant-ai-labs/agentic-web/blob/a5efcf59148eebb7f37a97874532f9f6d03637df/docs/worldwide_agentic_web_mvp_spec.md) and [Stage 1 checker](https://github.com/cognizant-ai-labs/agentic-web/tree/a5efcf59148eebb7f37a97874532f9f6d03637df/conformance).

| Area | Host evidence |
| --- | --- |
| Portable network and public files | Build generates the manifest, links and resolved graph. Unit tests validate the front agent and action list. |
| Browser execution | The scripted checker exercises the page and local tool. The host test uses local Qwen to read a changed budget. |
| Cross-origin composition | The interoperability test drives a scripted model through discovery, a peer session and a grounded quote. It checks requests for unintended authorization headers and model payloads for an undeclared private marker. |
| Failure handling | Tests cover a refused contact, unavailable provider, missing name, mismatched front agent, cycle, disallowed origin, redirect and execution budgets. |
| Public availability | Requires a live HTTPS URL. Verify cross-origin access, actual provider exchange and deployed partner compatibility separately. |

The generated host applies [targeted transport changes](host-runtime.mjs) to the pinned runtime. Manifest, graph and link reads have 15-second request deadlines and reject redirects. Chat requests reject redirects and omit ambient credentials. Network definitions must stay on the approved origin. Linked coded-tool bundles are unsupported. The source checkout and test partner runtimes remain unchanged.

The fixture test scripts model replies to make the delegation path reproducible. Local Qwen checks are separate. Neither substitutes for the official live-model check on the submission URL.
