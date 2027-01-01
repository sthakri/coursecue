# Synthetic load proof

Measured 2027-01-01 UTC on Darwin arm64, Node 26.11.1, npm 11.20.0, Vitest 4.1.12,
Docker 29.9.2 and PostgreSQL 16.16. From the repository root with dependencies installed
and local Docker running, run

```sh
LOAD_PROOF=1 npm test -- src/lib/__tests__/nudge-safety.test.ts -t 'synthetic load proof'
```

The test creates a disposable `postgres:16` container with networking disabled, loads
`supabase/schema.sql` with local auth stubs, then removes the container. It needs no
database URL, Canvas account or push credentials. Normal test runs skip this case.

## Measured run

```text
same: 12 attempts, 11 coalesced, 1 fetch cycle (3 requests), 292 ms
many: 24 published, 72 requests, peaks 5,5, 725 ms
nudges: 12 workers, 1 claim, 1 mock send, 198 ms
dashboard: 200 reads, 144 rows each, p50/p95 ms {0.065,0.082}
```

- **Sync.** One Node process runs concurrent `syncUserCanvas` calls. Each batch holds mock
  responses until all claims return. One owner won one fetch cycle across 12 attempts.
  Each cycle reads one course roster, an empty planner and empty undated work. The second
  batch split 24 other owners evenly across two hosts. Each peaked at five in-flight
  requests. The cap is per process. HTTPS waits 25 ms per response. Token decryption
  and connection lookup use fixtures. Lease and publish RPCs run as service_role.
- **Nudges.** Twelve scheduled runs see the same overdue assignment, empty history and
  one device. Reads use the safety test doubles. All 12 claim calls target the same
  seeded owner and assignment in PostgreSQL. One claim persisted and one mock push fired.
  Sync and nudge wall times include Docker exec and a new psql session per RPC.
- **Dashboard.** 1,000 additional students × six courses × 40 assignments = 240,000 rows.
  Every third item is complete and every tenth dismissed. One authenticated session
  changes RLS identity per query. After 10 warmups, 200 sequential dashboard first pages
  returned 144 rows each. Percentiles use PostgreSQL `percentile_disc` over execution
  times from `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON)`. They exclude planning,
  transport and rendering. These local observations are not production latency targets.
