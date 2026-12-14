/**
 * Bounded, resumable disposal of a DID's secondaries. Each chunk deletes its
 * snapshots and then its index rows, so progress survives a cancelled alarm,
 * and every drain in a tick shares one time slice, so one DID with a huge
 * graph cannot hold up the settles that follow.
 */
import type { WatchedRecord } from "@germ-network/atproto-pmr-core"
import type {
    DisposalIndex,
    OwedDisposalIndex,
    SecondaryIndex,
    SecondarySnapshotStore,
} from "./storage"

/** Records per chunk; each costs two snapshot deletes, issued concurrently. */
export const DISPOSE_CHUNK = 25

/** Default wall-clock slice per alarm for all dispose work (`DISPOSE_SLICE_MS`). */
export const DEFAULT_DISPOSE_SLICE_MS = 5_000

/**
 * Default records disposed of per alarm (`DISPOSE_MAX_REFS`): two KV deletes
 * each, kept well inside KV's 1000 operations per invocation alongside the
 * alarm's other KV work.
 */
export const DEFAULT_DISPOSE_MAX_REFS = 200

/**
 * One alarm's dispose budget, shared by every drain in it: a wall-clock
 * deadline and a cap on records. The first chunk always runs, so a drain
 * progresses however slow the store is.
 */
export class DisposeSlice {
    private spent = 0

    constructor(
        private readonly deadlineMs: number,
        private readonly maxRefs: number,
        private readonly nowMs: () => number
    ) {}

    /**
     * How many records the next chunk may delete, at most `want`: all of
     * `want` until a record is spent, then 0 once the deadline passes, else
     * whatever the cap leaves.
     */
    allowance(want: number): number {
        throw new Error("unimplemented")
    }

    /** Records a chunk actually deleted. */
    spend(refs: number): void {
        throw new Error("unimplemented")
    }
}

export interface DisposeDeps {
    index: DisposalIndex
    snapshot: Pick<SecondarySnapshotStore, "deleteSecondary">
}

/**
 * Deletes `did`'s secondaries other than the declaration a chunk at a time
 * while `slice` allows. `"done"` once none remain; `"more"` when the slice
 * ran out or a snapshot delete failed, whose row is kept for the next alarm.
 */
export async function drainDisposal(
    deps: DisposeDeps,
    did: string,
    slice: DisposeSlice,
    chunk: number = DISPOSE_CHUNK
): Promise<"done" | "more"> {
    throw new Error("unimplemented")
}

export interface OwedDisposalDeps extends DisposeDeps {
    index: DisposalIndex & Pick<SecondaryIndex, "secondaryRevOf">
    owed: OwedDisposalIndex
    /** Configured singletons, whose snapshot may exist with no row. */
    secondaries: readonly WatchedRecord[]
}

/**
 * Drains up to `limit` owed repo-gone disposals, oldest first, while `slice`
 * allows. A DID completes once its rows are gone and each configured
 * singleton with no row has its snapshot deleted. Returns how many completed.
 */
export async function drainOwedDisposals(
    deps: OwedDisposalDeps,
    slice: DisposeSlice,
    limit: number,
    chunk: number = DISPOSE_CHUNK
): Promise<number> {
    throw new Error("unimplemented")
}
