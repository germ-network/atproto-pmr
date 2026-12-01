import { admissionOrUnavailable, type AdmissionSource } from "./admission.js"
import type { BodyStore, Locator, MessageRef, PairMailboxKey, PMRStore } from "./storage.js"

/** Request mailboxes read per page while releasing. */
export const RELEASE_PAGE_SIZE = 50

/** Senders judged in one call: a bound on the admission reads a single call makes. */
export const RELEASE_MAX_SENDERS = 100

export interface ReleaseAdmittedDeps {
    store: (locator: Locator) => PMRStore
    bodies: Pick<BodyStore, "getBody">
    admission: AdmissionSource
}

export interface ReleaseAdmittedOptions {
    /** Where the previous call stopped (its `nextCursor`); null or omitted starts from the first sender. */
    cursor?: string | null
    /** Defaults to {@link RELEASE_MAX_SENDERS}. */
    maxSenders?: number
}

export interface ReleaseAdmittedResult {
    /** Senders whose verdict was read. */
    judged: number
    /** Senders with at least one entry moved into their pair mailbox. */
    released: number
    /**
     * Where to resume when `maxSenders` stopped the call; null once it reached
     * the last held sender, or when a listing read failed.
     */
    nextCursor: string | null
}

/**
 * Re-judge the senders held in `recipientDID`'s request mailboxes, and move
 * the entries of every sender the recipient now admits (`yes`) into that
 * sender's pair mailbox, as a `yes` put would. Each moved entry is delivered
 * live in queue order, and one push covers a sender's moved entries.
 *
 * A request entry is otherwise moved only by the sender's next admitted put.
 * A verdict that turns `yes` with no further put (the recipient's graph
 * became served, or the recipient followed the sender) would leave the
 * entries held until the device's next drain; this is what releases them.
 *
 * Call it when the recipient's verdicts may have changed. It is idempotent
 * and never throws: a failed read leaves the entries held, as before. A
 * caller that keeps `nextCursor` and passes it back judges every held sender
 * across calls, however many are held.
 * Anything but `yes` leaves a sender's entries where they are; a Bsky block
 * is mirrored by the sender's next put, as now.
 */
export async function releaseAdmittedRequests(
    recipientDID: string,
    locator: Locator,
    deps: ReleaseAdmittedDeps,
    nowSeconds: number,
    options: ReleaseAdmittedOptions = {}
): Promise<ReleaseAdmittedResult> {
    const maxSenders = options.maxSenders ?? RELEASE_MAX_SENDERS
    const result: ReleaseAdmittedResult = { judged: 0, released: 0, nextCursor: null }
    const store = deps.store(locator)
    if (store.promoteRequest === undefined) return result
    let cursor: string | null = options.cursor ?? null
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
        for (const { key } of page.entries) {
            result.judged += 1
            const admission = await admissionOrUnavailable(deps.admission, key, recipientDID)
            if (admission.verdict !== "yes") continue
            let moved: MessageRef[]
            try {
                moved = await store.promoteRequest(key, nowSeconds)
            } catch {
                continue
            }
            if (moved.length === 0) continue
            result.released += 1
            await deliverMoved(store, key, moved, deps.bodies)
        }
        cursor = page.nextCursor
    } while (cursor !== null)
    return result
}

/**
 * Live delivery of each moved entry in order, then one push for the newest.
 * Best effort, as a put's delivery is: the entries stay queued until acked.
 */
async function deliverMoved(
    store: PMRStore,
    key: PairMailboxKey,
    moved: MessageRef[],
    bodies: Pick<BodyStore, "getBody">
): Promise<void> {
    let last: { ref: MessageRef; body: Uint8Array } | null = null
    for (const ref of moved) {
        try {
            const body = await bodyOf(bodies, ref.messageId)
            if (body === null) continue
            last = { ref, body }
            await store.deliverLive?.(key, ref, body)
        } catch {}
    }
    if (last === null) return
    try {
        await store.deliverPush?.(key, last.ref, last.body)
    } catch {}
}

/** Reads of a moved entry's body before it counts as gone. */
export const RELEASE_BODY_ATTEMPTS = 3
const RELEASE_BODY_RETRY_MS = 250

/**
 * A held put's body is written after its entry, so a release right behind
 * the put can move the entry first; a short retry lets that write land.
 */
async function bodyOf(bodies: Pick<BodyStore, "getBody">, id: MessageRef["messageId"]): Promise<Uint8Array | null> {
    for (let attempt = 1; ; attempt++) {
        const body = await bodies.getBody(id)
        if (body !== null || attempt >= RELEASE_BODY_ATTEMPTS) return body
        await new Promise((resolve) => setTimeout(resolve, RELEASE_BODY_RETRY_MS))
    }
}
