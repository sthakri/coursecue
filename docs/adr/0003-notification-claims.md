# ADR 0003 — Claim reminder occurrences per subscription

**Status** Accepted
**Date** 2026-12-30

## Context

Two jobs can pick up the same reminder. Students may cancel or reschedule
while a job waits. A worker can crash after sending a push but before
recording whether the push service accepted it.

## Decision

Notifications validates assignment ownership and opt-in before scheduling.
Edits and cancellations increment the revision, invalidating older jobs.

The worker claims each due occurrence with the unique key
`(reminder_id, revision, scheduled_at, subscription_id)`.
Duplicate jobs skip claimed or accepted occurrences. Immediately before
sending, recheck revision, consent, quiet hours and assignment state.
Skip cancelled reminders and completed, submitted or removed work.
During quiet hours, defer to the next allowed time and repeat the checks.

Record push acceptance per subscription. Retry only definite transient
rejections. If the worker crashes after starting a send, mark the expired
claim uncertain and suppress automatic resend.

## Alternatives rejected

Claiming by reminder ID alone would suppress revised schedules or delivery
to another subscription. Retrying every uncertain send could duplicate
a push that the service already accepted.

## Consequences

Each subscription has an independent acceptance record. A student may
miss an alert if the worker cannot establish whether the service accepted
the push. We accept that risk to avoid resending the same attempt.
