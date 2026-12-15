---
"@germ-network/atproto-pmr-core": patch
"@germ-network/atproto-pmr-cloudflare": patch
"@germ-network/atproto-pmr-monitor": patch
"@germ-network/atproto-pmr-monitor-cloudflare": patch
---

A DID with a huge graph can no longer stall the monitor's maintenance alarm. A leave now disposes of its secondaries a chunk at a time, deleting each chunk's snapshots before its index rows, so a cancelled alarm resumes where it stopped; a repo found gone owes its disposal in a durable `owed_disposals` row that the alarm drains, and storing a declaration or secondary for the DID cancels it. All dispose work in an alarm shares one `DisposeSlice`, tuned by `DISPOSE_SLICE_MS` (default 5000), `DISPOSE_MAX_REFS` (default 200) and `DISPOSE_CHUNK` (default 25); joins and settles keep running while a large leave drains. `ingestStatus()` gains `maintenance` (last completed pass, queued transitions and owed disposals with their oldest ages), and an overdue pass is logged.

Breaking for direct callers: `applyInterestTransitions` takes a `DisposeSlice`; `InterestDeps.index` is now `DisposalIndex`; `IngestDeps.secondaries` is `Pick<OwedDisposalIndex, "oweDisposal">`; `SecondaryIndex.forgetSecondaries` is removed.
