import { describe, it } from "vitest"

// A new owner whose flip lands while a maintenance alarm is running is listed
// within one step, not after the whole alarm. The slice clock is driven by
// overriding the object's step slice, never by elapsed wall time.
describe("bounded maintenance", () => {
    it.todo("each sliced maintenance step stops after its first row once its slice expires: PLC logs, declaration settles, secondaries, own-block settles, refresh")
    it.todo("windows are still sealed after the sliced settle and refresh steps in the same alarm")
    it.todo("a declaration settle cut short by its slice after a row that left the pending row unchanged does not start the declaration cooldown")
    it.todo("the prompt pass's declaration settle stops at its slice before the first-owner listing")
    it.todo("an owner registered during the declaration settle step is listed at the next checkpoint, before the secondaries step runs")
    it.todo("a checkpoint with no first listing requested runs no listing")
    it.todo("a checkpoint the maintenance budget cannot cover leaves the first-listing wake for after the alarm")
    it.todo("a checkpoint listing spends from the same statement budget the graph steps then draw on")
})
