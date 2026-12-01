# CourseCue

**Your Canvas coursework, organised around what comes next.**

[Open CourseCue](https://coursecue.vercel.app) · [Installation help](https://coursecue.vercel.app/install) · [Feedback](https://coursecue.vercel.app/feedback)

CourseCue brings Canvas coursework into one dashboard with upcoming deadlines, a searchable planner, workload charts, and configurable reminders.

Built with **Next.js · React · TypeScript · Supabase · D3 · Trigger.dev**. The web app runs on **Vercel**; scheduled jobs run separately on **Trigger.dev**.

## What it does

| Area | Current implementation |
| --- | --- |
| Canvas sync | Imports assignments, quizzes, graded discussions, and undated coursework from active courses. Sync manually or let CourseCue check every 30 minutes. |
| Assignment planner | Date groups, search, course filters, 7/14/30-day windows, and pagination. Completion and dismissal states survive sync. |
| Workload | D3 heatmaps and charts show upcoming coursework and recorded activity. |
| Study reminders | Deadline, recent-overdue, and activity-based reminders, with quiet hours, frequency settings, and pause controls. |
| Mobile access | Installable PWA with Web Push on supported browsers and devices. |

Canvas imports cover the past 30 days and next 60 days, plus undated assignments in active courses. Previously synced work remains available. Exams appear when Canvas exposes them as assignments or quizzes; unpublished and inaccessible content cannot be imported.

Marking an assignment complete or dismissing it updates CourseCue only; it does not submit work to Canvas. Activity insights use dashboard activity scores and heuristics rather than measuring study time or predicting academic performance. Push delivery depends on device support, permission, and configured background jobs.

## Install on your phone

- **iPhone or iPad** — Open CourseCue in Safari, tap **Share**, then **Add to Home Screen**. Turn on **Open as Web App** if shown and tap **Add**. Push reminders require iOS or iPadOS 16.4 or later and the Home Screen app.
- **Android** — Open CourseCue in Chrome, tap **More**, then **Install and create shortcut** and **Install**. The menu may also show **Install app** or **Add to Home screen**.

Open CourseCue from the new icon, sign in, and enable nudges from **Settings** if you want reminders. You can send a test to that device from the same section. [Full installation steps](https://coursecue.vercel.app/install)

## When Canvas asks you to reconnect

CourseCue checks your access token during manual and scheduled syncs. If Canvas rejects the token, the dashboard shows a reconnect notice. It stays there across reloads and on your other devices. Create a new token in Canvas, then choose **Reconnect Canvas** from the notice or Settings. Coursework already saved in CourseCue stays available while sync is paused.

## Feedback

Use **Feedback** in the app navigation to open an email draft for suggestions, questions, or bugs. Public technical reports can go to [GitHub Issues](https://github.com/sthakri/coursecue/issues). Please keep passwords, Canvas tokens, and private coursework out of reports.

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

For a **new, empty** Supabase project, run [supabase/schema.sql](supabase/schema.sql) in the SQL Editor. It includes current tables, indexes, and row-level security policies. The files in [supabase/migrations/](supabase/migrations/) are historical, manually applied upgrades; many are already included in the schema. For an existing database, apply only missing changes instead of replaying every file or blindly rerunning the schema.

Configure Supabase Auth URLs for your local app and deployed origin, including `/auth/callback`. Signup uses email confirmation. Password recovery uses a code-entry flow: the Reset password email template must display `{{ .Token }}` rather than a clickable `{{ .ConfirmationURL }}`.

```sh
npm run dev
```

Open [localhost:3000](http://localhost:3000), create an account, and complete onboarding with your Canvas domain, personal token, and timezone.

## Repository layout

```text
src/
├── app/                     # App Router pages, layouts, server actions, API routes
├── components/
│   ├── assignments/         # Planner, assignment rows, workload alerts
│   ├── auth/                # Authentication branding and onboarding
│   ├── canvas/              # Sync controls and connection state
│   ├── dashboard/           # Dashboard navigation
│   ├── insights/            # D3 charts, activity tracking, insight cards
│   ├── push/                # Notification permission and test controls
│   ├── pwa/                 # Mobile browser and installation guidance
│   ├── settings/            # Notification preferences
│   └── ui/                  # Shared shadcn/ui primitives
├── lib/                     # Domain rules, integrations, state, validated env
│   ├── __tests__/           # Unit and regression tests
│   └── supabase/            # Server and browser clients
├── trigger/                 # Scheduled Canvas sync and nudge engine
├── database.types.ts        # Supabase database types
└── proxy.ts                 # Session refresh and route access
supabase/                    # Database schema and historical migrations
public/                      # Icons and PWA manifest
worker/                      # Custom Web Push service worker handlers
```

Canvas sync writes to Supabase. The web app reads that data for the planner and D3 dashboard. Trigger.dev calculates deadlines and sends reminders through Web Push. NVIDIA NIM drafts activity reminder copy from a generic prompt with no coursework, identifiers, or timezone data. Client state uses Zustand and API rate limiting uses Upstash Redis.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Local Next.js server with webpack |
| `npm run build` | Production build with webpack and generated PWA assets |
| `npm start` | Serve an existing production build |
| `npm run lint` | ESLint checks |
| `npm test` | Vitest unit and regression suite |
| `npm run test:watch` | Run tests during development |
| `npx tsc --noEmit` | Type checking |

The webpack flags are intentional: the current `next-pwa` integration uses webpack. Dependency versions are recorded in [package.json](package.json) and pinned by [package-lock.json](package-lock.json).

GitHub Actions runs lint, tests, and route type generation and checking on pull requests and pushes to `master` without service credentials.

## Hosting and background jobs

Vercel builds the web app using `npm run build`. Keep the repository root, Next.js output defaults, and function paths in [vercel.json](vercel.json). Configure environment variables for the relevant Vercel environment before building; changing `NEXT_PUBLIC_*` values requires a rebuild. The build generates the service worker and the app registers it on load. Test installation and notifications with a production build and a supported browser. Remote device testing needs HTTPS.

Canvas sync and reminder schedules run on Trigger.dev separately. A Git push to Vercel does not update these jobs or apply database migrations. For your own instance, set your project ID in [trigger.config.ts](trigger.config.ts) and configure the job environment with the required Supabase, encryption, AI, Redis, Trigger.dev, and VAPID values. Loading `.env.local` in Next.js does not configure hosted jobs.

For an existing database, apply [the Canvas reconnect migration](supabase/migrations/20261130_profiles_canvas_reconnect_required.sql) before deploying the web app and Trigger.dev tasks. It adds the reconnect status and a connection ID that changes whenever a token is replaced.

Use the CLI version matching the installed SDK:

```sh
npx trigger.dev@4.6.3 dev
# After verification, deploy production tasks separately:
npx trigger.dev@4.6.3 deploy
```

Canvas sync is scheduled every 30 minutes (`5,35 * * * *`, UTC); the nudge engine checks every 15 minutes (`*/15 * * * *`, UTC). Set `NUDGE_ENABLED=true` only when reminders should be sent. Overdue reminders are eligible during the first 72 hours after a deadline, at most once per assignment per 24 hours. Older overdue work remains accessible in the planner.

Before publishing a change, run tests, lint, type checking, and a production build with valid configuration. Tests use mocked integrations; a successful build does not prove live credentials, database migration state, scheduled runs, or device delivery. Verify those separately when changing the affected integration.

## Contributing

Suggestions and bug reports are welcome through [GitHub Issues](https://github.com/sthakri/coursecue/issues). For a substantial feature, describe the student problem and proposed scope first. Keep pull requests focused, explain the resulting behaviour and verification, and identify any database changes or separate Trigger.dev deployment.

Follow the existing feature folders and strict TypeScript conventions. Use validated environment variables, the appropriate Supabase client, input validation, and API rate limits. Keep scheduled work in `src/trigger/`, AI requests in `src/lib/nim.ts`, charts in D3, and shared state in Zustand. Style components with semantic tokens from `src/app/globals.css` and keep shared UI primitives unchanged. Add regression coverage for behaviour changes and run the checks above before submitting.
