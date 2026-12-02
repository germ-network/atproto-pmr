import { describe, expect, it } from "vitest"
import type { Admission, AdmissionSource } from "../src/admission"
import { deliverInOrder } from "../src/authenticated-put"
import { buildMessagePushPayload } from "../src/push/payload"
import { decodeCoseMap } from "../src/cose/cbor"
import { releaseAdmittedRequests } from "../src/release-admitted"
import type { MessageRef, PairMailboxKey, PMRStore, RequestMailboxesPage } from "../src/storage"

const RECIPIENT = "did:plc:recipient00000000000000000"
const A = "did:plc:aaaa" as PairMailboxKey
const B = "did:plc:bbbb" as PairMailboxKey
const C = "did:plc:cccc" as PairMailboxKey
const NOW = 1_000
const YES: Admission = { verdict: "yes" }

const ref = (id: string): MessageRef => ({ messageId: id, byteLength: 1 })

function world(opts: {
    held: Record<string, string[]>
    verdicts: Record<string, Admission>
    pageSize?: number
    missingBodies?: string[]
    noPromote?: boolean
    admissionThrows?: boolean
    listingFailsAt?: string | null
}) {
    const events: string[] = []
    const held = new Map(Object.entries(opts.held))
    const keys = [...held.keys()].sort()
    const store: Partial<PMRStore> = {
        async requestMailboxes(cursor, limit): Promise<RequestMailboxesPage> {
            if (opts.listingFailsAt !== undefined && cursor === opts.listingFailsAt) throw new Error("storage down")
            const size = Math.min(opts.pageSize ?? limit, limit)
            const start = cursor === null ? 0 : keys.indexOf(cursor) + 1
            const page = keys.slice(start, start + size)
            return {
                entries: page.map((key) => ({ key: key as PairMailboxKey, messageIds: held.get(key)! })),
                nextCursor: start + size < keys.length ? page[page.length - 1]! : null,
            }
        },
        async deliverLive(key, r) {
            events.push(`live ${key} ${r.messageId}`)
        },
        async deliverPush(key, r, message) {
            events.push(`push ${key} ${r.messageId}${message === null ? " pointer" : ""}`)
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
    const verdict = (sender: string) => opts.verdicts[sender] ?? { verdict: "unknown", why: ["x"] }
    const admission: AdmissionSource = {
        async admission(sender, recipient) {
            expect(recipient).toBe(RECIPIENT)
            events.push(`judge ${sender}`)
            if (opts.admissionThrows) throw new Error("d1 down")
            return verdict(sender)
        },
    }
    const missing = new Set(opts.missingBodies ?? [])
    const deps = {
        store: store as PMRStore,
        bodies: {
            async getBody(id: string) {
                return missing.has(id) ? null : new TextEncoder().encode(id)
            },
        },
        admission,
    }
    return { events, deps, held }
}

describe("releaseAdmittedRequests", () => {
    it("judges each held sender, moves only admitted ones, and delivers each in order with one push", async () => {
        const w = world({
            held: { [A]: ["a1", "a2"], [B]: ["b1"], [C]: ["c1"] },
            verdicts: { [A]: YES, [B]: { verdict: "unknown", why: ["block-unknown"] }, [C]: { verdict: "blocked" } },
        })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 3, released: 1, nextCursor: null })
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

    it("a verdict read that throws holds the sender", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: YES }, admissionThrows: true })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 1, released: 0, nextCursor: null })
        expect([...w.held.keys()]).toEqual([A])
    })

    it("pages through held senders, stops at maxSenders, and resumes from nextCursor", async () => {
        const w = world({
            held: { [A]: ["a1"], [B]: ["b1"], [C]: ["c1"] },
            verdicts: { [C]: YES },
            pageSize: 1,
        })
        const first = await releaseAdmittedRequests(RECIPIENT, w.deps, NOW, { maxSenders: 2 })
        expect(first).toEqual({ judged: 2, released: 0, nextCursor: B })
        const second = await releaseAdmittedRequests(RECIPIENT, w.deps, NOW, { cursor: first.nextCursor })
        expect(second).toEqual({ judged: 1, released: 1, nextCursor: null })
        expect(w.events.filter((e) => e.startsWith("judge"))).toEqual([`judge ${A}`, `judge ${B}`, `judge ${C}`])
    })

    it("a failed listing read throws, keeping what earlier pages moved, so the caller retries from its cursor", async () => {
        const w = world({ held: { [A]: ["a1"], [B]: ["b1"] }, verdicts: { [A]: YES, [B]: YES }, pageSize: 1, listingFailsAt: A })
        await expect(releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).rejects.toThrow("storage down")
        expect([...w.held.keys()]).toEqual([B])
        const retried = world({ held: { [B]: ["b1"] }, verdicts: { [B]: YES } })
        expect(await releaseAdmittedRequests(RECIPIENT, retried.deps, NOW, { cursor: A })).toEqual({ judged: 1, released: 1, nextCursor: null })
    })

    it("pushes a pointer when the newest moved entry's body has not landed", async () => {
        const w = world({ held: { [A]: ["a1", "a2"] }, verdicts: { [A]: YES }, missingBodies: ["a2"] })
        await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)
        expect(w.events).toEqual([`judge ${A}`, `promote ${A}`, `live ${A} a1`, `push ${A} a2 pointer`])
    })

    it("does nothing on a store without promoteRequest", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: YES }, noPromote: true })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 0, released: 0, nextCursor: null })
        expect(w.events).toEqual([])
    })
})

describe("deliverInOrder", () => {
    it("delivers live in order and pushes once, with the newest body", async () => {
        const events: string[] = []
        const store = {
            deliverLive: async (_k: string, r: MessageRef) => void events.push(`live ${r.messageId}`),
            deliverPush: async (_k: string, r: MessageRef, m: Uint8Array | null) =>
                void events.push(`push ${r.messageId} ${m === null ? "pointer" : new TextDecoder().decode(m)}`),
        } as unknown as PMRStore
        const body = (s: string) => async () => new TextEncoder().encode(s)
        await deliverInOrder(store, A, [
            { ref: ref("m1"), body: body("one") },
            { ref: ref("m2"), body: async () => { throw new Error("kv") } },
            { ref: ref("m3"), body: body("three") },
        ])
        expect(events).toEqual(["live m1", "live m3", "push m3 three"])
    })
})

describe("buildMessagePushPayload", () => {
    it("sends the pointer-only form when no body is in hand", () => {
        const map = decodeCoseMap(buildMessagePushPayload({ key: A, ref: ref("m1"), message: null, maxSealedBytes: 4096 }))
        expect([...map.keys()].sort()).toEqual(["id", "k", "t"])
    })
})
