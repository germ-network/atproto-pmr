# Atproto PMR — wire API

_The normative HTTP and socket surface an Atproto PMR exposes: what clients
program against and what an implementer implements. Its persistence
counterpart is [`storage-consistency.md`](storage-consistency.md); the
properties it exists to protect are in [`trust-model.md`](trust-model.md).
Requirements language is defined in [`README.md`](README.md#requirements-language)._

The surface is REST. Every endpoint here is new; none is shaped by an
existing client's envelope.

## Conventions

### Versioned base path

All endpoints live under `/pmr/v1/…`, plus the unversioned
`/.well-known/private-messaging-enabler.json`, which advertises supported versions.

### Request authentication

**Requests are authenticated with
[RFC 9421 HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421.html)
carrying a server-issued challenge in the signature's `nonce` parameter.**
Freshness is server-controlled, not client-asserted:

```
POST /pmr/v1/grants
Content-Digest: sha-256=:<base64>:
Signature-Input: pmr=("@method" "@authority" "@path" "content-digest");
                 nonce="<server challenge>"; created=1754960000;
                 keyid="<thumbprint>"; alg="ed25519"
Signature: pmr=:<base64>:
```

Ed25519 is a registered algorithm (§3.3.6), so existing key material works
unchanged. The example shows `ed25519`; the profile below also admits
`ml-dsa-65` for an ML-DSA-65 key, under the same components and parameters.
The signature base canonicalization is specified with test
vectors, so it is not this document's job to define what "exactly what is
signed" means. Body integrity rides `Content-Digest`
([RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html)) as a signed field
rather than a hand-built preimage. `nonce` is a defined parameter, so
carrying a server challenge is conformant use.

**The profile.** A conforming request:

- MUST cover the components `@method`, `@authority`, `@path`, and — on any
  request with a body — `content-digest`.
- MUST carry a `nonce` parameter holding a challenge the server issued, and
  the server MUST reject a signature whose challenge is unknown, expired,
  or bound to a different realm or destination.
- MUST use the `alg` its key type implies: `ed25519` for an OKP/Ed25519
  key, `ml-dsa-65` for an AKP/ML-DSA-65 key (see
  [Key material](#key-material)). A verifier MUST pin the algorithm to what
  the signer's *known* key type implies, MUST reject a message whose `alg`
  differs, and MUST NOT trust the `alg` carried in the message. A verifier
  never accepts two names for one key type.
- MUST set `keyid` to the
  [RFC 9679](https://www.rfc-editor.org/rfc/rfc9679.html) COSE Key
  Thumbprint of the key that signs — the declared anchor key or a
  grant's `authKey`, according to realm.
- SHOULD include `created`, per the RFC's recommendation. Freshness rests
  on the challenge, not on the client's clock.

**`content-digest` is REQUIRED, not RECOMMENDED, on bodied requests.** RFC
9421's signature base covers no body bytes at all: without
`content-digest` among the covered components, a signature authenticates
*which* request was made but not *what it carried*, and an attacker could
swap the body without invalidating the signature.

**`Content-Digest` is scoped to requests, inside the signature, and nowhere
else.** It MUST NOT be sent on responses and MUST NOT appear inside a
protocol payload. Its value depends on being signed: a signed digest binds
the party being authenticated, while a bare digest header is only an
assertion by whoever sent it — and on a response that party is the relay,
which the trust model does not trust for content. Content integrity is the
sealed envelope's job; those digests are minted by the sender and carried
end-to-end encrypted.

**The challenge is server-issued, not a client timestamp.** With
client-asserted `created`/`expires` and a server skew window, the client
decides when a request is fresh, a key holder can pre-sign requests for
future windows, and every claim in the request originates client-side. A
server-issued challenge means a signature cannot exist before the server
chose to issue one; the mint is a gate where policy and rate limits apply
before any body is parsed; and the challenge is bound at mint to a realm
and a destination the client cannot restate.

**`keyid` is a thumbprint, not a key.** The server already holds the key in
both realms — the registration record stores it, and an anchor-realm
challenge was minted bound to it — so shipping key bytes in every request
header is unnecessary.

**The round trip is amortized.** Every authenticated response carries a
next-challenge header, so a client holds a fresh challenge at all times and
pays the mint round trip only on its first request:

```
Germ-Next-Challenge: :<base64>:; expires=@1754960600
```

A challenge MAY be a server-MAC'd token carrying its own issue time and
binding, verified on redemption without a lookup, the way QUIC retry
tokens work — this removes the unbounded per-mint write surface a naive
implementation would have. Implementations SHOULD prefer it.

### Realms

Two authorization realms exist, distinguished by **the key that signs**,
not by separate endpoint families:

- the **anchor realm** — the declared anchor key, for DID-scoped
  operations.
- the **grantPut realm** — a grant's own `authKey`, scoping a
  put-challenge to the single address that grant derives. Unlike the
  anchor realm it authenticates no identity at all, only possession of
  that one capability — see
  [Grant address and put-tag derivation](#grant-address-and-put-tag-derivation).

A challenge is minted bound to a realm and MUST NOT verify against
another. Push delivery authenticates outside the realm system entirely —
[Web Push VAPID](#push-delivery--web-push-optional) — because it is the
one path where the counterparty is not an implementation of this
specification.

### Content types

| type | used for |
|---|---|
| `application/cbor` | the default for request and response bodies |
| `application/vnd.ipld.car` | relayed atproto repo records |
| `application/json` | the enabler document only |

`Accept` selects where a resource has more than one representation.

### Deterministic CBOR

**Deterministic CBOR means
[RFC 8949 §4.2.1](https://www.rfc-editor.org/rfc/rfc8949.html#name-deterministically-encoded-c),
and decoders MUST reject input that does not conform.** Naming the section
matters: "deterministic CBOR" unqualified is ambiguous between §4.2.1 and
the stricter
[dCBOR](https://www.ietf.org/archive/id/draft-mcnally-deterministic-cbor-08.html)
profile, and RFC 9679 thumbprints — the key identity used throughout this
specification — are defined against 8949.

Rejection, not lenient decoding, is what matters for security: a peer that
sends an alternate encoding of the same value changes the bytes anywhere
they are compared or hashed.

An implementation MAY emit the stricter dCBOR profile, which is a strict
subset and therefore always satisfies §4.2.1. An implementation that emits
plain §4.2.1 is fully conformant and MUST NEVER be rejected for emitting
it. Requiring dCBOR of a peer would reject conforming implementations.

### Header syntax

Custom headers are
[Structured Fields](https://www.rfc-editor.org/rfc/rfc9651.html) (RFC 9651,
which obsoletes 8941) — RFC 9421 and RFC 9530 are themselves defined in
Structured Fields, so every implementation already has the parser. The
next-challenge header shown above is a Byte Sequence item with an expiry
parameter, using the Structured Fields **Date** type rather than a bare
integer.

### Timestamps

Timestamps are CBOR tag 1 (epoch) with integer seconds in bodies, and
Structured Fields Date in headers. Integer, never float. Second granularity
is sufficient for every deadline in this specification: grant expiry,
retention, challenge TTL, and the synthetic timing a blocked sender
observes.

### Content addressing and idempotency

A message's identifier is derived from its destination and its bytes, so a
retried put is naturally deduplicated rather than needing an idempotency
key. Two constraints on what that derivation covers are stated under
[Malleability](#malleability) and are security requirements.

**An identifier MUST bind its destination mailbox, and a body store MUST NOT
let an operation on one mailbox affect a body held for another.** A put, a
recycle or a read reaches only the mailbox it was authorized for. An
identifier computable from the bytes alone would be shared by every mailbox
holding those bytes, so one mailbox's recycle could delete another's body.

Attachment and other content addresses are algorithm-prefixed and self-describing: an algorithm
identifier followed by the digest bytes. They are not multihash and not
CIDs. CIDs are consumed where atproto owns the bytes — CAR blocks and blob
references inside repo records — and emitted in exactly two places, both
named `dc`: the CID of a sender's declaration record on a delivery (see
[Delivery — owner-facing](#delivery--owner-facing); the same field rides a
catch-up entry, a fetch-one response and a full-form push), and the CID of
the declaration record a monitor just verified, on a `t: "d"` push (see
[The sealed payload](#the-sealed-payload)).

### Key material

**Key material on the wire is `COSE_Key`**
([RFC 9052](https://www.rfc-editor.org/rfc/rfc9052.html)), encoded per RFC
8949 §4.2.1, with RFC 9679 thumbprints as key identity. Identity is
standardized: a thumbprint hashes a canonical subset of the required
parameters under deterministic CBOR, so the same key always yields the
same identifier regardless of encoding.

`did:key` does not fit: atproto's blessed key types are k256 and p256
only, so Ed25519 anchor keys are not expressible in the atproto profile.

**The one exception is the declaration's frozen key fields.** The relay
resolves a sender DID to the germ declaration record in that DID's atproto
repository and reads the anchor key from it. That record predates this
specification, is already parsed by shipped clients, and its key fields
are not COSE. The field an implementer must read has this shape:

> a single algorithm identifier byte, followed immediately by the raw
> public key bytes for that algorithm — no length prefix, no enclosing map
> or array, no framing. The byte identifies the algorithm and therefore
> the expected key length; for an Ed25519 anchor key the remainder is the
> 32-byte public key.

The identifiers are numbered 0 AES-GCM-256, 1 ChaCha20-Poly1305,
2 Curve25519 key agreement (X25519), 3 Curve25519 signing (Ed25519),
4 HPKE encapsulation, 5 HMAC-SHA256. An anchor key is a signing key, so the
byte is `3`, and a relay accepts only `3` there.

An implementation MUST convert that field to a `COSE_Key` at ingest, once,
and MUST NOT propagate the foreign encoding any further. That field is the
whole of an implementer's exposure to the foreign format: the relay never
parses the declaration's key package, never writes a declaration, and
every other key on every other surface here is COSE. The record's full
field inventory belongs to the declaration's own format and is out of
scope for this document.

#### AKP / ML-DSA-65 signing keys

A request-signing key MAY be an ML-DSA-65 key
([FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)), expressed as a
`COSE_Key` of type AKP as defined by
[RFC 9964](https://www.rfc-editor.org/rfc/rfc9964.html) §3 and §5:

| Label | Name | Value |
| --- | --- | --- |
| 1 | `kty` | `7` (AKP) |
| 3 | `alg` | `-49` (ML-DSA-65) |
| -1 | `pub` | the ML-DSA-65 public key, a byte string of exactly 1952 bytes |

- `alg` is REQUIRED, and `-49` is the only value accepted: a key labelled
  ML-DSA-44 or ML-DSA-87 is not valid here.
- A public key MUST NOT carry `priv` (label -2) (RFC 9964 §3); a relay
  rejects one that does, so a leaked seed is never stored as a registration.
  Other labels are ignored, as for OKP keys.
- The map is encoded per [Deterministic CBOR](#deterministic-cbor), which
  puts the labels in the order 1, 3, -1: the encoding is
  `a3 01 07 03 38 30 20 59 07 a0` followed by the 1952 `pub` bytes.
- The RFC 9679 thumbprint is SHA-256 over the deterministic encoding of
  exactly `{1: 7, 3: -49, -1: pub}`, the required parameters RFC 9964 §6
  names, with no other label.
- The private key is its 32-byte seed (RFC 9964 §4), never an expanded key.

The signature is pure ML-DSA-65 with the **empty context string** and no
prehash: the message is the signature base, and the signature is the
3309-byte output. The request's `Signature` field carries it exactly as for
Ed25519. The `alg` name `ml-dsa-65` is the one
[draft-skokan-httpbis-message-signatures-ml-dsa](https://panva.github.io/draft-httpbis-message-signatures-ml-dsa/draft-skokan-httpbis-message-signatures-ml-dsa.html)
§3.2 proposes; this document does not claim it is a registered value.
[RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html) §3.3 says an `alg`
chosen with the `alg` parameter MUST come from its registry, so a signer
that emits `ml-dsa-65` before registration departs from that requirement.
A verifier that accepts the name stays within the RFC, because the key type
and this profile, not the message, select the algorithm.

An ML-DSA-65 key is a request-signing key only. The anchor key stays
Ed25519 — the declaration's key byte `3` is the only one accepted — and the
grantPut realm is unchanged. A relay that registers owners by key MAY
require ML-DSA-65 by policy, refusing an Ed25519 key with an explicit 4xx.

Known-answer vectors, produced and checked with OpenSSL alone, are in
[`vectors/ml-dsa-65.json`](vectors/ml-dsa-65.json); see
[`vectors/README.md`](vectors/README.md).

Keys persist self-describing, never as fixed-width columns, so a new
algorithm arrives as a new identifier rather than a schema migration. On
COSE surfaces that identifier comes from the COSE registry.

## The closure exception

Three related words collide, so they are fixed once here. **Closure** is
the security property: no put's response reveals which state a destination
was in. **Close/reopen** and **block/unblock** are both the *action* that
puts a mailbox into one of those states, and both are reversible.

The two verbs differ in **what they name**, not in what an owner may do:
close/reopen names a grant address
([Grants](#grants--the-core-capability)); block/unblock names a sender DID
on a pair mailbox ([Blocked senders](#blocked-senders)). Reversible
suppression is available for **both** kinds of mailbox. The asymmetry lies
elsewhere — in who can map a *person* to the thing being named — and is
spelled out under Blocked senders.

REST convention pushes toward informative status codes. For puts to grant
mailboxes, that convention conflicts with the security requirement: a
`404` for an unknown address, a `410` for a closed one, or a faster answer
for either, is an oracle, since closure exists so a blocked sender cannot
discover they were blocked, and grant puts carry no authenticated identity
to reserve a quota against. Therefore:

- A put to a grant mailbox **MUST answer `202 Accepted`**. An unknown
  address, a closed address, a live address, and a bad authorization tag
  MUST be **identical in content and identical in time**.
- Every address-dependent step — resolution, tag verification, capacity
  checks, storage, delivery, push — MUST run **after** the response has
  been produced.
- Address resolution MUST cost the same for a live address, a closed one,
  and one that never existed
  ([storage](storage-consistency.md#5-uniform-cost-for-address-resolution)).

The uniformity requirement binds **address-dependent** outcomes. A refusal
decidable from the request bytes and the deployment's own advertised limits
alone — a key matching neither prefix, an undecodable envelope, a payload
over the advertised maximum — is not address-dependent, and is permitted on
both mailbox kinds; see
[Delivery — peer-facing](#delivery--peer-facing). What closure forbids is a
code that varies with *which state the destination was in*, and none of
those do.

An implementation that returns `404` or `410` instead has broken this
property.

Pair mailboxes differ, because authentication plus per-sender reservation
makes fullness self-referential — see below.

## Mailboxes, cardinality, and lifecycle

A PMR operates mailboxes — both kinds, always
([`README.md`](README.md#what-is-an-atproto-pmr)). There is no capability
list and nothing to declare: a relay serves them or it is not a relay. What
*does* vary, and what this section is the normative detail for, is how each
kind is reached, how many of each a user has, and how grant issuance is
retired.

### How each is reached, and therefore how many there are

| mailbox kind | reached by | count |
|---|---|---|
| pair | resolving the recipient's DID through the canonical chain | exactly one |
| grant | the host carried in the grant itself | any number |

The routing difference is why the cardinalities differ. A grant carries its
own host and its address is derived under that host
(§[Grant address and put-tag derivation](#grant-address-and-put-tag-derivation)),
so a peer holding a grant reaches it without consulting anything else, and a
user may hold grants from several relays at once. A pair put has no such
carrier: the sender resolves the recipient's DID, and that resolution names
one relay.

That also makes the pair mailbox **the one thing here whose reachability
depends on something this specification does not define.** The last hop of
DID → DID document → PDS → PMR is
[out of scope](README.md#not-yet-specified), and until it points at a
deployment, that deployment's pair mailboxes receive nothing — while its
grant mailboxes work from the moment it vends one.

A **user-level block spans both kinds**, which is the split
[Blocked senders](#blocked-senders) already describes: a sender DID is
blocked on the pair mailbox, and a grant address is suppressed by closing
it. The two are not interchangeable, because a relay cannot map an address
back to a person.

### Retirement

Grants are the only thing a relay vends to third parties, so grant issuance
is the only thing whose retirement a peer can observe — and the only thing
with a lifecycle to publish:

| | states |
|---|---|
| grant issuance | `active` → `draining` → `absent` |

**A vended grant address is a live commitment**: peers hold it and will keep
putting to it, on a schedule the relay does not control. Withdrawing it
outright would silently strand mail those peers were told was deliverable —
the failure [the refusal rule](#delivery--peer-facing) exists to prevent. So
issuance stops and service continues:

- **`draining`**: a relay **MUST NOT** issue new grants — `POST
  /pmr/v1/grants` answers `409` — **MUST** continue accepting puts to
  addresses it has already vended, and **MUST** continue delivering them.
  The drain ends when the last outstanding grant expires.

A client whose relay is draining should **stop requesting new grants and
let the outstanding TTLs run**. Blanket-closing its addresses is worse than
doing nothing: a closed address a peer still holds is a dropped path, where
an expiring one is a path that peer was always going to have to replace.

The drain state a client observes is **per registration**, not deployment
wide: it ends when *that* registration's last grant expires, so two clients
of one draining deployment can correctly see `draining` and `absent` at the
same moment.

Pair mailboxes have no drain, because they vend nothing. A relay stops
receiving on them when the canonical chain stops pointing at it, and mail
already queued **MUST** remain deliverable to its owner.

## Resources

`{did}` is a URL-encoded DID. The authenticated identity determines *whose*
registration is addressed, so an owner's own resources are singular and
need no identifier in the path.

### Registration

| method | path | notes |
|---|---|---|
| `POST` | `/pmr/v1/registrations` | create: DID + declared anchor key (`COSE_Key`) + optionally a [Web Push subscription and content key](#push-delivery--web-push-optional). **Never a push token** |
| `GET` | `/pmr/v1/registration` | read own |
| `PATCH` | `/pmr/v1/registration` | mutable registration fields |
| `DELETE` | `/pmr/v1/registration` | deregister |

An Atproto PMR **MUST NOT** accept or store a platform push token. Push,
if the deployment cannot deliver directly, rides a Web Push subscription —
see [Push delivery](#push-delivery--web-push-optional).

**Registration is an identity record, not a mailbox one.** It is proof the
DID's controller chose this deployment, plus the key every later owner
request verifies against. A DID and its declared anchor key are required; a
push subscription is optional, and needed only where the deployment reaches the
device by pushing.

A component that is not a relay but needs the same record — a key
monitor, say (§[Monitoring](#monitoring--a-separate-component-not-a-relay-surface)) — **MUST NOT** define a second identity
mechanism. The `anchor` realm and this endpoint already establish
everything such a component needs, and a parallel mechanism would be a
second place for the trusted key to be wrong.

A registration lives while the anchor key stays in the DID's declaration.
An implementation SHOULD monitor that declaration, and when the declared key
disappears it SHOULD **pause** rather than tear down: stop acting on behalf
of the DID and continue monitoring that one DID's declaration to see
whether the key returns. A paused registration still **queues** all mail it
is sent — pair, request and grant alike — so nothing is lost while the key is
away, and unpausing changes nothing about what it holds.

A registration is **retired** only on a verified observation: the
declaration, as proven by a monitor (§[Monitoring](#monitoring--a-separate-component-not-a-relay-surface)),
names a different anchor key, or the record is verifiably absent from a live
repo. A repo-level state (deactivated, taken down, suspended) and an
observation the monitor could not verify only pause. A retired registration
is destroyed with its queued mail; the same anchor key may register again
later and gets a new registration.

Registrations under different anchor keys are unrelated. Nothing of one
(queued mail, blocks, grants, any other per-registration state) is visible to
or carried into another, so a device that registers a new key **MUST**
re-send its block set to the new registration. Registering a different anchor
key replaces the prior registration and its mail.

**Deregistration** (`DELETE /pmr/v1/registration`) destroys the registration
and **tombstones its anchor key**, identified by its RFC 9679 COSE Key
thumbprint. Mail for the destroyed registration is dropped, and that anchor
cannot register again. The tombstone covers that one key, not the DID:
another anchor key of the same DID may still register.

`POST /pmr/v1/registrations` answers `409` once the request verifies when the
declared anchor key is tombstoned. Terminal: no `Retry-After`; that key is
never accepted again; register a different anchor key.

`GET /pmr/v1/registration` also returns `st`: `"active"` or `"paused"` (a CBOR
text string), `"paused"` exactly while the registration is paused.

A relay **MUST** ignore a key it does not recognize in the
`POST /pmr/v1/registrations` body, so a client can send a newer or
deployment-specific field to a relay that lacks it. A client therefore MUST
NOT treat a create-body field as in effect until its defined acknowledgement
reflects it (`GET /pmr/v1/registration` unless the extension defines an explicit
create response acknowledgement). A field whose absence must be fatal cannot be added to this body:
it needs a capability in the [enabler document](#the-enabler-document) or a
new endpoint. The rule covers keys a relay does not recognize, never a
recognized key with the wrong type, which is a `400`.

### Bundled mailbox and monitor registration (v1)

`POST /pmr/v1/registrations` optionally carries a signed CBOR map:

```
{ existingMailboxFields..., bundle: { v: 1, monitor?: { pse: httpsURL, psk: bytes32, psi: uint8 } } }
```

Flat mailbox `pse`/`psk`/`psi`, deployment extensions (including `lr`) and
locator `l` keep their existing meanings. Mailbox and monitor subscriptions
are separate deliverer capabilities. `bundle` absent preserves the legacy
response and MUST NOT mutate the monitor. A recognized malformed bundle,
unsupported version or incomplete subscription returns `400` after authentication
and before either service writes. Monitor material, when present, requires an
HTTPS URL, exactly 32 content-key bytes and an integer key ID from 0 through 255.
Unknown keys are ignored. Body limits and indistinguishable `401` failures remain.
All fields are covered by the same request signature; no body DID/key overrides
the challenge subject or declared signing key.

Authenticate once: redeem one anchor nonce, resolve that subject's declared key
once, and verify the request once. Commit the mailbox first; mailbox failure
skips the monitor. Then attempt the monitor through an injected authenticated
internal hook, never a second HTTP request or nonce redemption. Core has no
monitor dependency. First monitor create uses the verified declared key;
an existing entry can rebind only when its stored key matches. A different
stored key cannot be overwritten under current PDS authority. Standalone
monitor old-key DELETE/rotation rules remain. Mailbox replacement or deletion
never deletes monitor state.

After mailbox commit the `201` body retains `l` and acknowledges:

```
{ l: nonemptyLocator, bundle: { v: 1, monitor: "accepted" | "unresolved" | "unavailable" } }
```

- `accepted`: monitor put completed. This does not prove push delivery, ingest
  settlement or receive readiness.
- `unresolved`: monitor attempt failed, including key mismatch, load or put
  failure. The response MUST NOT expose a detailed diagnosis, old key or raw
  store error, and MUST preserve the mailbox receipt.
- `unavailable`: monitor material was omitted or this deployment has no monitor
  hook. No monitor mutation was attempted.

No cross-store transaction, rollback, durable pending protocol or stronger
consistency is implied. In particular the monitor store's documented KV
stale-read window still applies. A lost response is ambiguous; retry with the
same subscription/key material and a fresh challenge. The monitor attempt has a
bounded wait after mailbox commit: five seconds by default in core, configurable
by the deployment. A deadline returns `201` with
the mailbox locator and monitor `unresolved`. It does not cancel the attempt or
assert the monitor was not saved; a late write may complete. Deployments with
request-scoped execution must retain the attempt through their background-work
mechanism (for example, Worker `waitUntil`). Late failure must be handled.
A pending put cannot be acknowledged as accepted before it completes.

For clients, a legacy `201` with valid `l` grants mailbox acceptance and means
monitor unsupported; do not retry unchanged capability indefinitely. A malformed
or unknown-version bundle response with valid `l` preserves mailbox acceptance
but leaves monitor unresolved. Unknown outcomes never mean accepted. An invalid
locator or non-`201` grants no new mailbox acceptance. A transport timeout with
no valid received locator likewise leaves mailbox acceptance ambiguous even
when a server deadline exists: retry the same subscription/key material with a
fresh challenge. Devices without monitor material can register the mailbox. No automatic standalone fallback is implied.

[Deterministic CBOR vectors](vectors/registration-bundle.json) provide legacy,
v1 request and all response outcomes. Hex is the executable fixture; diagnostic
values explain its contents without requiring a TypeScript serializer.

### Grants — the core capability

| method | path | notes |
|---|---|---|
| `POST` | `/pmr/v1/grants` | request N; returns `{key, address, expiry}` triples |
| `GET` | `/pmr/v1/grants` | list live grants |
| `PATCH` | `/pmr/v1/grants/{address}` | `{closed: true\|false}` — reversible |
| `DELETE` | `/pmr/v1/grants/{address}` | invalidate permanently |

State transitions are a `PATCH` on the resource rather than `…/close` and
`…/reopen` action endpoints.

A grant address is derived from key material the client also holds. **A
client MUST re-derive and verify each issued address rather than accepting
the server's word for it**, and MUST reject a grant whose address it
cannot reproduce. The server proposes; the client verifies.

### Grant address and put-tag derivation

**Normative.** `key` — the 32-byte symmetric secret a grant issues — is
the input to two domain-separated HMAC-SHA256 derivations, both run
locally by whichever side needs them and never transmitted:

```
address = HMAC-SHA256(authKey, "germ-pmr:grant-addr:v1" || host)
tag     = HMAC-SHA256(authKey, "germ-pmr:grant-put:v1" || addressString
                                || nonce || bodyDigest)
```

`address` is what [Grants](#grants--the-core-capability) requires the
client to re-derive and what routes a put globally, before any relay is
known. `tag` is what a [grant put](#the-grant-put-payload) carries to
prove possession of `authKey` without transmitting it on every request —
the relay verifies by recomputing, never by comparing bearer secrets.

The two labels are domain-separated from each other and from
[the pair-put type marker](#the-pair-put-payload): a value computed for
one purpose MUST NOT be reinterpretable as valid for another, even under a
key that happens to be reused across them. They are also deliberately
**not** germ-service's legacy v2 address scheme (`germ-addr:v1` /
`germ-put:v1`) — that scheme belongs to the anchor-key-indexed inbox this
specification retires, and giving the new one its own labels means an
`authKey` never accidentally validates against both.

Byte representations are fixed so an independent implementation
reproduces these exactly:

| field | representation |
|---|---|
| `host` | UTF-8 bytes of the relay's own hostname, unencoded |
| `addressString` | UTF-8 bytes of `address`'s **base64url string form**, unpadded (43 bytes for a 32-byte HMAC output) — not the raw bytes, and not the URL-percent-encoded path segment |
| `nonce` | UTF-8 bytes of the redeemed put-challenge's **string form** — the same value the challenge store keys on ([Freshness and replay](#freshness-and-replay)), not a byte-decoding of it |
| `bodyDigest` | the raw 32-byte SHA-256 digest of the exact message bytes carried in the put |

`addressString` and `bodyDigest` are fixed-length; `nonce`'s length
follows the deployment's own challenge byte length once base64url-encoded
— constant within a deployment, not mandated across them. That is not a
concatenation hazard: both sides always know each field's length
independently rather than recovering it by splitting the HMAC input back
apart, so a variable length here has nothing to make ambiguous.

**Known-answer test vectors** for both derivations, computed
independently of the reference implementation, are published alongside it
at `packages/core/test/grant.spec.ts` in this repository.

**Wire encoding of `address` itself**: the base64url string form,
unpadded — the same string used to build `addressString` above. Base64url
uses no characters requiring percent-encoding, so it is carried in the
`{key}` path segment (`POST /pmr/v1/inbox/grant:{address}/messages`)
unmodified, and in `PATCH`/`DELETE /pmr/v1/grants/{address}` the same way.

### Delivery — peer-facing

Both mailbox kinds are served on **one path**, distinguished by the key's
prefix:

| method | path | responses |
|---|---|---|
| `POST` | `/pmr/v1/inbox/{key}/messages` | see below, per kind |

`{key}` is:

| kind | key | example |
|---|---|---|
| pair | **the recipient's DID, verbatim** | `did:plc:alice` |
| grant | `grant:` + the base64url address | `grant:6cXk…` |

**Only the grant arm carries an added prefix, and that asymmetry is
deliberate.** A DID already begins with `did:` — that is what the DID scheme
is — so prefixing one would produce `did:did:plc:alice`, and stripping one
would hand routing an identifier that resolves to nobody. A grant address is
opaque base64url with no self-describing prefix of its own, so it is given
one. A relay MUST carry a DID key through unmodified and MUST strip only
`grant:`.

`did:grant:…` is not ambiguous: it begins with `did:`, so it is a DID whose
method is named `grant`, and it routes as a pair key. A relay MUST test the
`did:` prefix first.

A key matching neither prefix is **malformed**, and a relay SHOULD answer
`400`. This is decidable from the request path alone, before any lookup, so
it discloses nothing about what does or does not exist — the same condition
that makes the `400` below safe.

The two kinds share a path and nothing else: their authentication and their
permitted responses stay exactly as specified below and in
[the closure exception](#the-closure-exception). A **grant put MUST answer
`202` for every address-dependent outcome**, refusing only on the request's
own bytes. A **pair put** may additionally answer `429`, for the reasons
that follow.

For a pair put, the permitted responses are exhaustive:

- **`202 Accepted`** — for an admitted sender whose pair mailbox has room,
  for any other sender whose [request mailbox](#request-mailboxes) has room
  (including when the shared request quota keeps nothing), for a
  [blocked sender](#blocked-senders) whose synthetic state has room, and for
  a validly signed put whose recipient is unknown to this relay or is not
  the recipient the sender signed. A relay that implements the
  [sender hold](#the-sender-hold) also answers `202` for a put it holds, and
  for a repeat of one it holds.
- **`409 Conflict` with `Retry-After`** — when the relay cannot verify the
  sender: it holds no current, verifiable declaration for the sender DID, or
  the put's signature does not verify under the anchor key that declaration
  names, and, where the relay implements the sender hold, the hold does not
  verify it either. Nothing is stored.
- **`429 Too Many Requests` with `Retry-After`** — when *the sender's own*
  reservation is full (its pair mailbox's or its request mailbox's), or the
  sender's own hold is.
- **`400`** or **`413`**, under the conditions below, for a request refused
  on its own bytes.

Nothing else. A pair put MUST NOT disclose whether the recipient is active,
whether the sender was blocked, or whether the recipient exists in any
state other than one that would produce these answers. Where a `429` starts
MAY show which reservation the sender holds — a pair mailbox's or a
[request mailbox](#request-mailboxes)'s — and so whether admission admitted
it; admission rests on the recipient's public policy and graph, as policy
tiers do below.

**The `409` is a fact about the sender, not the recipient.** It is decided
after the sender's declaration is resolved and before any recipient lookup,
so it cannot vary with anything about the recipient. A sender whose
declaration the relay's monitor does not yet hold is the one case a relay
cannot tell from a forged put until it catches up; a
`409` says "not yet", and a sender that waits and retries is served. The two
causes — no usable declaration, and a signature that fails under the one the
relay holds — are deliberately not distinguished: a sender who has just
rotated its anchor key sees the same answer as one whose declaration has not
been observed, and both normally clear on their own (a relay with the
[sender hold](#the-sender-hold) bridges the first, while the monitor catches up). What the answer
reveals — whether this relay's monitor observes the sender's declaration —
the monitor already publishes per DID.

#### The sender hold

A relay MAY hold a put that fails verification under its monitor's snapshot,
so that a sender who has just published a new declaration is not refused
while the monitor catches up. The hold is decided on the sender alone, after
the request has passed its checks on its own bytes and before any recipient
lookup, so no answer it gives varies with the recipient. The rules, and what
the read of the sender's PDS may learn, are in
[trust model P5](trust-model.md#p5--sender-verification).

- A put that verifies under a declaration the monitor has settled and the
  snapshot does not yet show is delivered as if the snapshot had shown it.
- Otherwise a put that verifies under the declaration on the sender's PDS,
  when that is newer than the snapshot's and than any the monitor has
  settled, is held and answered `202`. A hold at its cap answers `429` with
  `Retry-After`. Anything else is `409`.
- A held put MUST NOT be stored in a mailbox. It is delivered, with the monitor's
  settled declaration as its evidence, when the monitor settles a declaration
  whose key verifies it. It is dropped when the monitor settles a declaration at
  least as new as the one it was held under whose key does not verify it,
  when it has waited ten minutes, or when the monitor stops tracking the DID.
  A delivered put meets the reservation its admission routes it to, as any
  put does; one that reservation refuses is dropped.

A `202` for a held put is therefore a promise to try, not to deliver: the put
may never be delivered (expiry, a further rotation, the monitor ceasing to track the DID, or a PDS that
withholds the record from the firehose). A sender that needs to know sends
again once its declaration has settled. The sender's own state decides all of
this, so the answer reveals nothing about the recipient.

A sender that receives `409` SHOULD retry after `Retry-After` with backoff.
A `409` that persists beyond the monitor's coverage lag (a stream gap plus
its resync) means this relay's monitor does not observe the sender's declaration (or the sender's
signing is wrong); the sender SHOULD surface that rather than retry forever.

`5xx` is reserved for genuine relay faults — a store the relay cannot reach
— and is never used for a state the sender can wait out.

Two narrow exceptions, and one shared condition is what keeps both safe:

- A **structurally malformed** request — an undecodable envelope, a
  non-canonical signature — MAY be refused with `400`.
- A payload **over the maximum the enabler document advertises** MAY be
  refused with `413 Content Too Large`.

Every such check MUST be evaluated **before any lookup at all**, so its
outcome is a function of the request bytes and the deployment's own
advertised limits alone. A sender already knows
whether their own request is well-formed and how large their own payload is,
and can read the limit it exceeded from a public document, so neither answer
tells them anything they did not supply or could not already fetch. An
implementation that cannot decide either without a lookup MUST answer `202`
(or, where the sender cannot be verified, `409`) instead.

**`413` is separated from `400` because the two are differently
actionable.** A `400` says the sender's encoder is wrong and the same bytes
will never be accepted; a `413` says only that this message is too big, and
a smaller one from the same encoder would be accepted. Folding the second
into the first leaves a sender unable to tell a bug from a size, and the
size cap is advertised precisely so that it can be respected rather than
discovered.

**Fullness is disclosable because senders are authenticated and each
sender's mailbox is reserved to them**: a full mailbox is a fact about the
sender's own reservation, revealing nothing about other senders and
nothing the sender could not already infer from silence. `429` +
`Retry-After` is that self-referential disclosure. Grant puts keep the
uniform-`202` contract because they have no authenticated identity to
reserve against.

**Fullness answers `429`, and a relay MUST NOT substitute `507`.**
`507 Insufficient Storage` is the more literal description of the condition
and is the wrong code, for a reason that has nothing to do with disclosure:
it is a `5xx`. Generic HTTP stacks, proxies, and CDNs treat `5xx` as an
origin failure and retry it by default, often immediately and with no
regard for `Retry-After`. That converts a condition the sender is supposed
to back off from into one their transport retries at once, against the one
mailbox already known to be full — and the retry is invisible to the
application that would otherwise have honoured the delay. The condition is
also not a server fault in the sense `5xx` denotes: the reservation is the
sender's own, and it is full because of what the sender put in it. `429` is
a `4xx`, takes `Retry-After` natively, and is what every client and
intermediary already treats as "your quota — wait."

**The real path refuses when full; it MUST NOT accept and evict.** A pair
mailbox at capacity rejects the put and tells the sender: this does not
silently destroy mail the sender was told had been accepted, a refusal is
actionable where a silent eviction is not, and it makes the per-sender
quota self-limiting, since a sender who floods locks out only themselves.
The recipient keeps the *oldest* N messages from a flooding sender rather
than the newest, since first contact is what these mailboxes are for.

**Sender authentication is REQUIRED for pair puts.** A pair mailbox is
indexed by sender DID, so a put is already a claim of identity, and
accepting that claim unauthenticated is an impersonation and
denial-of-service surface on the (sender, recipient) relationship. Closure
does not depend on anonymous puts — it is preserved by uniform acceptance.

**No open DMs.** A pair mailbox MUST come into being only from something
the recipient controls — their follow graph or their declared messaging
policy, applied by [receive-time admission](#receive-time-admission). An
implementation MUST NOT open a pair mailbox on a sender's request, and a
sender's own declaration never opens one. Which recipient-side sources a
deployment honors is implementation-defined; that admission is
recipient-side is not. A sender with no pair mailbox is not refused: see
[request mailboxes](#request-mailboxes).

A deployment MAY apply policy tiers to pair mailboxes — for example
permitting attachments or larger limits from mutuals. Tiers being
observable to the sender is acceptable: mutual status is public atproto
state, so the tier reveals nothing a sender could not compute. A tier
resting on an aggregation means trusting an appview for an authorization
decision; see
[`trust-model.md`](trust-model.md#the-clients-fetch-posture).

#### Receive-time admission

A relay that can evaluate its recipient's messaging policy SHOULD judge each
pair put when it arrives: does the recipient accept this sender? The verdict
comes from the recipient's declared allow policies, social graph and blocks,
as for the [can-message verdict](#can-message-verdict) with the put's signed
sender as sender and the recipient as recipient. A put the policy admits is
delivered to the sender's pair mailbox, opened if none is held, and one it
refuses or cannot yet decide goes to the sender's
[request mailbox](#request-mailboxes). A put from a sender the recipient
blocks is handled as from a [blocked sender](#blocked-senders). A relay with
no admission source opens no pair mailbox: a non-blocked put goes to a
request mailbox unless the sender already holds a pair mailbox an earlier
admission opened.

Admission is per put: every put is judged, whether or not the sender already
holds a pair mailbox, and mail already accepted is not re-judged when the
recipient's graph later changes, except that a Bsky block clears it. On a
yes, the sender's request entries move into the pair mailbox as
[request mailboxes](#request-mailboxes) describe. The verdict never changes
the response vocabulary: every outcome is a `202` or the `429` of a full
reservation. A relay that cannot read a verdict in time treats it as
undecided; it MUST NOT answer `5xx` for that. Grant puts name no sender and
are never adjudicated.

A relay MUST NOT admit senders under a policy that admits strangers (such as
`open`) until it bounds what an admitted sender can cost the recipient —
mailbox depth and push wakes — as a request mailbox does. A put that only
such a policy admits goes to a request mailbox.

### The grant-put payload

**PROVISIONAL BODY SHAPE**, as with the challenge mint: concrete CBOR
schemas are tracked separately. The shape below is the minimum that
expresses the three fields a grant put needs, chosen so that settling the
schema later is a decode change rather than a redesign:

```
{ "n": nonce, "t": tag, "m": message }
```

`nonce` is a challenge redeemed from the **grantPut realm**
([Realms](#realms)), bound to this address (`s` = `address` at mint time
— `POST /pmr/v1/challenges` with `{"r": "grantPut", "s": address}`), the
same mechanism as any other realm. `tag` and `message`'s digest are
computed as in
[Grant address and put-tag derivation](#grant-address-and-put-tag-derivation).

**Why no per-sender anti-replay nonce, unlike a pair put.** Grant
addresses carry steady-state traffic on an already-established session
([`trust-model.md`](trust-model.md#p6--anti-replay-on-pre-session-puts)),
and forging or replaying a message into an established session is a
session-layer property, not a relay one — the residual there is already
"none." The put-challenge's job is narrower: proving freshness and
possession of `authKey`, not sequencing application content. What a relay
still owes against replay is what [Freshness and replay](#freshness-and-replay)
already states for every challenge-reachable operation — **puts are
deduplicated per mailbox** — which is sufficient here because the relay
records `bodyDigest` as the put's anti-replay nonce in the grant mailbox, so
a replay of the same `message` within the challenge TTL is recognized.

**The response contract is stricter than a pair put's, not just
uniform.** A pair put resolves and verifies before answering, and
achieves uniformity by answering `202` on every recipient-dependent branch (a `409` or `429` is about the sender alone). A grant put has no
self-referential disclosure to permit at all, so it goes further: **no
address-dependent step runs before the response.** The only synchronous,
pre-response work is refusing a request on its own bytes — an undecodable
body with `400`, a payload over the advertised maximum with `413` — decided
from the request bytes and advertised limits alone, exactly as a pair put's
are. Address resolution,
challenge redemption, tag verification, storage, and delivery all run
strictly after the `202`.

### The pair-put payload

A **`COSE_Sign1`** ([RFC 9052](https://www.rfc-editor.org/rfc/rfc9052.html))
signed by the sender's declared anchor key, for the same reason RFC 9421
governs requests: the `Sig_structure` canonicalization is specified with
test vectors. It composes with what is already adopted here — `COSE_Key`,
RFC 9679 thumbprints, deterministic CBOR — and EdDSA is a registered COSE
algorithm, so Ed25519 anchor keys work unchanged.

**Protected headers**, all covered by the signature and all readable by the
relay without touching the body:

| header | why it is signed |
|---|---|
| `alg` (EdDSA) | pinned by the verifier to the algorithm the sender's *declared* key type implies, never trusted from the message |
| `kid` — the RFC 9679 thumbprint of the sender's anchor key | diagnostic, not authority (see below); makes a rotation legible rather than an unexplained failure |
| sender DID | the identity claim, and the DID whose declaration verification resolves |
| **recipient DID** | binds the message to its destination |
| type marker **+ format version** | domain separation *and* version separation: an anchor signature over a v1 pair put MUST NOT verify as a registration, a session frame, or a v2 pair put |
| anti-replay nonce | pre-session freshness — see [Anti-replay](#anti-replay) |

**Payload**: the sealed message, opaque at this layer. The relay never
parses it and this format does not constrain it.

#### The verification algorithm

In order, no step optional:

1. Take the **sender DID from the signed headers** — never from the
   relay's routing hint, which the trust model does not trust.
2. Resolve that DID → declaration → anchor key, **CAR-verified**
   ([trust](trust-model.md#p2--relayed-repo-records-are-car)). The relay
   verifies a CAR the key monitor holds — the commit signature under the DID
   document's signing key, and the record's path through the commit's
   tree. It does not deliver on a declaration taken from the sender's PDS.
   The PDS is read in two cases: a lapsed snapshot, checked for change only,
   and, for the [sender hold](#the-sender-hold), a put that failed under the
   snapshot, whose verification under the PDS's declaration admits it to wait
   for the monitor and never delivers it
   ([trust model P5](trust-model.md#p5--sender-verification)). A sender whose
   declaration cannot be so resolved, and whom the hold does not admit, gets
   `409`.
3. Verify the `COSE_Sign1` against **that** key — the declaration's, not
   any key or thumbprint carried in the message.
4. Confirm the signed recipient DID is this recipient, and that the nonce
   is unseen.

`kid` participates in **none** of the trust. A verifier that checks the
signature against a key it took from the message reproduces the gap this
algorithm closes: an attacker signs their own payload with their own key
and claims any DID they like. The thumbprint cannot be verified against —
there is nothing there to check a signature with — so it closes that path
and makes rotation diagnosable (a mismatch says "signed under a different
key of theirs"). The guarantee is step 3, not the header.

The same distinction applies to devices, not just relays. Self-
authentication establishes only *"this payload was signed by whoever holds
key A"*; it does not bind A to DID X. That binding comes only from X's
declaration, CAR-verified. The chain is payload → anchor key → declaration
→ DID, and no link is optional.

#### Why the recipient DID must be signed

Without it, a put captured at Alice's relay replays at Carol's and
verifies: valid signature, real sender, nothing saying where it was meant
to go. Routing carries the recipient DID in the path, but the path is not
signed — the RFC 9421 request signature dies at the relay, so the only
durable binding is inside the payload. A verifier MUST reject a payload
whose signed recipient DID is not the recipient it is being delivered to.

#### Anti-replay

**Anti-replay is REQUIRED, not optional.** The pair mailbox exists for
first contact and recovery — states with no session layer yet — so this
signature is the entire replay boundary, with no session sequence number
behind it.

**Message-id dedup is not a substitute.** Dedup by identifier holds only
while the queued message lives, so once a message drains, is acked, or
reaches its retention expiry, the identical signed bytes replay as a fresh
handshake, and a captured first-contact put could be re-delivered
indefinitely.

The payload therefore carries a nonce, and the recipient records the
nonces it has seen per sender until a session with that sender supersedes
the handshake, at which point the seen-set can be dropped.

An expiry window short enough to bound replay is too short for recovery,
which is legitimately long-delayed (a device offline for an extended
period); one long enough for recovery leaves replay open just as long.
Scoping to the pre-session handshake resolves this. A plain freshness
window MUST NOT be substituted for the nonce.

A held put's nonce is recorded when the put is released, because only then is
it stored. While the put is held, a repeat of its nonce from the same sender
is absorbed (answered `202`, held once). The hold's check is keyed by
sender alone, across recipients, coarser than the per-recipient seen set,
which is the only check at release.

Nonce width and seen-set retention are [not yet specified](#not-yet-specified).

#### Malleability

Ed25519 signatures are malleable — a non-canonical `S` is different bytes
— so deriving the identifier from the signed envelope would let a malleated copy
slip past dedup. Two requirements, and either alone is insufficient:

- Derive the identifier over the **stable message identity** (the sealed
  payload), never over the signature bytes.
- **Reject non-canonical signatures**
  ([RFC 8032 §5.1.7](https://www.rfc-editor.org/rfc/rfc8032.html#section-5.1.7)).

### Blocked senders

Blocking a sender is reversible — the pair-mailbox counterpart of
close/reopen on a grant address. A blocked sender MUST NOT be able to
distinguish being blocked from being unanswered.

The following are normative:

1. **Synthetic.** The behavior presented to a blocked sender MUST be
   generated **independently of the recipient's actual activity**. It MUST
   NOT mirror, sample, or derive from the recipient's real reads, drains,
   or presence.
2. **No storage.** The relay MUST NOT store the message bytes of a put from
   a blocked sender.
3. **No delivery.** The put MUST NOT produce a queue entry, a socket frame,
   a push, or any other signal to the recipient's devices.
4. **Timing and shape parity.** The response MUST match the real path: the
   same sender verification runs, nothing returns early, the response is
   produced by the same code path, and storage effects sit after the
   response on both paths. A path that skips work answers faster, and the
   speed difference is itself an oracle.
5. **Same response vocabulary.** A blocked sender sees only `202` and
   `429` + `Retry-After`, on the same terms as
   [any pair put](#delivery--peer-facing). Any quota state a deployment
   discloses to real senders MUST also be produced, consistently, for
   blocked ones — including the depth of the reservation the sender would
   reach unblocked: a pair mailbox's for a put admission admits, a
   [request mailbox](#request-mailboxes)'s otherwise.

The concrete synthetic behavior is implementation-defined and SHOULD NOT
be published: a published simulation is a fingerprint an attacker can test
a relay against. Implementations are free to change it over time,
including stochastically, and two conforming relays are not expected to
behave alike.

Nothing in the above requires scheduled work. A conforming implementation
can hold the synthetic state as a small per-sender record and evaluate it
at the moment a put arrives.

The tradeoff: the simulation prioritizes not leaking the recipient's real
activity over perfectly concealing the block. A real mailbox's
fill-and-drain reflects the recipient's actual reading — that is inherent
in disclosing fullness at all — and a blocked sender is exactly the party
that feed must be cut off from. Mirroring the recipient's true behavior
would conceal the block while continuing to leak their activity. The
accepted residual is that a sender who was measuring cadence before the
block may notice the transition from real to synthetic. A second residual:
while a recipient's shared [request quota](#request-mailboxes) is full, a
non-admitted sender's puts keep nothing and so never reach a `429`, which a
blocked sender's synthetic state would; a sender that sees `202` well past
the request depth learns it is not blocked, never that it is.

| method | path | notes |
|---|---|---|
| `GET` | `/pmr/v1/blocks` | blocked sender DIDs in `b`; those the relay mirrored from Bsky also in `bs` |
| `PUT` | `/pmr/v1/blocks/{did}` | block |
| `DELETE` | `/pmr/v1/blocks/{did}` | unblock; reversible by construction |

A full, user-level block covers both mailbox kinds. This endpoint is the
pair-mailbox half, keyed by sender DID; the grant half is
`PATCH /pmr/v1/grants/{address}` with `{closed: true}`, equally reversible
([Grants](#grants--the-core-capability)).

**A relay can suppress either kind.** What it cannot do is map a grant
address back to a sender, because a grant put names nobody — that is the
whole point of a grant address. So a *person*-level block is a client-side
composite for want of a **mapping**, not for want of a capability: the
device blocks the DID here *and* closes the grant addresses it vended to
that peer, because only the device knows which addresses those are. A
relay implementer should not attempt to synthesize the second half;
inventing it would require exactly the sender-to-address mapping grants
exist to prevent.

**Bsky blocks.** A relay that indexes its recipient's Bsky blocks MUST treat
a sender the recipient blocks on Bsky as blocked: it clears the sender's
queued and request-mailbox messages and handles later puts on the synthetic
path. It applies a block it sees at accept immediately, and one made since no
later than the next catch-up (socket drain, first page of the message
catch-up, first page of the request listing). A relay MUST NOT lift a block because it no longer sees the
Bsky block, or because a verdict admits the sender: neither proves the recipient unblocked.
Only a device unblock lifts a block, whoever set it. A device block takes a
mirrored one over, and a device unblock holds only until the relay next sees
the Bsky block, at the sender's next put or the catch-up after it (a put the
verdict does not block leaves a request entry or a pair-mailbox entry, which the
next sync re-blocks). `bs` can therefore hold senders the recipient has
since unblocked on Bsky; the device compares `bs` with its own
`app.bsky.graph.block` records (the summary's block list is a hint of the
same kind) and lifts a stale entry with `DELETE /pmr/v1/blocks/{did}`.
`GET /pmr/v1/blocks` lists all
blocked senders in `b` and those the relay has mirrored from Bsky in `bs`
(the summary's block list is the owner's full list); a client
republishing its block list to a new relay publishes only its own. The first
put after a Bsky block may take measurably longer while the relay clears
state; the block record is public, so this reveals nothing the sender cannot
read. Messages delivered or pushed before the relay saw the block are not
recalled; the device removes them using the summary's block list.

Blocks do not need to migrate when a user changes relays. The client holds
the block list durably and publishes it to a new relay as part of bringing
that relay up to speed, and a new relay is not reachable until the client
publishes it. Grants need nothing at all — a relay change leaves the old
addresses behind entirely, so that half of a composite block fails closed.

### Request mailboxes

**A sender with no pair mailbox MUST NOT be refused for that reason.** The
case is often session recovery rather than a stranger knocking: a DID the
device knows and permits but the relay's admission does not, because the
relationship formed on another device, while offline, or before a restore.
Refusing would break recovery in precisely the situation DID addressing
exists for.

A pair put from a sender that is not [blocked](#blocked-senders) and that
[receive-time admission](#receive-time-admission) does not admit — the
policy refuses the sender, cannot decide in time, or the relay has no
admission source at all — is accepted into that sender's **request
mailbox**. A request mailbox is keyed by the sender DID, like a pair
mailbox, and differs from one in what it costs the recipient:

| | pair mailbox | request mailbox |
|---|---|---|
| comes from | the recipient's admission | any non-blocked sender |
| depth | the per-sender reservation | a smaller per-sender reservation |
| storage | per sender | per sender, and one byte quota shared by all of a recipient's request mailboxes, counting retained proof bytes |
| wakes the device | live `#delivery` and push | **never** |
| catch-up | `GET /pmr/v1/messages`, reconnect-drain | `GET /pmr/v1/requests`, by DID |
| attachments | as the deployment serves them | **none** |

**Full is answered as for any reservation.** A request mailbox at its depth
refuses the put with `429` and `Retry-After`, drawn from the same
distribution as a full pair mailbox's and a blocked sender's, and keeps its
oldest entries; it MUST NOT accept and evict. When the shared quota cannot
hold the entry — its bytes plus any proof bytes it would newly retain — the
put is answered `202` and nothing is kept: no entry, no proof, no body. The
shared quota is the recipient's state, not the sender's reservation, so no
refusal may turn on it.

**A request mailbox MUST NOT wake the device.** Its puts produce no
`#delivery` frame, no push and no events-socket notice, and its entries
appear neither in `GET /pmr/v1/messages` (`ms` or `gs`) nor in
reconnect-drain. Any notice per arrival would let anyone who can mint a DID
ring a stranger's phone at will; the device reads request mailboxes when it
chooses to.

**The device judges by DID before it downloads.**

| method | path | notes |
|---|---|---|
| `GET` | `/pmr/v1/requests?cursor=` | list request mailboxes — **DIDs and entry ids, never bodies** |
| `GET` | `/pmr/v1/messages/{k}/{id}` | fetch one request entry, as for any queued message ([Fetching one message by reference](#fetching-one-message-by-reference)) |
| `POST` | `/pmr/v1/messages/acks` | remove request entries, as for any queued message |

A listing page is the CBOR map `{rq, n}`. `rq` is an array of
`{k, id}`, one per request mailbox: `k` the sender DID and `id` the array of
its entry ids, oldest first; the mailbox's count is `id`'s length. `n` is the
cursor for the next page, or `null` past the last; a page MAY hold fewer
rows than the deployment's page size, or none, while `n` is non-null, and a
client MUST keep paging on `n`. A listing carries no relay verdict or reason:
admission is routing advice ([P8](trust-model.md#p8--the-relays-verdict-is-a-hint)),
and the device keeps the final say. The first page (no `cursor`) is a
catch-up point for Bsky blocks ([Blocked senders](#blocked-senders)).

The device fetches the bodies of the senders it chooses, one entry at a
time, and drops a sender it does not want by acking that sender's entry ids
without fetching them: `{a: [{k, id}…]}` with `k` the sender DID and no `g`. Acks of request entries follow the
[generation rule](#the-events-socket) of any ack: an echoed current `g` or no
`g` removes the entry, a stale `g` is a no-op; a drop from the listing omits
`g`, since rows carry none. A device that wants no further mail from a sender
[blocks](#blocked-senders) it. A fetched request entry has the same shape as any other
(`{k, id, m}`, plus `sd`/`dc`/`g` when present), and its proof is served by
`GET /pmr/v1/pair-evidence/{senderDID}` while the entry is held.

**A request mailbox has no lifetime of its own.** It exists while it holds
at least one entry and not otherwise; an empty request mailbox is not
listed and leaves nothing behind. Entries leave by ack, by moving into a
pair mailbox on admission, by a block, by a sender key change, or when the
retention that governs their bodies expires. An entry's body can expire
before the entry leaves, so a listed id MAY miss on fetch with the usual
`404`; the device acks it to drop it. A sender whose last entry has left is
judged afresh on its next put.

**Admission moves entries.** When admission admits a later put from a
sender holding request entries, those entries move into the sender's pair
mailbox ahead of the new put, oldest first, as far as the pair mailbox's
capacity allows; the rest stay in the request mailbox. Moved entries are
delivered as the admitted put is. A move keeps each entry's id, body and
fields. One sender can hold a pair mailbox and a request mailbox at once,
since admission is per put; a message id names one entry in exactly one of
them, and the listing shows only the request entries.

**A verdict that turns `yes` with no put moves entries too.** That happens
when the recipient's graph becomes served, so `block-unknown` and
`graph-incomplete` resolve; when the recipient follows the sender; or when
the recipient's declaration changes to a policy that admits the sender. A
relay SHOULD then re-judge the senders held for that recipient and move each
admitted sender's entries the same way, live and with one push per sender,
rather than leave them until the sender's next put or the device's next
drain. It MUST NOT move an entry before its body can be fetched: a device
that is told of an entry it cannot fetch drops it. The wake is the
admission's, never the request entry's: a sender the recipient does not
admit still never wakes the device.

**Request mailboxes take no attachments.** A put to a request mailbox
carries the message alone.

This is safe to drain because the device verifies senders itself: the
relay's routing is a hint, since it cannot see the device's own contacts,
and an attacker filling request mailboxes cannot impersonate a permitted
DID, so the device's choice rests on cryptography rather than a relay
decision.

Request-mailbox depth and the shared quota are
[implementation-defined](#limits-are-implementation-defined).

### Delivery — owner-facing

| method | path | notes |
|---|---|---|
| `GET` | `/pmr/v1/messages?cursor=` | catch-up after being away |
| `GET` | `/pmr/v1/messages/{k}/{id}` | fetch one queued message by reference, pair-mailbox, request-mailbox or grant; does not ack |
| `POST` | `/pmr/v1/messages/acks` | batch ack of any queued message, request entries included; idempotent, up to the enabler document's limit |
| `GET` | `/pmr/v1/requests?cursor=` | list [request mailboxes](#request-mailboxes) by DID and entry ids |
| `GET` | `/pmr/v1/pair-evidence/{senderDID}?cid=` | fetch the selected proof for a pair-mailbox generation or a held request entry |
| `GET` | `/pmr/v1/events` | `Upgrade: websocket` — capabilities, delivery and acks |

Acks are idempotent: a repeated ack for an already-removed message MUST
succeed rather than error, because the client's ack path retries.

#### Fetching one message by reference

`GET /pmr/v1/messages/{k}/{id}` returns the one queued message `id` in mailbox `k`. It is owner-authenticated like the rest of this surface, and is how a device resolves a reference push ([The sealed payload](#the-sealed-payload)) without draining every mailbox. `k` and `id` are each exactly one percent-encoded path segment, decoded once. A request with any other number of segments, an empty or undecodable segment, or a `k` matching neither mailbox-key form ([Delivery — peer-facing](#delivery--peer-facing)) MUST be refused `400` before any lookup.

The message may sit in a pair mailbox, a [request mailbox](#request-mailboxes) or a grant mailbox; `k` is the same sender DID or grant address either way. A hit returns `200` with a CBOR map shaped exactly as a `GET /pmr/v1/messages` page entry: `{k, id, m}`, plus `sd`/`dc`/`g` when present. Reading does not acknowledge; the message stays queued until acked through `POST /pmr/v1/messages/acks`. Like a full-form push, a fetch does not wait for the relay to see the owner's Bsky blocks; the next catch-up applies them.

Every miss MUST get the identical response — `404`, an empty body, and the same headers apart from `Germ-Next-Challenge` — whether the mailbox does not exist, the message never existed, was already acked, or is no longer retained. A client cannot, and need not, tell these apart. Neither a hit nor a miss may be cached.

A server MAY rate-limit this route per registration, answering `429` with `Retry-After`.

Devices need not recompute admission; it is routing advice, not authority
([P8](trust-model.md#p8--the-relays-verdict-is-a-hint)). Mail on a pair
mailbox is from a sender the relay admitted under the recipient's policy at
that put or a later one; the request listing holds the senders it did not
admit, with no reason given. A Bsky-blocked
sender's mail stops appearing in catch-up once the relay has seen the block,
and earlier deliveries are cleared on the device using the summary's block list.

`GET /pmr/v1/messages` returns `gs`, an array of `{k, g}` entries for
pair-mailbox generations, including mailboxes with no queued messages.
Request-only senders never appear in `gs`. Clients use these descriptors
to detect replacement generations during catch-up. A proof read returns CBOR
`{sd, dc, g, car}` and is scoped to the authenticated owner; an expired or
unknown CID returns 404.

On the events socket, a generation is learned from a delivery carrying `g`.
When a rotation has no delivery to send, the client learns the new generation
on its next REST catch-up through `gs`; the relay sends no separate state frame.

A pair-mailbox delivery MAY carry the relay's **evidence locator**: `sd`, the
sender DID, `dc`, the selected declaration record CID, and `g`, the opaque
pair-mailbox generation. `dc` identifies one shared proof selected for the
sender-specific mailbox generation; it is neither authority nor a claim that
the latest declaration CID is unchanged. The owner may fetch that proof from
`/pmr/v1/pair-evidence/{senderDID}?cid=<dc>`. A device MUST independently
verify the CAR's CID, DID, controller, path and declaration self-binding, and
must authenticate the message under the resulting key before acting on it.
CID is a locator, never authority; see
[`trust-model.md`](trust-model.md#p8--the-relays-verdict-is-a-hint).

`dc` is the record CID, not the commit's: CIDv1, dag-cbor (`0x71`),
sha2-256, rendered as a CBOR text string in multibase base32 lower-case
unpadded — `b` followed by the RFC 4648 §6 base32 alphabet rendered lower-case and unpadded (multibase `b`),
of `01 71 12 20 ‖ <32-byte SHA-256 of the record block>` (so it begins
`bafyrei`). `sd`, `dc`, and `g` are present together for generation-aware
pair deliveries. Legacy rows may omit `g`; grant deliveries omit all three.
The same fields appear in `#delivery`, a `GET /pmr/v1/messages` entry, and a
full-form push.

A client MUST ignore a key it does not recognize in a delivered entry: in
`#delivery`, in a `GET /pmr/v1/messages` entry, and in a push's sealed
payload. This lets a deployment add fields of its own, which this
specification does not define. A device never lets such a field stand in for
its own verification of `m`.

#### Catch-up cursor

`GET /pmr/v1/messages?cursor=` pages through mailboxes. The `cursor` is a
position in mailbox-key order, not an offset: it is stable under concurrent
acks and under mailboxes emptying or filling, so acking what a page returned
never changes which mailboxes the next page names. A page MAY be empty while
`n` (the next cursor) is non-null — a stretch of mailboxes can empty between
pages — so a client pages until `n` is null. A message appended to a mailbox
the pass has already moved past arrives by live delivery or push, or on the
next catch-up pass.

### The events socket

`GET /pmr/v1/events` upgrades to a WebSocket, authenticated the same way as
any other owner request: an RFC 9421 signature over the upgrade request
itself, verified once, at handshake. The connection IS the authenticated
channel from then on — there is no per-frame re-authentication.

**Frames are two concatenated top-level canonical CBOR values — a header
immediately followed by a body, no length prefix** — reaching for atproto's
`subscribeRepos` framing rather than inventing one: a PDS operator already
implements it, and reusing it keeps canonicalization and framing pinned by
someone else's spec rather than this document's own invention.

```
header = { "op": 1, "t": "#<type>" }
body   = { ... type-specific fields ... }
```

| `t` | direction | body | notes |
|---|---|---|---|
| `#capabilities` | server → client | `{gr, pg?}` | the grant lifecycle effective *for this registration* and optional pair-generation support |
| `#delivery` | server → client | `{k, id, m, sd?, dc?, g?}` | one queued message. `k` is the mailbox key (a DID or a grant address — the socket does not distinguish them), `id` the messageId, `m` the message bytes. Pair-generation-aware deliveries carry `g`; pair proof fields `sd`/`dc` appear together |
| `#ack` | client → server | `{k, id, g?}` | acknowledges one message. A client that received `g` SHOULD echo it; a supplied stale generation is a no-op. Missing `g` remains a legacy ack and removes the matching message ID |
| `#caughtUp` | server → client | `{}` | unconditional "you are live now", so a client has a definite end to its connect-time backlog |
| `#summary` | server → client | `{}` | a hint that this owner's social graph or [summary](#summary) inputs may have changed. Never a backlog frame; see [`#summary` (graph-change hint)](#summary-graph-change-hint) |

**A client MUST ignore a frame whose `t` it does not recognize** and keep
the connection open. New frame types are added without a version change, so
a client that closed on, or failed over, an unknown type would break the
first time a relay started sending one.

**Ordering on connect, among the connect-time backlog frames: `#capabilities`
first, then every queued message, oldest mailbox first, then `#caughtUp`,
always.** `#capabilities` leads because it frames how to read everything
after it. [Request mailboxes](#request-mailboxes) contribute no frame: the
device reads them by `GET /pmr/v1/requests` when it chooses to.

**A live `#delivery` MAY interleave anywhere after `#capabilities`,
including mid-backlog.** Only
`#capabilities`-first is an ordering guarantee against the *entire*
connection; the backlog ordering above is a guarantee among the backlog
frames themselves, not a promise that nothing else arrives between them. A
message newly delivered while a connect-time drain is still in flight is not
required to wait for `#caughtUp` — see the redelivery note below for why an
early or duplicate arrival is still safe to act on.

#### `#summary` (graph-change hint)

```
{}
```

Server → client, with an empty body. It says that something this owner's
social graph or [summary](#summary) reads from may have changed. For
example, an account they follow or that follows them may have started or
stopped holding a declaration, published a new one, or followed or
unfollowed them. The examples are illustrative, not the set of changes a
relay watches, and a relay need not send a frame for every change. The frame
names neither the account nor the change. A device answers by refreshing its view
of the owner's graph and reading the summary again, naming its token, so a
change it already holds costs it one empty delta.

It is a hint, not a stream:

- A relay **MAY** send it when nothing the device can see has changed, and
  **MAY** coalesce several changes into one frame or delay it briefly.
- It is **never part of the connect-time backlog**. Like a live
  `#delivery`, it **MAY** arrive anywhere after `#capabilities`.
- **A client MUST NOT rely on it for completeness.** It reaches only
  sockets that are open when the change is noticed, and a relay may drop
  it. A client that needs a current graph reads it on connect or on
  foreground regardless, and treats `#summary` only as a prompt to read
  again sooner.

#### `#capabilities`

```
{ "gr": "active" | "draining" | "absent", "pg"?: true }
```

`pg: true` advertises that pair deliveries may include `g`. It does not
require client opt-in. Clients that do not recognize `g` continue to ack by
message ID; clients that do recognize it SHOULD echo the received generation
so a delayed acknowledgement cannot remove a replacement-generation entry.
The relay does not send a separate generation frame.

A relay **MUST** send it first on connect, and **SHOULD** send it again
unsolicited when the state changes, so a long-lived connection learns of a
transition without reconnecting.

`SHOULD` rather than `MUST` because not every transition is something a
relay observes. A grant lapsing passively wakes nothing; a deployment-wide
policy change usually drops connections anyway, and clients learn on
reconnect. **A client MUST NOT treat the absence of a frame as evidence
that nothing changed** — the frame is a prompt, and the enabler document
plus the next connect are the ground truth.

It reports the state **effective for this registration**, not deployment
policy in the abstract. The distinction matters during a drain: the drain
ends per-user, when *that* user's last outstanding grant expires, so two
clients of the same deployment can legitimately see `draining` and `absent`
at the same moment.

What a client should expect from each state:

| state | expect |
|---|---|
| `active` | `#delivery` for grant addresses; `POST /pmr/v1/grants` issues normally |
| `draining` | `#delivery` for grant addresses still; `POST /pmr/v1/grants` answers `409` |
| `absent` | no new grants, and nothing further for grant addresses |

`#delivery` for pair mailboxes is unconditional — a relay
operates pair mailboxes in every state above, so there is nothing to
report and nothing for a client to switch on.

**`#caughtUp` and `gr: "draining"` are unrelated despite the similar
words.** `#caughtUp` says the connect-time backlog is finished, and arrives
on every connection. `draining` says the deployment has stopped vending
grants and is serving out the ones it already issued
(§[Retirement](#retirement)). A client that conflates them will think a
healthy relay is being retired.

**New messages MUST be pushed to an attached connection as they arrive**,
not held for the next reconnect — this is what makes it a *live* channel
rather than a fancier `GET /pmr/v1/messages`. A relay MAY choose to also
buffer and coalesce delivery under load; it MUST NOT silently drop it,
since an unacked message already persists in its mailbox until acked or
retained-out, and a client that never receives the live push still
recovers it on its next reconnect-drain.

A client MAY receive the same `#delivery` more than once on a
connection — a live push can race the connect-time drain, since the drain
reads the mailbox independently of whatever arrives live in the meantime. A
client MUST treat `(k, id)` as the identity of a message rather than
assuming at-most-once delivery. Redelivery is already safe: `id` is stable for a
given destination and bytes, and acks are idempotent.

**This is deliberately not a durable, resumable event log with a sequence
cursor**, unlike atproto's own ephemeral commit stream. A message here
stays durable in its mailbox queue until acked, so reconnecting and
draining again recovers everything a log-and-cursor would, without
needing one — the mailbox queue already IS the resume mechanism. A relay
MAY still include a per-connection sequence number in `#delivery`
headers for gap/reorder detection within one live connection; it is not
meaningful across reconnects and MUST NOT be treated as a cursor.

### Attachments

| method | path | notes |
|---|---|---|
| `POST` | `/pmr/v1/attachments` | upload |
| `GET` | `/pmr/v1/attachments/{digest}` | fetch — **standard `Range` header** for resumable segment reads |
| `GET` | `/pmr/v1/attachments` | list, for post-restore reconciliation |
| `DELETE` | `/pmr/v1/attachments/{digest}` | ack/dispose; idempotent, and identical whether consumed or discarded |

Ranged reads are REQUIRED: a client resuming an interrupted transfer picks
up at a segment boundary.

A deployment that serves a mailbox capability serves attachments for it, and
publishes the peer-visible size cap as `attachmentMaxBytes` on that mailbox's
enabler entry (above) — advertised, so an over-size upload MAY be refused
`413` rather than folded into the uniform `202`, exactly as
`messageMaxBytes` governs a message put. Budget and retention are not
peer-visible and are not published (see "Limits are implementation-defined").

A [request mailbox](#request-mailboxes) takes no attachments.

### Records are CAR, wherever they are relayed

**Repo records MUST be exchanged as CAR** — the signed commit plus the
inclusion proof — never as JSON. Aggregations (follow counts, feeds, a
derived mutuals verdict) are CBOR and carry no authenticity claim; a
consumer MUST NOT treat them as authenticated. See
[`trust-model.md`](trust-model.md#p2--relayed-repo-records-are-car): JSON
discards the provenance that makes a record authoritative, and without it
an attacker can mint a well-formed declaration binding their own key to a
victim's DID.

A key monitor (§[Monitoring](#monitoring--a-separate-component-not-a-relay-surface))
fetches the record, verifies the CAR against the signing key of the DID
document fetched with it, and stores and forwards the bytes with the signed
`rev`; a CAR that does not verify is not stored. It compares record CIDs to
tell a real declaration change from an unrelated commit. A client still
verifies what it is served.

A relay resolving a counterpart declaration to check a pair-put signature is
likewise: it parses and verifies the CAR it takes from the monitor, rather than relying on the monitor's check
(commit signature under the DID document's signing key, and the record's
path through the commit's tree), and does not deliver on a declaration taken
from the sender's PDS. A relay with the [sender hold](#the-sender-hold) reads
that PDS only to admit a put to wait for the monitor
([trust model P5](trust-model.md#p5--sender-verification)).

### Device reads — records and summary

A relay bound to a monitor answers its devices' reads of atproto state from
the monitor's verified cache ([`key-transparency.md`](key-transparency.md#serving-held-snapshots-and-documents-to-devices)), so a
device normally reaches its contacts' records without reaching their PDSes.
Four routes; each answers `no-store`, and every body is [deterministic CBOR](#deterministic-cbor)
with the short keys below. A decoder MUST ignore keys it does not know.

| method | path | auth | answers |
|---|---|---|---|
| `GET` | `/pmr/v1/records/{did}/{collection}/{rkey}` | none | one record's proof CAR |
| `GET` | `/pmr/v1/can-message/{sender}/{recipient}` | none | whether the sender may message the recipient, [below](#can-message-verdict) |
| `GET` | `/pmr/v1/did/{did}` | none | a DID document and its PLC log, [below](#did-documents) |
| `GET` | `/pmr/v1/summary?since=<token>` | owner ([anchor realm](#request-authentication)) | the owner's contacts' records and own blocks, as a delta |

Nothing here is evidence. Records are CAR ([above](#records-are-car-wherever-they-are-relayed)):
a device verifies each against the DID's signing key itself. No route serves
a follow graph: the summary chooses its contacts from the owner's graph on the
relay, and a device reads only the results.

#### Records

`200` whether or not a record is found, `400` for a malformed path. Found:
`f`=true, `c` the CAR byte for byte as held, `r` the commit's `rev`, `i` the
record's CID, `t` the snapshot's last direct fetch (ms). It is not the
snapshot's freshness: that is the later of the monitor's
[coverage watermark](key-transparency.md#the-coverage-watermarks) and the last
direct fetch, and a device reads the watermark from the summary's `w`. Not
found: `f`=false, `e` a code, `m` a reason. `rev` and `i` are hints a device
re-derives from the CAR.

| code | meaning |
|---|---|
| `not-watched` | the relay does not serve that DID or does not snapshot that collection and rkey, or the collection is `app.bsky.graph.block` and the DID is not registered with the relay ([below](#block-records)) |
| `not-held` | nothing is held for the DID, or for that rkey |
| `unverifiable` | a snapshot is held but is not served (below) |

A relay serves a snapshot only if ingest verified it against the DID
document's `#atproto` key and that is still the DID's **trusted current key**.
The check **fails closed** for `did:plc`: a snapshot verified under any other
key, or for a DID whose current key the relay cannot trust, reads
`unverifiable`. A cached `did:plc` document is trusted while the monitor's PLC
export stream has covered it continuously since the document was fetched and is
no more than ten minutes behind, and otherwise for ten minutes after its fetch.
A `did:web` DID has no stream covering it, so it is served on its ingest
verdict alone: a `did:web` record signed under a key since rotated away
remains served until its repo's next commit.

A key rotation therefore needs a **re-publish** to restore service: a
re-fetch after the rotation returns the commit signed under the old key, so a
DID's records stay `unverifiable` until its repo's next commit. A client that
rotates its `#atproto` key SHOULD rewrite its declaration afterwards. A
restart of the monitor's PLC stream without a usable cursor resets its
continuous coverage, which leaves `did:plc` snapshots `unverifiable` until
the monitor's resync confirms them again. A declaration that fails this check
does not move the resync forward.

##### Block records

`app.bsky.graph.block` records are served by rkey, and only for a DID
**registered** with the relay: it is that owner's own record, a CAR from the
owner's repo signed under the owner's key, which a device verifies like any
other record and checks names the blocked DID as its `subject`. The same route
answers `not-watched` for any other DID, so a relay never serves one DID's
blocks to learn about another. The summary's `b` list names the rkeys.

The relay serves **presence only**, and is never the authority for absence. An
rkey with no held proof reads `not-held`, whether the block was lifted, never
existed or has not been fetched yet. A newly registered owner's blocks arrive
over time, so an unheld rkey is not evidence of anything. A device MUST treat
any answer other than a verified record as unverifiable, and confirm a lifted
block with the owner's own PDS.

Held blocks follow the owner's block commits and are reconciled against the
owner's listing, so a block deleted while the relay missed the event stays
served until that owner's next listing. After an `#atproto` key rotation the
held proofs read `unverifiable` until each block record changes or the owner
is listed again. Deregistering an owner removes their held blocks.

The response never waits on the PDS. A declaration whose freshness is past 24 hours is served as
held and moved forward in the monitor's resync ([`key-transparency.md`](key-transparency.md#reads-and-the-24-hour-rule)).
The residual leak is that read: the PDS learns someone is interested in
that DID.

#### Can-message verdict

`GET /pmr/v1/can-message/{sender}/{recipient}` answers one pair: may `sender`
open a conversation with `recipient`? It is a hint; the recipient's device
enforces its own policy on first contact. It serves a verdict, never a follow
or block list.

`200` with a CBOR map, `400` for a malformed path or DID, and one `404` when
the relay holds no declaration snapshot for the recipient. The `404` is the
same for a recipient the deployment does not serve and a served recipient
with no snapshot yet, since neither is distinguishable from a declaration not
yet fetched. It is a single not-found case, not a secrecy measure; a verdict
at all shows the recipient's declaration is held.

| key | field | value |
|---|---|---|
| `v` | verdict | `"yes"`, `"no"` or `"unknown"` |
| `a` | via | `yes` only: every allow policy that admits the sender |
| `p` | pending | `unknown` only: policies that could admit the sender but whose data is incomplete |
| `r` | why | `no` and `unknown`: reason codes |

Policy and reason codes are open strings; a decoder MUST keep codes it does
not know. Reasons for `no`: `no-declaration`, `blocked`, `not-admitted`. For
`unknown`: `declaration-unavailable`, `policy-undecodable`,
`policy-unrecognized`, `graph-incomplete`, `block-unknown`,
`policy-not-enabled`.

The recipient's policies are the signed `AnchorPolicy` in the declaration's
`keyPackage`: `closed` declares none, `follows` is `bsky-follows` (the
recipient follows the sender on `app.bsky.graph`), `open` is `open`; any other
byte is a policy this relay reports as `policy-unrecognized`. The relay reads
the byte without checking the keyPackage's signatures. `messageMe.showButtonTo`
is a UI hint for other apps and is not read. A graph fact is `no` only when
the recipient's graph is served, so its edges are complete; otherwise it is
unknown.

Evaluated in order:

1. Declaration missing (only for a caller whose policy source reports it;
   the route answers `404` instead): `no [no-declaration]`; snapshot unavailable:
   `unknown [declaration-unavailable]`; policy unreadable:
   `unknown [policy-undecodable]`.
2. The recipient blocks the sender: `no [blocked]`, under every policy. Many
   social graphs, one block graph.
3. Each declared policy admits (`open`; `bsky-follows` when followed),
   refuses (`bsky-follows` when known not followed), or is pending
   (`bsky-follows` with the follow unknown, `graph-incomplete`; any other
   policy, `policy-unrecognized`).
4. Block known absent: any admitting policy gives `yes`, listing all of them
   in declared order, except that a relay admits only through `bsky-follows`
   for now (see below). Otherwise any pending gives `unknown`; else
   `no [not-admitted]`, which includes a declaration with no policies.
5. Block unknown: admitting and pending policies together give `unknown`
   with `block-unknown` first among the reasons; if there are none,
   `no [not-admitted]`.

A relay does not yet admit strangers, so a verdict that only `open` admits is
`unknown [policy-not-enabled]` with `a` absent and the admitting and pending
policies listed as pending, on this route, in the owner's summary and at
receive-time admission alike. A policy a relay can evaluate but does not yet
honour would read the same way. A client treats it as it treats any `unknown`:
the recipient's device decides on first contact.

#### Summary

An owner reads the records of themselves and their contacts with one
request. Contacts are the declaration holders among the accounts they follow
and their followers, mutuals first. A
response is a delta against a state the client names by **token**:

| key | field |
|---|---|
| `t` | `token`: name this on the next read |
| `f` | `full`: the named token was missing or no longer held; the client replaces everything it holds, and `x` and `y` are empty |
| `b` | `ownBlocks`: the owner's own block list, each `{d: blocked DID, k: rkey of the block record}`, sent whole when it changed and absent (null) when unchanged; a client that reads no `b` keeps the list it holds |
| `r` | `records`: added or changed records, each `{d, c: collection, k: rkey, i: cid, v: verifying key, b: CAR}` |
| `x` | `removed`: `{d, c, k}` no longer in the summary, including any no longer servable |
| `c` | `verdicts`: the owner's can-message verdict for each contact whose verdict or mutual bit is new or changed, each `{d: contact DID, v: verdict, u: mutual}` with `v` encoded as in the [can-message verdict](#can-message-verdict); the owner is the sender and the contact the recipient. `u` is a boolean, always present: true when the owner follows the contact and the contact follows the owner, as the relay's graph holds it. The owner has no `c` entry |
| `y` | `droppedVerdicts`: DIDs that had a verdict in the named state and have none now |
| `m` | `more`: changes remain; read again at once naming this token |
| `n` | `truncated`: the owner has more contacts than a summary covers |
| `w` | `coveredThrough`: the relay's monitor coverage, in ms, or null |
| `l` | `lagging`: the summary's contacts whose coverage is not current, sorted DIDs, possibly empty |

A read with no `since`, or one naming an unknown or dropped token, gets the
whole summary as `full`. A relay keeps the last four states it served an
owner, so a second device or a lost response never leaves a client wrong.
`409` with `Retry-After` while the owner's graph is not yet served, and
`503` with `Retry-After` when the relay cannot read their graph, blocks or contacts' graph facts; neither changes the states the relay holds, so a retry names
the same token.

One response carries at most a page of records. When `m` is true the client
reads again naming the response's token and continues from what that response
delivered, not from the current state; pages are ordered with the owner's
records first, then by DID, collection and rkey. A `full` page with `m` set is
the first page of a replacement: the client MAY defer its replace-all until
`m` clears. A lost page response means a `full` restart. A read that finds
nothing changed returns the named token again. `n` means contacts were left out,
lowest priority first (the owner, then mutual follows, following, followers),
by a cap that scales inversely with the number of watched collections; a
contact pushed past the cap arrives in `x` though its records still exist, and
costs full CARs when it returns.

A client that has never held a `b` list (a build from before it, or a token
the relay stored for one) MUST read without `since` when it first reads `b`, and
drop its held tokens: a relay that stored a state for it counts the list as
delivered, so naming that token would report the list as unchanged.

A client that has never held a `c` list (a build from before it, or a token
the relay stored for one) MUST read without `since` when it first reads `c`, and
drop its held tokens, for the same reason.

A client that has never held `u` (a build from before it, or a token the relay
stored for one) MUST read without `since` when it first reads `u`, and drop its
held tokens, for the same reason: a relay that stored a state for it counts the
mutual bits as delivered. A client reading a `c` entry with no `u`, from a
relay that predates it, holds the contact as not mutual.

`w` and `l` tell the client how current what it holds is. `w` is the earlier of
the monitor's [firehose coverage](key-transparency.md#the-firehose-coverage-rule)
and its PLC coverage run's covered-through time, so a contact's records are
current through `w` unless the contact is in `l`; it is null when either is
missing, null or (for the firehose) over the lagging cap, which is no coverage.
`l` lists, sorted, only DIDs that are among the contacts this summary covers
(after truncation) and are on the monitor's lagging list, so it never names a
DID outside the owner's contacts; it is empty when none lags. Both appear on every `200`,
including a read that finds nothing changed and every page of a multi-page
response. They describe the response and are not part of a stored state, so a
token never depends on them and a client that predates them ignores them.
`409` and `503` stay bodyless. The relay reads coverage **before** it reads the
owner's graph or any record, so everything the response serves is at least as
new as `w` says.

A client adopts `w` and `l` from a response with `m` false, the last page. It
treats a contact as **current** when `now − w` is within ten minutes, the
contact is not in `l`, was not delivered in `x` (a contact in `x` is evicted),
and is not a `did:web` DID, which no stream covers. For a current contact it
sends without reading. For one that is not, it makes one summary read naming
its token, then decides again; a contact that is still in `l`, or is `did:web`,
is read with the [single-DID read](#records) before it is trusted. A `w` is a
stream event time compared on the client's clock, under the clock assumption of
[the firehose coverage rule](key-transparency.md#the-firehose-coverage-rule).
A rotated record is not served and arrives in `x`, so the client does not take
its absence from `r` as currency.

A verdict covers a contact only while the contact is covered and the relay
holds a servable declaration for it; a contact with none has no verdict, and that is not a `no`: a client
treats a DID in `y`, or one never listed in `c`, as unanswered. A declaration
the relay stored before it kept policies reads `unknown [declaration-unavailable]`
here until the account's next repo commit rewrites it. Verdicts are small, so
every verdict changed since the named state arrives in that response, whatever
`m` says about records; a later page carries only verdicts that changed after
it. A change to verdicts or mutual bits alone issues a new token. A mutual bit travels only on a
`c` entry: a contact with no verdict is not listed when its mutual bit changes.

The block list is the owner's own: it appears only here, as a list (no
device reads another DID's block list, and serving them would cost),
and is diffed independently of the records, so a change to blocks alone
issues a new token. Each entry names the block record's
rkey in the owner's repo, so a device can verify it against the signed record
before relying on it; a block is a hint until then. A relay serves the
owner's own block record by that rkey on the [record route](#block-records).
These are
the owner's `app.bsky.graph.block` records, unrelated to the relay's
[blocked senders](#blocked-senders).

A summary includes a record only if the relay holds it, ingest verified it and
it passes the same trusted-current-key check as a record read, with the same
exemption for `did:web`. A record that stops passing is reported in `x`.

##### Summary test vector

A complete non-full response with two `c` entries, a mutual `yes` and a
non-mutual `no`, coverage `w` at 1700000000000 ms with `did:plc:b` lagging, and
everything else empty or null. Keys are sorted as in
[deterministic CBOR](#deterministic-cbor) (RFC 8949 §4.2.1): in the response
`b c f l m n r t w x y`, in an entry `d u v`.

```
{
  "b": null,
  "c": [
    {"d": "did:plc:a", "u": true,  "v": {"a": ["bsky-follows"], "v": "yes"}},
    {"d": "did:plc:b", "u": false, "v": {"r": ["not-admitted"], "v": "no"}}
  ],
  "f": false, "l": ["did:plc:b"], "m": false, "n": false,
  "r": [], "t": "abc", "w": 1700000000000, "x": [], "y": []
}
```

```
ab 6162 f6
   6163 82
      a3 6164 69 6469643a706c633a61  6175 f5
         6176 a2 6161 81 6c 62736b792d666f6c6c6f7773  6176 63 796573
      a3 6164 69 6469643a706c633a62  6175 f4
         6176 a2 6172 81 6c 6e6f742d61646d6974746564  6176 62 6e6f
   6166 f4
   616c 81 69 6469643a706c633a62
   616d f4  616e f4
   6172 80  6174 63 616263
   6177 1b 0000018bcfe56800
   6178 80  6179 80
```

Whitespace in the hex is for reading; the body is the bytes concatenated.

#### DID documents

`GET /pmr/v1/did/{did}` (no authentication) answers from state the relay holds,
never from the directory or a `did:web` host, so a device normally resolves a
contact's keys without telling either which DID it asked about. `200` whether or
not anything is found, `400` for a malformed path, `no-store`, the same for
every caller.

| code | meaning |
|---|---|
| `not-watched` | the relay does not serve that DID, or it is neither `did:plc` nor `did:web` |
| `not-held` | nothing is held for it |

A `did:plc` DID returns its **signed operation log**, which the device verifies
itself: `f`=true, `m`="plc", `d` the DID, `l` the entries oldest first, `a`
the time the log was last known whole (ms), `v` the monitor's PLC stream
coverage or null. Each entry is `{c: the operation's CID, o: the operation as
JSON text, t: when the directory accepted it (ms), n: nullified}`. The
operation is exactly the object the controller signed plus `sig`; a device
encodes it as DAG-CBOR and does not depend on key order.

A device verifies a log as the [did:plc specification](https://web.plc.directory/spec/v0.1/did-plc)
(v0.3.0) describes in "Audit Logs": the genesis operation hashes to the DID
(a legacy `create` genesis is hashed and verified in its own format); every
entry's CID is the SHA-256 CID of its operation as served; each live operation's
`prev` is the CID of the live operation before it, and its signature verifies
under one of the `rotationKeys` of the operation `prev` names, or of its own
for the genesis (low-S, canonical base64url, over
the DAG-CBOR of the operation without `sig`); a `plc_tombstone` ends the log. The
document the last live operation renders is the DID's document. The did:plc
specification does not say how a legacy `create` converts to a regular operation;
a verifier treats its `recoveryKey` and `signingKey` as its rotation keys and
renders `handle` as `at://<handle>`, `service` as the `atproto_pds` service, and
`signingKey` as the `#atproto` key. A verified log reproduces the document
the directory serves for both a legacy-genesis and a current-format DID.

What the signatures do not cover is **asserted by the relay and the directory**:
which entries are `nullified` and `t` (the directory's judgement of recovery
windows and key priority, which a device trusts as it trusts the log's
completeness), the log's completeness, and `a` and `v`. A log can be truncated,
but not forged. `a` bounds freshness: when `a` is not before
`v.continuousSinceMs`, the stream has covered the log continuously since `a`
and an operation accepted later, up to `v.coveredThroughMs`, would have
extended it; otherwise (or with `v` null) the log is only known whole as of
`a`. Times are the relay's and the monitor's clocks, which a device compares to
its own. A relay refreshes a log after any gap in its stream, so a device
SHOULD refetch one whose `a` is older than it can accept.

A `did:web` DID returns `{f: true, m: "web", d, o: the document as JSON text, t:
when the monitor last confirmed it (ms)}`. There is no log to verify: it is a
**hint** the device may confirm with the host over HTTPS. A client that trusts it
accepts the relay's word for the document.

### Monitoring — a separate component, not a relay surface

A **key monitor** reports changes to the record in which a DID publishes a
messaging key — the declaration record here. It is **not part of a PMR**,
and this document does not specify it;
[`key-transparency.md`](key-transparency.md) does.

The split is deliberate. A monitor's failure mode differs in kind from
anything a mailbox does — a lying monitor costs a user their identity — and
the defense is redundancy across monitors a client picks itself, including
the requirement that a monitor be independent of the DID's own PDS. None of
that composes with a relay that is resolved rather than chosen. See
[`trust-model.md`](trust-model.md#p2--relayed-repo-records-are-car) for the
independence rule, a client-side decision this document cannot make.

A relay reads its senders' declarations from a monitor's store (see
[`trust-model.md` P5](trust-model.md#p5--sender-verification)), so a PMR
that admits pair puts runs a monitor or shares one. A host
that runs one declares the `monitor` capability in its enabler document,
naming where it lives; a client still chooses its monitor set by
configuration rather than resolving it from the monitored DID.

A monitor **pushes**: to report a change it consumes the firehose filtered
to the declaration collection. That consumer is a standing subscription
rather than a request handler — though with a cursor-resumable,
server-filtered stream it need not be literally always-on; a periodically
woken consumer achieves the same coverage at a latency floor of its wake
cadence. Either way it is a different workload from answering requests,
which is the practical reason the two separate cleanly.

Its surface — registration and the own-DID push, the
unauthenticated change digest, and the community-view record fetch — is
specified in [`key-transparency.md`](key-transparency.md).

### Observation

How a client learns that a contact's declaration changed is the
[owner summary](#summary): its delta reports changed and removed records, and
its `w` and `l` report whether what the client holds is current. There is no
separate observation surface, and the events socket carries no summary frame.
Everything beyond the declaration (profiles, the follow graph, appview reads)
is served by the user's own deployment and is not defined here.

### Push delivery — Web Push (optional)

This section is deployment-specific and OPTIONAL. A relay whose platform
lets it deliver push directly implements none of it.

The problem it solves: mobile push entitlements are not transferable
between operators, so a self-hosted relay cannot talk to the platform's
push service itself. The mechanism is **Web Push** — not this
specification's invention:
[RFC 8030](https://www.rfc-editor.org/rfc/rfc8030.html) delivery to a
capability-URL push resource, with
[RFC 8292](https://www.rfc-editor.org/rfc/rfc8292.html) VAPID
authentication. A relay delivers with any off-the-shelf Web Push library;
a push service exposes the same small surface browser push services and
UnifiedPush distributors already expose.

The delegation shape, in Web Push's terms:

- The client **creates a subscription at its push service**, bound at
  creation to the relay's VAPID public key — published as `vapidKey` on
  the [enabler document's](#the-enabler-document) `core` entry, where
  registration lives and where a client already looks before it
  registers. A host signs with one keypair, so the key is published once
  rather than per mailbox kind, and its absence means the host delivers
  push itself. Creation is the consent step: only the registration's
  owner can point a subscription at its own device, and the VAPID
  binding means a leaked endpoint still accepts delivery only from the
  key it was minted for. How a push service creates subscriptions is its
  own affair and out of this specification's scope.
- The client **carries the subscription to the relay** in its
  registration here, authorized by the anchor key, together with a
  **device-provisioned content key** (below). Server-to-server
  provisioning never happens; the credentials travel client-carried,
  each hop authorized by the key that owns that hop.
- The relay **delivers** by `POST` to the subscription's endpoint per
  RFC 8030 — `TTL`, and optionally `Urgency` and `Topic`, apply — with a
  VAPID JWT proving it is the bound deliverer.

Two custody properties are normative, now by citation rather than
invention:

- The relay **never holds a push token** — RFC 8030's architecture: the
  endpoint is a capability URL at the push service, the token stays
  behind it, and a rotated token is the push service's business while
  live subscriptions keep resolving.
- The push payload **MUST be sealed** under a content key the device
  provisions to this relay at registration and rotates by registration
  update. The wire format is the symmetric Web Push message
  (`application/webpush-message`,
  [draft-thomson-webpush-sym](https://datatracker.ietf.org/doc/html/draft-thomson-webpush-sym-00);
  the structure is restated here normatively so the draft's expiry
  cannot strand an implementation): `key_id ‖ nonce ‖ AEAD ciphertext`,
  AEAD **AES-256-GCM**, nonce **random 96-bit** — random is mandatory,
  not a counter, because counter state lost by a serverless deliverer
  means nonce reuse, and the random collision bound (2²⁸ messages per
  key) exceeds any plausible per-registration push volume. Symmetric
  AEAD is also the post-quantum posture: no confidentiality on this path
  rests on classical asymmetric cryptography. Where a user agent
  enforces [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291.html)
  (today's browsers), that encryption is applied as an **outer wrap**
  around the sealed message; breaking its P-256 layer yields only inner
  ciphertext.

VAPID's ES256 is classical, and that is acceptable *for what it
protects*: delivery authorization, not content. A forgery is push spam
against an endpoint the attacker must separately possess — the same
stakes as a leaked capability URL, already bounded by the push service's
rate limits.

The originating relay's host is bound into the seal as the AEAD's
**additional authenticated data** — authenticated, but never transmitted.
`key_id` alone already tells the device which relay a subscription
belongs to (a device resolves `key_id → (host, content key)` from its own
provisioning record before it ever attempts to open a seal), so carrying
the host again inside the encrypted plaintext would be redundant. Binding
it as AAD instead means a `key_id`/host mismatch — a cross-wired key, or
an attacker attempting to replay a seal under the wrong context — fails
the AEAD tag outright, rather than merely being *noticed* after a
successful decrypt. The lifecycle is RFC 8030's: a relay MUST discard a
subscription answered with `404` or `410`, and the device kills one by
unsubscribing at its push service — individually, without disturbing the
registration, the mailbox grants, or any other subscription.

#### The sealed payload

Once decrypted, the plaintext is a CBOR map using this specification's
existing short-key vocabulary — the same one `#delivery` and the other
socket frames use:

| field | meaning |
|---|---|
| `t` | what happened: `"m"` a message arrived, `"d"` a watched declaration changed (see below for its hints) |
| `k` | present when `t` is `"m"`: the mailbox key the message landed in |
| `id` | present when `t` is `"m"`: the message's id |
| `m` | present when `t` is `"m"` **and** the sealed total still fits the push service's size ceiling with the message bytes included: the message itself, identical to `#delivery`'s `m` |
| `c` | present only when `t` is `"d"`, optionally: the kind of change |
| `sd` / `dc` / `g` | present under the same condition as `m`, for a generation-aware pair-mailbox entry: the evidence locator and generation, identical to `#delivery`; `dc` also, for `t: "d"`, optionally: the declaration record the monitor just verified |

```json
{ "t": "m", "k": "did:plc:...", "id": "...", "m": "<bytes>" }
```

**A relay SHOULD include the message when it fits, and MUST fall back to
a content-free wake when it does not**, or when it holds no body to send
(an entry moved out of a request mailbox before its body write landed). Deciding this per push, at seal
time — not per deployment or per message kind — is what lets a small
text message arrive fully renderable straight from the push, with no
round trip, while a message near or over the size ceiling degrades
gracefully to a wake. This is a size decision, not a disclosure one:
nothing here discloses more than the recipient's own device is already
entitled to fetch over the events socket or REST catch-up — the push
service only ever sees opaque ciphertext either way, whether that
ciphertext is twenty bytes or two thousand.

A device that receives the wake form (`{t, k, id}` without `m`) fetches that one message with [`GET /pmr/v1/messages/{k}/{id}`](#fetching-one-message-by-reference).

**`t: "d"` never carries content, permanently; it MAY carry the two hints
below and nothing else.** No push announces a
[request mailbox](#request-mailboxes) entry.

- `t: "d"` (a watched DID's declaration changed) MUST NOT carry the
  changed content. A key-transparency monitor's whole purpose is
  catching a source — hostile or merely buggy — that lies by omission or
  serves something stale; bundling "here's what changed" into the push
  would let a compromised or misbehaving deliverer assert a declaration
  directly to a device, bypassing the fetch-and-compare-across-monitors
  step this mechanism exists to force. This holds even though the
  declaration record itself is a signed, self-authenticating commit —
  the risk here is withholding or staleness, not forgery, and no single
  pushed blob can prove the *absence* of a conflicting version elsewhere.
  A `t: "d"` push MAY carry two hints. `c` is the kind of change: `"rev"`
  (the repo `rev` moved, either way, or the repo returned from gone),
  `"rotate"` (the signing key changed), or `"gone"` (the record is
  unobtainable at the source). `dc` is the CID of the declaration record
  the monitor verified on this change, in the same format as `#delivery`'s
  `dc`; it may equal a CID the device already holds, since a key rotation
  does not change the record. Hints are not content and never save the
  device any verification: every `t: "d"` push MUST lead to the device's
  full verification, whatever `c` and `dc` say. A device MAY use `c` to
  raise urgency, and MUST treat a missing or unknown `c` as a change of
  unknown kind. Pushes on this topic collapse at the push service, so a
  later push can replace an earlier one and its hints; that is harmless
  because hints never suppress verification. `t: "d"` carries no DID (a
  registration watches only its own DID, see [Registration and the own-DID
  push](key-transparency.md#registration-and-the-own-did-push)) and no key.

### The enabler document

`GET /.well-known/private-messaging-enabler.json` — public and cacheable.
A host that serves it is a **private messaging enabler**; this resource is
its **enabler document**, and it says what the host can do and where.

It is modelled on **JMAP's Session resource**
([RFC 8620 §2](https://www.rfc-editor.org/rfc/rfc8620.html#section-2)):
capabilities are an **object keyed by name**, each value carrying that
capability's own configuration. A new capability adds a key; it does not
add a parallel array someone has to keep aligned with another one.

```json
{
  "state": "2026-08-13.1",
  "encodings": ["application/cbor"],
  "capabilities": {
    "core": {
      "versions": ["1"],
      "pathPrefix": "/pmr/v1",
      "challengeExpiry": 600,
      "maxAckBatch": 64,
      "vapidKey": "BIPu0Xl58BSDv_BWNq6VB_Riag7dd4VrHv6zbc_bFD1H6PAM4KlD85f4G__Rztpsh-HR0h6hDYS3pJ9LCtKTlxY"
    },
    "didMailbox": {
      "versions": ["1"],
      "pathPrefix": "/pmr/v1",
      "messageMaxBytes": 10000,
      "messageExpiry": 2592000,
      "attachmentMaxBytes": 5242880
    },
    "grant": {
      "versions": ["1"],
      "pathPrefix": "/pmr/v1",
      "messageMaxBytes": 10000,
      "messageExpiry": 2592000,
      "attachmentMaxBytes": 5242880,
      "lifecycle": "active",
      "maxPerRequest": 20
    }
  }
}
```

#### The capabilities

| name | what it covers |
|---|---|
| `core` | registrations, challenges, the events socket — **always present** |
| `didMailbox` | DID-addressed mail: `did:`-keyed puts, request mailboxes, `PUT`/`DELETE` on blocks |
| `grant` | grant issuance and grant-addressed mail: the grants endpoints and `grant:`-keyed puts |
| `monitor` | the [key monitor](key-transparency.md), where the host also runs one |

**A capability a host does not serve is absent from the object**, never
present with a disabling flag. A client tests for the key. An entry that
existed but meant "no" would make every capability a two-step question and
invite the reading where a missing field means yes.

`core` exists as an entry so that the always-served surface has somewhere
to declare its prefix and versions. Without it, `POST /pmr/v1/challenges`
would be the one path a client could not discover.

`core` also carries **`vapidKey`** where the host delegates push — the
example above shows one that does. It is optional and absent by default;
see [Push delivery](#push-delivery--web-push-optional) for what a client
does with it.

`core` also carries **`maxAckBatch`** — the maximum number of entries a
single `POST /pmr/v1/messages/acks` request may carry (see
[Delivery — owner-facing](#delivery--owner-facing)). A batch over this
limit is rejected whole, before anything is removed.

Every entry carries at least:

| field | meaning |
|---|---|
| `versions` | API versions the host speaks for this capability, newest last |
| `pathPrefix` | where the capability's endpoints live, no trailing slash; every path in this document is relative to it |

**Two capabilities MAY name the same `pathPrefix`, and the mailbox pair
normally does.** `didMailbox` and `grant` share
[one inbox path](#delivery--peer-facing) and differ only in the key they
accept, so a host serving both publishes the same prefix twice. That is
informative, not redundant: it tells a client the two are co-located.

A host serving `grant` and not `didMailbox` is the case this split exists
to allow — it vends grant mailboxes, and rejects `did:`-keyed puts as
naming a mailbox kind it does not operate.

#### Two deliberate divergences from JMAP

**Per-capability path prefixes, where JMAP has one shared `apiUrl`.** JMAP
routes every capability through a single endpoint and has the client name
the capabilities it is using per request. That suits a single-endpoint RPC
protocol; this is a REST-shaped surface, so each family declares where it
lives. It also lets a `monitor` capability point somewhere else entirely,
which matters because the monitor is a separate component and need not be
co-hosted.

**Explicit `versions`, where a JMAP capability URI *is* its version.** In
JMAP a breaking change means a new capability URI. Here the version already
appears in the path, so encoding it a second time in the name would be a
second thing to keep in step.

#### Names, and extending them

Capability names are **short tokens**, not the URLs
[RFC 8620 §2](https://www.rfc-editor.org/rfc/rfc8620.html#section-2)
requires of JMAP vendor extensions. JMAP needs globally unique URIs because
capabilities from many vendors land in one shared namespace; this document
is already scoped by its own well-known path, and there is no registry to
collide in.

- **Unprefixed tokens are reserved to this specification.** An
  implementation MUST NOT invent one.
- **An extension MUST use a URL on a domain it owns** — JMAP's rule, kept
  where it earns its keep — and that URL SHOULD resolve to documentation
  for what the extension does.
- A client **MUST ignore** a capability name it does not recognize.

#### Caching, and what `state` is for

`state` is an opaque string that changes whenever anything else in the
document does. A client compares it to decide whether to re-read, and MUST
NOT parse it.

**It MUST be derived from the document's content**, not maintained by hand.
Most of what this document publishes — a lifecycle, a size cap, an expiry —
comes from deployment configuration an operator changes without touching
code, and a hand-bumped token sits still across exactly those changes,
leaving a client polling `state` blind to the transition it is polling for.
A host MAY prefix a human-readable release stamp, since the value is opaque
to clients either way.

The document is served `public, max-age=3600`. JMAP RECOMMENDs `no-store`
for its Session resource, but that one is per-user and authenticated; this
one is public and identical for every caller.

**A host that moves a `pathPrefix` must expect clients to route to the old
one for up to the max-age** — the same discipline a DNS TTL asks for. A
host planning to move one SHOULD serve both prefixes across at least one
max-age window.

The document is **generated from the values a host actually enforces**,
never maintained beside them: a published limit and an enforced one that
disagree are worse than an unpublished limit, and now that the document
carries routing, a wrong prefix is a client that cannot reach the host at
all. The grant `lifecycle` here and the events socket's own
[`#capabilities` frame](#capabilities) MUST derive from the same
declaration — but they are not required to be *equal*, because the frame
refines deployment policy per registration: a draining deployment
correctly tells a registration holding no live grant `absent` while this
document still says `draining` ([Retirement](#retirement)). This document
publishes the policy; the frame publishes what it means for you.

This is an *enabler* document, served by a host whose address you already
have. It is distinct from any future *discovery* mechanism — "does a host
exist for this PDS, and where" — which is out of scope here.

## Freshness and replay

The property required is freshness with bounded replay, not use-once. The
challenge delivers the freshness half: a signature cannot exist before the
server issued the challenge it covers, and is valid only within that
challenge's TTL.

Use-once is deliberately not claimed. Strict single-use needs an atomic
consume that not every backend can provide, and best-effort consumption
narrows the replay window without closing it. Replay containment therefore
lives at the operation: **every challenge-reachable operation MUST be
replay-tolerant within the challenge TTL** — idempotent, deduplicated per
mailbox by an anti-replay nonce, or independently sequenced. See
[`storage-consistency.md`](storage-consistency.md#2-challenge-freshness-not-exactly-once).

Puts are deduplicated per mailbox by an anti-replay nonce; registration and grant
requests are idempotent or capped. Push-delegation submit is the one
operation that needs its own containment, since a delivered notification
is a user-visible side effect with no natural dedup.

`POST /pmr/v1/challenges` mints a challenge, bound to a realm and to the
identity or destination it will authorize. The mint is also where a server
declines, rate-limits, or applies policy.

## Error semantics

Three populations, and what each may learn is a security property:

| audience | answer |
|---|---|
| peer, grant put | `202` for every address-dependent outcome — no other code, no timing difference. `400` or `413` only where the refusal is decided on the request bytes and advertised limits alone |
| peer, pair put | `202`, including for a put held by the [sender hold](#the-sender-hold); `409` + `Retry-After` when the relay cannot verify the sender (a fact about the sender, decided before any recipient lookup); `429` + `Retry-After` when their own reservation or hold is full; or `400` / `413` where the refusal is decided on the request bytes and advertised limits alone. Nothing recipient-dependent — not whether the recipient is active, not whether they were blocked |
| owner | real, actionable codes — `401`, `404`, `409`, `413`, `429` — because client retry logic depends on distinguishing transient from terminal |

An owner `409` on summary is transient, with `Retry-After`; on registration
create it is terminal, without one.

The dividing line is authorization and what per-sender reservation makes
self-referential: an owner gets diagnosis, an authenticated sender learns
only their own quota state, an anonymous sender gets acknowledgement. A
refusal that rests on nothing but the sender's own bytes and a limit the
deployment publishes crosses none of those lines, which is why it is
permitted to every audience.

The owner-facing error **body** format is
[not yet specified](#not-yet-specified).

## Limits are implementation-defined

Message and attachment size caps, attachment budgets, retention windows,
request-mailbox depth and shared quota, challenge TTL, and dormancy
policy are implementation-defined. The operator picks them and advertises
the peer-visible ones in the enabler document. No constants appear in
this specification; none of them is something a peer or another relay
must agree on.

**Advertising a limit is what makes refusing on it disclosure-free.** A
size cap a peer can read before sending is not information about the
recipient, so exceeding it MAY be answered `413` rather than folded into
the uniform `202`
([Delivery — peer-facing](#delivery--peer-facing)). The converse binds too:
a deployment that enforces a peer-visible cap it does not publish MUST NOT
refuse on it distinguishably, because then the refusal is the only way a
peer learns the limit exists.

Request-mailbox sizing reasoning transfers even though its constants do
not:

- **Request depth is smaller than a pair mailbox's.** A request is a
  knock, not a thread; a few entries are enough for the device to judge
  the sender by.
- **Bound the shared quota by bytes, not by sender count**, counting the
  proof bytes held for request senders. Smaller messages simply fit more
  senders.
- **The shared quota, once full, keeps nothing more and refuses nothing.**
  It is recipient-side state, so the put still answers `202`; only the
  sender's own request depth may answer `429`. The device frees it by
  reading and acking, and retention expiry is the backstop for a device
  that never does.

## Not yet specified

- **Owner-facing error bodies.** Two candidates:
  [RFC 9457 Problem Details](https://www.rfc-editor.org/rfc/rfc9457.html)
  (`application/problem+json`) or XRPC's `{error, message}` shape.
  Undecided; whichever is chosen should apply everywhere.
- **Quota disclosure headers.** The per-sender reservation is rate-limit
  shaped, and the IETF `RateLimit-Limit` / `-Remaining` / `-Reset` family
  would express it directly. Permitted by the self-referential-disclosure
  rule — but if adopted, the blocked-sender path must produce consistent
  values, or the headers become an oracle.
- **Anti-replay nonce mechanics.** That the payload carries a
  recipient-tracked nonce is settled and normative; the concrete shape is
  not — nonce width, how long a recipient retains the seen-set before a
  session supersedes it, and what a device restoring from backup does
  about a seen-set it no longer holds.
- **COSE header labels** — registered versus private-use, for the sender
  DID, recipient DID, type marker, and nonce headers.
- **Version negotiation.** The enabler document advertises versions;
  the rule for a client older or newer than its relay is undefined.
- **Batch shapes.** Acks batch today; whether grants, blocks, and
  observation subscriptions need batch forms or tolerate N
  requests is open.
- **The change digest's shape** is settled in
  [`key-transparency.md`](key-transparency.md#the-change-digest) — Bloom
  filters over per-window change sets, client-held cursors. Its remaining
  edges (window width, serialization, prefix-sharding at scale) live in
  that document's own list.
- **Custom header field naming.** The reference implementation uses the
  field name `Germ-Next-Challenge`, shown above. Whether the published
  format keeps a vendor prefix is unsettled.
- **Content-address algorithm identifiers.** The shape is fixed — an
  algorithm identifier followed by the digest bytes — but the identifier
  assignments are not published here. SHA-256 is the only algorithm
  currently in use.
- **Concrete body schemas.** This document is an endpoint inventory and a
  set of rules about what may be disclosed, not an IDL. The field-level
  CBOR schemas for registration (beyond the ignore-unknown-keys rule),
  grant issuance, ack batches and the enabler document are not fixed here. The
  encoding rules that govern them — deterministic CBOR, `COSE_Key`, tag-1
  integer timestamps — are.

Settled by reaching for an existing standard: request signing
([RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html)), request body
integrity ([RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html),
requests only), key format and identity (`COSE_Key`,
[RFC 9679](https://www.rfc-editor.org/rfc/rfc9679.html) thumbprints),
message signing (`COSE_Sign1`,
[RFC 9052](https://www.rfc-editor.org/rfc/rfc9052.html)), ranged reads
(`Range`), quota refusal (`429` + `Retry-After`), capability discovery
([RFC 8615](https://datatracker.ietf.org/doc/html/rfc8615) `.well-known`),
pagination (`?cursor=`, the atproto convention), repo records (CAR),
deterministic encoding (RFC 8949 §4.2.1), header syntax
([RFC 9651](https://www.rfc-editor.org/rfc/rfc9651.html) Structured
Fields), push delivery (Web Push —
[RFC 8030](https://www.rfc-editor.org/rfc/rfc8030.html) delivery,
[RFC 8292](https://www.rfc-editor.org/rfc/rfc8292.html) VAPID, the
symmetric message format of
[draft-thomson-webpush-sym](https://datatracker.ietf.org/doc/html/draft-thomson-webpush-sym-00)),
and time (CBOR tag 1 / Structured Fields Date, integer seconds).
