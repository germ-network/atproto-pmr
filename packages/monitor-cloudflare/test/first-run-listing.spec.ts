/**
 * A new owner's follow graph is listed and served within seconds of the
 * relay first seeing it own a graph (its declaration settling, or its
 * registration): a first-owner pass on its own slots lists it from a prompt
 * wake and first in every maintenance alarm, and an owner whose first listing
 * completes is mirrored to D1 in the pass that completed it. The served gate
 * stays truthful: an owner is never served before its first listing completes.
 */
import { runDurableObjectAlarm } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import { RepoCollectionError } from "@germ-network/atproto-pmr-core"
import { mirrorGraph } from "@germ-network/atproto-pmr-monitor"
import { d1FollowEdgeWriter, statementBudget } from "../src/follow-edge-store"
import type { MonitorIngest } from "../src/ingest-object"
import {
    alarm,
    all,
    clearGraph,
    db,
    followsOf,
    meta,
    entriesOf,
    everyoneStub,
    inObj,
    listingRow,
    setEnv,
    priv,
    queuedDids,
    registeredStub,
    sql,
    step,
    stubNet,
} from "./listing-harness"

beforeEach(clearGraph)

const NEW = "did:plc:newowner"
const OTHER = "did:plc:otherowner"

const mirrorDeps = (obj: MonitorIngest) => ({
    index: obj,
    listings: obj,
    edges: d1FollowEdgeWriter(db, statementBudget(1000)),
    nowMs: () => Date.now(),
})
const graphOwners = async () =>
    (await all<{ did: string }>("SELECT did FROM graph_owners ORDER BY did")).map((r) => r.did)

/** One pass over first owner listings only, as the maintenance alarm runs it. */
const firstOwnerStep = (obj: MonitorIngest, repos = 2) =>
    step(obj, { config: priv(obj).firstOwnerListingConfig(repos) })

/** A queued member that is not an owner, as a backlog entry. */
const seedMember = (obj: MonitorIngest, did: string, queuedAt: number) => {
    sql(obj, "INSERT INTO interest (did, member) VALUES (?, 1)", did)
    sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, ?)", did, queuedAt)
}

/** An owner repo listing in progress for a DID whose first listing already completed. */
const seedInProgressOwner = (obj: MonitorIngest, did: string, gen: number) => {
    sql(obj, "INSERT INTO interest (did, member, registered) VALUES (?, 1, 1)", did)
    sql(
        obj,
        "INSERT INTO listings (did, listed_at, owner_listed_at, progress_kind, progress_gen, progress_phase, " +
            "progress_collection, progress_began_at) VALUES (?, 1, 1, 'owner-repo', ?, 'fetch', 'follow', 1)",
        did,
        gen
    )
    sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, 1)", did)
}

describe("first-owner pass", () => {
    it("the first-owner pass lists only first owner listings", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            for (let i = 0; i < 300; i++) seedMember(obj, `did:plc:m${i}`, i + 1)
            for (let i = 0; i < 3; i++) seedInProgressOwner(obj, `did:plc:p${i}`, 10 + i)
            await obj.register(NEW)
            const net = stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            expect(await firstOwnerStep(obj)).toEqual(["listed"])
            expect(net.repoFetches).toEqual([NEW])
            expect(net.pages).toEqual([])
            expect((await obj.standingOf(NEW)).owner).toBe(true)
            expect(queuedDids(obj)).toHaveLength(303)
        })
    })

    it("the first-owner pass begins a first listing while the shared owner-repo slots are full", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            for (let i = 0; i < 4; i++) seedInProgressOwner(obj, `did:plc:p${i}`, 10 + i)
            await obj.register(NEW)
            const net = stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            expect(await firstOwnerStep(obj, 1)).toEqual(["listed"])
            expect(net.repoFetches).toEqual([NEW])
            expect((await obj.standingOf(NEW)).owner).toBe(true)
        })
    })

    it("an owner whose first listing completed is not a first owner listing", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            expect((await obj.dueListings(Date.now(), 10, true)).map((l) => l.did)).toEqual([NEW])
            stubNet(obj, { repos: { [NEW]: entriesOf(1) } })
            await firstOwnerStep(obj)
            await obj.queueListing(NEW, Date.now() + 1, "stale")
            expect((await obj.dueListings(Date.now(), 10)).map((l) => l.did)).toEqual([NEW])
            expect(await obj.dueListings(Date.now(), 10, true)).toEqual([])
            seedInProgressOwner(obj, "did:plc:busy", 99)
            expect((await obj.inProgressCounts(true))["owner-repo"]).toBe(0)
            expect((await obj.inProgressCounts())["owner-repo"]).toBe(1)
        })
    })

    it("under the everyone policy a registered first owner is listed ahead of an older held-only one", async () => {
        const s = everyoneStub("fr")
        await inObj(s, async (obj) => {
            for (const [did, registered, queuedAt] of [
                ["did:plc:heldold", 0, 2],
                ["did:plc:heldnew", 0, 9],
                ["did:plc:regold", 1, 1],
                ["did:plc:regnew", 1, 5],
            ] as const) {
                sql(obj, "INSERT INTO holder_state (did, state) VALUES (?, 'held')", did)
                sql(obj, "INSERT INTO interest (did, member, registered) VALUES (?, 1, ?)", did, registered)
                sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, ?)", did, queuedAt)
            }
            expect((await obj.dueListings(Date.now(), 10, true)).map((l) => l.did)).toEqual([
                "did:plc:regnew",
                "did:plc:regold",
                "did:plc:heldnew",
                "did:plc:heldold",
            ])
        })
    })

    it("a first owner whose listing is draining is resumed ahead of newer registered ones", async () => {
        const s = everyoneStub("fr")
        await inObj(s, async (obj) => {
            sql(obj, "INSERT INTO holder_state (did, state) VALUES (?, 'held')", "did:plc:draining")
            sql(obj, "INSERT INTO interest (did, member) VALUES (?, 1)", "did:plc:draining")
            sql(
                obj,
                "INSERT INTO listings (did, progress_kind, progress_gen, progress_phase, progress_collection, progress_began_at) " +
                    "VALUES (?, 'owner-repo', 7, 'drain', 'follow', 1)",
                "did:plc:draining"
            )
            sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, 1)", "did:plc:draining")
            sql(obj, "INSERT INTO holder_state (did, state) VALUES (?, 'held')", "did:plc:fresh")
            sql(obj, "INSERT INTO interest (did, member, registered) VALUES (?, 1, 1)", "did:plc:fresh")
            sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, 9)", "did:plc:fresh")
            expect((await obj.dueListings(Date.now(), 10, true)).map((l) => l.did)).toEqual([
                "did:plc:draining",
                "did:plc:fresh",
            ])
        })
    })

    it("among first owners a newer one is listed ahead of an older one", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            for (const [did, queuedAt] of [
                ["did:plc:older", 1],
                ["did:plc:newer", 5],
            ] as const) {
                sql(obj, "INSERT INTO interest (did, member, registered) VALUES (?, 1, 1)", did)
                sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, ?)", did, queuedAt)
            }
            expect((await obj.dueListings(Date.now(), 10, true)).map((l) => l.did)).toEqual([
                "did:plc:newer",
                "did:plc:older",
            ])
        })
    })

    it("under the everyone policy a held DID with no completed owner listing is a first owner listing", async () => {
        const s = everyoneStub("fr")
        await inObj(s, async (obj) => {
            sql(obj, "INSERT INTO holder_state (did, state) VALUES (?, 'held')", NEW)
            sql(obj, "INSERT INTO interest (did, member) VALUES (?, 1)", NEW)
            sql(obj, "INSERT INTO listing_requeue (did, queued_at) VALUES (?, 1)", NEW)
            seedMember(obj, "did:plc:other", 2)
            expect((await obj.dueListings(Date.now(), 10, true)).map((l) => l.did)).toEqual([NEW])
            stubNet(obj, { repos: { [NEW]: entriesOf(1) } })
            expect(await firstOwnerStep(obj)).toEqual(["listed"])
            expect((await obj.standingOf(NEW)).owner).toBe(true)
        })
    })
})

describe("newly served owners — mirror", () => {
    it("a targeted mirror that fails in a prompt pass is retried by the maintenance newly-served step", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            const o = obj as unknown as { graphDeps(budget: unknown): { deps: { edges: object } } }
            const graphDeps = o.graphDeps.bind(obj)
            let failed = false
            o.graphDeps = (budget) => {
                const made = graphDeps(budget)
                const edges = Object.create(made.deps.edges) as { mirror: () => Promise<unknown> }
                const real = (made.deps.edges as typeof edges).mirror.bind(made.deps.edges)
                edges.mirror = async (...a: unknown[]) => {
                    if (!failed) {
                        failed = true
                        throw new Error("D1 unavailable")
                    }
                    return (real as (...x: unknown[]) => Promise<unknown>)(...a)
                }
                made.deps.edges = edges
                return made
            }
            const error = console.error
            console.error = () => {}
            try {
                await (obj as unknown as { runPromptPass(n: number): Promise<void> }).runPromptPass(Date.now())
            } finally {
                console.error = error
            }
            expect(failed).toBe(true)
            expect(await graphOwners()).toEqual([])
            sql(obj, "INSERT INTO meta (k, v) VALUES ('graph_reconcile_done', ?)", String(Date.now()))
            const dueMirror = obj.dueMirror.bind(obj)
            obj.dueMirror = async (limit, only) => (only === undefined ? [] : dueMirror(limit, only))
            await priv(obj).runGraphSteps()
            expect(await graphOwners()).toEqual([NEW])
        })
    })

    it("a targeted mirror sends only the named DIDs", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            await obj.register(OTHER)
            stubNet(obj, { repos: { [NEW]: entriesOf(1), [OTHER]: entriesOf(1) } })
            await step(obj)
            expect(await mirrorGraph(mirrorDeps(obj), 50, [NEW])).toBe(1)
            expect(await graphOwners()).toEqual([NEW])
            expect((await obj.dueMirror(50)).map((t) => t.now.did)).toEqual([OTHER])
        })
    })

    it("an owner whose first listing completes in the maintenance listing step is served in the same alarm", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            const dueMirror = obj.dueMirror.bind(obj)
            let registered = false
            obj.dueMirror = async (limit, only) => {
                const due = await dueMirror(limit, only)
                if (!registered && only === undefined) {
                    registered = true
                    await obj.register(NEW)
                }
                return due
            }
            await priv(obj).runGraphSteps()
            expect(registered).toBe(true)
            expect(await graphOwners()).toEqual([NEW])
            expect((await followsOf(NEW)).length).toBe(2)
        })
    })

    it("a targeted mirror restricted to no DIDs finds nothing due", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            expect((await obj.dueMirror(10)).length).toBe(1)
            expect(await obj.dueMirror(10, [])).toEqual([])
        })
    })

    it("a targeted mirror that fails in D1 is re-sent by the next full pass", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(1) } })
            await step(obj)
            const failing = {
                ...mirrorDeps(obj),
                edges: {
                    mirror: async () => {
                        throw new Error("D1 unavailable")
                    },
                } as unknown as ReturnType<typeof mirrorDeps>["edges"],
            }
            await expect(mirrorGraph(failing, 50, [NEW])).rejects.toThrow("D1 unavailable")
            expect(await graphOwners()).toEqual([])
            expect(await mirrorGraph(mirrorDeps(obj), 50)).toBe(1)
            expect(await graphOwners()).toEqual([NEW])
        })
    })
})

describe("first-owner pass — maintenance", () => {
    it("a new owner behind a full backlog is listed and served in the next maintenance alarm", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            for (let i = 0; i < 300; i++) seedMember(obj, `did:plc:m${i}`, i + 1)
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(3) } })
        })
        await alarm(s)
        await inObj(s, async (obj) => {
            expect((await obj.standingOf(NEW)).owner).toBe(true)
        })
        expect(await graphOwners()).toEqual([NEW])
        expect((await followsOf(NEW)).length).toBe(3)
    })

    it("owners the maintenance first-owner pass leaves unlisted keep a prompt wake", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            // More than the checkpoints (one repo each) and maintenance's own pass can list.
            for (const d of "abcdefghij") await obj.register(`did:plc:wake${d}`)
            stubNet(obj, {})
        })
        await alarm(s)
        await inObj(s, async (obj) => {
            expect(meta(obj, "first_listing_at")).toBeDefined()
        })
    })

    it("a newly served owner the maintenance mirror could not afford requests a prompt pass", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            setEnv(obj, { GRAPH_STATEMENT_BUDGET: "8", FOLLOW_LISTING_STATEMENT_RESERVE: "8" })
            stubNet(obj, { repos: { [NEW]: entriesOf(2) } })
            const dueMirror = obj.dueMirror.bind(obj)
            let registered = false
            obj.dueMirror = async (limit, only) => {
                const due = await dueMirror(limit, only)
                if (!registered && only === undefined) {
                    registered = true
                    await obj.register(NEW)
                    sql(obj, "DELETE FROM meta WHERE k = 'first_listing_at'")
                }
                return due
            }
            await priv(obj).runGraphSteps()
            expect(registered).toBe(true)
            expect(listingRow(obj, NEW)?.owner_listed_at).toBeTruthy()
            expect(await graphOwners()).toEqual([])
            expect(meta(obj, "first_listing_at")).toBeDefined()
        })
    })

    it("a maintenance alarm with large first owners still leaves the shared steps a budget", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            await obj.register(OTHER)
            stubNet(obj, { repos: { [NEW]: entriesOf(6000), [OTHER]: entriesOf(6000) } })
            const o = obj as unknown as { listingDeps(...a: unknown[]): { budget: { remaining: number } } }
            const listingDeps = o.listingDeps.bind(obj)
            const remaining: number[] = []
            o.listingDeps = (...a) => {
                const deps = listingDeps(...a)
                remaining.push(deps.budget.remaining)
                return deps
            }
            await priv(obj).runGraphSteps()
            expect(remaining[0]).toBe(1000)
            expect(remaining[1]).toBeGreaterThan(700)
        })
    })

    it("maintenance runs the first-owner pass before the graph mirror", async () => {
        const s = registeredStub("fr")
        const seen: string[] = []
        await inObj(s, async (obj) => {
            const dueListings = obj.dueListings.bind(obj)
            obj.dueListings = (now, limit, firstOwnerOnly) => {
                seen.push(firstOwnerOnly === true ? "first-owner" : "shared")
                return dueListings(now, limit, firstOwnerOnly)
            }
            const dueMirror = obj.dueMirror.bind(obj)
            obj.dueMirror = (limit, only) => {
                seen.push("mirror")
                return dueMirror(limit, only)
            }
        })
        await alarm(s)
        expect(seen.slice(0, 3)).toEqual(["first-owner", "mirror", "shared"])
    })
})

describe("first-owner pass — prompt wake", () => {
    const SIGNING_KEY = "zQ3shXjHeiBuRCKmM3rH6dHDW95NPMPsQC2z1eK7cyJmnhqfw"
    const firstListingAt = (obj: MonitorIngest) => meta(obj, "first_listing_at")
    const promptPass = (obj: MonitorIngest) =>
        (obj as unknown as { runPromptPass(nowMs: number): Promise<void> }).runPromptPass(Date.now())

    /** Answers a declaration fetch and verification so `did` settles as held. */
    const stubDeclarations = (obj: MonitorIngest) => {
        const o = obj as unknown as Record<string, unknown>
        o.fetchRecord = async () => ({ rev: "3m1", car: new Uint8Array([1]), source: "https://pds.invalid", signingKey: SIGNING_KEY })
        o.fetchRecordAt = async () => ({ rev: "3m1", car: new Uint8Array([2]), source: "https://pds.invalid", signingKey: SIGNING_KEY })
        o.verifyRecord = async (_did: string, record: { rev: string }) => ({
            kind: "verified",
            key: SIGNING_KEY,
            rev: record.rev,
            cid: "bafyreistub",
        })
        o.verifyRecordAt = o.verifyRecord
    }

    it("registering an owner requests a prompt wake, not the next maintenance alarm", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            const key = Number(firstListingAt(obj))
            expect(key).toBeGreaterThan(Date.now() - 1_000)
            const alarmAt = await obj.ctx.storage.getAlarm()
            expect(alarmAt).not.toBeNull()
            expect(alarmAt!).toBeLessThanOrEqual(key)
            expect(alarmAt!).toBeLessThan(Number(meta(obj, "maintenance_at")))
        })
    })

    it("a declaration that settles in a prompt pass is listed and served from D1 in the same pass", async () => {
        const s = everyoneStub("fr")
        await inObj(s, async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: { [NEW]: entriesOf(40) } })
            await obj.owe(NEW, "3m1")
            await promptPass(obj)
            expect((await obj.standingOf(NEW)).owner).toBe(true)
        })
        expect(await graphOwners()).toEqual([NEW])
        expect((await followsOf(NEW)).length).toBe(40)
    })

    it("an alarm due only for a first listing runs the prompt pass, not maintenance", async () => {
        const s = registeredStub("fr")
        let maintenanceAt = ""
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(1) } })
            sql(obj, "UPDATE meta SET v = ? WHERE k = 'first_listing_at'", String(Date.now() - 1))
            maintenanceAt = meta(obj, "maintenance_at")!
            await obj.ctx.storage.setAlarm(Date.now() + 3_600_000)
        })
        await runDurableObjectAlarm(s)
        await inObj(s, async (obj) => {
            expect(meta(obj, "maintenance_at")).toBe(maintenanceAt)
            expect((await obj.standingOf(NEW)).owner).toBe(true)
        })
        expect(await graphOwners()).toContain(NEW)
    })

    it("registering an already listed owner within the unregister grace requests no first-listing wake", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(1) } })
            await promptPass(obj)
            expect((await obj.standingOf(NEW)).owner).toBe(true)
            sql(obj, "DELETE FROM meta WHERE k = 'first_listing_at'")
            await obj.unregister(NEW)
            await obj.register(NEW)
            expect(firstListingAt(obj)).toBeUndefined()
        })
    })

    it("a flip during a first-owner pass keeps its wake", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, {
                repos: {
                    [NEW]: async () => {
                        await obj.register(OTHER)
                        throw new Error("getRepo failed")
                    },
                },
            })
            await promptPass(obj)
            expect((await obj.standingOf(NEW)).owner).toBe(false)
            expect(firstListingAt(obj)).toBeDefined()
        })
    })

    it("a first-owner pass that throws still leaves keys drained and declarations settled", async () => {
        const s = everyoneStub("fr")
        await inObj(s, async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, {})
            await obj.oweKeyUpdate("did:plc:keyed", { kind: "delete" })
            await obj.owe(NEW, "3m1")
            obj.dueListings = async () => {
                throw new Error("index unavailable")
            }
            const error = console.error
            console.error = () => {}
            try {
                await promptPass(obj)
            } finally {
                console.error = error
            }
            expect(await obj.dueKeyUpdates(10)).toEqual([])
            expect(await obj.duePending(Date.now() + 10_000, 10)).toEqual([])
            expect(sql(obj, "SELECT 1 FROM holder_state WHERE did = ?", NEW).toArray()).toHaveLength(1)
        })
    })

    it("a prompt pass that serves an owner requests another", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            await obj.register(OTHER)
            stubNet(obj, { repos: { [NEW]: entriesOf(1), [OTHER]: entriesOf(1) } })
            await promptPass(obj)
            const served = [(await obj.standingOf(NEW)).owner, (await obj.standingOf(OTHER)).owner]
            expect(served.filter(Boolean)).toHaveLength(1)
            expect(firstListingAt(obj)).toBeDefined()
            await promptPass(obj)
            expect((await obj.standingOf(NEW)).owner).toBe(true)
            expect((await obj.standingOf(OTHER)).owner).toBe(true)
            expect(await graphOwners()).toEqual([NEW, OTHER].sort())
        })
    })

    it("a prompt pass that leaves a first listing draining requests another", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(6000) } })
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.progress_kind).toBeTruthy()
            expect((await obj.standingOf(NEW)).owner).toBe(false)
            expect(firstListingAt(obj)).toBeDefined()
        })
        expect(await graphOwners()).toEqual([])
    })

    it("an owner with a large first listing is served once the chained passes finish", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(6000) } })
            for (let i = 0; i < 5 && (i === 0 || firstListingAt(obj) !== undefined); i++) await promptPass(obj)
            expect((await obj.standingOf(NEW)).owner).toBe(true)
        })
        expect(await graphOwners()).toEqual([NEW])
        expect((await followsOf(NEW)).length).toBe(6000)
    })

    it("a prompt pass that switches an owner to paged listing requests another", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: new RepoCollectionError("byte-cap-exceeded", "big") }, lists: { [NEW]: entriesOf(3) } })
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.paged).toBe(1)
            expect(firstListingAt(obj)).toBeDefined()
        })
        expect(await graphOwners()).toEqual([])
    })

    const pagedFirstListing = (obj: MonitorIngest) =>
        stubNet(obj, {
            repos: { [NEW]: new RepoCollectionError("byte-cap-exceeded", "big") },
            lists: { [NEW]: entriesOf(30) },
            pageSize: 1,
        })

    it("a paged first listing past its follow bound leaves the rest to maintenance", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            setEnv(obj, { MAX_FOLLOWS: "1000" })
            await obj.register(NEW)
            pagedFirstListing(obj)
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.paged).toBe(1)
            expect(firstListingAt(obj)).toBeDefined()
            await promptPass(obj)
            expect(Number(listingRow(obj, NEW)?.progress_pages)).toBeGreaterThan(10)
            expect(firstListingAt(obj)).toBeUndefined()
        })
    })

    it("a paged first listing within its bound requests another pass", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            pagedFirstListing(obj)
            await promptPass(obj)
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.progress_kind).toBeTruthy()
            expect(firstListingAt(obj)).toBeDefined()
        })
    })

    it("a paged first listing past its block bound leaves the rest to maintenance", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            setEnv(obj, { MAX_BLOCKS: "1000" })
            await obj.register(NEW)
            stubNet(obj, {
                repos: { [NEW]: new RepoCollectionError("byte-cap-exceeded", "big") },
                lists: { [NEW]: [] },
                blockLists: { [NEW]: entriesOf(30) },
                pageSize: 1,
            })
            await promptPass(obj)
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.progress_collection).toBe("block")
            expect(Number(listingRow(obj, NEW)?.progress_pages)).toBeGreaterThan(10)
            expect(firstListingAt(obj)).toBeUndefined()
        })
    })

    it("a deferred paged first listing past its bound does not stop another owner's chain", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            sql(obj, "INSERT INTO interest (did, member, registered) VALUES (?, 1, 1)", OTHER)
            sql(
                obj,
                "INSERT INTO listings (did, paged, progress_kind, progress_gen, progress_phase, progress_collection, " +
                    "progress_began_at, progress_pages) VALUES (?, 1, 'owner-paged', 7, 'fetch', 'follow', 1, 500)",
                OTHER
            )
            sql(obj, "INSERT INTO listing_requeue (did, queued_at, not_before) VALUES (?, 1, ?)", OTHER, Date.now() + 3_600_000)
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(6000) } })
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.progress_kind).toBeTruthy()
            expect(firstListingAt(obj)).toBeDefined()
        })
    })

    it("a prompt pass that runs out of statements mid-drain requests none", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: entriesOf(6000) } })
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.progress_kind).toBeTruthy()
            expect(firstListingAt(obj)).toBeDefined()
            setEnv(obj, { FOLLOW_LISTING_STATEMENT_RESERVE: "2" })
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.progress_kind).toBeTruthy()
            expect(firstListingAt(obj)).toBeUndefined()
        })
    })

    it("a prompt pass that serves no one requests none", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await obj.register(NEW)
            stubNet(obj, { repos: { [NEW]: new Error("getRepo failed") } })
            await promptPass(obj)
            expect((await obj.standingOf(NEW)).owner).toBe(false)
            expect(firstListingAt(obj)).toBeUndefined()
        })
    })
})

describe("first-owner pass — flapping", () => {
    /** NEW is served, loses ownership, and regains it; its wake is cleared first so only the regain can set it. */
    const lostAndRegained = async (obj: MonitorIngest) => {
        await obj.register(NEW)
        stubNet(obj, { repos: { [NEW]: entriesOf(1) } })
        await step(obj)
        expect((await obj.standingOf(NEW)).owner).toBe(true)
        await obj.setRegistered(NEW, false, Date.now())
        sql(obj, "DELETE FROM meta WHERE k = 'first_listing_at'")
        await obj.register(NEW)
    }

    it("an owner that regains ownership within the reflip window is not a first owner listing", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await lostAndRegained(obj)
            expect((await obj.dueListings(Date.now(), 10)).map((l) => l.did)).toEqual([NEW])
            expect(await obj.dueListings(Date.now(), 10, true)).toEqual([])
        })
    })

    it("regaining ownership within the reflip window requests no first-listing wake", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await lostAndRegained(obj)
            expect(meta(obj, "first_listing_at")).toBeUndefined()
        })
    })

    it("an owner that regains ownership after the reflip window is a first owner listing again", async () => {
        const s = registeredStub("fr")
        await inObj(s, async (obj) => {
            await lostAndRegained(obj)
            sql(obj, "UPDATE listings SET owner_lost_at = ? WHERE did = ?", Date.now() - 700_000, NEW)
            expect((await obj.dueListings(Date.now(), 10, true)).map((l) => l.did)).toEqual([NEW])
        })
    })
})
