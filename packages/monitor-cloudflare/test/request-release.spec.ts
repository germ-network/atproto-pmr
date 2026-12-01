import { describe, expect, it } from "vitest"
import type { FollowEdgeWriter, GraphMirrorTransition } from "@germ-network/atproto-pmr-monitor"
import { requestReleaseTracking } from "../src/request-release"

const row = (did: string, owner: boolean) => ({ did, owner, holder: true, member: true, registered: true })

function tracked(changedEndpoints?: string[]) {
    const reported: string[][] = []
    const writer = {
        putEdges: async () => ({ subjects: [], ...(changedEndpoints ? { changedEndpoints } : {}) }),
        mirror: async () => ({ subjects: [] }),
    } as unknown as FollowEdgeWriter
    const edges = requestReleaseTracking(writer, async (owners) => {
        reported.push([...owners])
    })
    return { edges, reported }
}

describe("requestReleaseTracking", () => {
    it("reports a DID whose graph became served, and not one already served or no longer served", async () => {
        const { edges, reported } = tracked()
        const transitions: GraphMirrorTransition[] = [
            { now: row("did:new", true), mirrored: null },
            { now: row("did:promoted", true), mirrored: row("did:promoted", false) },
            { now: row("did:steady", true), mirrored: row("did:steady", true) },
            { now: row("did:dropped", false), mirrored: row("did:dropped", true) },
        ]
        await edges.mirror(transitions)
        expect(reported).toEqual([["did:new", "did:promoted"]])
    })

    it("reports the followers of edges a put changed, each once, and nothing for unchanged rewrites", async () => {
        const { edges, reported } = tracked(["did:f1", "did:s1"])
        await edges.putEdges(
            [
                { follower: "did:f1", rkey: "a", subject: "did:s1" },
                { follower: "did:f1", rkey: "b", subject: "did:s2" },
                { follower: "did:f2", rkey: "c", subject: "did:s3" },
            ],
            1
        )
        expect(reported).toEqual([["did:f1"]])
    })

    it("reports every follower when the writer does not track changes", async () => {
        const { edges, reported } = tracked()
        await edges.putEdges([{ follower: "did:f1", rkey: "a", subject: "did:s1" }], 1)
        expect(reported).toEqual([["did:f1"]])
    })

    it("a report that throws does not fail the write", async () => {
        const writer = { mirror: async () => ({ subjects: ["x"] }) } as unknown as FollowEdgeWriter
        const edges = requestReleaseTracking(writer, async () => {
            throw new Error("queue down")
        })
        await expect(edges.mirror([{ now: row("did:new", true), mirrored: null }])).resolves.toEqual({ subjects: ["x"] })
    })
})
