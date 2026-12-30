# ADR 0001 — Modular monolith plus one worker

**Status** Accepted
**Date** 2026-12-30

## Context

Students need a responsive planner while Canvas requests wait or retry.
The workload chart and reminders both depend on current assignment state.

## Decision

Use a Next.js modular monolith for interactive requests. Extract one
Trigger.dev worker for scheduled and on-demand Canvas syncs and reminder
delivery. Both deployments share module functions and one Supabase database.
Jobs carry identifiers, never credentials.

Keep six modules. Auth verifies identity, canvas-sync manages connections
and fetches Canvas data, and assignments publishes snapshots and owns local
overrides. Workload groups assignment reads without persistent state.
Settings owns preferences. Notifications owns schedules and delivery attempts.
Only the owning module writes its tables. All callers, including the worker,
request changes through that module's public functions.

## Alternatives rejected

Microservices would introduce network failures, data replication and
deployment coordination for reads that currently share assignment state.
Running sync inside page requests would expose students to Canvas delays.

## Consequences

Worker concurrency can scale independently of web traffic. Both deployments
share database capacity. Long syncs can delay alerts, so reserve reminder
concurrency in the same worker when queue age grows.
