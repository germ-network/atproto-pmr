import { describe, it } from "vitest"

describe("DisposeSlice", () => {
    it.todo("grants a full chunk until a record is spent, whatever the deadline or cap")
    it.todo("grants nothing once records are spent and the deadline has passed or the cap is reached")
    it.todo("trims a chunk to the cap left and never grants a negative count")
})

describe("drainDisposal", () => {
    it.todo("deletes each chunk's snapshots before dropping its rows")
    it.todo("stops once the slice is spent, keeping every finished chunk's progress")
    it.todo("resumes on the next call where the last one stopped and reports done when no rows remain")
    it.todo("keeps the row of a failed snapshot delete and reports more")
    it.todo("never touches the declaration's row")
    it.todo("a DID with no rows spends none of the slice")
})

describe("drainOwedDisposals", () => {
    it.todo("a DID with many more records than one slice drains across calls and completes only when its rows are gone")
    it.todo("deletes a configured singleton's snapshot only when it has no indexed row")
    it.todo("stops starting DIDs once the slice is spent")
})

describe("applyInterestTransitions under a dispose slice", () => {
    it.todo("a leave larger than the slice stays queued across ticks, then forgets the DID and raises onSettled(null) once")
    it.todo("joins queued behind an unfinished leave still apply in the same tick")
    it.todo("a leave whose epoch moved between ticks is dropped without forgetting the DID")
})
