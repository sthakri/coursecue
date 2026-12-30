# CourseCue agent instructions

## Commands

```sh
npm ci
npm run lint
npm test
npx tsc --noEmit
npm run build
```

Use `npm run dev` for local development. Both Next.js scripts select webpack.

## Before changing code

Read the [PRD](docs/prd.md) for scope, the [design](docs/design.md) for
contracts and [Git workflow](docs/git-workflow.md) for delivery.
Check the relevant [ADRs](docs/adr/) before changing an accepted decision.
Ask the owner if scope or architecture is unclear.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Module map

Trace the request from `src/app/` or the worker in `src/trigger/` to its
owner. Use these logical boundaries even where modules share a directory.

| Module | Start here when changing |
| --- | --- |
| auth | Identity, sessions and authenticated student IDs |
| canvas-sync | Connections, Canvas requests, leases and sync status |
| assignments | Snapshots, submission observations and local overrides |
| notifications | Subscriptions, reminder schedules, claims and delivery |
| workload | Local-day counts and assignment drill-down |
| settings | Time zone, consent, quiet hours and preview preferences |

## Invariants

- Only the owning module writes its tables. Call its public functions.
- Store instants in UTC. Use the student's time zone for display and day boundaries.
- Enforce owner-based Supabase RLS on student reads and writes. Verify parent
  ownership. Keep the service role key server-only and scope privileged jobs
  to the verified owner even when they bypass RLS.
- Never log Canvas tokens, authorization headers, raw responses or secrets.
  Pass identifiers to jobs. Read validated configuration from `src/lib/env.ts`.
- Keep sync idempotent. Replaying a published run succeeds without writes.
  Reject older runs and preserve student overrides and reminder times.
- Use design tokens from `src/app/globals.css`. Never hardcode colors.
  Style callers through `className` and leave UI primitives intact.
- Validate external input and rate-limit public routes. Use the server
  Supabase client in server code and the browser client in Client Components.

## Git rules

- One task, one short-lived branch from latest `origin/main`, one PR.
- Keep the PR under 200 substantive lines. Propose a split before coding
  if it would exceed the limit.
- Stage named files or hunks, review `git diff --staged` and make atomic
  Conventional Commits in dependency order. Separate refactors and formatting.
- Fetch before opening the PR. Rebase only if main moved. After rebasing
  your own published branch, use `git push --force-with-lease`.

## Never do

- Never push to main or rewrite shared history.
- Never edit applied migrations. Add a new migration for corrections.
- Never add a dependency without asking the owner first.
- Never stage blindly with `git add .` or commit secrets.

## Done means

- Commit tests with the logic they cover. Verify the final branch after any rebase.
- Report exact commands, exit codes and output. Redact secrets before sharing.
- Complete all five PR sections in the workflow. Use the intended squash
  subject as the title. Check the file list and give the owner the PR link.
- Stop for owner review. The owner approves and merges.
