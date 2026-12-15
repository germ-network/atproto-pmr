import { afterEach, describe, expect, it, vi } from "vitest"
import { DisposeSlice } from "../src/dispose"
import { settleDue, type IngestDeps } from "../src/ingest"
import { settleSecondaryDue, type SecondaryDeps } from "../src/secondary"
import { refreshDue, type RefreshDeps } from "../src/refresh"
import { drainPlcLogs, type PlcLogIndex } from "../src/plc-log"

afterEach(() => vi.restoreAllMocks())

const DEADLINE = 1_000
const sliceAt = (nowMs: number) => new DisposeSlice(DEADLINE, Number.POSITIVE_INFINITY, () => nowMs)
const PAST = DEADLINE + 1
const BEFORE = 0
const DIDS = ["did:plc:a", "did:plc:b", "did:plc:c"]

// Each fake's source throws, so a visited row takes the failure path and the
// run asserts which rows were reached, not what became of them.
const failing = async (): Promise<never> => {
    throw new Error("source down")
}

function settleWorld() {
    const visited: string[] = []
    const deps = {
        index: {
            duePending: async () =>
                DIDS.map((did) => ({ did, rev: "r", attempts: 0, notBeforeMs: 0, quiet: false, owedGen: 1 })),
        },
        interest: { interestEpoch: async () => 0 },
        fetchRecord: async (did: string) => {
            visited.push(did)
            return failing()
        },
        nowMs: () => 0,
    } as unknown as IngestDeps
    return { deps, visited }
}

function secondaryWorld() {
    const visited: string[] = []
    const deps = {
        index: {
            dueSecondaries: async () =>
                DIDS.map((did) => ({ did, collection: "c", rkey: "k", rev: "", attempts: 0, notBeforeMs: 0, epoch: 1 })),
        },
        interest: { inInterest: async () => true, interestEpoch: async () => 1 },
        fetchRecord: async (ref: { did: string }) => {
            visited.push(ref.did)
            return failing()
        },
        nowMs: () => 0,
    } as unknown as SecondaryDeps
    return { deps, visited }
}

function refreshWorld() {
    const visited: string[] = []
    const deps = {
        refreshIndex: {
            dueRefresh: async () => DIDS,
            markAttempted: async () => {},
        },
        fetchHeadRev: async (did: string) => {
            visited.push(did)
            return failing()
        },
    } as unknown as RefreshDeps
    const run = (slice: DisposeSlice) =>
        refreshDue(deps, { nowMs: 0, staleAfterMs: 0, limit: 10, nonHolderStaleAfterMs: 0, slice })
    return { run, visited }
}

function plcWorld() {
    const visited: string[] = []
    const deps = {
        index: {
            owedPlcLogs: async () => DIDS,
            markPlcLogAttempted: async () => {},
        } as unknown as PlcLogIndex,
        fetchAuditLog: async (did: string) => {
            visited.push(did)
            return failing()
        },
        nowMs: () => 0,
    }
    return { deps, visited }
}

// Each drain loop given a spent slice stops between rows; the rows it never
// reached stay due, so the next alarm picks them up with no cursor.
describe("a maintenance step slice", () => {
    it("settleDue settles only the first DID once its slice is past the deadline, leaving the rest due", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const w = settleWorld()
        await settleDue(w.deps, 32, undefined, undefined, sliceAt(PAST))
        expect(w.visited).toEqual([DIDS[0]])
    })

    it("settleSecondaryDue settles only the first record once its slice is past the deadline, leaving the rest due", async () => {
        const w = secondaryWorld()
        await settleSecondaryDue(w.deps, 32, undefined, "records", sliceAt(PAST))
        expect(w.visited).toEqual([DIDS[0]])
    })

    it("refreshDue checks only the first DID once its slice is past the deadline and reports checked as the DIDs it visited", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const w = refreshWorld()
        const result = await w.run(sliceAt(PAST))
        expect(w.visited).toEqual([DIDS[0]])
        expect(result.checked).toBe(1)
    })

    it("drainPlcLogs fetches only the first owed log once its slice is past the deadline, leaving the rest owed", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const w = plcWorld()
        await drainPlcLogs(w.deps, 10, sliceAt(PAST))
        expect(w.visited).toEqual([DIDS[0]])
    })

    it("each loop runs its whole batch while the slice is before its deadline", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const settle = settleWorld()
        await settleDue(settle.deps, 32, undefined, undefined, sliceAt(BEFORE))
        const secondary = secondaryWorld()
        await settleSecondaryDue(secondary.deps, 32, undefined, "records", sliceAt(BEFORE))
        const refresh = refreshWorld()
        const result = await refresh.run(sliceAt(BEFORE))
        const plc = plcWorld()
        await drainPlcLogs(plc.deps, 10, sliceAt(BEFORE))
        expect(settle.visited).toEqual(DIDS)
        expect(secondary.visited).toEqual(DIDS)
        expect(refresh.visited).toEqual(DIDS)
        expect(result.checked).toBe(DIDS.length)
        expect(plc.visited).toEqual(DIDS)
    })
})
