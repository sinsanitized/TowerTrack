# Architecture

## Request and data boundaries

Next.js App Router pages under `app/(app)` render the authenticated UI.
`lib/auth.ts` validates signed HTTP-only sessions and resolves the active user
in PostgreSQL. Server actions live under `app/actions` by domain, including
towers, customers, users, rule profiles, service events, and cleaning jobs.
Write paths enforce roles and organization scope on the server. Audited
compliance mutations persist the change, audit entry, and projection rebuild in
one transaction.

Service-event actions check the role, parse the request, and handle navigation.
`lib/service-event-recording.ts` owns the record transaction.
`lib/service-event-history.ts` owns correction and void transactions.
`lib/service-event-validation.ts` applies the same sample-link and activity
conflict checks to new and corrected records.

Prisma owns the schema and migrations. Local Compose runs PostgreSQL 17 and
Caddy. Production Compose connects to Supabase Postgres and runs a separate
backup service for database dumps and the persistent uploads volume. See
[Deployment](DEPLOYMENT.md) and [Backup and restore](BACKUP_RESTORE.md).

## How a date gets calculated

1. An action records a service event with its tower, date, actor, and any
   linked evidence. Corrections preserve the original record.
2. `lib/obligation-projections.ts` takes a transaction-scoped per-tower lock,
   resolves effective profile assignments and shared rules, and rebuilds the
   affected projection from the active event history.
3. `lib/obligation-engine.ts` calculates obligations and timing.
   `lib/compliance-projection/` handles event replay, lifecycle updates,
   planned visits, and persisted status. `lib/rule-profile.ts` compiles the
   versioned rule data.
4. `lib/queries.ts` reads projected obligations for Today, tower views, and
   Deadlines. `lib/deadline-view.ts` formats the register rows.

Calendar-based compliance values use date-only inputs and UTC storage.
Company working-day calculations live in
`lib/rule-definitions/company-work-calendar.ts`. Keep scheduling targets and
legal deadline dates distinct when adding a workflow.

## Cleaning jobs

Calendar uses visit and activity records for cleaning jobs. Completing a
planned job records actual event dates for the selected towers. Planned
activity alone has no effect on the compliance clock. Cleaning and sampling
use independent activities and completion evidence.

## Where to change behavior

| Change                                          | Start here                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------- |
| Versioned requirements and company calendar     | `lib/rule-definitions/`, `lib/rule-profile.ts`                            |
| Deadline generation or qualification            | `lib/obligation-engine.ts`, `lib/compliance-projection/`                  |
| Record service events and change responsibility | `app/actions/service-events.ts` and `lib/service-event-recording.ts`      |
| Correct or void a historical event              | `app/actions/service-event-history.ts` and `lib/service-event-history.ts` |
| Display and work queues                         | `lib/queries.ts`, `lib/deadline-view.ts`, `app/(app)/`                    |
| Legacy workbook review and import               | `lib/legacy-import/`, [import guide](LEGACY_EXCEL_IMPORT.md)              |

Use the existing tests for date-only semantics, effective profiles, reporting,
and concurrent event writes when changing the relevant code. The
[synthetic benchmark](scripts/benchmark-compliance.ts) measures query and replay
performance against a migrated and seeded disposable `towertrack_perf_test`
database. Planning groups verified active event evidence in PostgreSQL to
retrieve the latest dates it needs. For projection differences, run the
[comparison utility against an isolated restore](docs/ENGINEERING_ROADMAP.md#running-a-projection-comparison).
