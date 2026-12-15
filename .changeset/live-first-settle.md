---
"@germ-network/atproto-pmr-monitor": patch
"@germ-network/atproto-pmr-monitor-cloudflare": patch
---

A declaration seen live for a DID the monitor does not hold now settles ahead of backlog, and every declaration settle batch mirrors the standing of the DIDs it settled to D1, so a new user's graph standing no longer waits for the next full mirror. First sightings take at most three quarters of a settle batch, leaving the rest to turn order. In the maintenance alarm the settle mirror and the graph steps share one `GRAPH_STATEMENT_BUDGET`.
