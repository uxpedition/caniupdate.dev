# Effect for application computations

**Decision:** Use Effect for application calculations, validation and workflows in the browser, Nuxt server, Workers and shared modules. This includes pure synchronous calculations. Keep native code only at the smallest concrete framework or library incompatibility, with its reason beside the code.

## Why

The application shares evidence contracts across several runtimes. Its calculations must preserve missing values, conditional order and uncertainty. Its workflows must distinguish unavailable evidence from invalid data and failed infrastructure. A single programming model makes these responsibilities explicit instead of maintaining separate native and Effect policies for the same data.

Effect was already a runtime dependency. The decision extends its use to application computations rather than introducing a second reactive store or changing durable ownership. Reversing this choice would require reviewing calculations and failure boundaries across the application, not merely replacing one I/O client.

## Costs and limits

- Use Effect's synchronous data utilities for ordinary calculations and its typed workflows for sequencing, failures and resources. An outer `Effect.sync` around unchanged native policy is not adoption. A pure calculation does not need an extra fiber just to select a branch.
- Vue owns reactive reads and interaction state. Vue Query owns server data, cache keys, cancellation and hydration. Effect calculations return ordinary values to those owners; they do not mirror that state.
- Decode external and persisted data with shared Effect schemas. Keep provider details and raw failures private. Native boundaries may retain original failure identity without making those failures public.
- Preserve concrete SDK contracts, including native Promise settlement, RPC disposal, synchronous visitors and socket publication. Do not mechanically replace a native adapter when that changes the contract. Its surrounding decisions still belong to Effect.
- Keep platform serialization, URL parsing, URI encoding, cryptographic digests, byte writes and native numeric formatting as precise primitives. Preserve their byte order, rounding and failures rather than substituting a different interpretation.
- Avoid copying owned collections merely to select an immutable API. Use Effect mutable collections where their key and ordering semantics match. A native in-place sort can remain when the pinned alternative copies an already-owned array; document that specific reason locally.
- Library upgrades can change these compatibility details. Inspect the pinned implementation and exercise the real affected runtime before removing an exception. Passing types or source-only comparisons does not establish platform or browser behavior.

This decision does not change comparison meaning, provider retry policy, database history or job generation/revision/fencing rules. A local implementation or verification result does not authorize deployment.

## Artifacts

- [Repository programming requirement](../../../AGENTS.md#required-effect-programming-model) and [code conventions](../../../CODE_CONVENTIONS.md): current requirements and ownership rules.
- [System overview](../overview.md#shared-module-organization): current calculation and runtime owners.
- [Evidence architecture](../evidence.md) and [briefing architecture](../briefing.md): collection, persistence and durable workflows.
- [Native RPC lifecycle](native-rpc-lifecycle.md): the separate platform cleanup decision.
- [Native job Promise adapter](../../../workers/briefing/jobRuntime.ts), [cache storage adapter](../../../workers/evidence/store.ts) and [Acorn visitor bridge](../../../server/comparison/installScripts/bindings.ts): concrete integration boundaries.
