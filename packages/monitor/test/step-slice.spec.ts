import { describe, it } from "vitest"

// Each drain loop given a spent slice stops between rows; the rows it never
// reached stay due, so the next alarm picks them up with no cursor.
describe("a maintenance step slice", () => {
    it.todo("settleDue settles only the first DID once its slice is past the deadline, leaving the rest due")
    it.todo("settleSecondaryDue settles only the first record once its slice is past the deadline, leaving the rest due")
    it.todo("refreshDue checks only the first DID once its slice is past the deadline and reports checked as the DIDs it visited")
    it.todo("drainPlcLogs fetches only the first owed log once its slice is past the deadline, leaving the rest owed")
    it.todo("each loop runs its whole batch while the slice is before its deadline")
})
