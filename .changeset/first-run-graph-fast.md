---
"@germ-network/atproto-pmr-core": patch
"@germ-network/atproto-pmr-cloudflare": patch
"@germ-network/atproto-pmr-monitor": patch
"@germ-network/atproto-pmr-monitor-cloudflare": patch
---

A new owner's follow graph is now served from D1 within seconds instead of after the next one or two maintenance alarms. The moment a DID first owns a graph (its declaration settling under `everyone`, its registration under `registered`) a prompt wake lists it on slots of its own and mirrors it to D1 in the same pass, chaining further passes while each serves a new owner or leaves a first listing draining or just switched to paged listing (a paged fetch deeper than its collection's cap stops the chain and is left to maintenance), listing registered owners first and newest first; every maintenance alarm also runs that first-owner pass before the graph mirror, and an owner whose first listing completes in the shared listing step is mirrored right after it. `dueListings`, `inProgressCounts` and `FollowBackfillConfig` gain `firstOwnerOnly`, and `GraphMirrorIndex.dueMirror` / `mirrorGraph` gain an optional `only` list of DIDs. A DID that regains ownership within ten minutes of losing it (a toggling declaration) gets no prompt wake and is listed by the shared pass only. An owner is still served only after its first owner listing completes.
