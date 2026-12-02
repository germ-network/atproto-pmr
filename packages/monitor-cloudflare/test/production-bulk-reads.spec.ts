/**
 * The index readers over stored CARs work against production KV, which
 * refuses a bulk text read of a non-UTF-8 value.
 */
import { DECLARATION_COLLECTION_NSID } from "@germ-network/atproto-pmr-core"
import type { SnapshotEntry } from "@germ-network/atproto-pmr-monitor"
import { env } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { MonitorEnv } from "../src/env"
import { kvMessagingKeyFirstSeenMany, kvSnapshotStore, kvSummaryIndexReader } from "../src/snapshot-store"
import { withProductionBulkReads } from "./production-kv"

const testEnv = env as unknown as MonitorEnv
const productionEnv = { ...testEnv, records: withProductionBulkReads(testEnv.records) } as MonitorEnv
const uniq = () => `did:plc:${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
const PROFILE = "app.example.profile"

const entry = (rev: string, over: Partial<SnapshotEntry> = {}): SnapshotEntry => ({
    rev,
    car: Uint8Array.from([0xff, 0xfe, 0x80, 0x00]),
    observedAtMs: 1_000,
    source: "https://pds.example",
    signingKey: "zKey",
    verifiedWith: "zKey",
    cid: "bafyreicid",
    ...over,
})

describe("index reads on production KV", () => {
    it("the production stand-in refuses a bulk text read of a stored CAR", async () => {
        const did = uniq()
        await kvSnapshotStore(testEnv).putRecord(did, entry("3m1"))
        await expect(productionEnv.records.getWithMetadata([`rec:${did}`], "text")).rejects.toThrow(
            "KV GET_BULK failed: 400 Bad Request"
        )
    })

    it("kvSummaryIndexReader reads held entries", async () => {
        const [a, b] = [uniq(), uniq()]
        const store = kvSnapshotStore(testEnv)
        await store.putRecord(a, entry("3m1", { cid: "cid-a", messagingKeyFirstSeenAtMs: 7 }))
        await store.putSecondary({ did: b, collection: PROFILE, rkey: "self" }, entry("3m2", { cid: "cid-b" }))
        await store.putCheck(a, { rev: "3m1", checkedAtMs: 9_000 })
        const refs = [
            { did: a, collection: DECLARATION_COLLECTION_NSID, rkey: "self" },
            { did: b, collection: PROFILE, rkey: "self" },
            { did: uniq(), collection: PROFILE, rkey: "self" },
        ]
        const read = await kvSummaryIndexReader(productionEnv).entries(refs)
        expect(read.map((e) => e && { cid: e.cid, freshAtMs: e.freshAtMs, first: e.messagingKeyFirstSeenAtMs })).toEqual([
            { cid: "cid-a", freshAtMs: 9_000, first: 7 },
            { cid: "cid-b", freshAtMs: 1_000, first: null },
            null,
        ])
    })

    it("kvSummaryIndexReader reads more refs than one bulk read holds", async () => {
        const store = kvSnapshotStore(testEnv)
        const dids = Array.from({ length: 130 }, uniq)
        await Promise.all(dids.map((did, i) => store.putRecord(did, entry("3m1", { cid: `cid-${i}` }))))
        const read = await kvSummaryIndexReader(productionEnv).entries(
            dids.map((did) => ({ did, collection: DECLARATION_COLLECTION_NSID, rkey: "self" }))
        )
        expect(read.map((e) => e?.cid)).toEqual(dids.map((_, i) => `cid-${i}`))
    })

    it("kvMessagingKeyFirstSeenMany reads first-seen times", async () => {
        const [a, b] = [uniq(), uniq()]
        const store = kvSnapshotStore(testEnv)
        await store.putRecord(a, entry("3m1", { messagingKeyFirstSeenAtMs: 1_700_000_000_000 }))
        await store.putRecord(b, entry("3m1"))
        const read = await kvMessagingKeyFirstSeenMany(productionEnv, [a, b, uniq()])
        expect([...read.values()]).toEqual([1_700_000_000_000, null, null])
    })
})
