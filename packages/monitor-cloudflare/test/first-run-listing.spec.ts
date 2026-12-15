/**
 * A new owner's follow graph is listed and served within seconds of the
 * relay first seeing it own a graph (its declaration settling, or its
 * registration): a first-owner pass on its own slots lists it from a prompt
 * wake and first in every maintenance alarm, and an owner whose first listing
 * completes is mirrored to D1 in the pass that completed it. The served gate
 * stays truthful: an owner is never served before its first listing completes.
 */
import { describe, it } from "vitest"

describe("first-owner pass", () => {
    it.todo("the first-owner pass lists only first owner listings")
    it.todo("the first-owner pass begins a first listing while the shared owner-repo slots are full")
    it.todo("an owner whose first listing completed is not a first owner listing")
    it.todo("under the everyone policy a held DID with no completed owner listing is a first owner listing")
})

describe("newly served owners — mirror", () => {
    it.todo("a targeted mirror sends only the named DIDs")
    it.todo("an owner whose first listing completes in the maintenance listing step is served in the same alarm")
    it.todo("a targeted mirror that fails in D1 is re-sent by the next full pass")
})

describe("first-owner pass — maintenance", () => {
    it.todo("a new owner behind a full backlog is listed and served in the next maintenance alarm")
    it.todo("maintenance runs the first-owner pass before the graph mirror")
})

describe("first-owner pass — prompt wake", () => {
    it.todo("registering an owner requests a prompt wake, not the next maintenance alarm")
    it.todo("a declaration that settles in a prompt pass is listed and served from D1 in the same pass")
    it.todo("an alarm due only for a first listing runs the prompt pass, not maintenance")
    it.todo("registering an already listed owner within the unregister grace requests no first-listing wake")
    it.todo("a flip during a first-owner pass keeps its wake")
    it.todo("a first-owner pass that throws still leaves keys drained and declarations settled")
    it.todo("a prompt pass that serves an owner requests another")
    it.todo("a prompt pass that serves no one requests none")
})
