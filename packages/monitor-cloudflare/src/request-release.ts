import type { FollowEdgeWriter } from "@germ-network/atproto-pmr-monitor"
import { errorKind } from "./log-safe"

/** Why owners were reported for a request release; see `MonitorIngest.onRequestReleaseOwners`. */
export type RequestReleaseCause = "graph" | "declaration"

/**
 * `writer`, reporting to `report` the owners whose can-message verdicts may
 * now admit a sender held in their request mailboxes, after each batch
 * commits:
 * - a DID whose graph became served (a mirror transition to `owner`): its
 *   block and follow facts stop being unknown, so a `block-unknown` sender
 *   it follows turns `yes`;
 * - the follower of a follow edge a put inserted or re-pointed: following a
 *   sender is what a follows policy admits.
 * Followers are reported whether or not their graph is served; a consumer
 * keeps only served, relay-registered owners. A `report` that throws is
 * logged, never surfaced: the write already committed.
 */
export function requestReleaseTracking(
    writer: FollowEdgeWriter,
    report: (owners: readonly string[]) => Promise<void>
): FollowEdgeWriter {
    const announce = async (owners: Iterable<string>): Promise<void> => {
        const distinct = [...new Set(owners)]
        if (distinct.length === 0) return
        try {
            await report(distinct)
        } catch (error) {
            console.error("monitor: request release report failed", errorKind(error))
        }
    }
    return {
        ...writer,
        async putEdges(edges, gen) {
            const result = await writer.putEdges(edges, gen)
            const changed = result.changedEndpoints === undefined ? null : new Set(result.changedEndpoints)
            await announce(edges.filter((e) => changed === null || changed.has(e.follower)).map((e) => e.follower))
            return result
        },
        async mirror(transitions) {
            const result = await writer.mirror(transitions)
            await announce(transitions.filter((t) => t.now.owner && t.mirrored?.owner !== true).map((t) => t.now.did))
            return result
        },
    }
}
