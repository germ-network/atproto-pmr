/**
 * `@germ-network/atproto-pmr-monitor-cloudflare` — a Durable Object and KV
 * implementation of the seams in `@germ-network/atproto-pmr-monitor`.
 *
 * `@germ-network/atproto-pmr-monitor` is a **peer** dependency: install it
 * yourself, from the same source as this package, so there is exactly one
 * copy and the types unify.
 *
 * A consuming Worker MUST re-export the Durable Object class from its own
 * entry point, because wrangler looks for it on `main`:
 *
 *     export { MonitorIngest } from "@germ-network/atproto-pmr-monitor-cloudflare"
 *
 * **The authoritative fetch is not implemented here.** Subclass to supply
 * it — resolving a DID document and reading that DID's own PDS is a
 * deployment's policy (which resolver, which timeouts), not a storage
 * adapter's. It must return the `#atproto` key of the document it resolved
 * through: a fetch with `signingKey: null` verifies nothing and stores nothing.
 *
 *     export class MyMonitor extends MonitorIngest {
 *         protected async fetchRecord(did: string) { … }
 *     }
 *
 * **`MonitorIngest` is a singleton.** Address it by a fixed name. The
 * stream, the cursor, and the `rev` index are network-wide, where a
 * relay's objects are per registration — which is also why a monitor
 * cannot simply be folded into a relay object, whatever the packaging.
 *
 * Set `PLC_EXPORT_STREAM_URL` to also consume the PLC directory's export
 * stream on a second outbound socket, with one cursor, keeping two things
 * current. The relay's cached did:plc signing keys: both sides of that cache
 * go through `kvSigningKeyCache(env)` (`sk:<did>` in `records`), so point the
 * relay's `cachedSigningKeyResolver` at it. And a stored DID document per
 * watched DID, published to `doc:<did>` with the stream's coverage in
 * `plc:coverage`: a relay reads them through `kvDidDocuments(env)` and
 * `kvPlcCoverage(env)` into `storedSigningKeyResolver`, with
 * `cachedSigningKeyResolver` as its fallback. Wiring that into the relay's
 * `resolveSigningKey` is the deployment's step. A subclass that overrides
 * `fetchHeadRev` must hand its document to `recordWatchedDocument` to keep the
 * stored copy current, and a `fetchRecord` not built on `fetchRecordCar`
 * must return the document it resolved as `didDocument`.
 *
 * **Operator status.** `MonitorIngest` also answers two read-only Durable
 * Object RPC methods, `ingestStatus()` and `pendingDetail(did)` (shapes in
 * `MonitorIngestStatus` and `MonitorPendingDetail` from
 * `@germ-network/atproto-pmr-monitor`). The first is aggregate and names no
 * owed or held DID: whether the baseline backfill finished, how many fetches are owed
 * (declarations, and separately secondary records), how many are due, how long the oldest
 * has waited, and how many held declarations the index has. The second says why one DID is still owed (its
 * attempts, next try and last failure) or that the monitor never owed or held
 * it. Call them over the binding, or from a route of your own behind
 * authentication; they are not part of the monitor's public surface and must
 * stay off its public paths.
 *
 *     const status = await env.ingest.get(env.ingest.idFromName(MONITOR_NAME)).ingestStatus()
 *
 * Every failed settle also logs one `monitor: settle deferred` line carrying
 * the attempts, failure kind, error name and next try; a failed secondary
 * settle logs `monitor: secondary settle deferred` with the collection too.
 * Package logs never carry a DID, an error message or a body. A DID the
 * refresh pass fails on logs `monitor: refresh did failed` with the error
 * name, and a snapshot whose metadata had to be trimmed under KV's
 * cap logs `monitor: snapshot metadata trimmed`, or `monitor: snapshot metadata
 * over cap after trim` when even that leaves it too large to store.
 * With `MONITOR_HOSTNAME` set, a declaration stored without summary evidence
 * logs `monitor: declaration evidence unavailable` (for a deployment
 * `fetchRecord`, most often a missing `didDocument`).
 *
 * The public read paths — the record fetch and the change digest — are
 * deliberately *not* here: they are KV reads that belong in a plain
 * Worker, so the community view scales and caches like the public data it
 * is. Use `kvSnapshotStore` from the request handler.
 *
 * The registration surface's endpoints (`@germ-network/atproto-pmr-monitor`'s
 * `handleMonitorRegistrationCreate`/`handleMonitorRegistrationDelete`) are
 * request-handler code too, and need a `MonitorRegistrationStore` to wire
 * up — `kvMonitorRegistrationStore` is that adapter, for the same reason
 * `kvSnapshotStore` is exported here rather than kept internal to
 * `MonitorIngest`. `monitorWebPushSender` stays unexported: unlike the
 * store, nothing outside `MonitorIngest`'s own `onChange`/`onRegression`
 * needs to compose a sender, matching `@germ-network/atproto-pmr-cloudflare`'s
 * `webPushSender`, which is the same kind of internal-only composition.
 */

export { MonitorIngest } from "./ingest-object"
export { kvMonitorRegistrationStore } from "./registration-store"
export {
    kvSnapshotStore,
    kvDeclarationSnapshots,
    kvRecordSnapshots,
    kvSummaryIndexReader,
    kvMessagingKeyFirstSeenMany,
    kvDeclaredKeyPage,
    type DeclaredKeyRecord,
} from "./snapshot-store"
export { kvDidDocuments, kvPlcCoverage, kvPlcLogs, kvReadSigningKeys } from "./did-document-store"
export { kvSigningKeyCache } from "./signing-key-store"
export { kvFirehoseCoverage } from "./firehose-coverage-store"
export { d1FollowEdgeStore } from "./follow-edge-store"
export { summaryOwnersAffected, type SummaryInputsChange } from "./summary-inputs"
export { requestReleaseTracking, type RequestReleaseCause } from "./request-release"
export { d1BlockEdgeStore } from "./block-edge-store"
export { d1RecipientGraphReader, d1SenderGraphReader } from "./sender-graph-reader"
export { d1AdmissionSource } from "./admission-source"
export type { D1Reader } from "./block-edge-store"
export { d1InterestReader } from "./interest-reader"
export type { MonitorEnv } from "./env"

export { d1PermissionRecencyReader } from "./permission-recency-reader"
