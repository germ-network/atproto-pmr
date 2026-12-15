/**
 * Acting on the allow list's joins and leaves. A join owes the declaration
 * and every secondary, quietly: being newly watched is not a change anyone
 * holds. A leave disposes of everything kept for the DID, with no push (it
 * is no longer watched, not deleted), and withdraws its stored DID document,
 * since nothing will keep that current any more.
 */
import type { WatchedRecord } from "@germ-network/atproto-pmr-core"
import { drainDisposal, type DisposeSlice } from "./dispose"
import type { IngestDeps } from "./ingest"
import type {
    DidDocumentSink,
    DisposalIndex,
    InterestIndex,
    SecondarySnapshotStore,
    SnapshotStore,
} from "./storage"

export interface InterestDeps {
    interest: InterestIndex
    index: DisposalIndex
    snapshot: Pick<SnapshotStore, "deleteRecord"> & Pick<SecondarySnapshotStore, "deleteSecondary">
    secondaries: readonly WatchedRecord[]
    /** Records per dispose chunk; default `DISPOSE_CHUNK`. */
    disposeChunk?: number
    didDocuments?: DidDocumentSink
    nowMs(): number
    /** Raised with `null` once a leave has disposed of the DID; see `IngestDeps.onSettled`. */
    onSettled?: IngestDeps["onSettled"]
}

/**
 * Apply up to `limit` queued transitions, oldest first; returns how many
 * applied. A transition whose KV work fails stays queued for the next tick.
 *
 * A leave drains its secondaries under `slice`, each chunk's bytes before its
 * index rows, and stays queued until they are gone; once `slice` is spent,
 * later leaves wait for the next tick while joins still apply. A finished
 * leave deletes the declaration's bytes, withdraws the stored DID document,
 * forgets the DID and raises `onSettled(null)`. A transition for an epoch
 * the DID has moved past is dropped: the newer one is queued in its place.
 */
export async function applyInterestTransitions(
    deps: InterestDeps,
    limit: number,
    slice: DisposeSlice
): Promise<number> {
    const due = await deps.interest.dueTransitions(limit)
    let applied = 0
    for (const t of due) {
        try {
            if ((await deps.interest.interestEpoch(t.did)) !== t.epoch) {
                await deps.interest.clearTransition(t.did, t.epoch)
                continue
            }
            if (t.change === "join") {
                await deps.interest.oweJoin(t.did, deps.secondaries, t.epoch)
            } else if ((await dispose(deps, t.did, slice)) === "more") {
                continue
            }
            await deps.interest.clearTransition(t.did, t.epoch)
            applied += 1
        } catch {
            // Retried by the next tick.
        }
    }
    return applied
}

async function dispose(
    deps: InterestDeps,
    did: string,
    slice: DisposeSlice
): Promise<"done" | "more"> {
    if ((await drainDisposal(deps, did, slice, deps.disposeChunk)) === "more") return "more"
    const tail = 1 + deps.secondaries.length
    if (slice.allowance(tail) < tail) return "more"
    slice.spend(tail)
    await deps.snapshot.deleteRecord(did)
    for (const r of deps.secondaries) {
        await deps.snapshot.deleteSecondary({ did, collection: r.collection, rkey: r.rkey })
    }
    await deps.didDocuments?.markDidDocumentStale(did, deps.nowMs())
    await deps.interest.forgetLeft(did)
    try {
        await deps.onSettled?.(did, null)
    } catch {}
    return "done"
}
