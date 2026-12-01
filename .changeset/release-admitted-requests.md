---
"@germ-network/atproto-pmr-core": minor
"@germ-network/atproto-pmr-cloudflare": minor
"@germ-network/atproto-pmr-monitor-cloudflare": minor
---

Release held request entries once the recipient admits their sender with no further put (GER-3719).

- `PMRObject.releaseAdmitted()` re-judges every sender held for the owner and moves each admitted sender's entries into its pair mailbox, delivering them live with one push per sender. Entries move only once held `RELEASE_SETTLE_SECONDS`, so their bodies are fetchable; each invocation judges a bounded number of senders, and the object's alarm continues the pass and retries recent entries. A deployment turns it on by overriding `requestAdmission()`.
- The monitor reports owners to release through the new `MonitorIngest.onRequestReleaseOwners(owners, cause)` hook: `graph` for a DID whose graph became served or the follower of a newly written follow edge (`requestReleaseTracking`), `declaration` for a DID whose declaration changed.
- `releaseAdmittedRequests` (core) judges a page of held senders with one read through the new optional `AdmissionSource.admissionsFrom`; `d1AdmissionSource` implements it over the new `d1RecipientGraphReader` and `computeCanMessageToRecipient`, and takes an optional D1 `session`.
- `PMRStore.promoteRequest` (optional) moves settled held entries as a `yes` put does; `admit` and it share one move.
- `deliverPush` accepts a null message and then sends the pointer-only wake; `deliverInOrder` is the shared live-then-push delivery.
