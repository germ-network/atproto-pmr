---
"@germ-network/atproto-pmr-core": patch
"@germ-network/atproto-pmr-cloudflare": patch
---

A request release pass survives a failed listing read (GER-3719). `releaseAdmittedRequests` used to catch a failed `requestMailboxes` read and return `nextCursor: null`, which `PMRObject` took as the end of the pass, so every held sender after that page stayed held until its next put or the device's next drain. The read error now propagates, the pass is kept, and the next alarm retries from the same cursor. Entries moved on earlier pages stay moved.
