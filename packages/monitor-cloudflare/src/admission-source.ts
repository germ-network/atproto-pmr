import {
    admissionOf,
    computeCanMessage,
    computeCanMessageToRecipient,
    type Admission,
    snapshotPolicySource,
    type AdmissionSource,
    type SnapshotPolicySourceDeps,
} from "@germ-network/atproto-pmr-core"
import { d1RecipientGraphReader, d1SenderGraphReader } from "./sender-graph-reader"

/**
 * Receive-time admission for a relay Worker bound to the monitor's D1 and
 * records KV: the can-message verdict for (sender, hosted recipient), read
 * without reaching the monitor's ingest object, so a flood of pair puts
 * never slows ingest. It reaches no PDS as long as `snapshots.readDeclaration`
 * is built without a direct fetch. Graph reads go through a D1 session that
 * may be served by a replica. The recipient's policies come from its snapshot with no
 * re-check of a stale one, which would call the ingest object on every put.
 *
 * `admissionsFrom` judges many senders to one recipient with one policy read
 * and one D1 batch per chunk of senders.
 *
 * `session` defaults to `first-unconstrained`. A caller judging right after
 * a graph write it was told of (a request release) passes `first-primary`,
 * so a replica that lags the write cannot read the old verdict.
 */
export function d1AdmissionSource(deps: {
    db: D1Database
    snapshots: Omit<SnapshotPolicySourceDeps, "recheck">
    session?: D1SessionConstraint
}): AdmissionSource {
    // Stripped at runtime too: a caller that casts a recheck in must not reach the ingest object.
    const { recheck: _recheck, ...snapshots } = deps.snapshots as SnapshotPolicySourceDeps
    const policies = snapshotPolicySource(snapshots)
    return {
        async admission(sender, recipient) {
            // One session per read: its bookmark must not be shared across requests.
            const graph = d1SenderGraphReader(deps.db.withSession(deps.session ?? "first-unconstrained"))
            return admissionOf(await computeCanMessage(sender, recipient, { policies, graph }))
        },
        async admissionsFrom(senders, recipient) {
            const graph = d1RecipientGraphReader(deps.db.withSession(deps.session ?? "first-unconstrained"))
            const verdicts = await computeCanMessageToRecipient(recipient, senders, { policies, graph })
            const out = new Map<string, Admission>()
            for (const sender of senders) out.set(sender, admissionOf(verdicts.get(sender) ?? null))
            return out
        },
    }
}
