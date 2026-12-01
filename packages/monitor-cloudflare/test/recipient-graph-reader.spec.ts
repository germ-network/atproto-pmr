/**
 * The recipient-side reader answers exactly what the sender-side reader does
 * for each pair, batched the other way round, so a request release judges a
 * held sender as its put was judged.
 */
import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import { d1BlockEdgeWriter } from "../src/block-edge-store"
import type { MonitorEnv } from "../src/env"
import { statementBudget } from "../src/follow-edge-store"
import { d1RecipientGraphReader, d1SenderGraphReader } from "../src/sender-graph-reader"

const db = (env as unknown as MonitorEnv & { graph: D1Database }).graph
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run()
const serve = (did: string) => run("INSERT INTO graph_owners (did) VALUES (?)", did)
const registered = (did: string) => run("INSERT INTO interest (did, registered) VALUES (?, 1)", did)
const follow = (follower: string, subject: string) =>
    run("INSERT INTO follows (follower, rkey, subject, gen) VALUES (?, ?, ?, 1)", follower, `r-${subject}`, subject)
const block = (blocker: string, subject: string) =>
    d1BlockEdgeWriter(db, statementBudget(100)).putBlocks([{ blocker, rkey: `b-${subject}`, subject }], 1)

beforeEach(async () => {
    await db.batch(
        ["blocks", "follows", "graph_owners", "graph_holders", "interest"].map((t) => db.prepare(`DELETE FROM ${t}`))
    )
})

const SENDERS = ["did:s:plain", "did:s:followed", "did:s:blocked", "did:s:both", "did:s:registered-blocked"]

async function seed(recipient: string): Promise<void> {
    await follow(recipient, "did:s:followed")
    await follow(recipient, "did:s:both")
    await block(recipient, "did:s:blocked")
    await block(recipient, "did:s:both")
    await block(recipient, "did:s:registered-blocked")
    await registered("did:s:registered-blocked")
    // Edges in the other direction never count.
    await follow("did:s:plain", recipient)
}

async function expectSameAsSenderReader(recipient: string): Promise<void> {
    const batched = await d1RecipientGraphReader(db).forRecipient(recipient, SENDERS)
    for (const sender of SENDERS) {
        const single = (await d1SenderGraphReader(db).forSender(sender, [recipient])).get(recipient)
        expect(batched.get(sender), sender).toEqual(single)
    }
}

describe("d1RecipientGraphReader", () => {
    it("matches the sender reader pair by pair for a served recipient", async () => {
        await seed("did:r:served")
        await serve("did:r:served")
        await expectSameAsSenderReader("did:r:served")
        const facts = await d1RecipientGraphReader(db).forRecipient("did:r:served", SENDERS)
        expect(facts.get("did:s:plain")).toEqual({ blocks: "no", follows: "no" })
        expect(facts.get("did:s:followed")).toEqual({ blocks: "no", follows: "yes" })
    })

    it("matches the sender reader for a recipient whose graph is not served yet: kept follows yes, blocks unknown unless the sender is registered", async () => {
        await seed("did:r:fresh")
        await expectSameAsSenderReader("did:r:fresh")
        const facts = await d1RecipientGraphReader(db).forRecipient("did:r:fresh", SENDERS)
        expect(facts.get("did:s:followed")).toEqual({ blocks: "unknown", follows: "yes" })
        expect(facts.get("did:s:registered-blocked")!.blocks).toBe("yes")
    })

    it("answers every sender across chunks", async () => {
        const many = Array.from({ length: 120 }, (_, i) => `did:s:n${i}`)
        await serve("did:r:big")
        await follow("did:r:big", "did:s:n119")
        const facts = await d1RecipientGraphReader(db).forRecipient("did:r:big", many)
        expect(facts.size).toBe(120)
        expect(facts.get("did:s:n119")!.follows).toBe("yes")
        expect(facts.get("did:s:n0")!.follows).toBe("no")
    })
})
