import { describe, expect, it } from "vitest"
import type { Admission, AdmissionSource } from "../src/admission"
import { releaseAdmittedRequests } from "../src/release-admitted"
import type { MessageRef, PairMailboxKey, PMRStore, RequestMailboxesPage } from "../src/storage"

const RECIPIENT = "did:plc:recipient00000000000000000"
const A = "did:plc:aaaa" as PairMailboxKey
const B = "did:plc:bbbb" as PairMailboxKey
const C = "did:plc:cccc" as PairMailboxKey
const NOW = 1_000
const LOCATOR = "locator-1"

const ref = (id: string): MessageRef => ({ messageId: id, byteLength: 1 })

function world(opts: {
    held: Record<string, string[]>
    verdicts: Record<string, Admission | Error>
    pageSize?: number
    missingBodies?: string[]
    lateBodies?: string[]
    noPromote?: boolean
}) {
    const events: string[] = []
    const held = new Map(Object.entries(opts.held))
    const keys = [...held.keys()].sort()
    const store: Partial<PMRStore> = {
        async requestMailboxes(cursor, limit): Promise<RequestMailboxesPage> {
            const size = opts.pageSize ?? limit
            const start = cursor === null ? 0 : keys.indexOf(cursor) + 1
            const page = keys.slice(start, start + size)
            const more = start + size < keys.length
            return {
                entries: page.map((key) => ({ key: key as PairMailboxKey, messageIds: held.get(key)! })),
                nextCursor: more ? page[page.length - 1]! : null,
            }
        },
        async deliverLive(key, r) {
            events.push(`live ${key} ${r.messageId}`)
        },
        async deliverPush(key, r) {
            events.push(`push ${key} ${r.messageId}`)
        },
    }
    if (!opts.noPromote) {
        store.promoteRequest = async (key) => {
            events.push(`promote ${key}`)
            const ids = held.get(key) ?? []
            held.delete(key)
            return ids.map(ref)
        }
    }
    const admission: AdmissionSource = {
        async admission(sender, recipient) {
            expect(recipient).toBe(RECIPIENT)
            events.push(`judge ${sender}`)
            const v = opts.verdicts[sender]
            if (v instanceof Error) throw v
            return v ?? { verdict: "unknown", why: ["x"] }
        },
    }
    const missing = new Set(opts.missingBodies ?? [])
    const late = new Set(opts.lateBodies ?? [])
    const deps = {
        store: (locator: string) => {
            expect(locator).toBe(LOCATOR)
            return store as PMRStore
        },
        bodies: {
            async getBody(id: string) {
                if (late.delete(id)) return null
                return missing.has(id) ? null : new TextEncoder().encode(id)
            },
        },
        admission,
    }
    return { events, deps, held }
}

describe("releaseAdmittedRequests", () => {
    it("moves only admitted senders, delivers each moved entry live in order, and pushes once per sender", async () => {
        const w = world({
            held: { [A]: ["a1", "a2"], [B]: ["b1"], [C]: ["c1"] },
            verdicts: {
                [A]: { verdict: "yes" },
                [B]: { verdict: "unknown", why: ["block-unknown"] },
                [C]: { verdict: "no", why: ["not-admitted"] },
            },
        })
        const result = await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW)
        expect(result).toEqual({ judged: 3, released: 1, nextCursor: null })
        expect(w.events).toEqual([
            `judge ${A}`,
            `promote ${A}`,
            `live ${A} a1`,
            `live ${A} a2`,
            `push ${A} a2`,
            `judge ${B}`,
            `judge ${C}`,
        ])
        expect([...w.held.keys()]).toEqual([B, C])
    })

    it("leaves a blocked sender's entries held", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: { verdict: "blocked" } } })
        expect(await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW)).toEqual({ judged: 1, released: 0, nextCursor: null })
        expect(w.events).toEqual([`judge ${A}`])
    })

    it("a verdict read that throws holds that sender and goes on", async () => {
        const w = world({
            held: { [A]: ["a1"], [B]: ["b1"] },
            verdicts: { [A]: new Error("d1 down"), [B]: { verdict: "yes" } },
        })
        expect(await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW)).toEqual({ judged: 2, released: 1, nextCursor: null })
        expect([...w.held.keys()]).toEqual([A])
    })

    it("follows the cursor across pages, stops at maxSenders, and resumes where it stopped", async () => {
        const unknown: Admission = { verdict: "unknown", why: ["block-unknown"] }
        const w = world({
            held: { [A]: ["a1"], [B]: ["b1"], [C]: ["c1"] },
            verdicts: { [A]: unknown, [B]: unknown, [C]: { verdict: "yes" } },
            pageSize: 1,
        })
        const first = await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW, { maxSenders: 2 })
        expect(first).toEqual({ judged: 2, released: 0, nextCursor: B })
        const second = await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW, { maxSenders: 2, cursor: first.nextCursor })
        expect(second).toEqual({ judged: 1, released: 1, nextCursor: null })
        expect(w.events.filter((e) => e.startsWith("judge"))).toEqual([`judge ${A}`, `judge ${B}`, `judge ${C}`])
        expect([...w.held.keys()]).toEqual([A, B])
    })

    it("skips a moved entry whose body is gone, and pushes for the newest one it delivered", async () => {
        const w = world({
            held: { [A]: ["a1", "a2"] },
            verdicts: { [A]: { verdict: "yes" } },
            missingBodies: ["a2"],
        })
        await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW)
        expect(w.events).toEqual([`judge ${A}`, `promote ${A}`, `live ${A} a1`, `push ${A} a1`])
    })

    it("waits briefly for a body whose write has not landed yet", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: { verdict: "yes" } }, lateBodies: ["a1"] })
        await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW)
        expect(w.events).toEqual([`judge ${A}`, `promote ${A}`, `live ${A} a1`, `push ${A} a1`])
    })

    it("does nothing on a store without promoteRequest", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: { verdict: "yes" } }, noPromote: true })
        expect(await releaseAdmittedRequests(RECIPIENT, LOCATOR, w.deps, NOW)).toEqual({ judged: 0, released: 0, nextCursor: null })
        expect(w.events).toEqual([])
    })
})
