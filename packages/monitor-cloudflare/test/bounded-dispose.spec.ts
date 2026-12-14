import { describe, it } from "vitest"

// A slice whose record cap equals the chunk size runs exactly one chunk per
// alarm, which is how these tests step ticks deterministically.
describe("bounded dispose in the ingest object", () => {
    it.todo("a leave with many more records than one chunk drains across alarms, dropping each chunk's records rows with its KV entries")
    it.todo("declaration settles for other DIDs run in every alarm while a large leave drains")
    it.todo("a gone repo is owed, not disposed inline, and its secondaries drain across alarms")
    it.todo("owing a gone repo drops its rec_pending rows")
    it.todo("storing a declaration or a secondary for an owed DID cancels its disposal and keeps its undrained rows")
    it.todo("a leave forgets any owed disposal for the DID")
})

describe("maintenance status", () => {
    it.todo("reports the last completed maintenance pass, queued transitions and owed disposals with their oldest ages")
    it.todo("logs an overdue maintenance pass at alarm start without naming a DID")
})
