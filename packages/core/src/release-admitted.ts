import { admissionsOrUnavailable, type AdmissionSource } from "./admission.js"
import { deliverInOrder } from "./authenticated-put.js"
import type { BodyStore, PairMailboxKey, PMRStore, PromoteResult } from "./storage.js"

/** Held senders judged per page: one batched verdict read each. */
export const RELEASE_PAGE_SIZE = 50

/** Held senders one call judges at most; the rest wait for its `nextCursor`. */
export const RELEASE_MAX_SENDERS = 200

/**
 * How long an entry must have been held before a release moves it. A held
 * put's body is written after its entry, to a store that may take this long
 * to be readable everywhere; a device told of an entry whose body it cannot
 * fetch drops it.
 */
export const RELEASE_SETTLE_SECONDS = 60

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
    /** Defaults to {@link RELEASE_SETTLE_SECONDS}. */
    settleSeconds?: number
}

export interface ReleaseAdmittedResult {
    /** Senders whose verdict was read. */
    judged: number
    /** Senders with at least one entry moved into their pair mailbox. */
    released: number
    /** Where to resume when `maxSenders` stopped the call; null once it reached the last held sender or a listing read failed. */
    nextCursor: string | null
    /**
     * When an admitted sender's entries left behind for being too recent can
     * move, in seconds; null when none were. Call again then: nothing else
     * will move them before the sender's next put.
     */
    retryAt: number | null
}

/**
 * Re-judge the senders held in `recipientDID`'s request mailboxes and move
 * the entries of every sender the recipient now admits (`yes`) into that
 * sender's pair mailbox, as a `yes` put would. Moved entries are delivered
 * live in queue order, with one push per sender.
 *
 * A request entry otherwise moves only with the sender's next admitted put.
 * A verdict can turn `yes` with no further put: the recipient's graph becomes
 * served, resolving `block-unknown`, or the recipient follows the sender.
 * Call this on those changes. Senders are judged a page at a time with
 * `admissionsFrom` where the source has it, so one recipient's policy and
 * graph are read once per page rather than once per sender.
 *
 * An entry moves only once it has been held `settleSeconds`, so its body is
 * readable when the device is told of it; the call reports when the rest can
 * move (`retryAt`).
 *
 * Idempotent, and never throws: a failed read leaves entries held. Anything
 * but `yes` leaves a sender where it is, so a sender the recipient does not
 * admit still never wakes the device; a Bsky block is mirrored by the
 * sender's next put, as before.
 */
export async function releaseAdmittedRequests(
    recipientDID: string,
    deps: ReleaseAdmittedDeps,
    nowSeconds: number,
    options: ReleaseAdmittedOptions = {}
): Promise<ReleaseAdmittedResult> {
    const { store } = deps
    const maxSenders = options.maxSenders ?? RELEASE_MAX_SENDERS
    const settle = options.settleSeconds ?? RELEASE_SETTLE_SECONDS
    const result: ReleaseAdmittedResult = { judged: 0, released: 0, nextCursor: null, retryAt: null }
    if (store.promoteRequest === undefined) return result
    let cursor = options.cursor ?? null
    do {
        if (result.judged >= maxSenders) {
            result.nextCursor = cursor
            return result
        }
        let page
        try {
            page = await store.requestMailboxes(cursor, Math.min(RELEASE_PAGE_SIZE, maxSenders - result.judged))
        } catch {
            return result
        }
        const senders = page.entries.map((entry) => entry.key)
        result.judged += senders.length
        if (senders.length > 0) {
            const admissions = await admissionsOrUnavailable(deps.admission, senders, recipientDID)
            for (const sender of senders) {
                if (admissions.get(sender)?.verdict !== "yes") continue
                const promoted = await promoteAndDeliver(store, sender, deps.bodies, nowSeconds, nowSeconds - settle)
                if (promoted.moved.length > 0) result.released += 1
                if (promoted.waitingSince !== null) {
                    const at = promoted.waitingSince + settle
                    result.retryAt = result.retryAt === null ? at : Math.min(result.retryAt, at)
                }
            }
        }
        cursor = page.nextCursor
    } while (cursor !== null)
    return result
}

async function promoteAndDeliver(
    store: PMRStore,
    sender: PairMailboxKey,
    bodies: Pick<BodyStore, "getBody">,
    nowSeconds: number,
    heldBefore: number
): Promise<PromoteResult> {
    let promoted: PromoteResult
    try {
        promoted = await store.promoteRequest!(sender, nowSeconds, heldBefore)
    } catch {
        return { moved: [], waitingSince: null }
    }
    if (promoted.moved.length > 0) {
        await deliverInOrder(
            store,
            sender,
            promoted.moved.map((ref) => ({ ref, body: () => bodies.getBody(ref.messageId) }))
        )
    }
    return promoted
}
