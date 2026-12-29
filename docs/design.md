# CourseCue v2 design

[Product requirements](prd.md) · Proposed architecture

## Runtime boundaries

Use a modular monolith in Next.js with one extracted Trigger.dev worker.
The web app handles interactive requests. The worker runs scheduled and
on-demand syncs and delivers reminders, so Canvas latency and retries stay
off the page request path. Both deployments use the same module functions
and Supabase database. Jobs carry identifiers, never credentials.

```mermaid
flowchart LR
  Student --> Web[Next.js]
  Web -->|request refresh| Worker[Trigger.dev worker]
  Timer[Trigger.dev schedules] --> Worker
  subgraph Modules[Shared application modules]
    Auth[auth]
    Settings[settings]
    Sync[canvas-sync]
    Assignments[assignments]
    Workload[workload]
    Notifications[notifications]
    Workload -->|read| Assignments
    Sync -->|apply snapshot| Assignments
    Notifications -->|read| Assignments
    Notifications -->|read| Settings
  end
  Web --> Auth
  Web --> Settings
  Web --> Workload
  Web --> Notifications
  Worker --> Sync
  Worker --> Notifications
  Sync --> Canvas[Canvas API]
  Notifications --> Push[Web Push]
  Modules --> DB[(Supabase)]
```

Reject microservices. The chart and reminders both need current assignment
state. Separate services would add network failures, data replication and
deployment coordination before these reads need independent capacity.
Worker concurrency can already scale separately from web traffic.

## Module contracts

Only the owning module writes its tables. Call its public functions for
changes, including from the worker. No cross-module database writes.

| Module | Owns | Public responsibilities |
| --- | --- | --- |
| auth | Supabase identity and sessions | Verify the student and supply their ID to web operations. |
| canvas-sync | Canvas connections, credentials, run leases and sync status | Connect, disconnect, fetch and normalize Canvas data. |
| assignments | Canvas snapshots, submission observations and student overrides | Publish a complete snapshot, edit local state, list work and delete imported records. |
| notifications | Push subscriptions, reminder schedules and delivery attempts | Schedule, cancel, claim and send reminders. |
| workload | No persistent state | Group assignment reads by local day and return counts with drill-down items. |
| settings | Time zone, reminder consent, quiet hours and preview preferences | Validate edits and supply effective preferences. |

## Data ownership and identity

- **Canvas fields.** Use a unique key of
  `(user_id, canvas_host, canvas_course_id, canvas_assignment_id)`.
  Upsert course name, title, Canvas URL, individual due instant (nullable),
  submission status, excusal and removal state. Store instants in UTC.
  Bind a connection to the verified Canvas account. Require deletion of
  prior imports before switching accounts on the same host.
- **Student fields.** Keep local completion and dismissal in a separate
  overrides table keyed by the internal assignment ID and owner. Reminders
  reference that stable ID and store the student's chosen instant and revision.
  Sync cannot update these fields. Moving a deadline changes the chart but
  leaves the selected reminder time editable. Local completion never counts
  as a Canvas submission.
- **Measurement.** Record Canvas missing status per assignment and deadline
  at the PRD's one-day checkpoint. Mark unavailable observations unknown.
  Exclude unknown and excused work and report eligible counts. Historical
  imports alone cannot establish a past checkpoint.

## Flows and recovery

### Canvas sync

1. Rate-limit manual refreshes and coalesce them with scheduled work per
   connection. Acquire a time-limited lease with a monotonically increasing
   run number. Fetch all pages for the selected courses, respecting Canvas
   throttling and retry delays. Limit concurrency per institution.
2. Pass the complete result to assignments. In one transaction, lock the
   student's snapshot version, reject older runs, upsert by the unique key
   and mark absent work removed only within fully enumerated courses.
   Record the published run number and timestamp with the snapshot.
3. Show that timestamp with the list. If the worker crashes mid-sync, the
   lease expires and another run can restart. A retry of an already published
   run returns success without rewriting rows. A partial fetch cannot erase work.
4. If Canvas is down, retain the last snapshot, show stale status and retry
   with bounded exponential backoff and jitter. On an expired token, stop
   retries and prompt reconnection. Disconnect invalidates queued runs.
   For deletion, drain active runs, cancel reminders through notifications
   and purge imports through assignments. Retry incomplete steps idempotently.

### Reminder delivery

1. Validate assignment ownership and opt-in before scheduling. Editing or
   cancelling increments the revision so old jobs become invalid.
2. The worker claims each due occurrence with a unique key of
   `(reminder_id, revision, scheduled_at, subscription_id)`. Immediately
   before sending, recheck revision, consent, quiet hours and assignment
   state. Skip cancelled, completed, submitted or removed work. Defer quiet
   hours to the next allowed time and recheck then.
3. Record push acceptance per subscription. Duplicate jobs skip claimed or
   accepted occurrences. Retry definite transient rejections only. If the
   worker crashes after starting a send, mark the expired claim uncertain
   and avoid automatic resend. This can lose an alert when acceptance is
   unknown, but prevents a second push for the same attempt.

### Workload chart read

Resolve the student's time zone from settings. Convert the requested local
date range to half-open UTC bounds. Read active, incomplete, visible work
through assignments using an index on user and due time. Group by local
calendar date, including zero-count days. Use the same rows for drill-down.
Show undated items separately. No Canvas requests occur during chart reads.

## Scaling hypotheses

Assume similar course loads and clustered deadlines. Validate with queue
age, Canvas throttling, chart latency and cost per active student.

| Active users | Likely first bottleneck | Scale first |
| --- | --- | --- |
| 100 | Repeated refreshes at one campus exhaust Canvas capacity. | Coalesce requests and stagger scheduled starts per host. |
| 1k | Long syncs delay time-sensitive reminders. | Reserve reminder concurrency in the same worker and cap parallel syncs. |
| 10k | Concurrent snapshot writes and chart reads saturate database connections. | Bound pooled connections and batch upserts. Increase database capacity if waits persist. |

## Security and privacy

- Enforce Supabase RLS on every student table for reads and writes using
  the authenticated owner ID. Check parent ownership for related rows.
  Deny browser access to credential, lease and delivery internals.
- Keep privileged credentials server-side. Worker operations must scope every
  query to the verified connection owner and validate assignment ownership,
  even when privileged access bypasses RLS.
- Encrypt Canvas tokens with authenticated encryption before storage. Keep
  versioned keys outside the database and bind ciphertext to owner and host.
  Decrypt only for authorized Canvas requests to the validated HTTPS host.
  Reject off-host redirects and pagination links. Never log tokens, headers,
  raw responses or job secrets. Log run IDs, timings and error categories.
- Default to discreet push text. Delete credentials on disconnect and
  include submission observations when deleting imported student data.
