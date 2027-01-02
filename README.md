# CourseCue

[Open CourseCue](https://coursecue.vercel.app) · [Install on your phone](https://coursecue.vercel.app/install) · [Run locally](#run-locally) · [Synthetic load results](#synthetic-load-results)

A Friday paper looks manageable until you see the quiz and lab due Thursday in two other courses. CourseCue puts a student’s Canvas deadlines on one calendar, so they can spot the overlap and decide when to start.

Connect Canvas, check the workload heatmap, then open the planner to filter by course and review individual deadlines. Undated work stays visible. Completing or dismissing an item changes your planner only. Submissions still happen in Canvas.

## Architecture

CourseCue runs a **Next.js modular monolith on Vercel plus a Trigger.dev worker**. The dashboard reads the last published snapshot from Supabase. Opening the chart requires no Canvas round trip.

```mermaid
flowchart LR
  Student[Student] --> Web[Next.js on Vercel]
  Web -->|Dashboard and planner| DB[(Supabase Postgres)]
  Web -->|Manual refresh| Sync
  Worker[Trigger.dev worker] -->|Every 30 minutes| Sync
  Worker -->|Every 15 minutes| Nudges
  subgraph Shared[Shared application code]
    Sync[Canvas sync]
    Nudges[Reminder delivery]
  end
  Sync -->|Fetch coursework| Canvas[Canvas API]
  Sync -->|Claim lease and publish| DB
  Nudges -->|Read work and claim sends| DB
  Nudges --> Push[Web Push]
```

The [manual route](src/app/api/canvas/sync/route.ts) and [scheduled worker](src/trigger/canvas-sync.ts) call the [same sync function](src/lib/canvas-sync.ts). The worker can run independently while the chart and reminders share one consistent set of assignments. The tradeoff is shared database capacity. A manual refresh also waits for Canvas.

## Hard problems

### Two refreshes overlap

A student can press refresh while the scheduled job is running. PostgreSQL grants one renewable 120-second lease per connection. A competing request returns a coalesced status without fetching again. If the worker dies, the lease expires and another run can take over.

The publisher checks the connection version, run number and live lease before writing courses, assignments and sync status in one transaction. An expired worker cannot overwrite newer work. Replaying a committed run returns the saved count. A partial fetch keeps missing work and skips archive decisions. Student edits survive publication. [Sync decision](docs/adr/0002-canvas-sync-idempotency.md) · [Publication tests](supabase/tests/canvas_sync_publish.sql)

### Two workers try to send the same reminder

The [nudge engine](src/trigger/nudge-engine.ts) claims work before sending. Overdue and productive-window reminders use a database cooldown. Deadline reminders track the assignment’s deadline revision, so extending a deadline can make a new one-hour reminder eligible. The worker rechecks eligibility before delivery and releases unsuccessful claims when no device accepts a push.

A worker can crash after the push provider accepts a request. Keeping the claim limits duplicates but can cost a reminder if delivery was uncertain. One claim can fan out to several devices. [Notification decision](docs/adr/0003-notification-claims.md) · [Claim race test](supabase/tests/nudge_claim.sql)

### A semester disappears from the roster

A missing course can mean a temporary roster change. On a full sync, the database considers roster presence, course and term end dates, last sighting and assignment deadlines. For example, a previously seen course with a known end date gets a 14-day grace period. The `active_assignments` view filters archived courses before pagination. A returning course becomes visible again with its coursework intact. [Archive rules and view](supabase/schema.sql)

### Student records and Canvas credentials

Supabase row-level security (RLS) scopes browser reads and writes to the signed-in owner. Composite foreign keys check ownership across related records. The active view uses the caller’s permissions. Browser roles cannot read Canvas credentials or sync leases. Privileged workers bypass RLS, so they must scope operations to the verified owner. [Two-user isolation test](supabase/tests/two_user_rls.sql)

[Connect](src/app/api/canvas/connect/route.ts) verifies the token against Canvas and requires disconnecting before switching accounts on the same host. Legacy connections bind on their first verified reconnect. [AES-256-GCM encryption](src/lib/crypto.ts) binds current token ciphertext to the owner and host. If Canvas rejects a token, saved coursework remains available while the student reconnects.

## Synthetic load results

On **2027-01-01 UTC**, the [load fixture](src/lib/__tests__/load-proof.ts) ran on Darwin arm64 with Node 26.11.1 and disposable PostgreSQL 16.16. It used real database claims, mocked Canvas HTTPS with 25 ms per response, and mock push delivery.

| Scenario | Observed result | Time |
| --- | --- | ---: |
| 12 overlapping sync attempts for one student | 11 coalesced, one fetch cycle of three requests | 292 ms |
| 24 other students across two hosts | 24 published, 72 requests, peak five in flight per host | 725 ms |
| 12 workers racing for one overdue reminder and one device | One persisted claim and one mock send | 198 ms |
| 200 sequential dashboard reads after 10 warmups | 144 rows per read from 240,000 seeded assignments | p50 0.065 ms, p95 0.082 ms |

The first three times include Docker and database client startup per RPC. Dashboard percentiles measure SQL execution under authenticated RLS, excluding planning, network and rendering. The concurrency cap applies within one process. These synthetic runs do not establish production capacity. [Exact setup, command and measured output](docs/load-test.md)

## Limits

- The Canvas planner fetch covers 30 days back and 60 days ahead, supplemented by undated assignments. Canvas permissions and publication state limit what can be imported.
- Workload counts deadlines. A short quiz and a term paper each count once. Activity scores cannot tell how long a student studied.
- Quiet hours, notification settings, browser support and device permissions affect delivery. On iOS, install the Home Screen app before enabling push.

## Run locally

Use Node.js 24 and npm. You need your own Supabase project, Upstash Redis, NVIDIA NIM credentials, Web Push keys, Trigger.dev project, and a Canvas account that allows personal access tokens. There is no bundled demo account or offline demo mode.

```sh
git clone https://github.com/sthakri/coursecue.git
cd coursecue
npm ci
```

Create `.env.local` at the repository root with the following values. Validation in [src/lib/env.ts](src/lib/env.ts) requires integration credentials even when scheduled reminders are disabled.

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Your Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anonymous key, used with row-level security |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Public key from your VAPID pair |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase service-role key |
| `NIM_API_KEY` | NVIDIA NIM API key |
| `VAPID_PRIVATE_KEY` | Private key from the same VAPID pair |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis REST URL |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST token |
| `TRIGGER_SECRET_KEY` | Trigger.dev environment secret key |
| `ENCRYPTION_KEY` | A 32-byte key encoded as padded base64 |
| `NUDGE_ENABLED` | `false` until you intend to send scheduled reminders |

Optional AI overrides are `NIM_BASE_URL` (default `https://integrate.api.nvidia.com/v1`) and `NIM_MODEL` (default `mistralai/mistral-nemotron`). Each user enters their Canvas hostname and token during onboarding.

Set optional `APP_URL` to your verified production origin, including `https://`, when using a custom domain. Sitemap and robots URLs prefer this value, then Vercel's `VERCEL_PROJECT_PRODUCTION_URL`, then the current request origin. No production domain is hardcoded.

Generate the Web Push key pair and encryption key:

```sh
npx web-push generate-vapid-keys
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Keep credentials out of Git. Reuse the encryption key wherever the same database's Canvas tokens are read; changing it makes existing tokens unreadable. Preserve the VAPID pair for existing push subscriptions. Only browser-safe values belong in `NEXT_PUBLIC_*` variables.

For a **new, empty** Supabase project, run the [schema snapshot](supabase/schema.sql) in the SQL Editor. The [migrations](supabase/migrations/) are the source of truth for schema changes and assume an existing database. Apply only migrations missing from your database, including any changes newer than the snapshot.

Configure Supabase Auth URLs for your local app and deployed origin, including `/auth/callback`. Signup uses email confirmation. Password recovery uses a code-entry flow: the Reset password email template must display `{{ .Token }}` rather than a clickable `{{ .ConfirmationURL }}`.

```sh
npm run dev
```

Open `http://localhost:3000`, create an account, and complete onboarding with your Canvas domain, personal token, and timezone.

For scheduled jobs, set your own project ID in [trigger.config.ts](trigger.config.ts), configure matching worker secrets and run `npx trigger.dev@4.6.3 dev` in a second terminal. Keep reminders disabled until you intend to send them. Test installation and push with a production build over HTTPS.

## Tests and verification

```sh
npm run lint
npx tsc --noEmit
npm test
npm run build
```

The default suite mocks external integrations. With local Docker running, run the opt-in load case separately. It creates and removes its own network-isolated PostgreSQL container.

```sh
LOAD_PROOF=1 npm test -- src/lib/__tests__/nudge-safety.test.ts -t 'synthetic load proof'
```

For database policy and concurrency tests, use an empty disposable database with Supabase roles and the schema loaded. Follow each [SQL fixture’s prerequisites](supabase/tests/) before running it. For example, run the owner isolation check against a local disposable database named `coursecue_test`.

```sh
psql -X -v ON_ERROR_STOP=1 -d coursecue_test -f supabase/tests/two_user_rls.sql
```

## Product and architecture decisions

The [product requirements](docs/prd.md) define the student problem and success criteria. The [v2 design](docs/design.md) describes the target module boundaries and recovery flows. The decisions explain [why the worker runs separately](docs/adr/0001-modular-monolith-plus-worker.md), [how sync retries stay safe](docs/adr/0002-canvas-sync-idempotency.md) and [how notification claims handle duplicates](docs/adr/0003-notification-claims.md).
