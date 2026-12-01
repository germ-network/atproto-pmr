# Atproto PMR — storage consistency contract

_The persistence interface an Atproto PMR's logic runs against, and the
guarantees that interface must provide. Backend-neutral by construction.
Requirements language is defined in
[`README.md`](README.md#requirements-language). Read this alongside
[`wire-api.md`](wire-api.md) — that one is the surface you expose, this one
is the state behind it._

This is a generic storage contract, and an adopter may conform on the
backend of their choice. Its shape is influenced by a deployment on
Cloudflare's [Durable Objects](https://developers.cloudflare.com/durable-objects/)
and [KV](https://developers.cloudflare.com/kv/) primitives; alternatives
such as [celld](https://celld.dev) exist.

The contract exists because the guarantees a relay needs are **free on some
backends and absent on others**. A serialized, single-threaded per-tenant
execution model hands you serialized appends, atomic read-modify-write, and
scheduled alarms without asking. A relational backend gives none of them
implicitly, and a Postgres or SQLite adapter must supply each one
deliberately. An adapter that quietly does not is where correctness bugs
come from.

## Shape: a directory and a per-PMR store

Two levels, because the split is the same shape whichever backend you use:
an index plus a per-tenant unit, or a table plus rows scoped by tenant.

- **Directory** — finds and creates relays. Global, small, read on every
  inbound request.
- **Per-PMR store** — everything scoped to one served DID.

Every per-PMR operation is implicitly scoped to its relay; the scope is not
a parameter on each call.

The directory returns a **locator** — whatever an adapter needs to reach
that relay's store: an object identifier, a primary key, or the DID itself.
It is not called a *handle*: in atproto a handle is a user's human-readable
identifier that resolves to a DID, and this is neither user-facing nor an
identity.

Isolation between co-hosted relays is a property of the adapter, and part
of what the contract below has to state — an adopter on conventional
storage gets none of it from the execution model.

## Operations

A sketch, not an IDL. The names and the grouping are the design content;
exact signatures belong to an implementation.

### Directory

| operation | notes |
|---|---|
| `resolve(did) -> Locator?` | hot path; routes every pair put and every owner request |
| `resolveAddress(address) -> (Locator, GrantRecord)?` | grant puts name no DID, so the address must resolve globally before any relay is known. `GrantRecord` is at minimum the `authKey` a [grant put's tag](wire-api.md#grant-address-and-put-tag-derivation) verifies against, plus `closed`. **Carries the uniform-cost requirement below** |
| `create(did, registration) -> Locator` | idempotent on DID |
| `delete(did)` | removes and destroys the DID's active registration with its mail: dormancy eviction, and the replace path of a new key's registration |
| `retire(did, expectedActive) -> Locator?` | destroys the active registration with its mail if it is `expectedActive`, else does nothing; does not tombstone its anchor. Used only for a monitor-verified change of anchor or verified absence |
| `deregister(did, anchorThumbprint)` | when the thumbprint is the active registration's anchor: tombstones it (write-once), then removes and destroys the registration |
| `isTombstoned(did, anchorThumbprint) -> bool` | one lookup; a tombstone is never rewritten or removed |
| `dueForWork(kind, before, limit) -> [Locator]` | enumerates registrations needing attention — principally dormancy eviction. Not reclamation, which is the storage layer's own policy, and not key monitoring, which is push-driven — see [Scheduling](#scheduling) |

### Registration state

`load()` / `update(fields)` over: the served DID, the trusted anchor key,
the Web Push subscription and content key this relay holds (if the
deployment uses
[push delivery](wire-api.md#push-delivery--web-push-optional)), policy
configuration, a last-active timestamp, and record timestamps.

Registration state is an identity and trusted-key record, not a mailbox one
([`wire-api.md` §Registration](wire-api.md#registration)). There is no
capability set to store alongside it — a relay operates both mailbox kinds
or is not a relay. What it does hold is enough to answer the
[grant lifecycle](wire-api.md#retirement) *for this registration*: a drain
ends when that registration's last outstanding grant expires, so `draining`
versus `absent` is not a deployment-wide fact and cannot be stored as one.

The anchor key MUST be stored as a **self-describing `COSE_Key` blob, never
a fixed-width column**, encoded per RFC 8949 §4.2.1, so that a new
algorithm arrives as a new identifier rather than a schema migration. The
key arrives from the declaration in a foreign encoding and MUST be
converted at ingest (see
[`wire-api.md` §Key material](wire-api.md#key-material)), so nothing
downstream of registration handles two formats.

The push subscription, where present, is a **capability, not an
identity**: an endpoint URL and a symmetric content key. A relay MUST NOT
store a push token — the endpoint keeps the token behind it by
construction (RFC 8030).

### Key monitoring

The monitor is a **separate component**, not a relay surface
([`wire-api.md` §Monitoring](wire-api.md#monitoring--a-separate-component-not-a-relay-surface)),
and its storage is not specified here.

A relay still keeps a little monitor-shaped state for its **own** registered
DIDs, because it pauses when a declared key disappears
(§[Registration state](#registration-state)): the last observed
declaration revision, the last check time, the currently trusted anchor
key, and the paused flag. A pause is reversible and still queues mail; only a
monitor-verified change of anchor or verified absence of the record retires
the registration, which destroys it. That is a relay concern and stays here; serving
monitoring *to others* is not.

The **last observed declaration revision is a monotonic watermark**
([`trust-model.md`](trust-model.md), monotonic-`rev` tracking): a re-check
whose observed repo `rev` is not strictly newer is refused — it neither
pauses nor unpauses — so a reordered or replayed re-check (an at-least-once,
unordered delivery), or a `rev` that moved *backwards* (a rollback), cannot
move the flag away from a fresher observation's verdict. The pause *decision*
is a value comparison (the declared key against the trusted one); the `rev`
is only the ordering token that decision is admitted under. Detecting a PDS
that equivocates — serving one key publicly and another directly — is not a
relay concern: it needs independent observers, and lives at the client
([`trust-model.md`](trust-model.md), multiple independent monitors).

### Mailboxes

Three shapes, distinguished by what routes to them:

- **Pair mailboxes** — keyed by the counterpart DID **verbatim**, *within*
  this relay's store. Routing already resolved the recipient DID to this
  store, so the key is a local index: it needs no global uniqueness and no
  derivation on the wire.
- **Grant mailboxes** — keyed by `grant:` + the derived opaque address,
  which is itself the routing key and therefore MUST resolve globally,
  before any relay is known.

Both kinds share one key space, and a key says which kind it is: a DID
already begins with `did:`, so only the grant arm carries an added prefix
([`wire-api.md` §Delivery — peer-facing](wire-api.md#delivery--peer-facing)).
An adapter MUST NOT strip or add a prefix on the pair arm. Note the
consequence for any internal key namespacing: a record family named
`grant:` is now ambiguous with the mailbox-kind prefix, and wants a
distinct name.
- **Request mailboxes** — for senders that are not blocked and that
  receive-time admission does not admit. Keyed by the sender DID like a pair
  mailbox, but small per sender, refusing at its depth and keeping its
  oldest entries, and bounded across senders by one byte quota. A request
  mailbox exists only while it holds an entry
  ([`wire-api.md` §Request mailboxes](wire-api.md#request-mailboxes)).

| operation | notes |
|---|---|
| `append(mailboxKey, messageRef) -> Appended \| Refused(full)` | **refuses at capacity — never accept-and-evict**; the cap check and the write MUST be one atomic step, or two concurrent puts both see room |
| `receive(senderKey, messageRef, admission) -> Queued \| Held \| Dropped \| Refused(full)` | one atomic step per judged pair put: a blocked sender is absorbed synthetically; otherwise the recipient's verdict alone routes the put, `yes` to the pair mailbox and anything else to the request mailbox; the nonce check comes first, then any block-marker change, then capacity (a `yes` is refused only when the new message does not fit; a `yes` whose message id a request mailbox already holds is a duplicate), then the writes. A `yes` moves the sender's request entries into the pair mailbox ahead of the new message, oldest first, as far as capacity allows |
| `appendPair(senderDID, messageRef, nonce, verifiedEvidence, admission?)` | atomically checks the declaration revision, recycles on confirmed key change, then routes; a request sender's selected proof is held under the shared request quota together with its entry, or not at all |
| `appendToRequest(senderKey, messageRef, nonce) -> Held \| Duplicate \| Refused(full) \| Dropped` | `Duplicate` for a repeated nonce or a message id the sender's pair mailbox already holds; **refuses at the sender's depth and keeps its oldest entries — never accept-and-evict**; `Dropped` when the shared quota cannot hold the entry with any proof bytes it would newly retain, keeping nothing and recording no nonce; the nonce check, the depth check, the quota check and the write MUST be one atomic step |
| `list(mailboxKey, limit) -> [messageRef]` | drain for delivery |
| `remove(mailboxKey, messageId)` | ack; **idempotent**; reaches a sender's request entries as well as its pair entries, and removing the last request entry deletes the request mailbox |
| `getMessage(mailboxKey, messageId) -> messageRef?` | fetch one by reference; read-only, never acks; reaches request entries under the sender's key, with the same answer on every miss |
| `openMailboxes(limit, cursor)` | reconnect drain, retention sweeps; **pair and grant mailboxes only — never request entries** |
| `requestMailboxes(cursor, limit) -> [senderKey, [messageId]]` | the owner's request listing; **DIDs and entry ids only, never bodies** |
| `promoteRequest(senderKey, heldBefore) -> moved, waitingSince` | moves a sender the caller has judged admitted out of its request mailbox into its pair mailbox, as a `yes` `receive` moves it, with no new message: oldest first, as far as capacity allows, stopping at the first entry held after `heldBefore`, ids and fields kept; nothing for a blocked sender; a lapsed proof expires first, taking a request-only sender's entries with it; the reads and writes are one atomic step |

`appendPair(senderDID, messageRef, nonce, verifiedEvidence)` is the pair-put
operation for generation-aware stores. Its key binding, generation selection,
rotation disposal, nonce check, and append MUST be one serialized operation.
The store retains one verified CAR and its declaration CID per sender-specific
pair generation while that sender has queued or request-held messages. A
request sender's proof counts against the shared request quota together with
its first entry: both are held in one decision, or neither is kept — the put
is dropped, with no entry, no proof and, for a first contact, no evidence row.
A sender whose live proof is already held is charged only its entry bytes.
A sender that holds a pair mailbox has the proof of a held entry stored, or its
expiry extended, like any held entry, but charged to no quota, as a pair
mailbox's proof is not.
The proof leaves the quota when:

- the sender's last request entry leaves;
- it expires with the accepted message-body retention period, at which point
  a sender with no pair mailbox also loses its request entries, whose bodies
  expired with it;
- admission moves every request entry into a pair mailbox, whose proof it
  then becomes, charged to no quota; or
- the sender's key changes.

Every request entry also leaves, whatever its sender holds, once the
retention that governs its body expires
([`wire-api.md` §Request mailboxes](wire-api.md#request-mailboxes)): the store
never lists it, and returns its bytes, and the proof's if it was the last, to
the quota. A sender's own put need not purge, so a sender whose entries have
expired may still be refused at its depth, or dropped at the quota, until the
next listing or periodic sweep frees them. An adapter that reclaims nothing on
its own MUST still do this when it meets an expired entry.

Blocked, refused, duplicate and dropped outcomes MUST NOT retain proof bytes or
expose a mailbox descriptor. A small latest-observed revision/CID/key
watermark may remain for a live pair mailbox or a blocked sender to prevent a
stale resolver result from rolling the key back. This tuple is independent of the selected proof's CID and revision:
a same-anchor-key declaration edit advances the watermark while keeping that
generation and selected evidence. Repeated puts under the edited declaration
remain valid; equal-revision different CID/key evidence remains refused. This
MUST NOT create per-message or per-revision proof rows or additional CAR history.

The Cloudflare adapter lazily adds the separate watermark to the same stored
row. A pre-patch row without it uses its existing revision/CID/key tuple as the
conservative floor. If an old same-key edit lost its latest CID, the adapter
cannot safely infer that missing value: an equal-revision different-CID put
stays refused until a strictly newer independently verified declaration
establishes the watermark. Existing generation, selected proof and replay
state are preserved during this recovery.
A confirmed different anchor key allocates a new opaque generation and
removes undelivered pair and request refs for that sender. The nonce set MUST
survive key rotation so a key changed back cannot replay an old nonce. It MUST
NOT affect another sender. Missing or unverifiable evidence cannot call this
operation and never establishes a rotation. A verified rotation is applied
even when its triggering message is later refused; this prevents future puts
from being accepted under an obsolete key.

Pair deliveries may carry the generation. Acknowledgements with a supplied
generation remove a pair ref only when it matches that ref's current
generation. A missing generation uses the legacy message-ID acknowledgement
contract; grant mailbox acknowledgements remain unchanged. The relay
advertises pair-generation support with `pg: true`, without requiring client
opt-in or sending a separate generation frame.

**Do not implement a request mailbox by reusing `append` with a smaller cap.**
It differs from a pair mailbox in what it never does: it never wakes the
device — no live delivery and no push — never appears in the reconnect drain,
and answers a full shared quota with a silent drop rather than a refusal. A
full per-sender reservation is a refusal that keeps the oldest entries, with a
`Retry-After` drawn from the same source as a full pair mailbox's and a
blocked sender's.

The shared byte quota, proof bytes included, is the only bound across
senders. A put whose entry and newly retained proof bytes do not fit is
dropped; the sender's depth is checked first, so a full sender refuses
whatever the quota's state. Both the depth and the quota are
**implementation-defined**; the reasoning is what transfers, not any
constant. See
[`wire-api.md` §Limits](wire-api.md#limits-are-implementation-defined).

Message **bodies** are a separate store — `putBody(id, bytes, expiresAt)`,
`getBody(id)`, `deleteBody(id)`. An adapter MAY back both with one table;
the interface keeps them separate so the queue stays small regardless of
body size. **An adapter MUST scope every body operation to the mailbox its id
was minted for**: the id binds the registration and mailbox key, and a
`putBody`, `getBody` or `deleteBody` for one mailbox MUST NOT affect a body
held for another, even one with identical bytes.

A pair-mailbox entry also carries the relay's **verification hint** — the
sender DID and the CID of the declaration record it validated the payload
against. Store it *alongside*
the body, never inside it: the body is self-authenticating and the device
re-verifies it, so the hint is an index and a convenience, not evidence. An
adapter that loses or corrupts hints degrades performance; one that lets a
hint substitute for verification degrades security.

#### Blocked senders

A **blocked** sender is a sender the recipient blocked, whether or not it holds
a mailbox, and whether the device blocked it or the relay mirrored a Bsky
block. Its puts answer `202` / `429` per the synthetic state until it is
unblocked, and no bodies are stored. This is not observable to the sender, and
it matches the population the sender is drawn from, which is what keeps it
indistinguishable from the ordinary behavior of that population: the synthetic
state refuses at the depth the same put would meet unblocked — the pair depth
when admission would admit it, the request depth otherwise. Blocking MUST also
remove the sender's request entries and return their bytes to the shared
quota.

For a **blocked** sender, storage MUST hold no message bytes and MUST write
no queue rows. The append path for a blocked sender advances whatever
synthetic state the implementation keeps and returns the same
`Appended | Refused(full)` shape a real mailbox would, so that the response
is indistinguishable. Three properties matter to an adapter:

- The synthetic state needs **no scheduled job and no sweep** — it can be
  a small per-sender record evaluated when a put arrives.
- It MUST NOT touch delivery — no queue entry, no socket frame, no push.
- It MUST NOT be observably cheaper. The response path runs the same
  sender verification and answers on the same timing profile as a real
  mailbox. This is the parity requirement from
  [`wire-api.md` §Blocked senders](wire-api.md#blocked-senders), and it is
  the one an adapter is most likely to break by accident, because "we can
  skip the write here" looks like an optimization.

Blocking is reversible, so the record survives unblocking as ordinary reset
state.

No mark records that admission admitted a sender: every pair mailbox is judged
by admission again on every put. A block mirrored from Bsky carries its own
mark. Neither a verdict nor the Bsky block's absence lifts it; only a device
unblock does, and that holds only until the relay next sees the Bsky block
(the sender's next put or the catch-up after it). A device block takes it over.

The concrete synthetic behavior is the implementer's, deliberately
unpublished, and free to change. This document specifies the storage
obligations it creates, not the behavior itself.

### Grants

`issue(grant)`, `close`, `reopen`, `invalidate`, `sweepExpired` — plus the
directory's `resolveAddress`, which carries the uniform-cost requirement
from the contract below.

### Attachments

`reserve`, `put`, `getRange(digest, offset)`, `delete`, `listForPMR`, plus
budget accounting. **Ranged reads are a hard requirement** — a client
resuming an interrupted transfer picks up at a segment boundary.

### Challenges

`mint(challenge, boundTo, expiresAt)` and `consume(challenge) -> Binding?`,
**global rather than per-relay**, because a challenge is presented before
the relay is known. The value is a *server challenge* — freshness and
bounded replay, not use-once. Consumption is best-effort; the contract
below says what carries the weight instead.

An implementation MAY avoid this store entirely by minting server-MAC'd
tokens that verify on redemption without a lookup.

### Observation cache

`put(kind, key, value, expiresAt)`, `get(kind, key)`,
`invalidate(kind, key)` for counterpart declarations, the mutuals edge, and
appview reads.

**Deliberately the weakest tier.** This data is public, re-fetchable, and
disposable, so an adapter MAY serve stale entries, lose the cache entirely,
or decline to persist it at all. Nothing about correctness may depend on
it.

Two requirements follow from the trust model, because this cache feeds the
observation channel:

- Entries for key-bearing records MUST retain the **CAR bytes and their
  proof**, not a parsed summary. The device authenticates the record, so
  the relay must be able to hand over exactly what it verified against.
- Each entry SHOULD carry its source repo `rev`, so the relay never serves
  a record older than one it has already passed on.

Storing bytes rather than a parsed form is also what lets an
implementation stay light: a relay that forwards what it fetched needs no
CAR parser, no MST walk, and none of the libraries those imply. Parsing
becomes defense in depth against a lying PDS, added deliberately.

### Reclamation is a policy, not a job

**Reclamation is the storage layer's business, driven by a policy this
interface hands it — never work this interface schedules.** Every record
that expires carries its own expiry: `putBody(id, bytes, expiresAt)`, a
grant's expiry. An adapter reclaims on that however suits
its backend — a native TTL, a periodic sweep, or nothing at all.

What makes delegating it safe is
[contract item 4](#4-expiry-is-semantic-not-incidental): expiry is an
observability rule enforced on *read*, so correctness never depends on when,
or whether, reclamation runs.

### Scheduling

Given the above, less needs scheduling than it first appears — and an
earlier draft of this section overstated it in both directions.

**Not key monitoring.** A monitor is push-driven off the atproto
firehose, a standing subscription that lives outside this interface
entirely
([`wire-api.md` §Monitoring](wire-api.md#monitoring--a-separate-component-not-a-relay-surface)).
It is not something this interface schedules, per DID or otherwise.

**Not expiry**, per the section above. **Nor** request mailboxes, which have no
lifetime of their own; **nor** the blocked-sender synthetic
state, which is evaluated when a put arrives and needs no sweep at all.

What remains is work that must **enumerate** rather than wait on a timer —
principally dormancy eviction, finding registrations quiet long enough to
remove. `dueForWork(kind, before, limit)` covers that, and an adapter
serving mailboxes needs it.

`scheduleWork(at, kind)` / `cancelWork(kind)` are offered for a backend with
per-tenant alarms, which can express the same thing without a scan. Neither
form is mandated: nothing in the wire surface changes based on which an
adapter picks, and an adapter whose backend reclaims on TTL and whose
deployment does not evict for dormancy may need neither.

## The consistency contract

Seven requirements. Each is normative, and each is something a relational
adapter must supply deliberately.

### 1. Serialized append per mailbox

`append` MUST apply its capacity check and its write **atomically**, or a
concurrent pair of sends can both observe room and both write. A serialized
execution model gives this for free; elsewhere it is a transaction or a
lock.

*Note what not to copy from a serialized backend.* An implementation whose
per-tenant execution is single-threaded can afford to rewrite a whole
`sender → queue` map on every append — safe there, and a contention hot
spot anywhere else. A relational adapter SHOULD key rows per mailbox
instead.

### 2. Challenge freshness, not exactly-once

The value a client signs is a **server challenge**. Its job is to prove the
requester is interacting *now* and to bound replay to the challenge TTL,
not to guarantee use-once. Consumption is therefore best-effort: a store
with no atomic compare-and-delete shortens the replay window without
closing it, and an adapter is not required to do better.

The load-bearing requirement lands on the *operations*, not the challenge:
**every challenge-reachable operation MUST be replay-tolerant within the
TTL** — idempotent, deduplicated per mailbox by an anti-replay nonce, or independently
sequenced. Right-size the TTL to that tolerance rather than assuming the
challenge enforces uniqueness.

One operation has no natural dedup and therefore needs its own
containment: causing a
[push delivery](wire-api.md#push-delivery--web-push-optional), because a
delivered notification is a user-visible side effect (RFC 8030's `Topic`
header is the standard collapse mechanism where the push service honors
it).

### 3. Atomic counters

Attachment budgets, daily caps, and per-sender caps are read-modify-write.
Under contention they need **real atomicity, not last-writer-wins**. An
adapter that implements a counter as read-then-write without a transaction
or an atomic primitive has silently removed every quota in the system.

### 4. Expiry is semantic, not incidental

An implementation that leans on a store's native TTL gets expiry for free.
A relational adapter has no TTL, so expiry is defined here as an
**observability rule**:

> **A record past its `expiresAt` MUST NEVER be returned by any read**,
> regardless of how reclamation works.

Reclamation itself is the adapter's business — a native TTL here, a sweep
there. An adapter that implements expiry only as a background sweep MUST
still filter on read, because between sweeps the rows are still there and a
read that returns one has resurrected an expired message.

### 5. Uniform cost for address resolution

`resolveAddress` MUST do the **same work** for a live address, a closed
one, and one that never existed.

This is not a storage nicety. Closure exists so a blocked sender cannot
detect blocking, and an adapter that returns early on a missing row leaks
it through latency — the response bytes are identical and the property is
gone anyway. See
[`wire-api.md` §The closure exception](wire-api.md#the-closure-exception).

### 6. Idempotent removal

`remove` and the attachment acks MUST **succeed on already-removed
records**. The client's ack path retries, and an error on a second ack
turns a normal retry into a permanent failure.

### 7. The anti-replay nonce check is atomic with the append

The pair-put nonce ([wire-api.md §Anti-replay](wire-api.md#anti-replay))
MUST be checked and recorded in the **same atomic step** as the mailbox
append. A separate `hasSeen`-then-`append` pair of calls reopens exactly
the race requirement 1 closes, for replay instead of capacity: two
concurrent replays both observe "unseen" and both write.

Two further requirements travel with it:

- **The check MUST apply identically on the blocked path.** If a replay
  advances synthetic state where a real mailbox's replay would not, the
  difference in when the response flips to `429` is an oracle for
  blocked-versus-real — defeating
  [P4](trust-model.md#p4--blocking-indistinguishability) without the
  attacker touching the mailbox itself.
- **A refused outcome MUST NOT record the nonce.** Only an outcome that
  actually persists a message may. Otherwise a client's legitimate retry of
  the identical signed envelope — the natural behavior after `429` +
  `Retry-After` — is permanently misread as a replay of an attempt that
  never succeeded, and the message can never land.

## Out of scope

Not this interface's concern, and an adopter should not have to implement
any of it to satisfy the contract:

- **Transport** — sockets and HTTP.
- **Cryptography** — all signature verification and all key handling. The
  storage layer holds key *blobs*; it never interprets them.
- **Policy decisions.** The relay's core decides policy; storage only holds
  the configuration it decides from.
- **Push delivery**, which for a self-hosted relay runs through
  [Web Push](wire-api.md#push-delivery--web-push-optional) anyway.

## Not yet specified

- **The blob interface for adopters.** An adopter likely has a filesystem
  or an S3-compatible bucket rather than the object store a reference
  implementation uses. Ranged reads are the hard requirement; whether the
  interface exposes a stream or a byte range is open.
- **Whether the observation cache belongs in this interface at all**, given
  an adapter may drop it entirely. The argument for keeping it is that
  adopters who *do* persist it should not each invent the shape.
- **Migration and versioning of the stored shapes**, once there is a v2.
