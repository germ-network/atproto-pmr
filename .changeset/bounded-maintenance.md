---
"@germ-network/atproto-pmr-monitor": minor
"@germ-network/atproto-pmr-monitor-cloudflare": patch
---

The monitor's maintenance alarm no longer holds a new owner's listing behind a backlog. `settleDue`, `settleSecondaryDue`, `refreshDue` and `drainPlcLogs` take an optional `DisposeSlice` and stop between rows once it is spent, leaving the rest due. Each fetch-bound maintenance step, and the prompt pass's declaration settle, now gets its own slice (`MAINTENANCE_STEP_SLICE_MS`, default 5000), and a first-listing request that lands mid-alarm is listed between steps on the alarm's shared statement budget.
