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
import { clearGraph, everyoneStub, inObj, rowsOf, sql } from "./listing-harness"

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
    it.todo("a first sighting owed behind a full batch of backfill is selected in the next settle batch")
    it.todo("first sightings take at most three quarters of a batch and the rest goes in turn order")
    it.todo("backlog in turn order fills slots first sightings leave unused")
    it.todo("a first sighting deferred past now is not selected")
    it.todo("with no first sightings, selection is in turn order as before")
})

describe("settle-batch mirror", () => {
    it.todo("a declaration settled in a prompt pass reaches D1 interest and graph_holders before its listing completes")
    it.todo("a declaration settled in a maintenance alarm reaches D1 in that alarm, ahead of the full mirror's DID order")
    it.todo("a holder mirrored at settle is not served until its first listing completes")
    it.todo("a settle batch whose DIDs did not change standing writes nothing to D1")
    it.todo("a maintenance alarm's settle mirror and graph steps together stay within one statement budget")
    it.todo("a D1 failure in the settle-batch mirror leaves settle committed and the standing due for the next mirror")
})
