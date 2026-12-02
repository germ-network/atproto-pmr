import { admissionOrUnavailable, type AdmissionSource } from "./admission.js"
import { deliverInOrder } from "./authenticated-put.js"
import type { BodyStore, MessageRef, PairMailboxKey, PMRStore } from "./storage.js"

/** Held senders one call judges at most, one verdict read each; the rest wait for its `nextCursor`. */
export const RELEASE_MAX_SENDERS = 50

export interface ReleaseAdmittedDeps {
    /** The recipient's own store. */
    store: PMRStore
    bodies: Pick<BodyStore, "getBody">
    admission: AdmissionSource
}

export interface ReleaseAdmittedOptions {
    /** Where an earlier call stopped (its `nextCursor`); omitted starts from the first held sender. */
    cursor?: string | null
    /** Defaults to {@link RELEASE_MAX_SENDERS}. */
    maxSenders?: number
}

export interface ReleaseAdmittedResult {
    /** Senders whose verdict was read. */
    judged: number
    /** Senders with at least one entry moved into their pair mailbox. */
    released: number
    /** Where to resume when `maxSenders` stopped the call; null once it reached the last held sender. */
    nextCursor: string | null
}

/**
 * Re-judge the senders held in `recipientDID`'s request mailboxes and move
 * the entries of every sender the recipient now admits (`yes`) into that
 * sender's pair mailbox, as a `yes` put would. Moved entries are delivered
 * live in queue order, with one push per sender.
 *
 * A request entry otherwise moves only with the sender's next admitted put.
 * A verdict can turn `yes` with no further put: the recipient's graph becomes
 * served, resolving `block-unknown`. Call this on that change.
 *
 * Idempotent. A failed verdict read or move leaves that sender held. A
 * failed listing read throws, so the caller retries from the same `cursor`
 * rather than take the pass as finished; senders already moved stay moved.
 * Anything but `yes` leaves a sender where it is, so a sender the recipient
 * does not admit still never wakes the device; a Bsky block is mirrored by
 * the sender's next put, as before.
 */
export async function releaseAdmittedRequests(
    recipientDID: string,
    deps: ReleaseAdmittedDeps,
    nowSeconds: number,
    options: ReleaseAdmittedOptions = {}
): Promise<ReleaseAdmittedResult> {
    const { store } = deps
    const maxSenders = options.maxSenders ?? RELEASE_MAX_SENDERS
    const result: ReleaseAdmittedResult = { judged: 0, released: 0, nextCursor: null }
    if (store.promoteRequest === undefined) return result
    let cursor = options.cursor ?? null
    do {
        if (result.judged >= maxSenders) {
            result.nextCursor = cursor
            return result
        }
        const page = await store.requestMailboxes(cursor, maxSenders - result.judged)
        for (const { key } of page.entries) {
            result.judged += 1
            const admission = await admissionOrUnavailable(deps.admission, key, recipientDID)
            if (admission.verdict !== "yes") continue
            if (await promoteAndDeliver(store, key, deps.bodies, nowSeconds)) result.released += 1
        }
        cursor = page.nextCursor
    } while (cursor !== null)
    return result
}

/** Moves `sender`'s held entries and delivers them; whether any moved. */
async function promoteAndDeliver(
    store: PMRStore,
    sender: PairMailboxKey,
    bodies: Pick<BodyStore, "getBody">,
    nowSeconds: number
): Promise<boolean> {
    let moved: MessageRef[]
    try {
        moved = await store.promoteRequest!(sender, nowSeconds)
    } catch {
        return false
    }
    if (moved.length === 0) return false
    await deliverInOrder(
        store,
        sender,
        moved.map((ref) => ({ ref, body: () => bodies.getBody(ref.messageId) }))
    )
    return true
}
