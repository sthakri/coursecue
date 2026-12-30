# ADR 0002 — Publish Canvas snapshots idempotently

**Status** Accepted
**Date** 2026-12-30

## Context

Manual refreshes can overlap scheduled syncs. A worker can crash between
pages or retry after publication. Students expect their edits to survive
even when an instructor moves a deadline.

## Decision

Bind the connection to a verified Canvas account. Require deletion of prior
imports before switching accounts on the same host. In canvas-sync, coalesce
refreshes per connection, acquire a time-limited lease with a monotonically
increasing run number and fetch every page for the selected courses.

Pass the complete result to assignments. In one transaction, lock the
student's snapshot version, reject older runs and return success without
writes for an already published run. Upsert Canvas fields by the unique key
`(user_id, canvas_host, canvas_course_id, canvas_assignment_id)`.
Mark absent work removed only in fully enumerated courses. Publish the
run number and timestamp with the snapshot.

Keep completion and dismissal in separate overrides keyed by owner and
internal assignment ID. Reminders reference that stable ID. Sync updates
Canvas deadlines and submission state without editing overrides or reminder
times. Local completion never counts as a Canvas submission.

## Alternatives rejected

Replacing rows would break stable reminder references. Inferring removals
from partial pages could hide real work. A lease alone cannot prevent an
older run from publishing after a newer one.

## Consequences

After a crash, another run can restart when the lease expires. Students
see the last published timestamp and stale status during an outage.
A changed deadline updates the chart while the student retains control
of the reminder time.
