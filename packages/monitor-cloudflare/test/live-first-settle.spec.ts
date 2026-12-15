/**
 * A brand-new user's declaration settles ahead of backlog work, and their
 * standing reaches D1 as it settles: a declaration seen live for a DID the
 * relay has never held is settled before round-robin backlog (backfill,
 * resume-gap re-owes), without starving that backlog, and every settle batch
 * mirrors the standing of the DIDs it settled, so record reads see the new
 * holder before its first listing completes.
 */
import { evictDurableObject } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import type { MonitorIngest } from "../src/ingest-object"
import {
    all,
    alarm,
    clearGraph,
    db,
    everyoneStub,
    inObj,
    listingRow,
    rowsOf,
    setEnv,
    sql,
    stubNet,
} from "./listing-harness"

beforeEach(clearGraph)

const VERIFIED = {
    cid: "bafyreistub",
    verifiedWith: "zQ3shXjHeiBuRCKmM3rH6dHDW95NPMPsQC2z1eK7cyJmnhqfw",
}

const flagOf = (obj: MonitorIngest, did: string) =>
    rowsOf<{ first_sighting: number }>(
        obj,
        "SELECT first_sighting FROM pending WHERE did = ?",
        did
    )[0]?.first_sighting

describe("first sighting", () => {
    it("a declaration seen live for a DID with no held rev is owed as a first sighting", async () => {
        await inObj(everyoneStub("fs"), async (obj) => {
            await obj.intake({ did: "did:plc:new", rev: "3m1" }, "1000")
            expect(flagOf(obj, "did:plc:new")).toBe(1)
        })
    })

    it("a live declaration for a DID the relay already holds is not a first sighting", async () => {
        await inObj(everyoneStub("fs"), async (obj) => {
            await obj.complete("did:plc:held", "3m1", Date.now(), VERIFIED)
            await obj.intake({ did: "did:plc:held", rev: "3m2" }, "1000")
            expect(flagOf(obj, "did:plc:held")).toBe(0)
        })
    })

    it("a live declaration for a DID already owed by backfill raises the row to a first sighting", async () => {
        await inObj(everyoneStub("fs"), async (obj) => {
            await obj.owe("did:plc:owed", "")
            expect(flagOf(obj, "did:plc:owed")).toBe(0)
            await obj.intake({ did: "did:plc:owed", rev: "3m1" }, "1000")
            expect(flagOf(obj, "did:plc:owed")).toBe(1)
            await obj.owe("did:plc:owed", "")
            expect(flagOf(obj, "did:plc:owed")).toBe(1)
            sql(obj, "INSERT INTO revs (did, rev, observed_at) VALUES (?, '3m1', 0)", "did:plc:owed")
            await obj.intake({ did: "did:plc:owed", rev: "3m2" }, "2000")
            expect(flagOf(obj, "did:plc:owed")).toBe(1)
        })
    })

    it("owes from backfill, a resume gap, an identity re-check, the evidence sweep, a join, a secondary deferral and a PLC key-update owe are not first sightings", async () => {
        await inObj(everyoneStub("fs"), async (obj) => {
            const secondary = (
                obj as unknown as {
                    secondaryDeps(): { deferToDeclaration(did: string): Promise<void> }
                }
            ).secondaryDeps()
            await obj.owe("did:plc:backfill", "")
            await obj.complete("did:plc:gap", "3m1", Date.now(), VERIFIED)
            ;(obj as unknown as { startFirehoseRun(nowMs: number): void }).startFirehoseRun(Date.now())
            await obj.owe("did:plc:identity", "3m1", 5000)
            await obj.oweEvidenceRefresh("did:plc:evidence", "3m1")
            await obj.oweJoin("did:plc:join", [], await obj.interestEpoch("did:plc:join"))
            await secondary.deferToDeclaration("did:plc:secondary")
            await obj.oweKeyUpdate("did:plc:key", { kind: "delete" })
            const dids = ["backfill", "gap", "identity", "evidence", "join", "secondary"].map(
                (n) => `did:plc:${n}`
            )
            for (const did of dids) expect(flagOf(obj, did), did).toBe(0)
            expect(flagOf(obj, "did:plc:key")).toBeUndefined()
        })
    })

    it("a pending table from before first sightings gains the column with every row unmarked", async () => {
        const stub = everyoneStub("fs")
        await inObj(stub, async (obj) => {
            await obj.intake({ did: "did:plc:old", rev: "3m1" }, "1000")
            sql(obj, "DROP INDEX pending_first_sighting")
            sql(obj, "ALTER TABLE pending DROP COLUMN first_sighting")
        })
        await evictDurableObject(stub)
        await inObj(stub, async (obj) => {
            expect(flagOf(obj, "did:plc:old")).toBe(0)
        })
    })
})

describe("live-first settle", () => {
    const NOW = 1_000_000
    const due = async (obj: MonitorIngest, limit: number) =>
        (await obj.duePending(NOW, limit)).map((p) => p.did)
    const backlog = async (obj: MonitorIngest, n: number, prefix = "b") => {
        for (let i = 0; i < n; i++) await obj.owe(`did:plc:${prefix}${i}`, "")
    }
    const live = async (obj: MonitorIngest, n: number, prefix = "n") => {
        for (let i = 0; i < n; i++) await obj.intake({ did: `did:plc:${prefix}${n - 1 - i}`, rev: "3m1" }, `${i}`)
    }

    it("a first sighting owed behind a full batch of backfill is selected in the next settle batch", async () => {
        await inObj(everyoneStub("lf"), async (obj) => {
            await backlog(obj, 8)
            await live(obj, 1)
            expect(await due(obj, 8)).toContain("did:plc:n0")
        })
    })

    it("first sightings take at most three quarters of a batch and the rest goes in turn order", async () => {
        await inObj(everyoneStub("lf"), async (obj) => {
            await backlog(obj, 8)
            await live(obj, 8)
            const batch = await due(obj, 8)
            expect(batch.filter((d) => d.startsWith("did:plc:n"))).toEqual(
                [7, 6, 5, 4, 3, 2].map((i) => `did:plc:n${i}`)
            )
            expect(batch.filter((d) => d.startsWith("did:plc:b"))).toEqual(["did:plc:b0", "did:plc:b1"])
        })
    })

    it("a first sighting the cap left out is selected in the next batch", async () => {
        await inObj(everyoneStub("lf"), async (obj) => {
            await backlog(obj, 4)
            await live(obj, 7)
            const first = await due(obj, 8)
            const left = Array.from({ length: 7 }, (_, i) => `did:plc:n${i}`).filter((d) => !first.includes(d))
            expect(left).toHaveLength(1)
            expect(await due(obj, 8)).toContain(left[0])
        })
    })

    it("backlog in turn order fills slots first sightings leave unused", async () => {
        await inObj(everyoneStub("lf"), async (obj) => {
            await backlog(obj, 8)
            await live(obj, 2)
            const batch = await due(obj, 8)
            expect(batch.filter((d) => d.startsWith("did:plc:b"))).toEqual(
                [0, 1, 2, 3, 4, 5].map((i) => `did:plc:b${i}`)
            )
            expect(batch).toHaveLength(8)
        })
    })

    it("a first sighting deferred past now is not selected", async () => {
        await inObj(everyoneStub("lf"), async (obj) => {
            await backlog(obj, 2)
            await live(obj, 1)
            sql(obj, "UPDATE pending SET not_before = ? WHERE did = 'did:plc:n0'", NOW + 1)
            expect(await due(obj, 8)).toEqual(["did:plc:b0", "did:plc:b1"])
            expect(await obj.duePending(NOW + 1, 8).then((r) => r.map((p) => p.did))).toContain("did:plc:n0")
        })
    })

    it("with no first sightings, selection is in turn order as before", async () => {
        await inObj(everyoneStub("lf"), async (obj) => {
            await backlog(obj, 5)
            expect(await due(obj, 3)).toEqual(["did:plc:b0", "did:plc:b1", "did:plc:b2"])
            expect(await due(obj, 3)).toEqual(["did:plc:b3", "did:plc:b4", "did:plc:b0"])
        })
    })
})

describe("settle-batch mirror", () => {
    const NEW = "did:plc:newowner"
    const KEY = "zQ3shXjHeiBuRCKmM3rH6dHDW95NPMPsQC2z1eK7cyJmnhqfw"
    const promptPass = (obj: MonitorIngest) =>
        (obj as unknown as { runPromptPass(nowMs: number): Promise<void> }).runPromptPass(Date.now())

    const stubDeclarations = (obj: MonitorIngest) => {
        const o = obj as unknown as Record<string, unknown>
        o.fetchRecord = async () => ({ rev: "3m1", car: new Uint8Array([1]), source: "https://pds.invalid", signingKey: KEY })
        o.verifyRecord = async (_did: string, record: { rev: string }) => ({
            kind: "verified",
            key: KEY,
            rev: record.rev,
            cid: "bafyreistub",
        })
    }
    const holders = async () =>
        (await all<{ did: string }>("SELECT did FROM graph_holders ORDER BY did")).map((r) => r.did)
    const interest = async () =>
        (await all<{ did: string }>("SELECT did FROM interest ORDER BY did")).map((r) => r.did)
    const owners = async () =>
        (await all<{ did: string }>("SELECT did FROM graph_owners ORDER BY did")).map((r) => r.did)

    /** Wraps the object's D1 binding, counting the statements it is sent and optionally failing them. */
    const meterD1 = (obj: MonitorIngest, fail = { on: false }) => {
        const counted = { statements: 0 }
        setEnv(obj, {
            graph: new Proxy(db, {
                get(target, prop) {
                    if (prop === "batch") {
                        return async (stmts: D1PreparedStatement[]) => {
                            if (fail.on) throw new Error("d1 down")
                            counted.statements += stmts.length
                            return target.batch(stmts)
                        }
                    }
                    const value = Reflect.get(target, prop, target)
                    return typeof value === "function" ? value.bind(target) : value
                },
            }) as unknown as string,
        })
        return counted
    }

    it("a declaration settled in a prompt pass reaches D1 interest and graph_holders before its listing completes", async () => {
        await inObj(everyoneStub("sm"), async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: { [NEW]: new Error("getRepo failed") } })
            await obj.owe(NEW, "3m1")
            await promptPass(obj)
            expect(listingRow(obj, NEW)?.owner_listed_at ?? null).toBeNull()
            expect(await holders()).toEqual([NEW])
            expect(await interest()).toEqual([NEW])
        })
    })

    it("a declaration settled in a maintenance alarm reaches D1 in that alarm, ahead of the full mirror's DID order", async () => {
        const s = everyoneStub("sm")
        await inObj(s, async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: { [NEW]: new Error("getRepo failed") } })
            setEnv(obj, { GRAPH_MIRROR_BATCH: "1" })
            for (const did of ["did:plc:aaa", "did:plc:aab"]) {
                sql(obj, "INSERT INTO interest (did, member) VALUES (?, 1)", did)
            }
            await obj.owe(NEW, "3m1")
        })
        await alarm(s)
        await inObj(s, async (obj) => {
            expect(listingRow(obj, NEW)?.owner_listed_at ?? null).toBeNull()
        })
        expect(await holders()).toContain(NEW)
        expect(await interest()).not.toContain("did:plc:aab")
    })

    it("a holder mirrored at settle is not served until its first listing completes", async () => {
        await inObj(everyoneStub("sm"), async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: { [NEW]: new Error("getRepo failed") } })
            await obj.owe(NEW, "3m1")
            await promptPass(obj)
            expect(await holders()).toEqual([NEW])
            expect((await obj.standingOf(NEW)).owner).toBe(false)
            expect(await owners()).toEqual([])
        })
    })

    it("a settle batch whose DIDs did not change standing writes nothing to D1", async () => {
        await inObj(everyoneStub("sm"), async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: { [NEW]: new Error("getRepo failed") } })
            const counted = meterD1(obj)
            await obj.owe(NEW, "3m1")
            await promptPass(obj)
            expect(counted.statements).toBeGreaterThan(0)
            counted.statements = 0
            await obj.owe(NEW, "3m1")
            await promptPass(obj)
            expect(counted.statements).toBe(0)
        })
    })

    it("a maintenance alarm's settle mirror and graph steps together stay within one statement budget", async () => {
        const s = everyoneStub("sm")
        const budget = 60
        const reserve = 5
        const k = 3
        const limits = await inObj(s, async (obj) => {
            stubDeclarations(obj)
            const failing = Object.fromEntries(
                Array.from({ length: k }, (_, i) => [`did:plc:k${i}`, new Error("getRepo failed")])
            )
            stubNet(obj, { repos: failing })
            setEnv(obj, {
                GRAPH_STATEMENT_BUDGET: String(budget),
                FOLLOW_LISTING_STATEMENT_RESERVE: String(reserve),
                GRAPH_MIRROR_BATCH: "50",
            })
            for (let i = 0; i < 20; i++) sql(obj, "INSERT INTO interest (did, member) VALUES (?, 1)", `did:plc:m${i}`)
            for (let i = 0; i < k; i++) await obj.owe(`did:plc:k${i}`, "3m1")
            const seen = { full: [] as number[], settled: 0 }
            const original = obj.dueMirror.bind(obj)
            obj.dueMirror = (limit, only) => {
                if (only === undefined) seen.full.push(limit)
                else seen.settled ||= only.length
                return original(limit, only)
            }
            return seen
        })
        await alarm(s)
        expect(limits.settled).toBeGreaterThanOrEqual(k)
        expect(limits.full[0]).toBe(Math.floor((budget - 5 * limits.settled - reserve) / 5))
    })

    it("a settle batch mirrors only what the remaining budget affords and leaves the rest due", async () => {
        const s = everyoneStub("sm")
        await inObj(s, async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: Object.fromEntries([0, 1, 2].map((i) => [`did:plc:k${i}`, new Error("getRepo failed")])) })
            setEnv(obj, { GRAPH_STATEMENT_BUDGET: "12", FOLLOW_LISTING_STATEMENT_RESERVE: "0" })
            for (let i = 0; i < 3; i++) await obj.owe(`did:plc:k${i}`, "3m1")
        })
        await alarm(s)
        expect(await holders()).toEqual(["did:plc:k0", "did:plc:k1"])
        await inObj(s, async (obj) => {
            expect((await obj.dueMirror(10, ["did:plc:k2"])).map((r) => r.now.did)).toEqual(["did:plc:k2"])
        })
    })

    it("a D1 failure in the settle-batch mirror leaves settle committed and the standing due for the next mirror", async () => {
        await inObj(everyoneStub("sm"), async (obj) => {
            stubDeclarations(obj)
            stubNet(obj, { repos: { [NEW]: new Error("getRepo failed") } })
            const fail = { on: true }
            meterD1(obj, fail)
            await obj.owe(NEW, "3m1")
            await promptPass(obj)
            expect(await obj.revOf(NEW)).toBe("3m1")
            expect(await holders()).toEqual([])
            fail.on = false
            expect((await obj.dueMirror(10, [NEW])).map((r) => r.now.did)).toEqual([NEW])
        })
    })
})
