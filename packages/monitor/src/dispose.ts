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
 * A wall-clock deadline and a cap on units of work: one alarm's dispose
 * budget, shared by every drain in it, or one maintenance step's rows. The
 * first unit always runs, so a drain progresses however slow its source is.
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
        if (this.spent === 0) return want
        if (this.nowMs() >= this.deadlineMs) return 0
        return Math.max(0, Math.min(want, this.maxRefs - this.spent))
    }

    /** Records a chunk attempted to delete, whether or not each delete succeeded. */
    spend(refs: number): void {
        this.spent += refs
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
    for (;;) {
        const n = slice.allowance(chunk)
        if (n <= 0) return "more"
        const page = await deps.index.disposalPage(did, n)
        if (page.length === 0) return "done"
        const results = await Promise.allSettled(
            page.map((r) =>
                deps.snapshot.deleteSecondary({ did, collection: r.collection, rkey: r.rkey })
            )
        )
        const deleted = page.filter((_, i) => results[i]?.status === "fulfilled")
        await deps.index.forgetRecords(deleted)
        slice.spend(page.length)
        if (deleted.length < page.length) return "more"
    }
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
    let completed = 0
    for (const { did } of await deps.owed.owedDisposals(limit)) {
        try {
            if ((await drainDisposal(deps, did, slice, chunk)) === "more") {
                if (slice.allowance(chunk) <= 0) break
                continue
            }
            const orphans: { did: string; collection: string; rkey: string }[] = []
            for (const r of deps.secondaries) {
                const ref = { did, collection: r.collection, rkey: r.rkey }
                if ((await deps.index.secondaryRevOf(ref)) === null) orphans.push(ref)
            }
            if (slice.allowance(orphans.length) < orphans.length) break
            slice.spend(orphans.length)
            for (const ref of orphans) await deps.snapshot.deleteSecondary(ref)
            await deps.owed.completeDisposal(did)
            completed += 1
        } catch {}
    }
    return completed
}
