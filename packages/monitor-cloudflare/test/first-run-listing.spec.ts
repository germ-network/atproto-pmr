/**
 * A new owner's follow graph is listed and served within seconds of the
 * relay first seeing it own a graph (its declaration settling, or its
 * registration): a first-owner pass on its own slots lists it from a prompt
 * wake and first in every maintenance alarm, and an owner whose first listing
 * completes is mirrored to D1 in the pass that completed it. The served gate
 * stays truthful: an owner is never served before its first listing completes.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { mirrorGraph } from "@germ-network/atproto-pmr-monitor"
import { d1FollowEdgeWriter, statementBudget } from "../src/follow-edge-store"
import type { MonitorIngest } from "../src/ingest-object"
import {
    alarm,
    all,
    clearGraph,
    db,
    followsOf,
    entriesOf,
    everyoneStub,
    inObj,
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
            expect(await obj.inProgressCounts(true)).toEqual({ "owner-repo": 0, "owner-paged": 0, mutual: 0 })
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
    it.todo("registering an owner requests a prompt wake, not the next maintenance alarm")
    it.todo("a declaration that settles in a prompt pass is listed and served from D1 in the same pass")
    it.todo("an alarm due only for a first listing runs the prompt pass, not maintenance")
    it.todo("registering an already listed owner within the unregister grace requests no first-listing wake")
    it.todo("a flip during a first-owner pass keeps its wake")
    it.todo("a first-owner pass that throws still leaves keys drained and declarations settled")
    it.todo("a prompt pass that serves an owner requests another")
    it.todo("a prompt pass that serves no one requests none")
})
