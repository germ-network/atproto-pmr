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
    batched?: boolean
    batchThrows?: boolean
    pageSize?: number
    missingBodies?: string[]
    noPromote?: boolean
    heldAt?: Record<string, number>
}) {
    const events: string[] = []
    const held = new Map(Object.entries(opts.held))
    const keys = [...held.keys()].sort()
    const store: Partial<PMRStore> = {
        async requestMailboxes(cursor, limit): Promise<RequestMailboxesPage> {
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
        store.promoteRequest = async (key, _now, heldBefore) => {
            events.push(`promote ${key}`)
            const ids = held.get(key) ?? []
            const at = (id: string) => opts.heldAt?.[id] ?? 0
            const young = ids.findIndex((id) => at(id) > heldBefore)
            const moved = young === -1 ? ids : ids.slice(0, young)
            const rest = young === -1 ? [] : ids.slice(young)
            if (rest.length > 0) held.set(key, rest)
            else held.delete(key)
            return { moved: moved.map(ref), waitingSince: young === -1 ? null : at(ids[young]!) }
        }
    }
    const verdict = (sender: string) => opts.verdicts[sender] ?? { verdict: "unknown", why: ["x"] }
    const admission: AdmissionSource = {
        async admission(sender, recipient) {
            expect(recipient).toBe(RECIPIENT)
            events.push(`judge ${sender}`)
            return verdict(sender)
        },
    }
    if (opts.batched) {
        admission.admissionsFrom = async (senders, recipient) => {
            expect(recipient).toBe(RECIPIENT)
            events.push(`judge [${senders.join(" ")}]`)
            if (opts.batchThrows) throw new Error("d1 down")
            return new Map(senders.map((s) => [s, verdict(s)]))
        }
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
    it("judges a page in one batched read, moves only admitted senders, and delivers each in order with one push", async () => {
        const w = world({
            held: { [A]: ["a1", "a2"], [B]: ["b1"], [C]: ["c1"] },
            verdicts: { [A]: YES, [B]: { verdict: "unknown", why: ["block-unknown"] }, [C]: { verdict: "blocked" } },
            batched: true,
        })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 3, released: 1, nextCursor: null, retryAt: null })
        expect(w.events).toEqual([
            `judge [${A} ${B} ${C}]`,
            `promote ${A}`,
            `live ${A} a1`,
            `live ${A} a2`,
            `push ${A} a2`,
        ])
        expect([...w.held.keys()]).toEqual([B, C])
    })

    it("reads each sender alone from a source without admissionsFrom", async () => {
        const w = world({ held: { [A]: ["a1"], [B]: ["b1"] }, verdicts: { [B]: YES } })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 2, released: 1, nextCursor: null, retryAt: null })
        expect(w.events.filter((e) => e.startsWith("judge"))).toEqual([`judge ${A}`, `judge ${B}`])
    })

    it("a batched read that throws holds the whole page", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: YES }, batched: true, batchThrows: true })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 1, released: 0, nextCursor: null, retryAt: null })
        expect([...w.held.keys()]).toEqual([A])
    })

    it("pages through held senders, stops at maxSenders, and resumes from nextCursor", async () => {
        const w = world({
            held: { [A]: ["a1"], [B]: ["b1"], [C]: ["c1"] },
            verdicts: { [C]: YES },
            batched: true,
            pageSize: 1,
        })
        const first = await releaseAdmittedRequests(RECIPIENT, w.deps, NOW, { maxSenders: 2 })
        expect(first).toEqual({ judged: 2, released: 0, nextCursor: B, retryAt: null })
        const second = await releaseAdmittedRequests(RECIPIENT, w.deps, NOW, { cursor: first.nextCursor })
        expect(second).toEqual({ judged: 1, released: 1, nextCursor: null, retryAt: null })
        expect(w.events.filter((e) => e.startsWith("judge"))).toEqual([`judge [${A}]`, `judge [${B}]`, `judge [${C}]`])
    })

    it("pushes a pointer when the newest moved entry's body has not landed", async () => {
        const w = world({ held: { [A]: ["a1", "a2"] }, verdicts: { [A]: YES }, missingBodies: ["a2"] })
        await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)
        expect(w.events).toEqual([`judge ${A}`, `promote ${A}`, `live ${A} a1`, `push ${A} a2 pointer`])
    })

    it("moves only entries held settleSeconds ago and reports when the rest can move", async () => {
        const w = world({
            held: { [A]: ["a1", "a2", "a3"], [B]: ["b1"] },
            verdicts: { [A]: YES, [B]: YES },
            heldAt: { a1: NOW - 100, a2: NOW - 30, a3: NOW - 90, b1: NOW - 10 },
        })
        const result = await releaseAdmittedRequests(RECIPIENT, w.deps, NOW, { settleSeconds: 60 })
        expect(result).toEqual({ judged: 2, released: 1, nextCursor: null, retryAt: NOW - 30 + 60 })
        expect(w.events).toEqual([`judge ${A}`, `judge ${B}`, `promote ${A}`, `live ${A} a1`, `push ${A} a1`, `promote ${B}`])
        expect(w.held.get(A)).toEqual(["a2", "a3"])
        expect(w.held.get(B)).toEqual(["b1"])
    })

    it("does nothing on a store without promoteRequest", async () => {
        const w = world({ held: { [A]: ["a1"] }, verdicts: { [A]: YES }, noPromote: true })
        expect(await releaseAdmittedRequests(RECIPIENT, w.deps, NOW)).toEqual({ judged: 0, released: 0, nextCursor: null, retryAt: null })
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
