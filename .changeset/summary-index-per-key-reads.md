---
"@germ-network/atproto-pmr-monitor-cloudflare": patch
---

`kvSummaryIndexReader` and `kvMessagingKeyFirstSeenMany` read each `rec:` entry's index metadata with a per-key `getWithMetadata(key, "arrayBuffer")` instead of a bulk text read. Production KV fails a bulk text read of any non-UTF-8 value, and every `rec:` value is a binary CAR, so `GET /pmr/v1/summary` always failed and permission recency always read as unknown. `chk:` entries are still bulk-read.
