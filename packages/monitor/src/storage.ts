/**
 * The monitor's storage seam, split the way the data's own properties split
 * it (`spec/key-transparency.md`, "Keeping the snapshot current").
 *
 * Two stores, because two access patterns — and, since the DO-read-offload,
 * two *processes*: `SnapshotStore` is the only thing a request handler may
 * touch. `MonitorIndex` is write-path state private to the single writer
 * that holds the stream; no read route may reach it, a boundary
 * `ServeDeps` (`digest.ts`) enforces by not carrying an index at all.
 *
 * - `SnapshotStore` holds bytes the monitor *serves* — records, sealed
 *   digest windows, and the digest marker. Public, re-fetchable,
 *   read-heavy, write-rare. Eventual consistency is acceptable here and
 *   only here: a stale read is `rev` skew (or, for the marker, a
 *   replication lag `serveDigest` detects and stops at), which the trust
 *   model already treats as ordinary.
 * - `MonitorIndex` holds the small state that must be *compared and
 *   queried* under a single writer — the cursor, the `rev` index, pending
 *   fetches, and the open (unsealed) digest window's membership. Once a
 *   window closes, its membership is sealed to `SnapshotStore` and the
 *   index's copy is dropped — the index never holds anything a read route
 *   needs.
 *
 * `rev` comparisons MUST read the index, never the snapshot: the snapshot
 * is a serving copy, not a truth.
 */

import type {
    BlockEdge,
    DidDocument,
    EvidenceAssurance,
    EvidenceAuthorityIdentity,
    SnapshotEvidence,
    FollowEdge,
    InterestPolicy,
    WatchedRecord,
} from "@germ-network/atproto-pmr-core"

export type {
    EvidenceAssurance,
    EvidenceAuthorityIdentity,
    SnapshotEvidence,
} from "@germ-network/atproto-pmr-core"
import type { SigningKeyUpdate } from "./plc-export"
import type { SnapshotCheck } from "./refresh"

/**
 * A position in the upstream stream, in whatever units the stream uses
 * (Jetstream: microseconds). Opaque: a monitor stores and replays it, and
 * never compares it to anything of its own.
 */
export type Cursor = string

/** What the monitor serves for one DID: the verified bytes and their rev. */
export interface SnapshotEntry {
    rev: string
    /** CID of the signed commit that contains this snapshot's record. */
    commitCid?: string | null
    /** The record as CAR — never a parsed form; the client verifies it. */
    car: Uint8Array
    observedAtMs: number
    /** The PDS this was fetched from. */
    source: string
    /**
     * The atproto repo signing key resolved at fetch time; equals
     * `verifiedWith` on an entry written at ingest, and is `null` only for
     * one stored before ingest verified whose document carried none. See
     * `compareObservations`.
     */
    signingKey: string | null
    /**
     * The `#atproto` key the commit signature verified against at ingest;
     * null for an entry stored before ingest verified.
     */
    verifiedWith: string | null
    /** The record's CID (`bafyrei…`) as verified at ingest. */
    cid: string | null
    /** Absent/null on legacy snapshots and entries whose evidence was not provable. */
    evidence?: SnapshotEvidence | null
    /** First observed only after a verified key rotation; null for legacy keys. */
    messagingKeyFirstSeenAtMs?: number | null
}

/** Whether a DID's declaration is held, and if not, whether that can reverse. */
export type HolderState = "held" | "gone-reversible" | "gone-permanent"

/**
 * Why a reversible gone was recorded: `record` only when a live repo's
 * exclusion proof verified the declaration absent; `repo` for everything
 * else (a deactivated, taken-down or suspended repo, or an unproven
 * not-found answer). Only `record` may retire a relay registration; `repo`
 * only pauses it.
 */
export type GoneCause = "record" | "repo"

/** One first observation a snapshot's evidence carries; see `MonitorIndex.retainEvidenceAnchors`. */
export interface EvidenceAnchorRow {
    kind: "commit" | "anchor"
    identity: string
    firstObservedAtMs: number
}

/** Provenance for the first verified observation of a declaration currentKey. */
export interface MessagingKeyHistoryRow {
    fingerprint: string
    firstSeenAtMs: number | null
    recordCid: string | null
    commitCid: string | null
    rev: string | null
    verifiedWith: string | null
}

/** What a completion records about the bytes it just stored. */
export interface VerifiedWrite {
    /** The record's CID, as verified. */
    cid: string
    /** The `#atproto` key the commit signature verified against. */
    verifiedWith: string
}

/**
 * The writer's own state for one held declaration, kept on its index row and
 * written in the transaction that indexes its rev. The ingest object decides
 * from this and never reads the snapshot store back: that store serves public
 * readers and is eventually consistent.
 */
export interface HeldDeclarationState {
    rev: string
    cid: string
    verifiedWith: string
    commitCid: string | null
    /**
     * The declaration's anchor key, which registration retirement compares;
     * stored hex-encoded on the index row.
     */
    anchorKey: Uint8Array | null
    /** Canonical fingerprint of the declaration's validated currentKey. */
    messagingKeyFingerprint: string | null
    messagingKeyFirstSeenAtMs: number | null
    /** The newest signing key a rotation push has been sent for. */
    seenKey: string | null
}

/** What a declaration's completion records beyond `VerifiedWrite`. */
export interface VerifiedDeclarationWrite extends VerifiedWrite {
    commitCid: string | null
    anchorKey: Uint8Array | null
    messagingKeyFingerprint: string | null
    messagingKeyFirstSeenAtMs: number | null
}

/** The index reads and writes of the writer's own declaration state. */
export interface HeldStateIndex {
    /** `null` when the declaration is not held. */
    heldDeclarationOf(did: string): Promise<HeldDeclarationState | null>
    /** Records that a rotation push went out for `key`, without touching the snapshot. */
    recordSeenKey(did: string, key: string): Promise<void>
}

/**
 * The snapshot store as the ingest object sees it: write-only for records.
 * Every decision about a record reads the index instead.
 */
export type SnapshotWriter = Omit<SnapshotStore, "getRecord">

/** One stored snapshot as the index knows it; the rev authority for that record. */
export interface IndexedRecord {
    did: string
    collection: string
    rkey: string
    /** The signed commit's rev the stored CAR was verified at. */
    rev: string
    cid: string
    /** Only verified records are indexed. */
    verifiedWith: string
}

/**
 * The digest's own read cursor onto `SnapshotStore` — the two facts
 * `serveDigest` needs and cannot derive from a window it does not yet
 * have: how far sealing has actually reached, and how far back coverage
 * still goes.
 *
 * Published as one object, not two keys, so a reader never observes them
 * at different points in time relative to each other — only relative to
 * the window bytes, which `serveDigest` already treats as possibly lagging
 * (a missing window below `sealedThrough` is what a KV read replica behind
 * the write looks like, not evidence that nothing happened).
 */
export interface DigestMarker {
    /** The newest window sealing has confirmed, published-side. */
    sealedThrough: number
    /**
     * The earliest window still retained. **Monotonic once published** —
     * never allowed to move earlier — because a retention *increase* must
     * not retroactively promise coverage for windows whose bytes already
     * expired from `SnapshotStore` under the old, shorter retention.
     */
    oldest: number
}

/**
 * Serving-side storage. Records carry **no TTL**: unchanged for years must
 * still be served, disposable only in the sense that it is rebuildable
 * from replay. Sealed windows and the marker are written once per window
 * and never revised — a window cannot be rebuilt once its membership is
 * dropped, and the marker only ever advances.
 */
export interface SnapshotStore {
    getRecord(did: string): Promise<SnapshotEntry | null>
    putRecord(did: string, entry: SnapshotEntry): Promise<void>
    /**
     * The one case a record is disposed of outright, unlike the "no TTL"
     * rule above: a confirmed terminal state at the source for this
     * DID's declaration (`RecordNotFoundError`; not merely being
     * unreachable) — permanent or reversible alike, since a reversible
     * state (a takedown or suspension) still means the source cannot
     * currently attest to this record either. Continuing to serve a
     * stale CAR through that would be actively misleading — the
     * community view would claim to hold proof of a record the source no
     * longer serves. A no-op if nothing was stored for `did`.
     */
    deleteRecord(did: string): Promise<void>
    /** Absent means either genuinely unsealed, or not yet propagated to
     * this replica — `serveDigest` is what tells those apart, using
     * `getDigestMarker`; this store makes no claim either way. */
    getSealedWindow(windowId: string): Promise<Uint8Array | null>
    putSealedWindow(windowId: string, filter: Uint8Array): Promise<void>
    /** `null` before the first window has ever sealed — a fresh deploy, or
     * a wake ahead of the first watchdog tick. Not an error state. */
    getDigestMarker(): Promise<DigestMarker | null>
    putDigestMarker(marker: DigestMarker): Promise<void>
}

/** A fetch the monitor owes: recorded at intake, cleared on completion. */
export interface PendingFetch {
    did: string
    /** The rev that prompted it — not necessarily the rev finally observed. */
    rev: string
    attempts: number
    notBeforeMs: number
    /**
     * Owed because the DID joined interest, not because anything changed: its
     * settle adds no digest-window entry and no push. A real intake for the
     * DID clears it, so a commit that coalesces into the row still counts.
     */
    quiet: boolean
    /** Generation captured with this selection; failures may defer only this generation. */
    owedGen?: number
}

/** Why a pending fetch was deferred instead of settled. */
export type PendingFailure =
    | { kind: "threw"; errorName: string; message: string; atMs: number }
    /** `reason` is null where the verifier gave none. */
    | { kind: "unverifiable"; reason: string | null; atMs: number }

export type IntakeOutcome =
    /** Already applied. The common case just after a reconnect. */
    | { outcome: "duplicate" }
    /** Newly owed; a pending row now exists and the cursor has advanced. */
    | { outcome: "accepted" }

/**
 * Single-writer state. Every method here is called by the one consumer;
 * none is on a read path.
 */
export interface MonitorIndex extends HeldStateIndex {
    readCursor(): Promise<Cursor | null>

    /**
     * Record an event as owed, and advance the cursor, **atomically**.
     *
     * Both halves in one step or neither: a cursor that advanced without
     * the obligation would skip the event on the next resume, and the
     * obligation without the cursor would replay it forever. Returns
     * `duplicate` — without writing a pending row — when `rev` is already
     * indexed, which is what makes a reconnect's replayed backlog cheap.
     */
    intake(event: { did: string; rev: string }, cursor: Cursor): Promise<IntakeOutcome>

    /**
     * Record an obligation regardless of what the index already knows.
     *
     * Distinct from `intake` because two cases need a fetch the dedupe
     * check would suppress: a DID-document rotation, where the record is
     * unchanged but what it verifies against is not, and any operator-
     * driven re-check.
     *
     * `owedSinceUs` is the stream time (µs) of the event that prompted it; the
     * row keeps the earliest while it stays owed. Without it the owe is not a
     * stream event's and holds firehose coverage back by nothing.
     */
    owe(did: string, rev: string, owedSinceUs?: number): Promise<void>

    /**
     * The generation of the obligation owed for `did` now, or null when none
     * is. If a pending row exists, adapters MUST return its current
     * `owedGen`; null means there is no pending obligation and therefore no
     * failure may be deferred or reported. Every `intake` and `owe` gives the
     * row a new generation, so a fetch that reads it before it starts can
     * tell, when it finishes, whether the obligation it was started for is
     * still the one owed.
     */
    owedGenOf(did: string): Promise<number | null>

    /**
     * Discharge an obligation **without** indexing anything.
     *
     * For outcomes that are terminal but unstorable — a regression, a
     * record that failed verification. The look happened and the answer
     * was an alarm; leaving the row would retry the same answer in a hot
     * loop against the very DID under attack.
     *
     * A discharge that names `gen` (from `owedGenOf`, read before the fetch)
     * removes the row only while it is still that generation; an event owed
     * during the fetch stays owed. Null, no obligation at the start, removes
     * nothing. Omitted, the discharge is unconditional.
     */
    clearPending(did: string, gen?: number | null): Promise<void>

    /**
     * An attempt that did not confirm anything. Moves the DID to the back of
     * the refresh queue, and out of it until the next interval, so a source
     * that keeps failing, or a record that will not verify, is retried once per
     * interval rather than every pass.
     */
    markAttempted(did: string, attemptedAtMs: number): Promise<void>

    /**
     * Whether this monitor keeps `did` current: in interest (see
     * `InterestIndex`) or owed a fetch in `pending`, and not permanently
     * deleted, under either policy. Under `registered`, a DID that still has
     * a `revs` or `records` row also counts until its leave is applied, so an
     * upgrade never stops following a document before it is withdrawn.
     * Mirrors `KeyUpdateIndex.isWatched`.
     */
    isWatched(did: string): Promise<boolean>

    /**
     * Apply a completed fetch: index the rev and the verified record, mark
     * the DID held, add it to the open window, clear the pending row —
     * **atomically**, and only after the bytes are durable in the
     * `SnapshotStore`.
     *
     * Also clears any prior `completeDeletion` mark for `did`. A DID that
     * reaches here again did so through the ordinary commit path — a real
     * republish — so whatever `isDeleted` said before this call no longer
     * applies; leaving it set would wrongly suppress reverification of a
     * DID that is live again.
     */
    complete(
        did: string,
        rev: string,
        observedAtMs: number,
        verified: VerifiedDeclarationWrite,
        /** As `clearPending`'s `gen`. */
        gen?: number | null
    ): Promise<void>

    /**
     * Apply a confirmed deletion: add `did` to the open digest window and
     * discharge the pending row — atomically, the same shape as
     * `complete`. A deletion is a change the digest must reflect like any
     * other; skipping this would mean the community view never learns the
     * single most alarming kind of change this component exists to catch.
     *
     * Deliberately does NOT touch the `rev` index (`revOf` keeps answering
     * the last-known rev): that floor is what lets a later republish at a
     * lower rev than what was seen before deletion still be caught as a
     * regression. Clearing it would let a delete-then-republish launder a
     * rollback past the one check that exists to catch it.
     *
     * `permanent` gates only whether this ALSO marks `did` `isDeleted` —
     * not whether the digest/pending-clear happen, which occur either
     * way. `false` is for a reversible account-lifecycle state (a
     * takedown or suspension that may lift): the digest and any push
     * still fire, correctly, but the DID must stay open to a future
     * identity/account/sync event rechecking it, since that is the only
     * way a reversal is ever noticed. `true` marking `isDeleted` is what
     * that suppression is for — see `isDeleted`. A reversible answer for a
     * DID already marked deleted lifts the mark: `isDeleted` is true only
     * while the last answer was permanent.
     */
    completeDeletion(
        did: string,
        observedAtMs: number,
        permanent: boolean,
        /** Owed by a join, not a change: no window entry. */
        quiet: boolean | undefined,
        /** Why a reversible gone was recorded; meaningless when `permanent`. */
        cause: GoneCause,
        /** As `clearPending`'s `gen`. */
        gen?: number | null
    ): Promise<void>

    /**
     * `complete` without a digest-window entry: the verified rev and record,
     * the held mark and the cleared join obligation, for a DID that was owed
     * because it joined interest, not because anything changed. An obligation
     * a real commit made stays owed.
     */
    completeQuietly(
        did: string,
        rev: string,
        observedAtMs: number,
        verified: VerifiedDeclarationWrite,
        /** As `clearPending`'s `gen`. */
        gen?: number | null
    ): Promise<void>

    /**
     * Whether `did`'s declaration is marked *permanently* confirmed-gone
     * — set only by a `completeDeletion(did, _, true)` call, never by a
     * reversible one, and lifted by a later reversible answer.
     *
     * Exists so `intake`'s reverify path (identity/account/sync events,
     * which arrive for every DID regardless of collection) can stop
     * re-owing a fetch for a DID already known permanently gone — without
     * this, every subsequent identity event for such a DID re-triggers
     * `settle`, which re-fetches, reconfirms the same deletion, and
     * re-pushes to a registered device: correct on any one occurrence,
     * but unbounded noise across every later event for that DID. A DID
     * marked deleted only reversibly is deliberately NOT suppressed here,
     * so those events keep flowing and a reversal still gets noticed.
     * Cleared the moment `complete` runs for the DID again (see there), or a
     * reversible gone answer is recorded for it.
     */
    isDeleted(did: string): Promise<boolean>

    /** Retry queue. A fetch that failed is owed until it succeeds. */
    duePending(nowMs: number, limit: number): Promise<PendingFetch[]>
    /** Counts the attempt and keeps `failure` on the row, so an operator can
     * see why a DID is still owed without searching logs. When
     * `expectedGeneration` is provided, adapters MUST update only that
     * generation and answer null on a mismatch; null also means there was no
     * obligation when the fetch began and must be a no-op. Answers the row's
     * attempts after the update, or null when no matching pending row exists.
     * Omitting the optional generation retains the legacy unconditional
     * behavior for callers outside the settle retry path. */
    deferPending(
        did: string,
        notBeforeMs: number,
        failure: PendingFailure,
        expectedGeneration?: number | null
    ): Promise<number | null>

    /** The indexed rev, for regression detection and duplicate suppression. */
    revOf(did: string): Promise<string | null>

    /** Every verified snapshot stored for `did`, at the rev it was verified at. */
    recordsOf(did: string): Promise<IndexedRecord[]>

    /** `null` for a DID with no held or gone history. */
    holderStateOf(did: string): Promise<HolderState | null>

    /**
     * The DIDs recorded in one window — a window is indexed by
     * **observation time**, when this monitor confirmed the change, not
     * when the change happened. The retry path forces it: a DID whose PDS
     * was down settles hours late, and a sealed Bloom filter cannot be
     * amended, so indexing by event time would drop that change into a
     * window already published and make it permanently invisible. The
     * cost is a fact clients depend on: a digest window says when this
     * monitor *saw* a change, so window numbers are monitor-local and
     * only `rev` is comparable across monitors.
     *
     * Answers `[]` for a window with no members exactly as it would for
     * one that never existed — `sealDueWindows` reads every window in
     * range this way, empty or not, so nothing here needs to distinguish
     * the two.
     */
    windowMembers(window: number): Promise<string[]>

    /** Drop a window's membership once its filter is durable. A no-op if
     * the window held none, which is the ordinary case for a quiet one. */
    dropWindow(window: number): Promise<void>

    /**
     * Progress through tier 3's baseline build (`spec/key-transparency.md`,
     * "Keeping the snapshot current") — a second position, distinct from `Cursor` (the
     * live tail): this monitor's own place in a relay's enumeration of
     * every DID carrying the collection.
     *
     * Exists because the live tail alone only sees a DID from the moment
     * this monitor's connection opened — anything published earlier and
     * not touched since is invisible without this.
     */
    readBackfillProgress(): Promise<BackfillProgress>
    setBackfillProgress(progress: BackfillProgress): Promise<void>

    /** First-observation anchor history survives replacing or deleting a snapshot. */
    getEvidenceAnchor?(identity: string): Promise<number | null>
    /**
     * Insert each row only when its identity is absent, in one write. The
     * DID's other commit rows are superseded: a regression is never stored,
     * so only the newest commit's first observation can be reused.
     */
    retainEvidenceAnchors?(did: string, rows: readonly EvidenceAnchorRow[]): Promise<void>
    /**
     * Read/retain currentKey history, separate from repo-signer evidence.
     * Stores reconcile prior raw-hex identities with the canonical digest,
     * keeping null sentinels and the earliest observation's provenance.
     * The optional raw alias preserves history across writer rollback.
     */
    getMessagingKeyHistory?(did: string, fingerprint: string, legacyFingerprint?: string): Promise<MessagingKeyHistoryRow | null>
    retainMessagingKeyFirstSeen?(did: string, row: MessagingKeyHistoryRow, legacyFingerprint?: string): Promise<void>
    /** Indexed declaration pages for the evidence bootstrap sweep. */
    evidenceBackfillPage?(afterDid: string | null, limit: number): Promise<IndexedRecord[]>
    readEvidenceBackfillProgress?(): Promise<EvidenceBackfillProgress>
    setEvidenceBackfillProgress?(progress: EvidenceBackfillProgress): Promise<void>
    /**
     * The evidence sweep's owe: a fetch at `rev` only when none is owed. A
     * row already owed keeps its attempts, backoff, quiet flag and
     * generation, unlike `owe`, where news ends backoff.
     */
    oweEvidenceRefresh?(did: string, rev: string): Promise<void>
    /**
     * Every indexed record after `after`, in (did, collection, rkey) order, for
     * the sweep that re-stores each snapshot in the current layout.
     */
    snapshotLayoutBackfillPage?(after: RecordRef | null, limit: number): Promise<IndexedRecord[]>
    readSnapshotLayoutBackfillProgress?(): Promise<SnapshotLayoutBackfillProgress>
    setSnapshotLayoutBackfillProgress?(progress: SnapshotLayoutBackfillProgress): Promise<void>
    /**
     * Owes a fetch of one indexed record, leaving any obligation already owed
     * as it is. A declaration is owed as a change (a window entry, no push); a
     * secondary only while its DID is in interest, and an own-block proof only
     * for a registered owner. Does nothing for a declaration not held or a secondary of a DID outside interest.
     */
    oweSnapshotLayoutRefresh?(record: IndexedRecord): Promise<void>
}

/** Resumable position of the layout sweep. */
export type SnapshotLayoutBackfillProgress =
    | { done: false; cursor: RecordRef | null }
    | { done: true }

/**
 * `done: false` carries `cursor: null` before the first page and the
 * relay's own opaque cursor between pages — the same "resume where you
 * left off, uninterpreted" shape as `Cursor`. `done: true` is terminal:
 * the relay's enumeration was exhausted, so nothing remains to discover
 * this way. (Re-sweeping periodically, to catch a relay that withholds a
 * DID from one pass, is a separate sweep, not implemented by this baseline-build pass.)
 */
export type BackfillProgress =
    | { done: false; cursor: string | null }
    | { done: true }

/** Separate resumable cursor; the baseline backfill only discovers missing DIDs. */
export type EvidenceBackfillProgress =
    | { done: false; cursor: string | null }
    | { done: true }

/**
 * A `rev` that moved backwards is the alarm the whole component exists to
 * raise — a rollback, or a publisher equivocating
 * (`spec/trust-model.md`). Sweeps are compare-only against the index and
 * MUST NOT be a source for it: a sweep sees current state, not history, so
 * an index rebuilt from one would adopt an outage-window rollback as its
 * baseline.
 */
// `compareRev`/`RevComparison` now live in core — the single definition the
// relay's own-DID declaration watch (`watch.ts`) shares, so the two cannot
// drift on what "newer" means. Re-exported here so the monitor's own importers
// and `packages/monitor`'s public surface are unchanged.
export { compareRev, type RevComparison } from "@germ-network/atproto-pmr-core"

/**
 * What `compareObservations` needs from one monitor's report of a DID —
 * the fields of a `SnapshotEntry` that carry provenance, plus the bytes
 * being compared. Deliberately not `SnapshotEntry` itself: digest window
 * numbering is monitor-local and not comparable across two independent
 * monitors, but `observedAtMs` — a wall-clock reading — plays no part in
 * the classification below only because this function does not need it
 * to; a caller comparing two `skew` observations may still want it to
 * guess which side is older.
 */
export interface Observation {
    rev: string
    source: string
    signingKey: string | null
    car: Uint8Array
}

/**
 * What two independent observations of the same DID mean, together.
 *
 * Unlike `compareRev` — one monitor's own history, strictly ordered —
 * these are two parties with no shared history, so there is no
 * "regressed": only whether they agree, and if not, why.
 */
export type ObservationComparison =
    /** Same authority, same rev, same bytes. Nothing to resolve. */
    | "agree"
    /** Same authority, differing rev. Ordinary — one side is merely older;
     * `observedAtMs`, outside this function, is what could say which. */
    | "skew"
    /** Same authority, same rev, DIFFERING bytes. The strongest signal
     * this function can raise, but **evidence to escalate, not proof**: a
     * CAR's own block ordering is not required to be deterministic
     * (atproto's own spec says so), so two honest fetches of the identical
     * commit — different PDS software, or one upgraded between the two
     * reads — can differ byte-for-byte without either side lying. What
     * *would* prove misconduct is two independently-verified commits at
     * the same `rev` with different content; this function stops at "the
     * bytes disagree" because it does not parse CAR, and hands the
     * decode-and-verify step to the client (Q-PMR-24). */
    | "equivocation"
    /** Differing `signingKey`. The DID document moved between the two
     * observations — a question for the PLC log, not for these records,
     * and for `did:web` not even that: there is no log, so a rotation
     * there cannot be adjudicated at all (`spec/trust-model.md`). */
    | "rotated"
    /** Same authority, same rev, same bytes, different `source`. Not an
     * alarm — a mirror or a migration in flight — but worth surfacing
     * separately from `agree`, since a reader may still want to know the
     * two monitors are not reading the same host. Note this is checked
     * *after* content equality: two different hosts serving the same rev
     * with differing bytes lands in `equivocation` above, not here, even
     * though a benign serialization difference between two honest hosts
     * would look identical from this function's point of view. */
    | "different-source"

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false
    }
    return true
}

/**
 * Classify what two monitors' observations of one DID mean, per
 * `spec/key-transparency.md`'s comparison rule: **compare under a common
 * authority, or not at all**. `signingKey` is checked first and pre-empts
 * everything else — a `rev` or content comparison made across a rotation
 * answers a question neither observation was actually asked.
 *
 * That check only *fires* when both sides resolved a key: a `null` on
 * either side means rotation cannot be asserted (there is nothing to
 * compare it against, not that it is ruled out), so comparison falls
 * through to `rev`/content as if the key had never been checked at all.
 * That fallback is sound whenever it disagrees — `equivocation`/`skew`
 * still hold regardless of which authority was in effect — but it has one
 * real blind spot: a genuine rotation whose two observations happen to
 * carry identical `rev` and identical bytes (content is independent of
 * which key signed it) reports `agree` if either side's key resolution
 * failed, exactly as it would with no rotation at all. Narrow, but real:
 * this function cannot see a rotation it has no key to compare.
 */
export function compareObservations(
    a: Observation,
    b: Observation
): ObservationComparison {
    if (a.signingKey !== null && b.signingKey !== null && a.signingKey !== b.signingKey) {
        return "rotated"
    }
    if (a.rev !== b.rev) {
        return "skew"
    }
    if (!bytesEqual(a.car, b.car)) {
        return "equivocation"
    }
    return a.source === b.source ? "agree" : "different-source"
}

/**
 * Subtracted from a fetch's start time to give its `asOfMs`, so clock skew
 * between the directory (whose `createdAt` orders stream writes) and this
 * monitor cannot let a fetch that read a pre-operation document outrank the
 * operation. Losing a tie costs one confirmation, nothing more.
 */
export const FETCH_AS_OF_SKEW_MS = 5_000

/**
 * The monitor's stored DID documents. Writes are ordered by `asOfMs`, not by
 * arrival: a write whose `asOfMs` is older than the stored one is dropped.
 * A stream operation's `asOfMs` is its directory `createdAt`; a fetch's is
 * its start time less {@link FETCH_AS_OF_SKEW_MS}. So a fetch that read the
 * directory before an operation was accepted never overwrites it, and a
 * replayed old operation never overwrites a later fetch. (That a fetch
 * started after acceptance sees the operation is an inference about the
 * directory, not spec text.)
 *
 * Index I/O only — safe on the socket read loop. Publishing to where
 * readers look is the implementation's own, separate step.
 */
export interface DidDocumentSink {
    /**
     * `document` null: the directory says the identity is gone. Every
     * document the monitor keeps comes through here, so it is also the one
     * place a later restriction on which documents are kept would apply.
     */
    recordDidDocument(did: string, document: DidDocument | null, asOfMs: number): Promise<void>
    /**
     * The directory accepted a change at `asOfMs` that could not be rendered:
     * whatever is stored no longer describes the DID, so it must stop being
     * trusted until a later write (a re-fetch) lands. Ordered like a write.
     */
    markDidDocumentStale(did: string, asOfMs: number): Promise<void>
}

/** A key update owed to the relay's signing-key cache. */
export interface OwedKeyUpdate {
    did: string
    update: SigningKeyUpdate
    /** Bumped on every replacement, so a drain never clears a newer update. */
    version: number
}

/**
 * The PLC-export half of the single-writer state: its own cursor, and the
 * key updates owed to the cache. At most one update is owed per DID; a
 * newer one replaces it. The cursor may be persisted lazily: losing its
 * tail only replays ops, which is idempotent.
 */
export interface KeyUpdateIndex {
    /** The last applied export `seq`, or `null` to start at the tip. */
    readPlcCursor(): Promise<number | null>
    /**
     * Raise the high-water `seq`, and with it the `createdAt` of the
     * operation it carries (absent when the op's was unparseable); never
     * lowers either. Persistence may be deferred.
     */
    advancePlcCursor(seq: number, createdAtMs?: number): Promise<void>
    resetPlcCursor(): Promise<void>
    /**
     * The DIDs this monitor watches: in interest (see `InterestIndex`) or owed
     * a fetch in `pending` (or, under `registered`, still holding a `revs` or
     * `records` row whose leave is not yet applied), and not permanently
     * deleted. The export stream's
     * intake acts only on these (the
     * owed key update and the stored DID document alike), so this is the one
     * place a later restriction on which DIDs are kept would apply.
     */
    isWatched(did: string): Promise<boolean>
    /**
     * Owe `update` for `did`; with `plcSeq`, advance the cursor in the same
     * batch (and `createdAtMs`, when the op's was parseable, with it).
     */
    oweKeyUpdate(
        did: string,
        update: SigningKeyUpdate,
        plcSeq?: number,
        createdAtMs?: number
    ): Promise<void>
    dueKeyUpdates(limit: number): Promise<OwedKeyUpdate[]>
    /** A no-op when the owed update for `did` is no longer `version`. */
    clearKeyUpdate(did: string, version: number): Promise<void>
}

/**
 * The write side of a relay's per-DID signing-key cache. Entries have the
 * relay cache's shape: the `#atproto` multikey (or null) and when it was
 * learned.
 */
export interface SigningKeyCacheWriter {
    put(did: string, entry: { key: string | null; fetchedAtMs: number }): Promise<void>
    delete(did: string): Promise<void>
}

/** One record of one DID: the unit a secondary snapshot is kept at. */
export interface RecordRef {
    did: string
    collection: string
    rkey: string
}

/** A DID entering or leaving the interest set. */
export interface InterestTransition {
    did: string
    change: "join" | "leave"
    /** The DID's interest epoch once this transition applied. */
    epoch: number
}

/**
 * The monitor's allow list, in the single writer. Membership follows the
 * policy: under `registered`, a registered DID or one followed by at least
 * one graph owner; under `everyone`, a held declaration holder or a
 * registered DID. Every change of membership bumps the DID's epoch and is
 * queued once as a transition, so a fetch begun under an earlier epoch stores
 * nothing, and each join and leave is acted on exactly once.
 */
export interface InterestIndex {
    interestPolicy(): InterestPolicy
    inInterest(did: string): Promise<boolean>
    /** 0 for a DID that has never been in interest. */
    interestEpoch(did: string): Promise<number>
    isRegistered(did: string): Promise<boolean>
    /** Whose follows are kept: registered DIDs under `registered`, held holders under `everyone`. */
    isGraphOwner(did: string): Promise<boolean>
    setRegistered(did: string, registered: boolean, atMs: number): Promise<void>
    /**
     * How many graph owners follow `did`, as last counted. A count of 0 for a
     * DID with no `interest` row writes nothing, so subjects nobody follows
     * leave no rows behind.
     */
    setOwnerFollowers(did: string, count: number, atMs: number): Promise<void>
    dueTransitions(limit: number): Promise<InterestTransition[]>
    /** A no-op once `did`'s epoch has moved past `epoch`. */
    clearTransition(did: string, epoch: number): Promise<void>
    /**
     * A join: owe every record in `records`, and the declaration unless it is
     * already indexed, all marked quiet, in one step. A record not yet
     * indexed is owed at rev `""`; an indexed one at its indexed rev. A no-op
     * once `did`'s epoch has moved past `epoch`.
     */
    oweJoin(did: string, records: readonly WatchedRecord[], epoch: number): Promise<void>
    /**
     * A leave, once its snapshots are gone from the store: drop `did`'s
     * `records`, `rec_pending` and `checks` rows. Under `registered` also its
     * `pending`, `revs`, `holder_state`, `deleted` and `key_updates` rows;
     * under `everyone` those stay, so a reactivation or re-publish owed
     * after a gone settle is still settled. Applies whatever the epoch: the
     * bytes are already deleted, and a join that raced in re-owes everything
     * from the now-empty index.
     */
    forgetLeft(did: string): Promise<void>
}

/** A secondary record a commit or a join says to fetch again. */
export interface OwedRecord extends RecordRef {
    /** The rev that prompted it; not necessarily the rev finally observed. */
    rev: string
}

export interface PendingRecordFetch extends OwedRecord {
    attempts: number
    notBeforeMs: number
    /** The interest epoch it was owed under. */
    epoch: number
}

/**
 * Which owed secondaries a drain reads: `records` are the configured
 * singletons (`MONITOR_COLLECTIONS`); `own-blocks` are registered owners'
 * `app.bsky.graph.block` records, by rkey.
 */
export type SecondaryLane = "records" | "own-blocks"

/** Why a secondary index write was refused: a newer rev is indexed, or the DID left interest. */
export type SecondaryWriteAnswer = "older" | "left"

export type SecondaryIntakeOutcome =
    | IntakeOutcome
    /** The DID is not in interest; nothing was owed. */
    | { outcome: "ignored" }

/**
 * The live half of the secondary index: what the follow/profile stream owes.
 * Apart from `SecondaryIndex` so a settle never needs it.
 */
export interface SecondaryIntakeIndex {
    /**
     * Owe a fetch of one secondary and advance the follow stream's cursor,
     * atomically. The `rec_pending` upsert sets both `rev` and `epoch`, the
     * epoch read in the same step as membership, so a row left from an
     * earlier epoch is settled at the current one. A new commit also resets the
     * row's attempts and backoff; a settle that fails concurrently may still
     * defer the row after the reset.
     * `duplicate` without owing when `rev` is the indexed one; `ignored` for
     * a DID not in interest.
     */
    oweSecondary(owed: OwedRecord, cursor: Cursor): Promise<SecondaryIntakeOutcome>
}

/**
 * The single writer's index of secondary records (`MONITOR_COLLECTIONS`).
 * Secondaries never touch `revs`, the digest window or the holder state:
 * their rev authority is the `records` row alone.
 */
export interface SecondaryIndex {
    /**
     * Owed fetches due by `nowMs`, from one lane only: `records` (the
     * configured secondaries) by default, or `own-blocks` (registered owners'
     * block proofs), so a large owner never starves the other lane.
     */
    dueSecondaries(
        nowMs: number,
        limit: number,
        lane?: SecondaryLane
    ): Promise<PendingRecordFetch[]>
    /**
     * Count an attempt, push `not_before` out and keep `failure` on the row.
     * Answers the attempts now stored, or null where the row is already gone.
     */
    deferSecondary(
        ref: RecordRef,
        notBeforeMs: number,
        failure: PendingFailure
    ): Promise<number | null>
    /**
     * Drop the pending row, only while it still owes `owedRev`: a newer
     * commit owed by the live stream during the settle survives.
     */
    clearSecondary(ref: RecordRef, owedRev: string): Promise<void>
    /**
     * Index a verified secondary at its signed `rev` and clear its pending
     * row, after its bytes are in the store. Writes nothing and answers
     * `older` when the indexed rev is newer, or `left` when `did` has left
     * the interest `epoch` it was owed under. The caller checks both before
     * its KV put, so only `left` can follow a put, and only `left` deletes
     * what the put wrote. The pending row is cleared only while its rev is
     * still `owedRev`, the one this settle was owed at, so a commit owed by
     * the live stream during the fetch survives the completion.
     */
    completeSecondary(
        ref: RecordRef,
        rev: string,
        verified: VerifiedWrite,
        epoch: number,
        owedRev: string
    ): Promise<SecondaryWriteAnswer | "stored">
    /**
     * Own-block proofs of DIDs no longer registered, held (`records`) or
     * still owed (`rec_pending`), at most `limit`.
     */
    strayOwnBlockProofs(limit: number): Promise<RecordRef[]>
    /**
     * After a stray own-block proof's snapshot is deleted: drop its `records`
     * and `rec_pending` rows, re-checking in the same step that the DID is
     * still not registered. If it registered again meanwhile, its `records`
     * row is dropped all the same and a fetch is owed at rev `""` under the
     * DID's current epoch, so the deleted bytes are fetched again rather than
     * indexed as held.
     */
    forgetStrayOwnBlockProof(ref: RecordRef): Promise<void>
    /** Drop a secondary verified absent at `rev`, under the same rules. */
    disposeSecondary(
        ref: RecordRef,
        rev: string,
        epoch: number,
        owedRev: string
    ): Promise<SecondaryWriteAnswer | "disposed">
    /** The indexed rev of one secondary, for the check before a KV put. */
    secondaryRevOf(ref: RecordRef): Promise<string | null>
    /**
     * Drop every secondary's `records` and `rec_pending` row for `did`, after
     * their snapshots are deleted: the repo itself is gone.
     */
    forgetSecondaries(did: string): Promise<void>
}

/**
 * Serving-side storage for secondary records, keyed by record. Like the
 * declaration's entries, no TTL.
 */
export interface SecondarySnapshotStore {
    putSecondary(ref: RecordRef, entry: SnapshotEntry): Promise<void>
    /** Removes the record and its confirmation together. */
    deleteSecondary(ref: RecordRef): Promise<void>
    putSecondaryCheck(ref: RecordRef, check: SnapshotCheck): Promise<void>
}

/**
 * Rows per bound-value D1 `INSERT`: 25 rows of `follows` (4 columns) is
 * exactly D1's 100 bound parameters.
 */
export const D1_ROWS_PER_STATEMENT = 25

/**
 * The D1 statements one alarm may still spend. Every edge-index write and read
 * draws on one budget, so the alarm stays inside the platform's per-invocation
 * query limit whatever mix of listings, flushes and mirroring it runs.
 */
export interface StatementBudget {
    readonly remaining: number
    /** Spend `count` statements; false, spending nothing, when fewer remain. */
    take(count: number): boolean
}

/** One follow, identified the way the stream identifies it. */
export interface EdgeRef {
    follower: string
    rkey: string
}

/**
 * What a committed edge write touched: the subjects whose follower counts
 * may have moved, for the `owner_followers` re-count.
 */
export interface EdgeWriteResult {
    subjects: string[]
    /**
     * From `putEdges` and `deleteEdges`: the followers and subjects, old
     * subjects included, of the edges the write inserted, re-pointed or
     * removed, leaving out puts that rewrote an edge unchanged and deletes
     * that found no row. Absent when the writer doesn't track it; every
     * named edge then counts as changed.
     */
    changedEndpoints?: string[]
}

/** One block, identified the way the stream identifies it. */
export interface BlockRef {
    blocker: string
    rkey: string
}

/**
 * The single writer's seam onto the block index. Blocks move no follower
 * count: nothing is projected from them. Pruning on a DID's mirror
 * transitions is `FollowEdgeWriter.mirror`'s, in the same batch as its
 * follows.
 */
export interface BlockEdgeWriter {
    /** Put blocks at listing generation `gen`; idempotent on `(blocker, rkey)`. */
    putBlocks(blocks: readonly BlockEdge[], gen: number): Promise<void>
    /** Delete by `(blocker, rkey)`; an absent block is a no-op. */
    deleteBlocks(refs: readonly BlockRef[]): Promise<void>
    /** Delete `blocker`'s blocks older than generation `gen`. */
    sweepBlocks(blocker: string, gen: number): Promise<void>
}

/** One DID's standing in the edge index's mirrored tables. */
export interface GraphMirrorRow {
    did: string
    /**
     * Its graph is served: the D1 `graph_owners` row. Only for a graph owner
     * whose first listing has completed, so a served graph is never an empty
     * one still being backfilled.
     */
    owner: boolean
    /** It holds a declaration: the D1 `graph_holders` row. */
    holder: boolean
    /** It is in interest: the D1 `interest` row. */
    member: boolean
    registered: boolean
}

/**
 * A DID's standing now, beside the standing last mirrored for it (null if
 * never). The mirror acts on the difference: a prune when `owner` or `member`
 * went from true to false. Recording `now` as mirrored happens only after
 * the D1 batch commits, so a retry re-derives the same transition.
 */
export interface GraphMirrorTransition {
    now: GraphMirrorRow
    mirrored: GraphMirrorRow | null
}

/**
 * The write side of the follow-edge index (D1). The single writer is its
 * only caller. "Served" means in `graph_owners`.
 *
 * Every method sends its statements in one `db.batch`, drawing every
 * statement from the budget the writer was built with; a write the budget
 * cannot cover throws before anything is sent. Bound-value inserts
 * (`putEdges`) chunk at `D1_ROWS_PER_STATEMENT`; the mirror writes a constant
 * number of statements per DID, and a prune or sweep a constant number
 * whatever the edge count.
 */
export interface FollowEdgeWriter {
    /**
     * Put edges at listing generation `gen`. Idempotent on
     * `(follower, rkey)`: a put replaces the subject and generation.
     */
    putEdges(edges: readonly FollowEdge[], gen: number): Promise<EdgeWriteResult>
    /** Delete by `(follower, rkey)`; an absent edge is a no-op. The subjects come from `DELETE … RETURNING subject`. */
    deleteEdges(refs: readonly EdgeRef[]): Promise<EdgeWriteResult>
    /** Delete `follower`'s edges older than generation `gen`: the follows its latest listing no longer has. */
    sweep(follower: string, gen: number): Promise<EdgeWriteResult>
    /** Delete every edge of `follower`. */
    pruneFollower(follower: string): Promise<EdgeWriteResult>
    /**
     * Bring the mirrored `graph_owners`, `graph_holders` and `interest`
     * rows from each transition's `mirrored` to its `now`, in one batch, and
     * prune the edges of a DID that stopped being served or left interest.
     * Re-mirroring an unchanged DID is a no-op. Returns the pruned edges'
     * subjects.
     */
    mirror(transitions: readonly GraphMirrorTransition[]): Promise<EdgeWriteResult>
    /** The mirrored DIDs, paged by DID, for the daily reconcile. */
    listMirrored(
        cursor: string | null,
        limit: number
    ): Promise<{ rows: GraphMirrorRow[]; cursor: string | null }>
    /** The mirrored standing of each of `dids`, absent for a DID D1 has no row for. */
    mirroredOf(dids: readonly string[]): Promise<Map<string, GraphMirrorRow>>
    /** The followers of each subject, for the `owner_followers` re-count. */
    followersOf(subjects: readonly string[]): Promise<Map<string, string[]>>
}

/**
 * A DID's secondaries disposed of a page at a time, so a large graph drains
 * across alarms instead of restarting from its full list after a cancel.
 */
export interface DisposalIndex {
    /** Up to `limit` of `did`'s indexed records other than the declaration. */
    disposalPage(did: string, limit: number): Promise<IndexedRecord[]>
    /**
     * After their snapshots are deleted: drop these `records` rows, each only
     * while still at the rev given, so a row re-stored meanwhile survives.
     */
    forgetRecords(records: readonly IndexedRecord[]): Promise<void>
}

/** A gone repo whose secondaries are still to be disposed of. */
export interface OwedDisposal {
    did: string
    owedAtMs: number
}

/**
 * Repo-gone disposals, owed durably and drained by the alarm. Storing a
 * declaration or a secondary for the DID cancels its owed disposal: the
 * repo is back, and the rows not yet drained are still its own.
 */
export interface OwedDisposalIndex {
    /** The repo is gone: owe disposal of `did`'s secondaries and drop its `rec_pending` rows. */
    oweDisposal(did: string, atMs: number): Promise<void>
    /** Oldest owed first. */
    owedDisposals(limit: number): Promise<OwedDisposal[]>
    completeDisposal(did: string): Promise<void>
}
