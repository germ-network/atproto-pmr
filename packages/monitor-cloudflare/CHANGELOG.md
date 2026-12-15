# @germ-network/atproto-pmr-monitor-cloudflare

## 0.12.0

### Patch Changes

- [#123](https://github.com/germ-network/atproto-pmr/pull/123) [`78b9c29`](https://github.com/germ-network/atproto-pmr/commit/78b9c294599bbae4bf237a9576e970da0ee48546) Thanks [@germ-mark](https://github.com/germ-mark)! - A DID with a huge graph can no longer stall the monitor's maintenance alarm. A leave now disposes of its secondaries a chunk at a time, deleting each chunk's snapshots before its index rows, so a cancelled alarm resumes where it stopped; a repo found gone owes its disposal in a durable `owed_disposals` row that the alarm drains, and storing a declaration or secondary for the DID cancels it. All dispose work in an alarm shares one `DisposeSlice`, tuned by `DISPOSE_SLICE_MS` (default 5000), `DISPOSE_MAX_REFS` (default 200) and `DISPOSE_CHUNK` (default 25); joins and settles keep running while a large leave drains. `ingestStatus()` gains `maintenance` (last completed pass, queued transitions and owed disposals with their oldest ages), and an overdue pass is logged.

  Breaking for direct callers: `applyInterestTransitions` takes a `DisposeSlice`; `InterestDeps.index` is now `DisposalIndex`; `IngestDeps.secondaries` is `Pick<OwedDisposalIndex, "oweDisposal">`; `SecondaryIndex.forgetSecondaries` is removed.

- [#127](https://github.com/germ-network/atproto-pmr/pull/127) [`bb2a32d`](https://github.com/germ-network/atproto-pmr/commit/bb2a32df6de0aadf00ce729038fc75cd15743592) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor's maintenance alarm no longer holds a new owner's listing behind a backlog. `settleDue`, `settleSecondaryDue`, `refreshDue` and `drainPlcLogs` take an optional `DisposeSlice` and stop between rows once it is spent, leaving the rest due. Each fetch-bound maintenance step, and the prompt pass's declaration settle, now gets its own slice (`MAINTENANCE_STEP_SLICE_MS`, default 5000), and a first-listing request that lands mid-alarm is listed between steps on the alarm's shared statement budget.

- [#125](https://github.com/germ-network/atproto-pmr/pull/125) [`dca60ab`](https://github.com/germ-network/atproto-pmr/commit/dca60ab650ff3e3ac16ad3b49edc8b12fe4396f9) Thanks [@germ-mark](https://github.com/germ-mark)! - A new owner's follow graph is now served from D1 within seconds instead of after the next one or two maintenance alarms. The moment a DID first owns a graph (its declaration settling under `everyone`, its registration under `registered`) a prompt wake lists it on slots of its own and mirrors it to D1 in the same pass, chaining further passes while each serves a new owner or leaves a first listing draining or just switched to paged listing (a paged fetch deeper than its collection's cap stops the chain and is left to maintenance), listing registered owners first and newest first; every maintenance alarm also runs that first-owner pass before the graph mirror, and an owner whose first listing completes in the shared listing step is mirrored right after it. `dueListings`, `inProgressCounts` and `FollowBackfillConfig` gain `firstOwnerOnly`, and `GraphMirrorIndex.dueMirror` / `mirrorGraph` gain an optional `only` list of DIDs. A DID that regains ownership within ten minutes of losing it (a toggling declaration) gets no prompt wake and is listed by the shared pass only. An owner is still served only after its first owner listing completes.

- [#126](https://github.com/germ-network/atproto-pmr/pull/126) [`154fb0b`](https://github.com/germ-network/atproto-pmr/commit/154fb0be68c3867b55054ae06e3262ee5e7ea4ad) Thanks [@germ-mark](https://github.com/germ-mark)! - A declaration seen live for a DID the monitor does not hold now settles ahead of backlog, and every declaration settle batch mirrors the standing of the DIDs it settled to D1, so a new user's graph standing no longer waits for the next full mirror. First sightings take at most three quarters of a settle batch, leaving the rest to turn order. In the maintenance alarm the settle mirror and the graph steps share one `GRAPH_STATEMENT_BUDGET`.

## 0.11.0

### Minor Changes

- [#118](https://github.com/germ-network/atproto-pmr/pull/118) [`3a5959f`](https://github.com/germ-network/atproto-pmr/commit/3a5959fedc76c6d7753323a555fcac6cd739572b) Thanks [@anna-germ](https://github.com/anna-germ)! - Release held request entries once the recipient admits their sender with no further put (GER-3719).

  - `PMRObject.releaseAdmitted()` records a release pass and arms the object's alarm. The alarm re-judges the senders held for the owner a bounded step at a time (`RELEASE_MAX_SENDERS` per invocation) and moves each admitted sender's entries into its pair mailbox, delivering them live with one push per sender. A deployment turns it on by overriding `requestAdmission()`.
  - The monitor reports DIDs whose graph became served through the new `MonitorIngest.onRequestReleaseOwners(owners)` hook, fed by an optional `served` callback on `summaryInputTracking`.
  - `releaseAdmittedRequests` (core) does one release step. `d1AdmissionSource` takes an optional D1 `session`, so a release can read the primary.
  - `PMRStore.promoteRequest` (optional) moves held entries as a `yes` put does; `admit` and it share one move.
  - `deliverPush` accepts a null message and then sends the pointer-only wake; `deliverInOrder` is the shared live-then-push delivery.

### Patch Changes

- [#119](https://github.com/germ-network/atproto-pmr/pull/119) [`6568d53`](https://github.com/germ-network/atproto-pmr/commit/6568d53fa9d18a259f602cdda26b8bf839419f92) Thanks [@germ-mark](https://github.com/germ-mark)! - `kvSummaryIndexReader` and `kvMessagingKeyFirstSeenMany` read each `rec:` entry's index metadata with a per-key `getWithMetadata(key, "arrayBuffer")` instead of a bulk text read. Production KV fails a bulk text read of any non-UTF-8 value, and every `rec:` value is a binary CAR, so `GET /pmr/v1/summary` always failed and permission recency always read as unknown. `chk:` entries are still bulk-read.

## 0.10.0

### Minor Changes

- [#116](https://github.com/germ-network/atproto-pmr/pull/116) [`c80f3db`](https://github.com/germ-network/atproto-pmr/commit/c80f3dbd2b6f25fb1988c08b80644a8412962324) Thanks [@anna-germ](https://github.com/anna-germ)! - Fix: in v0.9.0 and earlier, Web Push sent by the Cloudflare packages' senders did not leave the Worker. `deliverPush` called the injected `fetchImpl` as a method of its options object, and workerd throws "Illegal invocation" when its global `fetch` is called that way. `deliverPush` now calls it as a plain function.

  New `pushFetch` hook on `PMRObject` and `MonitorIngest`: every Web Push delivery goes out through it. The default is the global `fetch`. Override it when a push service cannot be reached by a public fetch from the Worker, for example a route on the Worker's own zone, which can be reached through a service binding instead. It is called with `this` as the object. An override that uses a service binding calls its `fetch` as a method on the binding (`env.X.fetch(input, init)`), never extracted, because an extracted binding `fetch` throws "Illegal invocation".

## 0.9.0

### Minor Changes

- [#114](https://github.com/germ-network/atproto-pmr/pull/114) [`80fb3a9`](https://github.com/germ-network/atproto-pmr/commit/80fb3a97d963b87a7be4c8f4e5fe8801fe0d26ba) Thanks [@germ-mark](https://github.com/germ-mark)! - Three deployment seams, no wire-protocol change:

  - `KVDirectory.listRouteCandidates` and `probeRegistration`: a read-only census probe that classifies each routed DID as live (with its `lastActive`) or excluded.
  - `onIntakeStored` on the pair and grant put deps: called once per real stored intake, after the body write; its failures never change a response or delay delivery.
  - Owner activity: `PMRStore.touchActive` (optional) and `utcDay` are new. `lastActive` now advances to the first authenticated owner interaction of each UTC day: an authenticated owner call, a socket frame, or a same-key registration POST. A registration refresh no longer writes it.

  Transition: before this release `lastActive` was the time of the last registration create or refresh. Values written before the deploy carry that meaning.

## 0.8.1

### Patch Changes

- [#112](https://github.com/germ-network/atproto-pmr/pull/112) [`db485f5`](https://github.com/germ-network/atproto-pmr/commit/db485f532dedad2b0d8a6cdc107c55def207cb86) Thanks [@germ-mark](https://github.com/germ-mark)! - Package logs no longer carry a DID, an error message, a stack or a response body: failure lines log the error's class name only (`errorKind`), and DID-keyed lines drop the DID. Settle failures keep their full detail in `last_failure`, as before.

## 0.8.0

### Minor Changes

- [#110](https://github.com/germ-network/atproto-pmr/pull/110) [`16b2329`](https://github.com/germ-network/atproto-pmr/commit/16b2329aaec25f7d29f51850c3df745eb09b56e8) Thanks [@germ-mark](https://github.com/germ-mark)! - Add a payload-free `#summary` frame on the events socket: a hint that an owner's social graph or summary inputs may have changed, sent only to attached sockets and never as backlog. Clients MUST ignore frames whose type they do not recognize. `PMRObject.nudgeSummary()` sends it, coalescing bursts into a leading and a trailing frame per `summaryNudgeIntervalMs`. `MonitorIngest.onSummaryInputsChanged` reports each committed declaration change and graph write, and `summaryOwnersAffected` resolves a report to the graph owners whose summary it may have altered.

## 0.7.0

## 0.6.0

### Minor Changes

- [#102](https://github.com/germ-network/atproto-pmr/pull/102) [`973a501`](https://github.com/germ-network/atproto-pmr/commit/973a501c482a27b75904b8c761222cef6a21372b) Thanks [@germ-mark](https://github.com/germ-mark)! - Bind message ids to their destination mailbox, so a recycle in one mailbox can no longer delete a body held for another. `deriveMessageId` is removed: use `messageIdFor({ locator, key }, payload)` for message ids and `typedDigest(bytes)` for plain content addresses. `MessageId` is now a branded type that only `messageIdFor` and `messageIdFromWire` produce, and `BodyStore` and `PMRStore` take it. The spec now requires ids to bind their destination and body stores to scope every operation to one mailbox.

- [#102](https://github.com/germ-network/atproto-pmr/pull/102) [`bf79a3d`](https://github.com/germ-network/atproto-pmr/commit/bf79a3dd2bacb50f2cb2e64332b76c90dfdb4941) Thanks [@germ-mark](https://github.com/germ-mark)! - Add `GET /pmr/v1/messages/{k}/{id}`: an owner-authenticated fetch of one queued message, returned as its catch-up entry, without acking it. Every miss gets the identical `404`. Core exports `handleMessageRead`, `parseMessageReadPath`, `messageMissResponse`, `readMessageEntry` and `messageEntryFields`. `PMRStore.getMessage` is a new required member, so other `PMRStore` implementers must add it.

  The `{t:"d"}` own-DID push now carries a `c` hint (`rev`, `rotate` or `gone`) and, when the monitor verified a record on that change, a `dc` hint. Hints never replace the device's own verification. `IngestDeps.onChange` gains an optional trailing `hint`; a subclass that overrides `onChange` without forwarding it sends a bare `{t:"d"}`, which still means a change of unknown kind.

## 0.5.1

## 0.5.0

## 0.4.1

### Patch Changes

- [#95](https://github.com/germ-network/atproto-pmr/pull/95) [`b8b4d62`](https://github.com/germ-network/atproto-pmr/commit/b8b4d6246f95d467702cea9d512998b033812d60) Thanks [@germ-mark](https://github.com/germ-mark)! - Schedule bounded declaration settlement promptly after durable intake, preserve maintenance recovery, and guard failure deferral by the generation captured for each fetch. The SETTLE_BATCH default/cap of 32 applies to owed declarations per prompt wake and ordinary secondary records per maintenance wake; own-block proofs retain their separate budget. Declaration backlogs continue on prompt alarms, while secondary backlogs continue on maintenance wakes. A declaration no-progress cooldown also delays fresh declaration work and maintenance's declaration-settlement step, capped at the watchdog interval or 120 seconds when disabled, while unrelated maintenance and key work remain independent.

  The monitor adds the public `IntakeDecision` value `key-update` for identity events that owe a signing-key-cache update without a declaration fetch. Consumers should handle the new outcome and schedule the wake/cursor work it represents. `MonitorIndex` adapters must return the active pending generation from `owedGenOf`, return `null` when no obligation exists, and make `deferPending` with an expected generation a no-op when it is null or mismatched so a newer obligation cannot be deferred by an older fetch.

## 0.4.0

### Minor Changes

- [#92](https://github.com/germ-network/atproto-pmr/pull/92) [`880174c`](https://github.com/germ-network/atproto-pmr/commit/880174c84a19701be64e46ec67d97a0224ca9583) Thanks [@germ-mark](https://github.com/germ-mark)! - Serve a registered owner's own `app.bsky.graph.block` records on the record route as monitor-held proof CARs, presence only. A deployment opts in by wiring `servesOwnBlocks` in `RecordReadDeps`, for example from `d1InterestReader(...).isRegistered`; until then every block read stays `not-watched`. The monitor fetches an owner's block proofs on live block commits and at listing completion under a new `OWN_BLOCK_SETTLE_BATCH` budget, and removes them when the owner is deregistered.

- [#94](https://github.com/germ-network/atproto-pmr/pull/94) [`d023360`](https://github.com/germ-network/atproto-pmr/commit/d02336075c78b7af51ea9d9d3a87abaa48434072) Thanks [@germ-mark](https://github.com/germ-mark)! - Store monitor snapshots as v2 KV entries and stop the ingest object reading them back. A declaration's snapshot metadata kept growing past Cloudflare's 1024-byte cap (summary evidence, messaging-key fields), so its put failed with a 413 and the previous snapshot stayed served. Metadata is now a versioned, bounded index (`v: 2`: rev, cids, `verifiedWith`, policies, first-seen, slim evidence); `source` and `signingKey` move into the value beside the CAR, and `writeEntry` throws rather than trim. Readers serve only v2 and log anything else, so a deployment must re-pin and redeploy: a one-shot backfill re-settles every held declaration, secondary and registered owner's block proof from its PDS starting on the first alarm and advancing a page per alarm, and entries read as not held until it reaches them. The ingest object now decides from its own `records` row (commit CID, anchor key, messaging-key fingerprint and first-seen, last pushed signing key) written in the transaction that indexes the rev; `IngestDeps.snapshot` is a write-only `SnapshotWriter`, `SecondarySnapshotStore.getSecondary` is removed, and `kvDeclaredKeyPage` lists held declarations for a declared-key index. A commit whose `rev` is not a TID is now `commit-malformed`, and a `MONITOR_HOSTNAME` over 253 characters is ignored.

## 0.3.0

### Minor Changes

- [#89](https://github.com/germ-network/atproto-pmr/pull/89) [`1a9278d`](https://github.com/germ-network/atproto-pmr/commit/1a9278d92ebb06604c0c01f6d0d70bf9d69bfb04) Thanks [@germ-mark](https://github.com/germ-mark)! - Add nullable permission recency to public can-message results and held summary verdicts for display ranking. Track declaration messaging-key first-seen history separately from repository-signer evidence, preserve unknown legacy observations, and use active follow-record TID hints. Read public recency in batched request-side D1 and KV operations, including non-owner sender holders.

## 0.2.0

### Minor Changes

- [#87](https://github.com/germ-network/atproto-pmr/pull/87) [`4433633`](https://github.com/germ-network/atproto-pmr/commit/44336337b57fd4c6a760767158aca33880029c35) Thanks [@germ-mark](https://github.com/germ-mark)! - Add monitor evidence for declaration summaries. Evidence binds retained observation ages and a remaining recheck TTL to the exact declaration record, signed repository commit, verified key authority, assurance mode, and monitor hostname. Full custody-chain evidence is preferred; a fresh current-key/AppView/PDS cross-check is an explicitly weaker seed path. Summary records use compact CBOR durations, and legacy or unprovable evidence is explicitly unavailable.

- Updated dependencies [[`4433633`](https://github.com/germ-network/atproto-pmr/commit/44336337b57fd4c6a760767158aca33880029c35)]:
  - @germ-network/atproto-pmr-core@0.1.12
  - @germ-network/atproto-pmr-monitor@0.1.12

## 0.1.11

### Patch Changes

- [#84](https://github.com/germ-network/atproto-pmr/pull/84) [`beac15d`](https://github.com/germ-network/atproto-pmr/commit/beac15d34904127a1e928085976fbd0d05ece083) Thanks [@germ-mark](https://github.com/germ-mark)! - A follow-stream frame whose handling throws no longer loses its edge silently. It is still never retried and never holds the cursor, but its author's follow listing is queued again when the DID is in interest (a follow, block, `#sync` or active `#account` frame; a listing already running keeps its progress and a fresh one follows it), so the lost follow or block edge is usually repaired at the next listing. The failure is logged as `monitor: follow frame failed` with the error's name, message and a truncated stack plus the event's kind, DID, cursor and, for a commit, collection, operation and rkey; a failed relist is logged as `monitor: follow frame relist failed` and a failed counter write as `monitor: follow frame failure count failed`. `ingestStatus()` gains `followFrameFailures` (`count`, `lastAtMs`, `lastErrorName`; additive, not a spec surface). `ListingQueueReason` gains `lost-frame`.

- [#86](https://github.com/germ-network/atproto-pmr/pull/86) [`91e0eb3`](https://github.com/germ-network/atproto-pmr/commit/91e0eb38d8bc2780a49b708b8001afd78bea4d83) Thanks [@germ-mark](https://github.com/germ-mark)! - `settleDue` no longer abandons the rest of its batch when recording one DID's deferral fails (`deferPending` or `retryCapMs` throwing): the failure is logged as `monitor: settle defer failed` with the DID, that row stays due as it was, and the remaining DIDs settle. A live answer for a DID marked deleted by a permanent answer (a commit, refresh or quiet settle through `complete` or `completeQuietly`) now lifts the mark the way a reversible answer does: a watched did:plc is owed its PLC log again at once, rather than only when its interest membership flips.

- Updated dependencies [[`beac15d`](https://github.com/germ-network/atproto-pmr/commit/beac15d34904127a1e928085976fbd0d05ece083), [`91e0eb3`](https://github.com/germ-network/atproto-pmr/commit/91e0eb38d8bc2780a49b708b8001afd78bea4d83)]:
  - @germ-network/atproto-pmr-core@0.1.11
  - @germ-network/atproto-pmr-monitor@0.1.11

## 0.1.10

### Patch Changes

- [#83](https://github.com/germ-network/atproto-pmr/pull/83) [`f41279d`](https://github.com/germ-network/atproto-pmr/commit/f41279d96a35993788af64596e15e94e617e2e77) Thanks [@germ-mark](https://github.com/germ-mark)! - A secondary record's failed settle is no longer silent: the failure stays on its `rec_pending` row (with when it was first owed), each deferral logs `monitor: secondary settle deferred`, retries back off up to the declaration's retry cap (the DID's refresh interval where it has one), and one failing record no longer ends the batch. `ingestStatus()` gains `secondaryPending` and `gonePermanent` (additive; not a spec surface). `RecordNotFound` is now reversible, since an account can publish the record again; only `RepoNotFound` (and a PLC tombstone) stays permanent, and a reversible answer lifts a DID's deleted mark. A repeated gone answer is recorded quietly, and a DID returning from gone is announced even at an unchanged rev. Every DID marked deleted before the upgrade is asked once more (expect `pending` to spike once after deploy), and a migrated DID answering with a signed exclusion proof can retire its relay registration. `SecondaryIndex.deferSecondary` now takes the failure and answers the stored attempts.

- Updated dependencies [[`f41279d`](https://github.com/germ-network/atproto-pmr/commit/f41279d96a35993788af64596e15e94e617e2e77)]:
  - @germ-network/atproto-pmr-core@0.1.10
  - @germ-network/atproto-pmr-monitor@0.1.10

## 0.1.9

### Patch Changes

- [#79](https://github.com/germ-network/atproto-pmr/pull/79) [`8c04eb7`](https://github.com/germ-network/atproto-pmr/commit/8c04eb7e2f128eaa86cea003152ed9b033115c5c) Thanks [@germ-mark](https://github.com/germ-mark)! - Seams for a deployment to extend the relay. With none configured, behaviour and encoding are unchanged.

  - `ingestAuthenticatedPut` stores a put whose sender the caller has already authenticated, exactly as a verified pair put is stored (admission, pool, quota, replay record), and `handlePairPut` now runs through it. `MessageRef.ext` carries deployment fields, emitted beside `sd`/`dc` on every delivery path; `RESERVED_ENTRY_KEYS` lists the keys it may not use.
  - `OwnerDeps.registrationExtension` parses extra registration-create fields (stored whole on every create, so an omitted key is withdrawn), runs `onCommitted` before the `201`, and adds keys to `GET /pmr/v1/registration` through `readFields`.
  - `KVDirectory.onRemoved(did, locator)` is raised once per registration removed by replace, retire or deregister.
  - `IngestDeps.onSettled` (and `InterestDeps.onSettled`, `MonitorIngest.onSettled`) fires after each verified declaration is stored and with `null` when one is disposed.
  - `kvFirehoseCoverage` is exported from the monitor-cloudflare package.

- [#78](https://github.com/germ-network/atproto-pmr/pull/78) [`51dcfea`](https://github.com/germ-network/atproto-pmr/commit/51dcfea6dc698266dc591698be0ac4bdcad2aeae) Thanks [@germ-mark](https://github.com/germ-mark)! - Request signatures may be made with an ML-DSA-65 key. `parseAkpMlDsa65Key`, `thumbprintAkpMlDsa65`, `parseCosePublicKey` and their encoders handle the AKP COSE_Key (RFC 9964); `verifyRequestSignature` takes a `CosePublicKey` (bare bytes stay Ed25519) and picks the algorithm from the key's type, requiring `alg` to be `ed25519` or `ml-dsa-65` to match; `requestSignatureAlg` exposes that mapping. `signRequest` accepts `key: SigningKey` for an ML-DSA-65 seed (hedged unless `deterministic: true`) alongside the existing `secretKey`. A bare key of the wrong length is now refused as "malformed key". `@noble/*` is pinned to 2.4.0 and `@noble/post-quantum` 0.7.1 is added; the anchor key and its endpoints are unchanged.

- [#74](https://github.com/germ-network/atproto-pmr/pull/74) [`ec0cc5c`](https://github.com/germ-network/atproto-pmr/commit/ec0cc5cffce7c749057b2e4993369cfbc17c31a3) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor no longer swallows settle failures. Each deferral is logged as `monitor: settle deferred` with the DID, attempts and reason, and the pending row keeps when it was first owed and its last failure. Retries back off exponentially, capped at the DID's refresh interval (30 days where refresh does not cover it), and a new event for the DID resets the backoff. `MonitorIngest` gains read-only `ingestStatus()` and `pendingDetail(did)` for backfill and pending progress, and a throwing settle no longer skips the rest of the alarm. Non-terminal XRPC errors from the guarded fetches now carry the error name.

- [#72](https://github.com/germ-network/atproto-pmr/pull/72) [`dd0fb84`](https://github.com/germ-network/atproto-pmr/commit/dd0fb843c3df0422aca8b34c53710e58186de3f3) Thanks [@germ-mark](https://github.com/germ-mark)! - The owner's summary carries the monitor's coverage: `w`, the earlier of the firehose and PLC covered-through instants in ms (null when either is missing), and `l`, the summary's contacts the monitor has not caught up on (sorted DIDs). Both appear on every `200`, are per response and not part of a stored state, so old decoders ignore them. `SummaryPageDeps` gains `getFirehoseCoverage` and `getPlcCoverage` (wire `kvFirehoseCoverage(env)` and `kvPlcCoverage(env)`; `PLC_EXPORT_STREAM_URL` must stay set or `w` is always null), and the summary reads coverage before the index and any record.

  The monitor publishes `firehose:coverage` from its alarm: the stream cursor held back by the oldest owed event, including a fetch applied within the last 60 s, with DIDs owed an event over ten minutes old moved to a lagging list. A stream gap (a cursor older than `JETSTREAM_LOOKBACK_MS` at connect, or a first frame past `JETSTREAM_RESUME_TOLERANCE_MS` after a resume) starts a new run and owes every served declaration. `MonitorIndex` gains `owedGenOf`, and `owe` takes an optional stream time; the ingest object migrates `pending` at construction and adds `applied_recent`.

  Fixes a race where an event owed while a fetch was in flight was discharged by that older fetch: every discharge now deletes only the generation the fetch started under.

- Updated dependencies [[`8c04eb7`](https://github.com/germ-network/atproto-pmr/commit/8c04eb7e2f128eaa86cea003152ed9b033115c5c), [`51dcfea`](https://github.com/germ-network/atproto-pmr/commit/51dcfea6dc698266dc591698be0ac4bdcad2aeae), [`ec0cc5c`](https://github.com/germ-network/atproto-pmr/commit/ec0cc5cffce7c749057b2e4993369cfbc17c31a3), [`dd0fb84`](https://github.com/germ-network/atproto-pmr/commit/dd0fb843c3df0422aca8b34c53710e58186de3f3)]:
  - @germ-network/atproto-pmr-core@0.1.9
  - @germ-network/atproto-pmr-monitor@0.1.9

## 0.1.8

### Patch Changes

- [#69](https://github.com/germ-network/atproto-pmr/pull/69) [`f0fcede`](https://github.com/germ-network/atproto-pmr/commit/f0fcedeb35f4b95c1669b3637158271ea1975c04) Thanks [@germ-mark](https://github.com/germ-mark)! - A registration the monitor's verified view shows is for a different anchor, or whose declaration is verifiably gone, is now retired: destroyed with its mail (new `MonitorVerifiedAnchorRequest`, `applyVerifiedAnchorObservation`, `Directory.retire`). A paused registration now queues mail instead of dropping it. Deregistration tombstones the anchor, which then cannot register again. Deployments call `monitorVerifiedAnchor` + `applyVerifiedAnchorObservation` from their recheck path.

- [#66](https://github.com/germ-network/atproto-pmr/pull/66) [`c973d81`](https://github.com/germ-network/atproto-pmr/commit/c973d812f150e4c1adde7e9ea7f8191c86c9cb02) Thanks [@germ-mark](https://github.com/germ-mark)! - Include the HTTP status and response body in the error when a Jetstream or export socket upgrade is refused.

- Updated dependencies [[`6975ce8`](https://github.com/germ-network/atproto-pmr/commit/6975ce845c771799d7895704402342980418584f), [`f0fcede`](https://github.com/germ-network/atproto-pmr/commit/f0fcedeb35f4b95c1669b3637158271ea1975c04), [`9069f2a`](https://github.com/germ-network/atproto-pmr/commit/9069f2a2917b61f890b3a453dfb333c573cb4e66), [`742b8ab`](https://github.com/germ-network/atproto-pmr/commit/742b8ab8fb57f32b0dafc6299c7c8af9682f1de5)]:
  - @germ-network/atproto-pmr-core@0.1.8
  - @germ-network/atproto-pmr-monitor@0.1.8

## 0.1.7

### Patch Changes

- [#64](https://github.com/germ-network/atproto-pmr/pull/64) [`d593945`](https://github.com/germ-network/atproto-pmr/commit/d593945a5df22e75d0df8ce863c342078a3ee72e) Thanks [@germ-mark](https://github.com/germ-mark)! - Fix the follow/profile/block Jetstream socket: send one `collections` parameter per collection instead of a comma-joined list, which Jetstream rejects with HTTP 400.

- Updated dependencies []:
  - @germ-network/atproto-pmr-core@0.1.7
  - @germ-network/atproto-pmr-monitor@0.1.7

## 0.1.6

### Patch Changes

- [#55](https://github.com/germ-network/atproto-pmr/pull/55) [`848de1e`](https://github.com/germ-network/atproto-pmr/commit/848de1e573f0237f8498cf8a9f2f41250e7e642d) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor ingests `app.bsky.graph.block` records and serves an owner their own block list through the authenticated summary.

  Blocks of a served graph's owner, and a non-owner in interest's blocks of registered DIDs, are kept in a new D1 `blocks` table (migration `0002_blocks.sql`; apply it before deploying) beside the follows. They arrive on the follow socket, which now subscribes to the block collection (a one-time change of its URL), and listings read them with the follows: owner repos verify both collections in one `getRepo` pass (`verifyRepoCollections`, each under its own cap, with the new optional `MAX_BLOCKS`), paged and mutual listings page follows then blocks. A DID's blocks are pruned with its follows. Blocks are not projected or served publicly, since no device reads other DIDs' block lists and serving them would cost; they have no projection or route.

  The owner's summary carries their own blocks under `b` (`SummaryDelta.ownBlocks`, null when unchanged). The ingest object answers `ownBlocks(did)` over RPC (`MonitorOwnBlocksRequest`), and a relay passes `blocks: monitorOwnBlocks(env)` in its summary deps; a failed read answers `503`, an unserved graph `409`. `BlockEdgeStore.isBlocked` answers whether one DID's kept block names another. `MONITOR_COLLECTIONS` now refuses the follow and block collections.

- [#59](https://github.com/germ-network/atproto-pmr/pull/59) [`fb8969d`](https://github.com/germ-network/atproto-pmr/commit/fb8969d03d33aea86d9bbc44a34f349b3fdf01d2) Thanks [@germ-mark](https://github.com/germ-mark)! - Add the "can A message B?" verdict: `GET /pmr/v1/can-message/{sender}/{recipient}` (`handleCanMessageRead`) answers `yes`, `no` or `unknown` for one pair, computed from the recipient's declared allow policies and the Bluesky graph. It serves a verdict, never a follow or block list; a Bluesky block vetoes every policy, and missing graph data reads as `unknown`, not `no`.

  The recipient's policy is the `AnchorPolicy` in its declaration's keyPackage (`readAnchorPolicy`, `declaredPoliciesOf`). The KV snapshot of a verified declaration now carries its decoded policies in metadata (optional; older entries are read from the CAR). `computeCanMessage` / `computeCanMessageMany` take a `PolicySource` and a batched `SenderGraphReader`; monitor-cloudflare adds `d1SenderGraphReader` and `BlockEdgeStore.blockersOf`. The route is mounted by the deploying Worker.

- [#60](https://github.com/germ-network/atproto-pmr/pull/60) [`2d32f67`](https://github.com/germ-network/atproto-pmr/commit/2d32f67dac1182b3effddec2aa77301252ced37e) Thanks [@germ-mark](https://github.com/germ-mark)! - The follow-edge index no longer keeps a change log. Nothing read the D1 `graph_changes` table once the graph projector left, yet every edge, holder and served change wrote rows into it that the alarm then pruned.

  Removed: `GraphChangeReason`, `GraphChangeRow` and `GraphChangeLog` (core); `d1GraphChangeLog`; `pruneGraphChanges`, `GRAPH_CHANGE_RETENTION_MS` and `FollowEdgeWriter.pruneChanges` (monitor); the `GRAPH_PRUNE_BATCH` variable, which can be dropped from the Worker config. The writers send fewer statements, so the budgets are smaller: a mirrored DID takes 5 statements (was 11), a flushed chunk of 25 follow creates 2 (was 5) and of deletes 1 (was 3), a drained chunk 2 (was 4). One alarm clears about 4,950 listed edges (was 2,450).

  Schema: `0001_follow_graph.sql` no longer creates `graph_changes`; it is edited in place, so a D1 that has not applied it needs nothing. A D1 that already applied 0.1.5's `0001` keeps an orphan table: `DROP TABLE graph_changes`.

- [#58](https://github.com/germ-network/atproto-pmr/pull/58) [`8f8356c`](https://github.com/germ-network/atproto-pmr/commit/8f8356cdc14c06595e32ecbca1357ec80d5c05b5) Thanks [@germ-mark](https://github.com/germ-mark)! - No route, store or job publishes a follow graph, and the summary carries none.

  Removed: `GET /pmr/v1/graph/{did}` (`handleGraphRead`), the `graph:<did>` KV projection (`kvGraphProjections`), the graph projector (`runGraphProjector`, `GRAPH_PROJECTOR_BATCH` and its types), the projection store types (`GraphProjectionStore`, `GraphProjectionWriter`, `GraphReadDeps`), `projectGraph`, and the graph wire types and codecs (`GraphReadResponse`, `GraphEdge`, `GRAPH_READ_KEYS`, `GRAPH_EDGE_KEYS`, `encodeGraphReadResponse`, `decodeGraphReadResponse`). The summary no longer has `g` (`SummaryDelta.graph`; the key is retired), and the stored baseline holds the owner's DID instead of a graph. Devices read the record and DID-document routes and the owner's summary only.

  The summary chooses its contacts privately: the ingest object answers `ownGraph(did)` over RPC (`MonitorOwnGraphRequest`, one D1 batch via `FollowEdgeStore.ownEdges`), and a relay passes `graph: monitorOwnGraph(env)` in its summary deps instead of `projections`. A summary poll now makes two ingest RPCs (`ownGraph` and `ownBlocks`) where it made one KV read. `409` now means the owner's graph is not served yet; a failed graph or blocks read answers `503`. `SummaryOwnBlocksError` is now `SummaryOwnerReadError`, and `FollowEdgeStore.following`/`followers` are replaced by `ownEdges`; core exports `ownerGraph`, `OwnerGraph` and `OwnerGraphEdge`. When deploying, unmount the graph route, remove `GRAPH_PROJECTOR_BATCH` from the Worker config, and delete any `graph:<did>` keys left in the records KV.

- [#61](https://github.com/germ-network/atproto-pmr/pull/61) [`79a62ba`](https://github.com/germ-network/atproto-pmr/commit/79a62ba915a06ff7ffc087fe43c51310ea461607) Thanks [@germ-mark](https://github.com/germ-mark)! - A pair put is judged when it arrives: does the hosted recipient accept this sender? The relay routes it in one `PMRStore.receive` call: delivered to an admitted mailbox, pooled with the verdict's reasons, or handled as from a blocked sender. The recipient's Bsky blocks are mirrored into the relay block at accept and at each catch-up. Every outcome stays a `202` or `429`.

  Added: `PairPutDeps.admission` (`AdmissionSource`, `admissionOrUnavailable`, `admissionOf`), `PMRStore.receive`, `syncBskyBlocks` and `listBskyBlocked`, `block(key, now, source)`, `syncOwnerBlocks`, `EventsDeps.blocks` and `OwnerDeps.blocks`, and `d1AdmissionSource` in monitor-cloudflare. `d1SenderGraphReader` and `d1BlockEdgeStore` now take `Pick<D1Database, "prepare" | "batch">`. `GET /pmr/v1/pool` entries gain `v` and `r` for a sender the relay judged, and `GET /pmr/v1/blocks` gains `bs`. A yes admitted only by `open` is held back and pools as unknown until a relay bounds admitted senders.

  When deploying, pass `admission: d1AdmissionSource({ db, snapshots })` in the pair-put deps and `blocks: monitorOwnBlocks(env)` in the owner deps. The relay Worker then needs bindings to the monitor's D1 database and records KV; it only reads them (graph reads go through a D1 session that may be served by a replica), but D1 has no read-only binding. Without `admission`, puts behave as before.

- [#62](https://github.com/germ-network/atproto-pmr/pull/62) [`8381ebe`](https://github.com/germ-network/atproto-pmr/commit/8381ebe100e1ad751abf84d598abb4f11e36230a) Thanks [@germ-mark](https://github.com/germ-mark)! - The owner's summary carries the owner's can-message verdict for each covered contact: changed verdicts under `c` (`SummaryDelta.verdicts`) and the contacts that lost one under `y` (`droppedVerdicts`). A contact with no servable declaration has no verdict, which is not a `no`.

  Deployers must pass the new required `senderGraph` in the summary deps, `d1SenderGraphReader(<graph D1>.withSession())`, so the relay binds the monitor's D1; `d1SenderGraphReader` and `d1BlockEdgeStore` now accept a D1 session. A can-message verdict that only `open` admits is now `unknown [policy-not-enabled]` on the public route and in the summary, as receive-time admission already treated it (the rule now lives in `evaluateCanMessage`; `POLICY_NOT_ENABLED` is still exported). A failed read of the contacts' graph facts answers `503` with `Retry-After`. A custom `SummaryIndexReader` must return a declaration entry's stored `policies` (`SummaryHeldEntry.policies`), or every contact reads `unknown [declaration-unavailable]`; `kvSummaryIndexReader` does. New exports: `indexPolicySource`, `SummaryVerdict`, `SUMMARY_VERDICT_KEYS`, and `D1Reader` in monitor-cloudflare. A summary poll makes one more set of D1 reads, through a replica session and not through the ingest object. Summary baselines stored before this change resend every verdict once, and a declaration stored before policies were kept reads `unknown [declaration-unavailable]` in the summary until the account's next repo commit rewrites it.

- Updated dependencies [[`848de1e`](https://github.com/germ-network/atproto-pmr/commit/848de1e573f0237f8498cf8a9f2f41250e7e642d), [`fb8969d`](https://github.com/germ-network/atproto-pmr/commit/fb8969d03d33aea86d9bbc44a34f349b3fdf01d2), [`2d32f67`](https://github.com/germ-network/atproto-pmr/commit/2d32f67dac1182b3effddec2aa77301252ced37e), [`8f8356c`](https://github.com/germ-network/atproto-pmr/commit/8f8356cdc14c06595e32ecbca1357ec80d5c05b5), [`79a62ba`](https://github.com/germ-network/atproto-pmr/commit/79a62ba915a06ff7ffc087fe43c51310ea461607), [`8381ebe`](https://github.com/germ-network/atproto-pmr/commit/8381ebe100e1ad751abf84d598abb4f11e36230a)]:
  - @germ-network/atproto-pmr-core@0.1.6
  - @germ-network/atproto-pmr-monitor@0.1.6

## 0.1.5

### Patch Changes

- [#54](https://github.com/germ-network/atproto-pmr/pull/54) [`43de8ae`](https://github.com/germ-network/atproto-pmr/commit/43de8aecece665eb7b88494d8c590a44ab49a726) Thanks [@germ-mark](https://github.com/germ-mark)! - Devices can read a DID's signed `did:plc` operation log, or a `did:web` document as a hint.

  New in core: `handleDidDocRead` (`GET /pmr/v1/did/{did}`) with its codec (`DID_DOC_READ_KEYS`, `PLC_LOG_ENTRY_KEYS`, `PLC_COVERAGE_KEYS`) and `PlcLogStore`; `parsePlcAuditLog`, `verifyPlcLog`, `appendPlcLogEntry` and `PlcLogError`, which verify a log the way a device does (including a legacy `create` genesis and nullified operations); `fetchPlcAuditLog`. `verifyMultikeySignature`, `encodeDagCbor` and `base32Lower` are now exported from repo-proof internals for them.

  The monitor keeps a log for each watched `did:plc` DID: the export stream extends it (an appended operation's signature is checked) or owes a fetch of the directory's audit log, which `drainPlcLogs` fetches and verifies at a bounded rate (`PLC_LOG_DRAIN_BATCH`, default 20 per alarm) before it is stored and published as `plclog:<did>` (`kvPlcLogs`). A stored log confirms the document it renders. `intakePlcEvent` takes an optional `PlcLogIndex`, and `PlcExportEvent` gains `entry`. After a restart of the stream's unbroken run every held log is fetched again, so a large `everyone` deployment spends many alarms re-fetching.

- [#53](https://github.com/germ-network/atproto-pmr/pull/53) [`e51f69c`](https://github.com/germ-network/atproto-pmr/commit/e51f69c92c23fe5ef4d8b511e1f8dc6756fb9fbf) Thanks [@germ-mark](https://github.com/germ-mark)! - Device reads serve the rev and CID ingest verified and fail closed on a rotated signing key, and the owner's summary is paged.

  `handleRecordRead` takes `rev` and `cid` from the stored snapshot's verified metadata, and requires `RecordReadDeps.signingKeys`: a snapshot verified under a key other than the DID's trusted current key, or for a `did:plc` DID with no trusted key, reads `unverifiable`; `did:web` is served on its ingest verdict. `readSigningKeyFrom`, `servableUnderRotation` and `kvReadSigningKeys` (monitor-cloudflare) implement the trust rule: a cached document is trusted while the PLC stream has covered it continuously since its fetch, otherwise for ten minutes.

  Wire change: the summary response gains `more` (`m`) and `truncated` (`n`); a decoder that ignores unknown keys is unaffected. A response carries at most `SUMMARY_PAGE_RECORDS` changed records; `handleSummaryRead` now takes `SummaryPageDeps` (`buildSummary` and `SummaryDeps` are removed) and `kvSummaryIndexReader` (monitor-cloudflare) builds the index from bulk metadata reads without reading any CAR. An owner's contacts are capped at `SUMMARY_MAX_RECORDS` over the watched count.

  Breaking for custom stores: `PMRStore.putSummaryIndex` takes an optional `replaces` token. `PMRObject` stores each index in size-bounded parts.

- [#39](https://github.com/germ-network/atproto-pmr/pull/39) [`35c650e`](https://github.com/germ-network/atproto-pmr/commit/35c650e75818ced2812e3797f5adc4057083fb70) Thanks [@germ-mark](https://github.com/germ-mark)! - Device-facing read API handlers: public record and graph reads, and the owner's summary with `?since=` token deltas. Routes are wired by the deployment.

  New in core: `handleRecordRead` (`GET /pmr/v1/records/{did}/{collection}/{rkey}`, with `RecordReadDeps.serves` gating which DIDs are served), `dedupedRecheck`, `projectGraph`, `handleGraphRead` (`GET /pmr/v1/graph/{did}`), `GraphProjectionStore`, `GraphProjectionWriter`, the record and graph response codecs, `handleSummaryRead` (`GET /pmr/v1/summary`), `buildSummary`, `diffSummaryIndex`, the summary codec with `SUMMARY_DELTA_KEYS` / `SUMMARY_RECORD_KEYS`, and `SUMMARY_TOKENS_KEPT`. Public reads are unauthenticated and `no-store`; a lapsed declaration is served as held and its re-check goes to `waitUntil`.

  Breaking for custom stores: `PMRStore` gains `putSummaryIndex` / `getSummaryIndex`; `PMRObject` implements them.

  New in monitor-cloudflare: `kvGraphProjections`, the KV store for graph projections under `graph:<did>`.

- [#51](https://github.com/germ-network/atproto-pmr/pull/51) [`6b6e32a`](https://github.com/germ-network/atproto-pmr/commit/6b6e32ab2491132cea5d0dc420e18eed907b81a7) Thanks [@germ-mark](https://github.com/germ-mark)! - DID documents follow the allow list: a fetch stores a document only for a watched DID, follow listings keep the document they resolved through, and an identity hint owes the signing-key update for every watched DID. Patch-only: the packages are pre-1.0, and a minor bump would cascade the fixed group to 1.0.0.

- [#43](https://github.com/germ-network/atproto-pmr/pull/43) [`8c90282`](https://github.com/germ-network/atproto-pmr/commit/8c90282588d42add175511763b32124a9916295f) Thanks [@germ-mark](https://github.com/germ-mark)! - Keep a DID document for each watched DID, and let a relay trust it for 24 hours under published export-stream coverage, ten minutes otherwise.

  A monitor stores the document its fetches resolve (the record fetch and the refresh's head read) and, for `did:plc` with `PLC_EXPORT_STREAM_URL` set, renders each operation on the export stream into the document the directory serves. Writes are ordered by when the directory held the state they describe. `MonitorIngest` publishes `doc:<did>` to the records store, and `plc:coverage` once the stream's unbroken run is stored with the cursor. The export consumer is the one that already keeps the signing-key cache current: still one socket, one cursor and one decode.

  New in core: `renderPlcDocument`, `storedSigningKeyResolver`, `pdsResolutionFromDocument`, `STORED_DID_DOCUMENT_MAX_AGE_MS`, `PLC_COVERAGE_MAX_LAG_MS`, `PlcCoverage`, `StoredSigningKeyResolverDeps`; `fetchDidDocument` and `extractSigningKey` are now exported from the package index.

  New in monitor: `DidDocumentSink`, `FETCH_AS_OF_SKEW_MS`, `PlcDocumentChange`, `IngestDeps.didDocuments`, `FetchedRecord.didDocument`, `FetchedDidDocument`, `FetchHeadRevOptions` (`onDidDocument`, `nowMs`), `FetchRecordOptions.nowMs`. `PlcExportEvent` gains `createdAtMs` and `change`; `intakePlcEvent` takes an optional document sink; `KeyUpdateIndex.advancePlcCursor` and `oweKeyUpdate` take an optional `createdAtMs`.

  New in monitor-cloudflare: `kvDidDocuments`, `kvPlcCoverage`. `MonitorIngest` implements `DidDocumentSink`, adds `publishDidDocuments` and `publishPlcCoverage`, and its PLC cursor row also carries the coverage run's start. A subclass that overrides `fetchHeadRev` must pass its document to `recordDidDocument`.

- [#49](https://github.com/germ-network/atproto-pmr/pull/49) [`6821731`](https://github.com/germ-network/atproto-pmr/commit/6821731dbfc10a42e939e8de7ef216f797663675) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor drains its logged follow changes into the follow-edge index, and keeps each DID's count of graph-owner followers in step with every edge write, so under the `registered` policy a registered user's followees join interest as they are followed. No graph is served yet. Deploy note: under `registered`, the first drain of the follow log kept since the follow/profile socket shipped joins every followee in that backlog at once; their quiet declaration and profile fetches follow over the next alarms, bounded by `SETTLE_BATCH`. A patch bump because the packages are pre-1.0 and a minor would cascade to 1.0.0.

- [#48](https://github.com/germ-network/atproto-pmr/pull/48) [`b725c00`](https://github.com/germ-network/atproto-pmr/commit/b725c00607a0e9c73ab7fb8f743c8b6d0fa94c77) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor gains the follow-edge index in D1: a schema in `migrations/`, a writer the ingest object drives, the read surfaces `d1FollowEdgeStore`, `d1GraphChangeLog` and `d1InterestReader`, and an alarm step mirroring who is served, who holds a declaration and who is in interest. No graph is served yet: a graph owner is served only once its follows are listed, which comes later. Breaking for deployments: the ingest object now requires a D1 binding `graph` with the migrations applied, under both interest policies, and fails at startup without it. A patch bump because the packages are pre-1.0 and a minor would cascade to 1.0.0.

- [#50](https://github.com/germ-network/atproto-pmr/pull/50) [`45971f2`](https://github.com/germ-network/atproto-pmr/commit/45971f28cedea6ce4cab9b72c2330716e47588a6) Thanks [@germ-mark](https://github.com/germ-mark)! - Follow listings for the follow-edge index: a graph owner's repo is read once with `getRepo`, verified, staged in the monitor's own storage and written to D1 across alarms; an owner past the walk's caps, and a non-owner's mutual hints, are listed by unverified `listRecords` pages.

  New in core: `guardedFetchStream` (a streamed, guarded fetch raising `FetchTimeoutError` or `BodyTooLargeError`), and on `verifyRepoCollection` the `maxRecords` cap (`record-cap-exceeded`) and the `onRetained` report of what the read kept (`RetainedBlocks`).

  Patch, not minor: the packages are pre-1.0 and a minor bump would cascade to 1.0.0. The monitor object's own SQLite gains tables and columns on first start; no D1 migration and no new binding.

- [#47](https://github.com/germ-network/atproto-pmr/pull/47) [`cc7ff76`](https://github.com/germ-network/atproto-pmr/commit/cc7ff76f97b50e18670490d3cadfd432177ce54f) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor keeps a second Jetstream socket for follows and the `MONITOR_COLLECTIONS` records, with its own cursor. Follow changes by graph owners and registered users, and `#sync`/`#account` re-listing requests, are logged for the edge index that comes later; a live profile commit for a DID in interest owes a fetch. Breaking for custom code: `CommitEvent.subject` and `IdentityEvent.active`/`status` are now required, and `clearSecondary`/`completeSecondary`/`disposeSecondary` take the owed rev. A patch bump because the packages are pre-1.0 and a minor would cascade to 1.0.0.

- [#52](https://github.com/germ-network/atproto-pmr/pull/52) [`d6b4fda`](https://github.com/germ-network/atproto-pmr/commit/d6b4fdac6cac4bf1105279c3f91e4ce61cc97a50) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor keeps the public graph projections in step with the edge index, and a lapsed-declaration read can ask for an earlier refresh.

  `runGraphProjector` (monitor) tails the edge index's change log from the alarm, re-projecting each served graph a row names, deleting the projection of one no longer served, and rebuilding when its cursor falls behind retention. `GRAPH_PROJECTOR_BATCH` (default 200) bounds the DIDs written per alarm. `GraphProjectionWriter` gains `listDids`, implemented by `kvGraphProjections`.

  `MonitorRecheckRequest` (core) and `MonitorIngest.requestRefresh` queue a DID for refresh ahead of the usual order without making it due, at most a quarter of a batch; `monitorRecheck(env)` (cloudflare) is the relay's `requestRecheck` for a bound monitor.

  Also exported, not yet implemented and not used by any route: the read signing-key reader, the paged summary (`more`, `truncated`), the PLC operation-log verifier and the DID-document read. They arrive in follow-up releases.

- [#46](https://github.com/germ-network/atproto-pmr/pull/46) [`0219ae2`](https://github.com/germ-network/atproto-pmr/commit/0219ae2b969c95e340c9f52e87ba73868f1ca9b9) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor keeps an allow list (`INTEREST_POLICY`: `registered`, the default, or `everyone`) and snapshots the records in `MONITOR_COLLECTIONS` (for example `app.bsky.actor.profile/self`) quietly for every DID on it: no digest-window entry, no push. DIDs join and leave with an epoch check, KV first and then the index; the head check runs per DID (hourly for holders, `REFRESH_NONHOLDER_STALE_AFTER_MS`, default 24 h, for DIDs that hold no declaration); under `registered` the declaration socket ignores commits for DIDs outside the list. These are patch bumps on purpose: the packages are pre-1.0, and a minor would cascade all four packages to 1.0.0.

  Deploy breaks:

  - The default policy is `registered`, which requires a `pmrDirectory` KV binding and fails at startup without one. A deployment that watches every declaration holder (the Germ deployment) must set `INTEREST_POLICY=everyone` before taking this release; `pmrDirectory` is then optional.
  - New settings: `INTEREST_POLICY`, `MONITOR_COLLECTIONS`, `REFRESH_NONHOLDER_STALE_AFTER_MS`, `UNREGISTER_GRACE_MS`, `INTEREST_BATCH`, and the `pmrDirectory` binding. Unset `MONITOR_COLLECTIONS` keeps no secondary.
  - The ingest object adds `interest`, `interest_transitions`, `reg_state` and `rec_pending` tables and a `pending.quiet` column; under `everyone` every held holder is seeded into the list on first start.
  - `IngestDeps.interest` is required; `IngestConfig.policy` is required; `PendingFetch.quiet` is required; `RefreshDeps.secondary` and `refreshDue`'s `nonHolderStaleAfterMs` are required; `RefreshIndex.dueRefresh` takes a third argument.
  - `MonitorIndex` gains `completeQuietly` and an optional `quiet` argument on `completeDeletion`; `InterestIndex.forgetLeft` takes only the DID; `SecondaryIndex` gains `forgetSecondaries`; `SettleOutcome` gains `"left"`.
  - `fetchRecordAt`/`verifyRecordAt` on the ingest object have working defaults over the global `fetch`; override them where the declaration's fetch is overridden.
  - The ingest object's `register`, `unregister` and interest methods are RPC-callable by anything holding a `MONITOR_INGEST` binding. That is acceptable under one operator.

- [#44](https://github.com/germ-network/atproto-pmr/pull/44) [`91cf1ea`](https://github.com/germ-network/atproto-pmr/commit/91cf1ea7c34ac94289586c4b57d0d721d048be18) Thanks [@germ-mark](https://github.com/germ-mark)! - The monitor verifies every fetched CAR at ingest against the signing key of the DID document fetched with it, and stores nothing that does not verify. These are patch bumps on purpose: the packages are pre-1.0, and a minor would cascade all four packages to 1.0.0.

  Deploy breaks:

  - `IngestDeps.verify` is required and returns a `VerifyOutcome`.
  - `FetchedRecord.rev` is removed; the rev now comes from the verified commit.
  - `SnapshotEntry.verifiedWith` and `cid` are required on write.
  - `fetchHeadRev` (the exported function, `RefreshDeps.fetchHeadRev` and the protected method) returns `{ rev, signingKey }`, and the key must be in the form `fetchRecord` returns.
  - `SettleOutcome` gains `"unverifiable"`.
  - A deployment `fetchRecord` that returns `signingKey: null` stores nothing.
  - `MonitorIndex` gains `markAttempted`, `isWatched`, `recordsOf` and `holderStateOf`, and `complete`/`completeQuietly` take the verified CID and key.
  - The ingest object adds `records` (starts empty) and `holder_state` (seeded once from existing rows). Over the first refresh cycle each held snapshot is re-verified, quietly when its CID and key are unchanged.

- [#42](https://github.com/germ-network/atproto-pmr/pull/42) [`325717c`](https://github.com/germ-network/atproto-pmr/commit/325717cf40735670572bed212758d731b7d5e808) Thanks [@germ-mark](https://github.com/germ-mark)! - Keep a relay's cached did:plc signing keys current from the PLC directory's export stream.

  New optional env var on the monitor: `PLC_EXPORT_STREAM_URL`. Unset, nothing changes except that identity events now owe a cache delete for every watched DID; set, `MonitorIngest` holds a second outbound socket, resumes from a stored `seq` (or the tip), and applies each op for a watched DID to the `sk:` cache. For `did:plc` the stream replaces the Jetstream identity hint, which then covers other DIDs only.

  New in monitor: `decodePlcExportFrame`, `intakePlcEvent`, `drainKeyUpdates`, `plcCursorAfterClose`, the `KeyUpdateIndex` and `SigningKeyCacheWriter` interfaces, their `OwedKeyUpdate`, `PlcExportEvent`, `SigningKeyUpdate`, `PlcCursorAction`, `PlcIntakeDecision` and `DrainKeyUpdatesDeps` types, `IngestDeps.keyUpdates`. `MonitorIngest` gains the `KeyUpdateIndex` methods.

  New in monitor-cloudflare: `kvSigningKeyCache`, the `sk:<did>` adapter for the relay's cache and the consumer.

- [#35](https://github.com/germ-network/atproto-pmr/pull/35) [`93f5727`](https://github.com/germ-network/atproto-pmr/commit/93f57278ba7f41fcf5bf535a91b969784f7bcc62) Thanks [@germ-mark](https://github.com/germ-mark)! - Interfaces for the PMR proxy-cache model: per-collection record snapshots, the follow-edge and DID-document stores, the watched-set configuration, and the device read response bodies.

  New: `RecordSnapshotStore`, `StoredRecordSnapshot`, `FollowEdge`, `FollowEdgeStore`, `DidDocument`, `DidVerificationMethod`, `DidService`, `DidDocumentSource`, `CachedDidDocument`, `DidDocumentCache`, `WatchedRecord`, `WatchedDidSet`, `WatchedCollection`, `parseMonitorCollections`, `RecordReadMiss`, `RecordReadResponse`, `GraphEdge`, `GraphReadResponse` with their `*_KEYS` constants, `DECLARATION_COLLECTION_NSID` (core); `snapshotKeys` (monitor-cloudflare).

- Updated dependencies [[`141af0d`](https://github.com/germ-network/atproto-pmr/commit/141af0d9f32ffbce2736eec9d62eb4bd16205dee), [`43de8ae`](https://github.com/germ-network/atproto-pmr/commit/43de8aecece665eb7b88494d8c590a44ab49a726), [`e51f69c`](https://github.com/germ-network/atproto-pmr/commit/e51f69c92c23fe5ef4d8b511e1f8dc6756fb9fbf), [`35c650e`](https://github.com/germ-network/atproto-pmr/commit/35c650e75818ced2812e3797f5adc4057083fb70), [`6b6e32a`](https://github.com/germ-network/atproto-pmr/commit/6b6e32ab2491132cea5d0dc420e18eed907b81a7), [`8c90282`](https://github.com/germ-network/atproto-pmr/commit/8c90282588d42add175511763b32124a9916295f), [`6821731`](https://github.com/germ-network/atproto-pmr/commit/6821731dbfc10a42e939e8de7ef216f797663675), [`b725c00`](https://github.com/germ-network/atproto-pmr/commit/b725c00607a0e9c73ab7fb8f743c8b6d0fa94c77), [`45971f2`](https://github.com/germ-network/atproto-pmr/commit/45971f28cedea6ce4cab9b72c2330716e47588a6), [`cc7ff76`](https://github.com/germ-network/atproto-pmr/commit/cc7ff76f97b50e18670490d3cadfd432177ce54f), [`d6b4fda`](https://github.com/germ-network/atproto-pmr/commit/d6b4fdac6cac4bf1105279c3f91e4ce61cc97a50), [`ebb0fa0`](https://github.com/germ-network/atproto-pmr/commit/ebb0fa0f3b4412154874e4972047325952a57b5b), [`0219ae2`](https://github.com/germ-network/atproto-pmr/commit/0219ae2b969c95e340c9f52e87ba73868f1ca9b9), [`91cf1ea`](https://github.com/germ-network/atproto-pmr/commit/91cf1ea7c34ac94289586c4b57d0d721d048be18), [`325717c`](https://github.com/germ-network/atproto-pmr/commit/325717cf40735670572bed212758d731b7d5e808), [`93f5727`](https://github.com/germ-network/atproto-pmr/commit/93f57278ba7f41fcf5bf535a91b969784f7bcc62), [`559f60f`](https://github.com/germ-network/atproto-pmr/commit/559f60fdac31cdf1b93a4be122e1ba951483384d), [`010eb81`](https://github.com/germ-network/atproto-pmr/commit/010eb81ac3137817ff592ea5e3ca77da1ba9e91a), [`2721824`](https://github.com/germ-network/atproto-pmr/commit/2721824adb9222fafe0c81d81d8d0a4afef852a5)]:
  - @germ-network/atproto-pmr-core@0.1.5
  - @germ-network/atproto-pmr-monitor@0.1.5

## 0.1.4

### Patch Changes

- [#32](https://github.com/germ-network/atproto-pmr/pull/32) [`450cf43`](https://github.com/germ-network/atproto-pmr/commit/450cf43977fa8884848a4eb098711d9cb5ddbb69) Thanks [@germ-mark](https://github.com/germ-mark)! - The relay pins the sender's declaration CID, and verifies it from the monitor instead of the sender's PDS.

  Fix: the anchor key algorithm byte for Ed25519 signing is `3`, not `2` (the identifier table omitted AES-GCM-256 at index 0). This is a pre-existing bug: the relay rejected every real declaration.

  Breaking:

  - The delivery hint is `sd` + `dc` and no longer carries `kt`. `dc` is the declaration record's CID (CIDv1, dag-cbor, sha2-256, base32 lower, `bafyrei…`) and is a freshness cue, not a trust signal. `VerificationHint.anchorKeyThumbprint` is replaced by `declarationCID`; a stored hint without one emits no hint. This applies to `#delivery`, `GET /pmr/v1/messages` and full-form push.
  - `PairPutDeps.resolveDeclaration` returns `SenderDeclarationResolution` (anchor key plus `declarationCID`). Wire `snapshotDeclarationResolver` (with `kvDeclarationSnapshots` and `cachedSigningKeyResolver`) for senders; the PDS resolver is now for owner-DID reads only.
  - A pair put whose sender declaration is unknown, stale or unverifiable, or whose signature fails under the resolved key, answers `409` with `Retry-After` and stores nothing. A validly signed put to an unknown or different recipient still answers `202`.
  - `VerifyOutcome`'s failure arm gains `code: "signature" | "recipient"`.
  - `fetchLatestRev` takes optional terminal-error names.

  New:

  - `verifyRecordProof` / `readRecordFromCar`: single-record repo proofs (CAR, commit signature, MST path).
  - The monitor re-confirms every held snapshot on its alarm, storing advances with an unchanged declaration quietly, so a quiet sender's snapshot stays current. A snapshot unconfirmed for `SNAPSHOT_MAX_AGE_MS` (24 h) is checked against the sender's PDS for change only (required `SnapshotDeclarationDeps.fetchDirect(did, collection, rkey)`; core exports `fetchRecordProofCar` for it; the answer is remembered for 10 min): unchanged stands, changed or gone is not found, an unreadable PDS falls back to the snapshot. `MonitorIngest` gains a `checks` table and `fetchHeadRev`; `kvDeclarationSnapshots` serves `{car, freshAtMs}`.
  - New monitor env vars `REFRESH_BATCH` and `REFRESH_STALE_AFTER_MS` (defaults 64 and 3600000, set in `wrangler.example.toml`; declare them in the env type).
  - Generic snapshot record reader: `snapshotRecordReader` verifies and reads any record from a snapshot (with the 24 h rule); `snapshotDeclarationResolver` is a thin wrapper over it, and `fetchDirect` takes `(did, collection, rkey)`.

- Updated dependencies [[`450cf43`](https://github.com/germ-network/atproto-pmr/commit/450cf43977fa8884848a4eb098711d9cb5ddbb69)]:
  - @germ-network/atproto-pmr-core@0.1.4
  - @germ-network/atproto-pmr-monitor@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [[`f47481b`](https://github.com/germ-network/atproto-pmr/commit/f47481b01861138be218e5ac3025ea35be10f5e1)]:
  - @germ-network/atproto-pmr-core@0.1.3
  - @germ-network/atproto-pmr-monitor@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [[`bbaccf8`](https://github.com/germ-network/atproto-pmr/commit/bbaccf810ca951b18eaab9cd53320eb09b0bb324)]:
  - @germ-network/atproto-pmr-core@0.1.2
  - @germ-network/atproto-pmr-monitor@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [[`ade4873`](https://github.com/germ-network/atproto-pmr/commit/ade4873f39246c0dd9d5ac10435d0bd3880b292a)]:
  - @germ-network/atproto-pmr-core@0.1.1
  - @germ-network/atproto-pmr-monitor@0.1.1
