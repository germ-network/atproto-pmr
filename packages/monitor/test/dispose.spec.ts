import { describe, expect, it } from "vitest"
import {
    DisposeSlice,
    drainDisposal,
    drainOwedDisposals,
    type OwedDisposalDeps,
} from "../src/dispose"
import { applyInterestTransitions, type InterestDeps } from "../src/interest"
import type { IndexedRecord } from "../src/storage"

const DID = "did:plc:big"

const row = (did: string, rkey: string, collection = "app.bsky.graph.block"): IndexedRecord => ({
    did,
    collection,
    rkey,
    rev: "r1",
    cid: "c",
    verifiedWith: "k",
})

const slice = (maxRefs: number, deadlineMs = Number.POSITIVE_INFINITY, now = () => 0) =>
    new DisposeSlice(deadlineMs, maxRefs, now)

/** An in-memory index and snapshot store; `calls` records the order of effects. */
function world(opts: { failRkeys?: Set<string> } = {}) {
    const rows: IndexedRecord[] = []
    const calls: string[] = []
    const snapshots = new Set<string>()
    const pages: string[] = []
    const attempts: string[] = []
    const owed = new Map<string, number>()
    const failing = opts.failRkeys ?? new Set<string>()
    const index = {
        disposalPage: async (did: string, limit: number) => (
            pages.push(did),
            rows
                .filter(
                    (r) => r.did === did && !(r.collection === "decl" && r.rkey === "self")
                )
                .sort((a, b) => a.rkey.localeCompare(b.rkey))
                .slice(0, limit)
        ),
        forgetRecords: async (gone: readonly IndexedRecord[]) => {
            for (const g of gone) {
                calls.push(`forget:${g.rkey}`)
                const i = rows.findIndex(
                    (r) => r.did === g.did && r.collection === g.collection && r.rkey === g.rkey
                )
                if (i >= 0) rows.splice(i, 1)
            }
        },
        secondaryRevOf: async (ref: { did: string; collection: string; rkey: string }) =>
            rows.find(
                (r) => r.did === ref.did && r.collection === ref.collection && r.rkey === ref.rkey
            )?.rev ?? null,
    }
    const snapshot = {
        deleteSecondary: async (ref: { rkey: string }) => {
            attempts.push(ref.rkey)
            if (failing.has(ref.rkey)) throw new Error("kv down")
            calls.push(`delete:${ref.rkey}`)
            snapshots.delete(ref.rkey)
        },
        deleteRecord: async (did: string) => void calls.push(`deleteRecord:${did}`),
    }
    const owedIndex = {
        oweDisposal: async (did: string, at: number) => void owed.set(did, at),
        owedDisposals: async (limit: number) =>
            [...owed].slice(0, limit).map(([did, owedAtMs]) => ({ did, owedAtMs })),
        completeDisposal: async (did: string) => void owed.delete(did),
    }
    const add = (did: string, n: number, prefix = "k") => {
        for (let i = 0; i < n; i++) {
            const rkey = `${prefix}${String(i).padStart(4, "0")}`
            rows.push(row(did, rkey))
            snapshots.add(rkey)
        }
    }
    return { rows, calls, pages, attempts, snapshots, owed, index, snapshot, owedIndex, add }
}

describe("DisposeSlice", () => {
    it("grants a full chunk until a record is spent, whatever the deadline or cap", () => {
        const s = slice(1, 0, () => 99)
        expect(s.allowance(25)).toBe(25)
        expect(s.allowance(25)).toBe(25)
        s.spend(0)
        expect(s.allowance(25)).toBe(25)
    })

    it("grants nothing once records are spent and the deadline has passed or the cap is reached", () => {
        let now = 0
        const s = slice(100, 10, () => now)
        s.spend(1)
        expect(s.allowance(25)).toBe(25)
        now = 10
        expect(s.allowance(25)).toBe(0)
        const capped = slice(5)
        capped.spend(5)
        expect(capped.allowance(25)).toBe(0)
    })

    it("trims a chunk to the cap left and never grants a negative count", () => {
        const s = slice(10)
        s.spend(7)
        expect(s.allowance(25)).toBe(3)
        s.spend(8)
        expect(s.allowance(25)).toBe(0)
    })
})

describe("drainDisposal", () => {
    it("deletes each chunk's snapshots before dropping its rows", async () => {
        const w = world()
        w.add(DID, 4)
        expect(await drainDisposal(w, DID, slice(100), 2)).toBe("done")
        expect(w.calls).toEqual([
            "delete:k0000",
            "delete:k0001",
            "forget:k0000",
            "forget:k0001",
            "delete:k0002",
            "delete:k0003",
            "forget:k0002",
            "forget:k0003",
        ])
    })

    it("stops once the slice is spent, keeping every finished chunk's progress", async () => {
        const w = world()
        w.add(DID, 10)
        expect(await drainDisposal(w, DID, slice(4), 2)).toBe("more")
        expect(w.rows.map((r) => r.rkey)).toEqual(
            ["k0004", "k0005", "k0006", "k0007", "k0008", "k0009"]
        )
        expect(w.snapshots.size).toBe(6)
    })

    it("resumes on the next call where the last one stopped and reports done when no rows remain", async () => {
        const w = world()
        w.add(DID, 5)
        expect(await drainDisposal(w, DID, slice(2), 2)).toBe("more")
        expect(await drainDisposal(w, DID, slice(2), 2)).toBe("more")
        expect(await drainDisposal(w, DID, slice(2), 2)).toBe("done")
        expect(w.rows).toEqual([])
        expect(w.snapshots.size).toBe(0)
        const deletes = w.calls.filter((c) => c.startsWith("delete:"))
        expect(new Set(deletes).size).toBe(5)
        expect(deletes.length).toBe(5)
    })

    it("keeps the row of a failed snapshot delete and reports more", async () => {
        const w = world({ failRkeys: new Set(["k0001"]) })
        w.add(DID, 3)
        const s = slice(100)
        expect(await drainDisposal(w, DID, s, 3)).toBe("more")
        expect(w.rows.map((r) => r.rkey)).toEqual(["k0001"])
        expect(s.allowance(100)).toBe(97)
    })

    it("stops after the chunk in which a delete failed", async () => {
        const w = world({ failRkeys: new Set(["k0001"]) })
        w.add(DID, 3)
        expect(await drainDisposal(w, DID, slice(100), 2)).toBe("more")
        expect(w.pages).toEqual([DID])
    })

    it("never touches the declaration's row", async () => {
        const w = world()
        w.rows.push(row(DID, "self", "decl"))
        w.add(DID, 2)
        expect(await drainDisposal(w, DID, slice(100), 5)).toBe("done")
        expect(w.rows.map((r) => `${r.collection}/${r.rkey}`)).toEqual(["decl/self"])
    })

    it("a DID with no rows spends none of the slice", async () => {
        const w = world()
        const s = slice(1)
        expect(await drainDisposal(w, DID, s, 5)).toBe("done")
        expect(s.allowance(5)).toBe(5)
    })
})

describe("drainOwedDisposals", () => {
    const deps = (w: ReturnType<typeof world>, singletons: string[] = []): OwedDisposalDeps => ({
        index: w.index,
        owed: w.owedIndex,
        snapshot: w.snapshot,
        secondaries: singletons.map((rkey) => ({ collection: "single", rkey })) as never,
    })

    it("a DID with many more records than one slice drains across calls and completes only when its rows are gone", async () => {
        const w = world()
        w.add(DID, 9)
        w.owed.set(DID, 1)
        const d = deps(w)
        expect(await drainOwedDisposals(d, slice(4), 10, 2)).toBe(0)
        expect(w.owed.has(DID)).toBe(true)
        expect(await drainOwedDisposals(d, slice(4), 10, 2)).toBe(0)
        expect(w.rows.length).toBe(1)
        expect(w.owed.has(DID)).toBe(true)
        expect(await drainOwedDisposals(d, slice(4), 10, 2)).toBe(1)
        expect(w.rows).toEqual([])
        expect(w.owed.has(DID)).toBe(false)
    })

    it("deletes a configured singleton's snapshot only when it has no indexed row", async () => {
        const w = world()
        w.owed.set(DID, 1)
        const d = deps(w)
        d.secondaries = [
            { collection: "single", rkey: "restored" },
            { collection: "single", rkey: "orphan" },
        ] as never
        // A store landing after the drain emptied the DID's rows.
        w.index.secondaryRevOf = async (ref) => (ref.rkey === "restored" ? "r2" : null)
        expect(await drainOwedDisposals(d, slice(100), 10, 5)).toBe(1)
        expect(w.calls).toEqual(["delete:orphan"])
    })

    it("a DID whose snapshot delete fails does not hold up later owed DIDs", async () => {
        const w = world({ failRkeys: new Set(["k0000"]) })
        w.add("did:plc:a", 1)
        w.add("did:plc:b", 2, "b")
        w.owed.set("did:plc:a", 1)
        w.owed.set("did:plc:b", 2)
        expect(await drainOwedDisposals(deps(w), slice(100), 10, 5)).toBe(1)
        expect(w.owed.has("did:plc:a")).toBe(true)
        expect(w.owed.has("did:plc:b")).toBe(false)
    })

    it("when every delete fails, only the first owed DID runs a chunk in a slice whose deadline has passed", async () => {
        const w = world({ failRkeys: new Set(["a0000", "a0001", "b0000", "b0001", "c0000", "c0001"]) })
        for (const [did, prefix] of [["did:plc:a", "a"], ["did:plc:b", "b"], ["did:plc:c", "c"]] as const) {
            w.add(did, 2, prefix)
            w.owed.set(did, 1)
        }
        expect(await drainOwedDisposals(deps(w), slice(100, 10, () => 99), 10, 2)).toBe(0)
        expect(w.attempts).toEqual(["a0000", "a0001"])
    })

    it("a singleton delete that does not fit the slice leaves the DID owed until the next call", async () => {
        const w = world()
        w.owed.set(DID, 1)
        const d = deps(w)
        d.secondaries = [{ collection: "single", rkey: "s1" }, { collection: "single", rkey: "s2" }] as never
        const tight = slice(2)
        tight.spend(1)
        expect(await drainOwedDisposals(d, tight, 10, 5)).toBe(0)
        expect(w.owed.has(DID)).toBe(true)
        expect(w.attempts).toEqual([])
        expect(await drainOwedDisposals(d, slice(2), 10, 5)).toBe(1)
        expect(w.attempts).toEqual(["s1", "s2"])
    })

    it("rowless owed DIDs share a capped slice by their singleton deletes", async () => {
        const w = world()
        for (const did of ["did:plc:a", "did:plc:b", "did:plc:c"]) w.owed.set(did, 1)
        const d = deps(w)
        d.secondaries = [{ collection: "single", rkey: "s1" }, { collection: "single", rkey: "s2" }] as never
        expect(await drainOwedDisposals(d, slice(4), 10, 5)).toBe(2)
        expect([...w.owed.keys()]).toEqual(["did:plc:c"])
    })

    it("stops starting DIDs once the slice is spent", async () => {
        const w = world()
        w.add("did:plc:a", 3)
        w.add("did:plc:b", 3, "b")
        w.owed.set("did:plc:a", 1)
        w.owed.set("did:plc:b", 2)
        expect(await drainOwedDisposals(deps(w), slice(3), 10, 3)).toBe(0)
        expect(w.rows.filter((r) => r.did === "did:plc:a")).toEqual([])
        expect(w.rows.filter((r) => r.did === "did:plc:b")).toHaveLength(3)
        expect(w.owed.has("did:plc:a")).toBe(true)
    })
})

describe("applyInterestTransitions under a dispose slice", () => {
    function interestWorld(transitions: { did: string; change: "join" | "leave"; epoch: number }[]) {
        const w = world()
        const queue = [...transitions]
        const events: string[] = []
        let epoch = new Map(transitions.map((t) => [t.did, t.epoch]))
        const deps: InterestDeps = {
            interest: {
                dueTransitions: async (limit: number) => queue.slice(0, limit),
                interestEpoch: async (did: string) => epoch.get(did) ?? 0,
                oweJoin: async (did: string) => void events.push(`join:${did}`),
                clearTransition: async (did: string, e: number) => {
                    const i = queue.findIndex((t) => t.did === did && t.epoch === e)
                    if (i >= 0) queue.splice(i, 1)
                    events.push(`clear:${did}`)
                },
                forgetLeft: async (did: string) => void events.push(`forget:${did}`),
            } as never,
            index: w.index,
            snapshot: w.snapshot,
            secondaries: [],
            disposeChunk: 2,
            nowMs: () => 0,
            onSettled: async (did, settled) => void events.push(`settled:${did}:${settled}`),
        }
        return { w, deps, queue, events, setEpoch: (did: string, e: number) => epoch.set(did, e) }
    }

    it("a leave larger than the slice stays queued across ticks, then forgets the DID and raises onSettled(null) once", async () => {
        const t = interestWorld([{ did: DID, change: "leave", epoch: 1 }])
        t.w.add(DID, 5)
        expect(await applyInterestTransitions(t.deps, 10, slice(2))).toBe(0)
        expect(await applyInterestTransitions(t.deps, 10, slice(2))).toBe(0)
        expect(t.queue).toHaveLength(1)
        expect(t.events).toEqual([])
        expect(await applyInterestTransitions(t.deps, 10, slice(2))).toBe(1)
        expect(t.queue).toHaveLength(0)
        expect(t.events).toEqual([`forget:${DID}`, `settled:${DID}:null`, `clear:${DID}`])
        expect(t.w.calls).toContain(`deleteRecord:${DID}`)
    })

    it("when every delete fails, only the first leave runs a chunk in a slice whose deadline has passed", async () => {
        const t = interestWorld([
            { did: "did:plc:a", change: "leave", epoch: 1 },
            { did: "did:plc:b", change: "leave", epoch: 1 },
            { did: "did:plc:c", change: "leave", epoch: 1 },
        ])
        const failing = new Set(["a0000", "b0000", "c0000"])
        const real = t.w.snapshot.deleteSecondary
        t.deps.snapshot = { ...t.w.snapshot, deleteSecondary: async (ref: { rkey: string }) => (failing.has(ref.rkey) ? (t.w.attempts.push(ref.rkey), Promise.reject(new Error("kv"))) : real(ref)) } as never
        t.w.add("did:plc:a", 1, "a")
        t.w.add("did:plc:b", 1, "b")
        t.w.add("did:plc:c", 1, "c")
        expect(await applyInterestTransitions(t.deps, 10, slice(100, 10, () => 99))).toBe(0)
        expect(t.w.attempts).toEqual(["a0000"])
    })

    it("rowless leaves share a capped slice by their tails", async () => {
        const t = interestWorld([
            { did: "did:plc:a", change: "leave", epoch: 1 },
            { did: "did:plc:b", change: "leave", epoch: 1 },
            { did: "did:plc:c", change: "leave", epoch: 1 },
        ])
        t.deps.secondaries = [{ collection: "single", rkey: "s1" }] as never
        expect(await applyInterestTransitions(t.deps, 10, slice(4))).toBe(2)
        expect(t.queue.map((q) => q.did)).toEqual(["did:plc:c"])
    })

    it("a leave whose tail does not fit the slice stays queued and finishes on the next call", async () => {
        const t = interestWorld([{ did: DID, change: "leave", epoch: 1 }])
        t.deps.secondaries = [{ collection: "single", rkey: "s1" }] as never
        const tight = slice(2)
        tight.spend(1)
        expect(await applyInterestTransitions(t.deps, 10, tight)).toBe(0)
        expect(t.queue).toHaveLength(1)
        expect(t.events).toEqual([])
        expect(await applyInterestTransitions(t.deps, 10, slice(2))).toBe(1)
        expect(t.events).toEqual([`forget:${DID}`, `settled:${DID}:null`, `clear:${DID}`])
    })

    it("joins queued behind an unfinished leave still apply in the same tick", async () => {
        const t = interestWorld([
            { did: DID, change: "leave", epoch: 1 },
            { did: "did:plc:j", change: "join", epoch: 1 },
            { did: "did:plc:l2", change: "leave", epoch: 1 },
        ])
        t.w.add(DID, 5)
        t.w.add("did:plc:l2", 1, "z")
        expect(await applyInterestTransitions(t.deps, 10, slice(2))).toBe(1)
        expect(t.events).toEqual(["join:did:plc:j", "clear:did:plc:j"])
        expect(t.queue.map((q) => q.did)).toEqual([DID, "did:plc:l2"])
        expect(t.w.rows.some((r) => r.did === "did:plc:l2")).toBe(true)
    })

    it("a leave whose epoch moved between ticks is dropped without forgetting the DID", async () => {
        const t = interestWorld([{ did: DID, change: "leave", epoch: 1 }])
        t.w.add(DID, 5)
        await applyInterestTransitions(t.deps, 10, slice(2))
        t.setEpoch(DID, 2)
        await applyInterestTransitions(t.deps, 10, slice(2))
        expect(t.queue).toHaveLength(0)
        expect(t.events).toEqual([`clear:${DID}`])
    })
})
