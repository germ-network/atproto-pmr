import { beforeEach, describe, expect, it, vi } from "vitest"
import { RecordNotFoundError } from "@germ-network/atproto-pmr-core"
import { DisposeSlice } from "@germ-network/atproto-pmr-monitor"
import { statementBudget, type StatementBudget } from "../src/follow-edge-store"
import { kvSnapshotStore } from "../src/snapshot-store"
import type { MonitorIngest } from "../src/ingest-object"
import {
    alarm,
    clearGraph,
    entriesOf,
    inObj,
    meta,
    priv,
    registeredStub,
    stubNet,
    testEnv,
} from "./listing-harness"

beforeEach(clearGraph)

const NEW = "did:plc:flipowner"
const A = "did:plc:a"
const B = "did:plc:b"

type Hooks = {
    stepSlice(): DisposeSlice
    maintenanceBudget(): StatementBudget
    cooldownUntilSync(name: string): number
    settleDeclarationBatch(slice?: DisposeSlice): Promise<void>
    runPromptPass(nowMs: number): Promise<void>
    promptCheckpoint(budget: StatementBudget, floor?: number): Promise<void>
    listFirstOwnersPrompt(shared?: StatementBudget): Promise<void>
    runGraphSteps(budget?: StatementBudget, floor?: number): Promise<void>
}
const hooks = (obj: MonitorIngest) => obj as unknown as Hooks & Record<string, unknown>
const o = (obj: MonitorIngest) => obj as unknown as Record<string, (...args: never[]) => unknown>

/** A slice whose deadline has passed: only a step's first row runs. */
const expired = () => new DisposeSlice(0, Number.POSITIVE_INFINITY, () => 1)
const live = () => new DisposeSlice(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, () => 0)

/** Records each call of `name`, optionally on `calls`' shared timeline, then runs the original. */
function trace(obj: MonitorIngest, name: string, calls: string[], label = (...args: unknown[]) => name) {
    const target = obj as unknown as Record<string, (...args: unknown[]) => unknown>
    const original = target[name]!.bind(obj)
    target[name] = (...args: unknown[]) => {
        calls.push(label(...args))
        return original(...args)
    }
}

/** Declaration fetches fail without a verdict, so a visited row is counted and then deferred. */
function failDeclarations(obj: MonitorIngest, calls: string[]) {
    o(obj).fetchRecord = (async (did: string) => {
        calls.push(`declaration:${did}`)
        throw new Error("source down")
    }) as never
}

describe("bounded maintenance", () => {
    it("each sliced maintenance step stops after its first row once its slice expires: PLC logs, declaration settles, secondaries, own-block settles, refresh", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const s = registeredStub("bm")
        const calls: string[] = []
        await inObj(s, async (obj) => {
            hooks(obj).stepSlice = expired
            for (const did of [A, B]) await obj.owe(did, "3m1")
            failDeclarations(obj, calls)
            o(obj).owedPlcLogs = (async () => [A, B]) as never
            trace(obj, "markPlcLogAttempted", calls, (did) => `plc:${did}`)
            const lanes = (lane: string) => [A, B].map((did) => ({
                did, collection: `c.${lane}`, rkey: "k", rev: "", attempts: 0, notBeforeMs: 0, epoch: 1,
            }))
            o(obj).dueSecondaries = (async (_now: number, _limit: number, lane: string) => lanes(lane)) as never
            o(obj).clearSecondary = (async (ref: { did: string; collection: string }) => {
                calls.push(`secondary:${ref.collection}:${ref.did}`)
            }) as never
            o(obj).dueRefresh = (async () => [A, B]) as never
            o(obj).fetchHeadRev = (async (did: string) => {
                calls.push(`refresh:${did}`)
                throw new Error("head down")
            }) as never
            stubNet(obj, {})
        })
        await alarm(s)
        expect(calls.filter((c) => c.startsWith("plc:"))).toEqual([`plc:${A}`])
        expect(calls.filter((c) => c.startsWith("declaration:"))).toEqual([`declaration:${A}`])
        expect(calls.filter((c) => c.startsWith("secondary:c.records"))).toEqual([`secondary:c.records:${A}`])
        expect(calls.filter((c) => c.startsWith("secondary:c.own-blocks"))).toEqual([`secondary:c.own-blocks:${A}`])
        expect(calls.filter((c) => c.startsWith("refresh:"))).toEqual([`refresh:${A}`])
    })

    it("windows are still sealed after the sliced settle and refresh steps in the same alarm", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const s = registeredStub("bm")
        const calls: string[] = []
        await inObj(s, async (obj) => {
            hooks(obj).stepSlice = expired
            for (const did of [A, B]) await obj.owe(did, "3m1")
            failDeclarations(obj, calls)
            o(obj).dueRefresh = (async () => [A, B]) as never
            o(obj).fetchHeadRev = (async (did: string) => {
                calls.push(`refresh:${did}`)
                throw new Error("head down")
            }) as never
            trace(obj, "windowMembers", calls, () => "seal")
            hooks(obj).promptCheckpoint = async () => {
                throw new Error("checkpoint down")
            }
            const width = 600_000
            await kvSnapshotStore(testEnv).putDigestMarker({
                sealedThrough: Math.floor(Date.now() / width) * width - 3 * width,
                oldest: 0,
            })
            stubNet(obj, {})
        })
        await alarm(s)
        const order = calls.filter((c) => c === "seal" || c.startsWith("declaration:") || c.startsWith("refresh:"))
        expect(order[0]).toBe(`declaration:${A}`)
        expect(order.indexOf("seal")).toBeGreaterThan(order.indexOf(`refresh:${A}`))
        expect(order).toContain("seal")
        expect(order).toContain(`refresh:${A}`)
    })

    it("a declaration settle cut short by its slice after a row that left the pending row unchanged does not start the declaration cooldown", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const s = registeredStub("bm")
        await inObj(s, async (obj) => {
            for (const did of [A, B]) await obj.owe(did, "3m1")
            let epoch = 0
            o(obj).interestEpoch = (async () => (epoch += 1)) as never
            o(obj).fetchRecord = (async () => {
                throw new RecordNotFoundError("gone", false, "RecordNotFound")
            }) as never
            const now = () => Date.now()
            await hooks(obj).settleDeclarationBatch(live())
            expect(hooks(obj).cooldownUntilSync("declaration")).toBeGreaterThan(now())
            ;(obj as unknown as { clearCooldownSync(n: string): void }).clearCooldownSync("declaration")
            await hooks(obj).settleDeclarationBatch(expired())
            expect(hooks(obj).cooldownUntilSync("declaration")).toBeLessThanOrEqual(now())
        })
    })

    it("the prompt pass's declaration settle stops at its slice before the first-owner listing", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const s = registeredStub("bm")
        const calls: string[] = []
        await inObj(s, async (obj) => {
            hooks(obj).stepSlice = expired
            for (const did of [A, B]) await obj.owe(did, "3m1")
            failDeclarations(obj, calls)
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            trace(obj, "fetchRepo", calls, (did) => `listing:${did}`)
            await hooks(obj).runPromptPass(Date.now())
        })
        expect(calls.filter((c) => c.startsWith("declaration:"))).toEqual([`declaration:${A}`])
        expect(calls).toContain(`listing:${NEW}`)
        expect(calls.indexOf(`listing:${NEW}`)).toBeGreaterThan(calls.indexOf(`declaration:${A}`))
    })

    it("an owner registered during the declaration settle step is listed at the next checkpoint, before the secondaries step runs", async () => {
        // Each step that precedes a checkpoint, the method that flips inside it,
        // and the first call of the step the checkpoint must come before.
        const flips = [
            { during: "owedPlcLogs", before: "applyExpiredUnregisters" },
            { during: "applyExpiredUnregisters", before: "duePending" },
            { during: "duePending", before: "dueSecondaries" },
            { during: "strayOwnBlockProofs", before: "dueRefresh" },
        ]
        for (const [i, flip] of flips.entries()) {
            await clearGraph()
            const s = registeredStub(`bm-flip${i}`)
            const calls: string[] = []
            await inObj(s, async (obj) => {
                const target = obj as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
                const original = target[flip.during]!.bind(obj)
                let flipped = false
                target[flip.during] = async (...args: unknown[]) => {
                    if (!flipped) {
                        flipped = true
                        await obj.register(NEW)
                    }
                    return original(...args)
                }
                stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
                trace(obj, "fetchRepo", calls, (did) => `listing:${did}`)
                trace(obj, flip.before, calls, () => flip.before)
            })
            await alarm(s)
            const listed = calls.indexOf(`listing:${NEW}`)
            const next = calls.indexOf(flip.before)
            expect(listed, `${flip.during} flip listed`).toBeGreaterThanOrEqual(0)
            expect(next, `${flip.before} ran`).toBeGreaterThanOrEqual(0)
            expect(listed, `${flip.during} flip listed before ${flip.before}`).toBeLessThan(next)
        }
    })

    it("a checkpoint with no first listing requested runs no listing", async () => {
        const s = registeredStub("bm")
        const calls: string[] = []
        await inObj(s, async (obj) => {
            stubNet(obj, {})
            trace(obj, "listFirstOwnersPrompt", calls, () => "checkpoint-listing")
            expect(meta(obj, "first_listing_at")).toBeUndefined()
            await hooks(obj).promptCheckpoint(statementBudget(1000))
        })
        expect(calls).toEqual([])
    })

    it("a checkpoint the maintenance budget cannot cover leaves the first-listing wake for after the alarm", async () => {
        const s = registeredStub("bm")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            const net = stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            const wake = meta(obj, "first_listing_at")
            expect(wake).toBeDefined()
            const budget = statementBudget(1000)
            await hooks(obj).promptCheckpoint(budget, budget.remaining)
            expect(meta(obj, "first_listing_at")).toBe(wake)
            expect(net.repoFetches).toEqual([])
            await hooks(obj).promptCheckpoint(budget, budget.remaining - 1)
            expect(net.repoFetches).toEqual([NEW])
        })
    })

    it("a checkpoint listing spends from the same statement budget the graph steps then draw on", async () => {
        const s = registeredStub("bm")
        const budget = statementBudget(1000)
        let created = 0
        let atGraphSteps: { budget: StatementBudget | undefined; remaining: number } | undefined
        let reserve = 0
        await inObj(s, async (obj) => {
            reserve = priv(obj).listingReserve()
            hooks(obj).maintenanceBudget = () => {
                created += 1
                return budget
            }
            const runGraphSteps = hooks(obj).runGraphSteps.bind(obj)
            hooks(obj).runGraphSteps = (b?: StatementBudget, floor?: number) => {
                atGraphSteps = { budget: b, remaining: budget.remaining }
                return runGraphSteps(b, floor)
            }
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
        })
        await alarm(s)
        expect(created).toBe(1)
        expect(atGraphSteps?.budget).toBe(budget)
        expect(atGraphSteps!.remaining).toBeLessThan(1000)
        expect(1000 - atGraphSteps!.remaining).toBeLessThan(reserve)
    })

    it("first-owner listings across all checkpoints and the graph step spend at most the first-listing reserve of one maintenance budget", async () => {
        const s = registeredStub("bm")
        const budget = statementBudget(1000)
        let atQueuedCount: number | undefined
        let reserve = 0
        await inObj(s, async (obj) => {
            reserve = priv(obj).listingReserve()
            hooks(obj).maintenanceBudget = () => budget
            const original = o(obj).dueQueuedCount!.bind(obj)
            o(obj).dueQueuedCount = ((...args: never[]) => {
                atQueuedCount ??= budget.remaining
                return original(...args)
            }) as never
            const repos: Record<string, ReturnType<typeof entriesOf>> = {}
            for (let i = 0; i < 12; i++) {
                const did = `did:plc:burst${i}`
                repos[did] = entriesOf(3000)
                await obj.register(did)
            }
            stubNet(obj, { repos })
        })
        await alarm(s)
        expect(atQueuedCount).toBeDefined()
        expect(1000 - atQueuedCount!).toBeLessThanOrEqual(Math.min(150, reserve) + 2 * 5 * 6)
    })
})
