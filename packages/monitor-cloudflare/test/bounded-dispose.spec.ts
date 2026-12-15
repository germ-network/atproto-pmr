import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { afterEach, describe, expect, it, vi } from "vitest"
import { RecordNotFoundError } from "@germ-network/atproto-pmr-core"
import {
    DisposeSlice,
    drainOwedDisposals,
    settle,
    type FetchedRecord,
    type IngestDeps,
    type RecordRef,
    type VerifyOutcome,
} from "@germ-network/atproto-pmr-monitor"
import type { MonitorEnv } from "../src/env"
import type { MonitorIngest } from "../src/ingest-object"
import { kvSnapshotStore } from "../src/snapshot-store"

const testEnv = env as unknown as MonitorEnv & {
    ingest: DurableObjectNamespace<MonitorIngest>
    ingestRegistered: DurableObjectNamespace<MonitorIngest>
}
const VERIFIED = { cid: "bafyreistub", verifiedWith: "zKey" }
const BLOCK = "app.example.thing"
const CHUNK = 5

let n = 0
const testStubs: DurableObjectStub<MonitorIngest>[] = []
const stubOf = (ns: DurableObjectNamespace<MonitorIngest>) => {
    n += 1
    const stub = ns.get(ns.idFromName(`bounded-dispose-${n}`))
    testStubs.push(stub)
    return stub
}
const registeredStub = () => stubOf(testEnv.ingestRegistered)
const everyoneStub = () => stubOf(testEnv.ingest)
const inObj = <R>(stub: DurableObjectStub<MonitorIngest>, fn: (obj: MonitorIngest) => Promise<R>) =>
    runInDurableObject(stub, (obj) => fn(obj as MonitorIngest))
const rows = <R extends Record<string, unknown>>(
    stub: DurableObjectStub<MonitorIngest>,
    sql: string
) => runInDurableObject(stub, (_o, state) => state.storage.sql.exec<R>(sql).toArray()) as Promise<R[]>

async function alarm(stub: DurableObjectStub<MonitorIngest>) {
    const original = globalThis.fetch
    globalThis.fetch = (() => Promise.resolve(new Response(null, { status: 200 }))) as typeof fetch
    try {
        await runDurableObjectAlarm(stub)
    } catch {
        // connect() has no real socket to open here.
    } finally {
        globalThis.fetch = original
    }
}

afterEach(async () => {
    vi.restoreAllMocks()
    for (const stub of testStubs.splice(0)) {
        try {
            await runInDurableObject(stub, (obj) => obj.ctx.storage.deleteAlarm())
        } catch {
            // The alarm may already have run as the test's scheduled wake.
        }
    }
})

let d = 0
const uniqDid = () => `did:plc:bd${(d += 1)}x${crypto.randomUUID().slice(0, 8)}`

/** One chunk per alarm: the record cap equals the chunk. */
const arm = (obj: MonitorIngest) => (obj as unknown as { armWatchdog(): Promise<void> }).armWatchdog()
const oneChunkPerAlarm = (obj: MonitorIngest) => {
    obj.env = { ...obj.env, DISPOSE_MAX_REFS: String(CHUNK), DISPOSE_CHUNK: String(CHUNK) }
}

/** `count` indexed block proofs for `did`, each with snapshot bytes in KV. */
async function seedBlocks(obj: MonitorIngest, did: string, count: number) {
    const store = kvSnapshotStore(testEnv)
    const entry = {
        rev: "3m1",
        car: new Uint8Array([7]),
        observedAtMs: 1,
        source: "s",
        signingKey: "zKey",
        verifiedWith: "zKey",
        cid: "bafyreistub",
    }
    const keys: string[] = []
    for (let i = 0; i < count; i++) {
        const rkey = `b${String(i).padStart(4, "0")}`
        await store.putSecondary({ did, collection: BLOCK, rkey }, entry)
        obj.db.sql.exec(
            "INSERT INTO records (did, collection, rkey, rev, cid, verified_with) VALUES (?, ?, ?, '3m1', 'c', 'k')",
            did,
            BLOCK,
            rkey
        )
        keys.push(`rec:${BLOCK}/${rkey}:${did}`)
    }
    return keys
}
const liveKeys = async (keys: string[]) => {
    let live = 0
    for (const k of keys) if ((await env.records.get(k)) !== null) live += 1
    return live
}
const recordCount = async (stub: DurableObjectStub<MonitorIngest>, did: string) =>
    (await rows<{ c: number }>(stub, `SELECT COUNT(*) AS c FROM records WHERE did = '${did}'`))[0]!.c

type Internals = {
    fetchRecord: (did: string) => Promise<FetchedRecord>
    verifyRecord: (did: string, record: FetchedRecord) => Promise<VerifyOutcome>
    fetchRecordAt: (ref: RecordRef) => Promise<FetchedRecord>
    deps(): IngestDeps
}
/** Every declaration fetch verifies at rev 3m1. */
function stubFetch(obj: MonitorIngest) {
    const o = obj as unknown as Internals
    o.fetchRecord = async (did) =>
        ({
            car: new Uint8Array([1]),
            source: "https://pds.example",
            signingKey: "zKey",
            didDocument: { document: { id: did }, fetchedAtMs: Date.now() },
            rev: "3m1",
        }) as FetchedRecord
    const quiet = async () => {}
    ;(o as unknown as Record<string, unknown>).onChange = quiet
    ;(o as unknown as Record<string, unknown>).onDelete = quiet
    o.verifyRecord = async (_did, record) => ({
        kind: "verified",
        key: "zKey",
        rev: (record as FetchedRecord & { rev: string }).rev,
        cid: "bafyreistub",
    })
}

describe("bounded dispose in the ingest object", () => {
    it("a leave with many more records than one chunk drains across alarms, dropping each chunk's records rows with its KV entries", async () => {
        const stub = registeredStub()
        const did = uniqDid()
        let keys: string[] = []
        await inObj(stub, async (obj) => {
            oneChunkPerAlarm(obj)
            await obj.setRegistered(did, true, 1)
            await obj.clearTransition(did, 1)
            keys = await seedBlocks(obj, did, 3 * CHUNK + 2)
            await obj.setRegistered(did, false, 2)
            await arm(obj)
        })
        const total = keys.length
        for (let tick = 1; tick <= 3; tick++) {
            await alarm(stub)
            expect(await recordCount(stub, did)).toBe(total - tick * CHUNK)
            expect(await liveKeys(keys)).toBe(total - tick * CHUNK)
            expect(await rows(stub, `SELECT did FROM interest_transitions WHERE did = '${did}'`)).toHaveLength(1)
        }
        await alarm(stub)
        expect(await recordCount(stub, did)).toBe(0)
        expect(await liveKeys(keys)).toBe(0)
        expect(await rows(stub, `SELECT did FROM interest_transitions WHERE did = '${did}'`)).toEqual([])
    })

    it("declaration settles for other DIDs run in every alarm while a large leave drains", async () => {
        const stub = everyoneStub()
        const big = uniqDid()
        let keys: string[] = []
        await inObj(stub, async (obj) => {
            oneChunkPerAlarm(obj)
            stubFetch(obj)
            await obj.complete(big, "3m1", 1_000, VERIFIED)
            await obj.clearTransition(big, 1)
            keys = await seedBlocks(obj, big, 4 * CHUNK)
            await obj.completeDeletion(big, 2_000, false)
            await arm(obj)
        })
        for (let tick = 1; tick <= 3; tick++) {
            const other = uniqDid()
            await inObj(stub, (obj) => obj.owe(other, "3m1"))
            await alarm(stub)
            expect(await rows(stub, `SELECT did FROM revs WHERE did = '${other}'`)).toHaveLength(1)
            expect(await recordCount(stub, big)).toBe(4 * CHUNK - tick * CHUNK)
        }
        expect(await liveKeys(keys)).toBe(CHUNK)
        expect(await rows(stub, `SELECT did FROM interest_transitions WHERE did = '${big}'`)).toHaveLength(1)
    })

    /** A DID that never held a declaration, found gone at the repo level, with `count` indexed secondaries. */
    async function goneRepo(stub: DurableObjectStub<MonitorIngest>, count: number) {
        const did = uniqDid()
        let keys: string[] = []
        await inObj(stub, async (obj) => {
            oneChunkPerAlarm(obj)
            keys = await seedBlocks(obj, did, count)
            await obj.owe(did, "3m1")
            obj.db.sql.exec(
                "INSERT INTO rec_pending (did, collection, rkey, rev) VALUES (?, ?, 'p', '')",
                did,
                BLOCK
            )
            const o = obj as unknown as Internals
            o.fetchRecord = async () => {
                throw new RecordNotFoundError("gone", false, "RepoTakendown")
            }
            await settle(o.deps(), did)
        })
        return { did, keys }
    }

    it("a gone repo is owed, not disposed inline, and its secondaries drain across alarms", async () => {
        const stub = everyoneStub()
        const { did, keys } = await goneRepo(stub, 2 * CHUNK + 1)
        expect(await rows(stub, `SELECT did FROM owed_disposals WHERE did = '${did}'`)).toHaveLength(1)
        expect(await recordCount(stub, did)).toBe(keys.length)
        expect(await liveKeys(keys)).toBe(keys.length)
        await inObj(stub, arm)
        for (let tick = 1; tick <= 2; tick++) {
            await alarm(stub)
            expect(await recordCount(stub, did)).toBe(keys.length - tick * CHUNK)
            expect(await liveKeys(keys)).toBe(keys.length - tick * CHUNK)
            expect(await rows(stub, `SELECT did FROM owed_disposals WHERE did = '${did}'`)).toHaveLength(1)
        }
        await alarm(stub)
        expect(await recordCount(stub, did)).toBe(0)
        expect(await liveKeys(keys)).toBe(0)
        expect(await rows(stub, `SELECT did FROM owed_disposals WHERE did = '${did}'`)).toEqual([])
    })

    it("owing a gone repo drops its rec_pending rows", async () => {
        const stub = everyoneStub()
        const { did } = await goneRepo(stub, 1)
        expect(await rows(stub, `SELECT did FROM rec_pending WHERE did = '${did}'`)).toEqual([])
    })

    it("storing a declaration or a secondary for an owed DID cancels its disposal and keeps its undrained rows", async () => {
        const stub = everyoneStub()
        const viaDeclaration = uniqDid()
        const viaSecondary = uniqDid()
        const untouched = uniqDid()
        await inObj(stub, async (obj) => {
            for (const did of [viaDeclaration, viaSecondary, untouched]) {
                await seedBlocks(obj, did, 3)
                await obj.oweDisposal(did, 1_000)
            }
            await obj.complete(viaDeclaration, "3m1", 2_000, VERIFIED)
            await obj.complete(viaSecondary, "3m1", 2_000, VERIFIED)
            await obj.oweDisposal(viaSecondary, 1_000)
            const { epoch } = obj.db.sql
                .exec<{ epoch: number }>("SELECT epoch FROM interest WHERE did = ?", viaSecondary)
                .one()
            expect(
                await obj.completeSecondary(
                    { did: viaSecondary, collection: "app.bsky.actor.profile", rkey: "self" },
                    "3m1",
                    VERIFIED,
                    epoch,
                    ""
                )
            ).toBe("stored")
        })
        const owed = (await rows<{ did: string }>(stub, "SELECT did FROM owed_disposals")).map((r) => r.did)
        expect(owed).toEqual([untouched])
        expect(await recordCount(stub, viaDeclaration)).toBe(3 + 1)
        expect(await recordCount(stub, viaSecondary)).toBe(3 + 2)
    })

    it("leaves and owed disposals share one slice per alarm", async () => {
        const stub = everyoneStub()
        const leaver = uniqDid()
        const owedDid = uniqDid()
        let owedKeys: string[] = []
        await inObj(stub, async (obj) => {
            oneChunkPerAlarm(obj)
            await obj.complete(leaver, "3m1", 1_000, VERIFIED)
            await obj.clearTransition(leaver, 1)
            await seedBlocks(obj, leaver, CHUNK)
            await obj.completeDeletion(leaver, 2_000, false)
            owedKeys = await seedBlocks(obj, owedDid, CHUNK)
            await obj.oweDisposal(owedDid, 1_000)
            await arm(obj)
        })
        await alarm(stub)
        expect(await recordCount(stub, leaver)).toBe(0)
        expect(await liveKeys(owedKeys)).toBe(CHUNK)
    })

    it("an owed DID keeps its declaration row through the drain", async () => {
        const stub = everyoneStub()
        const did = uniqDid()
        await inObj(stub, async (obj) => {
            await obj.complete(did, "3m1", 1_000, VERIFIED)
            await obj.clearTransition(did, 1)
            await seedBlocks(obj, did, 3)
            await obj.oweDisposal(did, 1_000)
            expect(
                await drainOwedDisposals(
                    { index: obj, owed: obj, snapshot: kvSnapshotStore(testEnv), secondaries: [] },
                    new DisposeSlice(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, () => 0),
                    10
                )
            ).toBe(1)
        })
        expect(
            await rows(stub, `SELECT collection, rkey FROM records WHERE did = '${did}'`)
        ).toEqual([{ collection: testEnv.MONITOR_COLLECTION, rkey: "self" }])
    })

    it("owing again keeps the first owed time", async () => {
        const stub = everyoneStub()
        const did = uniqDid()
        await inObj(stub, async (obj) => {
            await obj.oweDisposal(did, 1_000)
            await obj.oweDisposal(did, 9_000)
            expect(await obj.owedDisposals(10)).toEqual([{ did, owedAtMs: 1_000 }])
        })
    })

    it("a leave forgets any owed disposal for the DID", async () => {
        const stub = everyoneStub()
        const did = uniqDid()
        await inObj(stub, async (obj) => {
            await obj.oweDisposal(did, 1_000)
            await obj.forgetLeft(did)
        })
        expect(await rows(stub, `SELECT did FROM owed_disposals`)).toEqual([])
    })
})

describe("maintenance status", () => {
    it("reports the last completed maintenance pass, queued transitions and owed disposals with their oldest ages", async () => {
        const stub = everyoneStub()
        const did = uniqDid()
        const owedDid = uniqDid()
        const before = Date.now()
        await inObj(stub, async (obj) => {
            expect((await obj.ingestStatus()).maintenance).toEqual({
                lastCompletedAtMs: null,
                transitionsQueued: 0,
                oldestTransitionQueuedAtMs: null,
                disposalsOwed: 0,
                oldestDisposalOwedAtMs: null,
            })
            await obj.complete(did, "3m1", 1_000, VERIFIED)
            await obj.completeDeletion(did, 2_000, false)
            obj.db.sql.exec("UPDATE interest_transitions SET queued_at = 1234 WHERE did = ?", did)
            await obj.oweDisposal(owedDid, 5_678)
            expect((await obj.ingestStatus()).maintenance).toEqual({
                lastCompletedAtMs: null,
                transitionsQueued: 1,
                oldestTransitionQueuedAtMs: 1234,
                disposalsOwed: 1,
                oldestDisposalOwedAtMs: 5_678,
            })
            await arm(obj)
        })
        await alarm(stub)
        const after = await inObj(stub, (obj) => obj.ingestStatus())
        expect(after.maintenance.lastCompletedAtMs).toBeGreaterThanOrEqual(before)
        expect(after.maintenance).toMatchObject({ transitionsQueued: 0, disposalsOwed: 0 })
    })

    it("a transition re-queued for a DID keeps when it was first queued", async () => {
        const stub = everyoneStub()
        const did = uniqDid()
        await inObj(stub, async (obj) => {
            await obj.complete(did, "3m1", 1_000, VERIFIED)
            expect((await obj.ingestStatus()).maintenance.oldestTransitionQueuedAtMs).not.toBeNull()
            obj.db.sql.exec("UPDATE interest_transitions SET queued_at = 1234 WHERE did = ?", did)
            await obj.completeDeletion(did, 2_000, false)
            expect((await obj.ingestStatus()).maintenance.oldestTransitionQueuedAtMs).toBe(1234)
        })
    })

    it("transitions queued before the column existed count from the migration", async () => {
        const stub = everyoneStub()
        const did = uniqDid()
        const before = Date.now()
        await inObj(stub, async (obj) => {
            obj.db.sql.exec("ALTER TABLE interest_transitions DROP COLUMN queued_at")
            obj.db.sql.exec("INSERT INTO interest_transitions (did, change, epoch) VALUES (?, 'leave', 1)", did)
        })
        await evictDurableObject(stub)
        const status = await inObj(stub, (obj) => obj.ingestStatus())
        expect(status.maintenance.oldestTransitionQueuedAtMs).toBeGreaterThanOrEqual(before)
    })

    it("does not log a recently completed maintenance pass", async () => {
        const stub = everyoneStub()
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        await inObj(stub, async (obj) => {
            obj.db.sql.exec(
                "INSERT INTO meta (k, v) VALUES ('maintenance_completed_at', ?)",
                String(Date.now() - 1000)
            )
            await arm(obj)
        })
        await alarm(stub)
        expect(warn.mock.calls.filter((c) => c[0] === "monitor: maintenance overdue")).toEqual([])
    })

    it("logs an overdue maintenance pass at alarm start without naming a DID", async () => {
        const stub = everyoneStub()
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        await inObj(stub, async (obj) => {
            obj.db.sql.exec(
                "INSERT INTO meta (k, v) VALUES ('maintenance_completed_at', ?)",
                String(Date.now() - 10 * Number(obj.env.WATCHDOG_INTERVAL_MS))
            )
            await arm(obj)
        })
        await alarm(stub)
        const overdue = warn.mock.calls.filter((c) => c[0] === "monitor: maintenance overdue")
        expect(overdue).toHaveLength(1)
        expect(overdue[0]![1]).toEqual({ overdueMs: expect.any(Number) })
        expect(overdue[0]![1].overdueMs).toBeGreaterThan(3 * Number(testEnv.WATCHDOG_INTERVAL_MS))
    })
})
