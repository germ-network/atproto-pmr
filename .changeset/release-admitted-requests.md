---
"@germ-network/atproto-pmr-core": minor
"@germ-network/atproto-pmr-cloudflare": minor
"@germ-network/atproto-pmr-monitor-cloudflare": minor
---

Release held request entries once the recipient admits their sender. `releaseAdmittedRequests` re-judges a recipient's held senders and moves each admitted sender's entries into its pair mailbox through the new optional `PMRStore.promoteRequest`, delivering them live with one push per sender. A deployment calls it when a recipient's verdicts may have changed, such as on a summary nudge. `d1AdmissionSource` takes an optional D1 `session` constraint so such a caller can read the primary.
