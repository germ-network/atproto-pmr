---
"@germ-network/atproto-pmr-core": minor
"@germ-network/atproto-pmr-cloudflare": minor
"@germ-network/atproto-pmr-monitor-cloudflare": minor
---

Release held request entries once the recipient admits their sender with no further put (GER-3719).

- `PMRObject.releaseAdmitted()` records a release pass and arms the object's alarm. The alarm re-judges the senders held for the owner a bounded step at a time (`RELEASE_MAX_SENDERS` per invocation) and moves each admitted sender's entries into its pair mailbox, delivering them live with one push per sender. A deployment turns it on by overriding `requestAdmission()`.
- The monitor reports DIDs whose graph became served through the new `MonitorIngest.onRequestReleaseOwners(owners)` hook, fed by an optional `served` callback on `summaryInputTracking`.
- `releaseAdmittedRequests` (core) does one release step. `d1AdmissionSource` takes an optional D1 `session`, so a release can read the primary.
- `PMRStore.promoteRequest` (optional) moves held entries as a `yes` put does; `admit` and it share one move.
- `deliverPush` accepts a null message and then sends the pointer-only wake; `deliverInOrder` is the shared live-then-push delivery.
