# TowerTrack engineering roadmap

Phase 0 audited the clean `dev` checkout at `62e6a3e`. This is the baseline
for CSI's internal deployment. Phase 1 requires CSI approval. No application
code, database migration, or production configuration was changed during this
audit.

## Scope and decision

The current architecture is appropriate for one maintainer. Continue with the
Next.js application and PostgreSQL, and make changes at the existing domain
boundaries. The most consequential code findings concern historical rule
versions, visit completion, and the distinction between missing evidence and
confirmed results. Production readiness remains unverified until CSI validates
the deployment and performs an isolated recovery drill.

**Priorities.** P0 blocks release. P1 can compromise compliance records,
availability, or a material production safeguard. P2 is a bounded operational
or regression risk. P3 is a maintainability or efficiency improvement.
Complexity is relative: small is a narrowly scoped change, medium spans one
workflow, and large spans records, deployment boundaries, or multiple views.
“Confirmed” means demonstrated by a test or directly established by the
instructions the code executes. It does not imply that live data was affected.

## Repository and existing safeguards

| Area                            | Current safeguards and audit evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication                  | `lib/auth.ts:9–59` rejects the development secret in production, sets HTTP-only Secure SameSite=Lax production cookies, and reloads the active user's role and organization from PostgreSQL. The login route uses a dummy password hash for unknown accounts, and `lib/login-rate-limit.ts` persists account throttling across app processes.                                                                                                                                                                                                                   |
| Authorization                   | `lib/tenant-scope.ts`, `app/api/search/route.ts:8–26`, `app/api/export/planning/route.ts:4–11`, and `app/actions/service-events.ts:161–190,540–571,714–737` enforce server-side role or tenant filters. Legacy endpoints require admin and resolve batches by organization. Existing tests include scope predicates, anonymous import/export, role changes, and two-organization profile isolation. Evidence is sampled across request boundaries. A complete negative authorization matrix remains open.                                                       |
| Event integrity                 | `app/actions/service-events.ts:180–185,386–425,571–699,737–790` locks each tower before validation and mutation. The correction/void paths conditionally update active originals, preserve the event record, handle linked results, audit, and rebuild in the transaction. See the correction and audit-actor migrations dated July 17, plus the unique lab sample/source links in `prisma/schema.prisma:514–546,646–668`. The PostgreSQL suite covers linked result and void serialization, late portal reporting, annual certification and rebuilds.          |
| Rules and replay                | `lib/obligation-projections.ts` is a 254-line coordinator over `lib/compliance-projection/`. It filters unverified imports out of replay and uses active, ordered events. Shared baseline selection excludes organization copies, and explicit assignments are scoped to the owning organization in `lib/compliance-projection/rules.ts:26–81` and `lib/rule-profile.ts`. NYC composes the NYC and NYS baselines. NYS-only, custom and NJ monitoring coverage remain distinct. Existing Chapter 8 and NYS matrices support verification of configured behavior. |
| Dates                           | `lib/date.ts:3–50,94–149` provides validated date-only values, UTC conversion, the New York operating date and validation of nonexistent local times. Date-only schema fields use PostgreSQL `date`. Workdays and holidays are company policy. Time limits without confirmed timestamps require review under the existing workflow.                                                                                                                                                                                                                             |
| Reporting and plans             | `lib/compliance-projection/event-replay.ts:126–185` links portal submissions and NYS certifications during replay. Tests cover late reporting without moving the routine sampling anchor. `lib/compliance-projection/planned-visits.ts` marks planning state separately from completed work. Cleaning and sampling have separate completion evidence.                                                                                                                                                                                                           |
| Data model                      | The schema protects audit actors, event correction links, lab-result references, unique job/tower links and organization/workbook identity. The active assignment partial unique index is in migration `20260730233000_tower_rule_configuration`. These enforce record relationships. They do not make duplicated requests or all state transitions idempotent.                                                                                                                                                                                                 |
| Deployment and recovery         | The entrypoint validates secret/test settings and deploys checked-in migrations. Production Compose uses Supabase, Caddy and a distinct backup connection. The backup tool already has locking, checksums, an archive manifest, encrypted paired Restic snapshots and retention. The CI backup job exercises retention, restoration and incomplete-pair detection. Application health probes PostgreSQL without exposing connection strings.                                                                                                                    |
| Legacy import                   | `app/api/import/legacy-excel/` and `lib/legacy-import/` provide preview, selection, organization-scoped hashes, row provenance, unverified events and guarded rollback. `tests/fixtures/legacy-import-sanitized.xlsx` is the only tracked workbook. The CSV endpoint is preview-only and the export encoder escapes formula-like cells.                                                                                                                                                                                                                         |
| Maintainability and performance | The previously cited `app/actions.ts` no longer exists. Six action modules are separated by domain. `lib/service-event-command.ts` handles parsing without database writes. Search returns at most eight results. History and Samples paginate. `scripts/benchmark-compliance.ts` already measures a synthetic replay and write and provides a starting point for the size matrix.                                                                                                                                                                              |
| Documentation                   | Read `AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `BUSINESS_RULES.md`, `ASSUMPTIONS.md`, `REGULATORY_REFERENCES.md`, `DEPLOYMENT.md`, and `BACKUP_RESTORE.md`. `CORE_LOGIC_CHECKLIST.md` is absent from this checkout and tracked paths. Existing references are the AGENTS invariants, business rules, NYS matrix and regression suites. This audit evaluated configured behavior and did not independently certify current legal coverage.                                                                                                                    |

## Prioritized findings

### P0-01 · Production release evidence is missing

- **Classification and impact.** Operational gate. The repository defines a 15-minute database RPO with PITR, 24-hour file RPO, four-hour RTO and a successful drill within 30 days. The active deployment, repository and restore point were unavailable to this audit. CSI could lose its compliance and audit history if the configured recovery chain does not work.
- **Evidence.** `BACKUP_RESTORE.md:11–16,70–120,224–229`, `DEPLOYMENT.md:25–49`, `docker-compose.supabase.yml:32–80`, and `.github/workflows/quality.yml:62–158` specify requirements and synthetic checks, rather than production execution evidence.
- **Phase 4 · Medium.** Have CSI verify PITR, independent encrypted backups, credential recovery, alert delivery and repository permissions. Restore a known complete pair to a disposable database and upload volume, reconcile counts, test sign-in and record actual RPO/RTO. Requires operator access and protected storage. No schema migration. No confirmed P0 application defect was established.

### P1-01 · Login throttling depends on PostgreSQL session timezone

- **Classification and impact.** Confirmed PostgreSQL integration failure on the isolated New York session. The fifth failed attempt reports a block, but a subsequent connection reads it as unblocked. Environments using UTC can mask this failure.
- **Evidence.** `lib/login-rate-limit.ts:12–45` mixes Prisma predicates with a raw upsert that writes a JavaScript Date into a timezone-free `TIMESTAMP(3)` column. See `prisma/migrations/20261210120000_persist_login_rate_limits/migration.sql:1–7` and the failing assertion at `tests/login-rate-limit.test.ts:34`. A read-only SQL check confirmed that converting a UTC instant to this column type in the New York session yields local wall time.
- **Phase 1 · Small/medium.** Make storage, expiry and comparison use one instant representation. Keep PostgreSQL persistence. If changing the column type, use an additive or explicitly interpreted migration and agree on handling short-lived existing counters. Require the real two-connection test under UTC and America/New_York, including threshold, expiry, successful reset and an API-level block test.

### P1-02 · Cleaning visits can produce conflicting completion evidence

- **Classification and impact.** Confirmed state-transition defect from code inspection. Duplicate requests can pass the same pre-transaction check and then write two active cleaning events. A later write can replace the job's pointer. Cancellation also marks completed activities cancelled, and completion actions do not require a live activity or a completed chemical addition in the transaction. Recorded field history and Calendar can disagree.
- **Evidence.** `app/actions/scheduling.ts:312–349,376–423,442–457,485–542,578–612` checks state before writes. The per-tower lock is acquired inside rebuild after those writes. `prisma/schema.prisma:735–746` constrains each job/tower link and its current event pointer, rather than the transition creating the event.
- **Phase 2 · Medium.** Serialize at the job boundary and acquire tower locks in stable order before state-dependent validation. Guard transitions and preserve actual recorded work during cancellation. Ask CSI which chemical-add timing conditions must block completion and which are warnings. Test same-tower double submit, single/bulk overlap, disjoint towers completing the same visit, cancel/complete races and injected rollback with separate PostgreSQL transactions. Start with guarded updates. Use additive constraints only if existing data can be reconciled without deleting history.

### P1-03 · Some profile edits change the meaning of prior assignments

- **Classification and impact.** Confirmed historical reconstruction gap in the write paths. Copy isolation works, but the content of an older assignment may change when its referenced rule row is edited in place. A later replay can calculate old deadlines under the newer rule.
- **Evidence.** `app/actions/rule-profiles.ts:267–342` updates timings and increments a rule revision in place. The version-creation branch at `:456–546` covers currently assigned custom profiles only. `lib/compliance-projection/rules.ts:41–79` resolves historical assignments and reads their current related rule records. `lib/rule-profile.ts:302–308` builds the version label from those revision numbers.
- **Phase 3 · Large.** Use immutable effective-dated versions for changes to used profiles, building on the existing custom version path. Preserve old evidence and label any history that cannot be reconstructed from audit records. Regression: backdated records before and after a copy revision, two organizations, a historically assigned profile, and a repeated rebuild. May require an additive version/assignment migration or controlled backfill. CSI must approve effective dates and any reconstruction of existing rule history.

### P1-04 · A missing baseline can appear as a good tower status

- **Classification and impact.** Confirmed presentation logic defect. A tower without qualifying evidence can receive a green “Good” status. Inactive badges can also take precedence over open reporting/corrective work in the tower summary, although individual obligations may remain visible elsewhere.
- **Evidence.** `lib/queries.ts:443–453,670–677` counts active startup/sample rows without excluding unverified data. `lib/obligation-projections.ts:47–49` excludes it from calculation. `lib/compliance-intelligence.ts:541–578,611–618` gates missing baseline review on NYC and maps an empty list to “Good.” A non-NYC tower with no evidence can reach that fallback.
- **Phase 3 · Medium.** Expose evidence and applicability explicitly and share the verified evidence predicate. Keep operational inactivity distinct from outstanding reporting or corrective duties. Test no events, unverified import only, valid startup, guidance-only and shutdown with open reporting/corrective work across Today, Planning, Deadlines and tower detail. No migration expected. Obtain CSI approval for labels and applicable obligations by profile.

### P1-05 · Runtime image includes packages excluded from the production npm audit

- **Classification and impact.** Confirmed dependency and packaging exposure. Advisory reachability through TowerTrack requests has not been established. The packages also affect build and test workers.
- **Evidence.** Full `npm audit` reported 12 findings: one critical (`cross-spawn`), two high (`vite`, `ws`) and nine moderate. `npm audit --omit=dev` reported zero. `Dockerfile:1–10,12–24` installs and copies the full dependency tree into the deployed image, including development tooling.
- **Phase 1 · Medium.** Update narrowly, inspect advisory scope and inventory the runtime image. Retain only what is required to start the app and run Prisma migrations/bootstrap. Test a cold deployment and migration of an existing synthetic database. Audit the final image and repeat both npm audits. No database migration expected from packaging itself.

### P1-06 · Legacy import rollback checks eligibility outside the deletion transaction

- **Classification and impact.** Confirmed race window and potential record loss. A new event or reference can be written after the rollback checks but before the deletion, and the tower-to-event relation cascades. Concurrent confirms also check `PREVIEWED` before per-row transactions and can leave inaccurate batch summaries despite existing uniqueness constraints.
- **Evidence.** `lib/legacy-import/service.ts:203–241,397–423,431–488` and `prisma/schema.prisma:514–519,870–920`. The current rollback protects rows already known to be edited, and per-row writes/audits are transactional. Neither makes the batch transition exclusive.
- **Phase 2 · Medium/large.** Claim or serialize batch transitions, then verify row ownership and all rollback dependencies after locking and before changes. Prefer preserving historical provenance once records are referenced. Test interrupted/retried confirm, two confirms, rollback versus a new event and a failed row. An additive intermediate status or operation token may be justified. Evaluate with existing partial batches. CSI approval is needed for any changed treatment of partially imported records.

### P2-01 · Retry semantics for ordinary service events are unspecified

- **Classification and impact.** Confirmed missing request-level deduplication for ordinary events. User impact depends on retries/double submits. The tower lock gives consistency during replay but does not distinguish a retry from a second legitimate event. Existing sample-result validation is narrower and should stay in place.
- **Evidence.** `app/actions/service-events.ts:161–185,386–425` creates a new event for each accepted ordinary request. `prisma/schema.prisma:514–546` has event identity and indexes but no action/request identity.
- **Phase 2 · Medium.** Use scoped request identity for exact retries, or choose an equally precise mechanism. Test retry after lost response, concurrent identical requests, legitimate same-day records and audit/projection rollback. Any unique key should be additive and nullable for pre-existing events. No blanket date/type uniqueness.

### P2-02 · Annual identity and calendar rollover require reconciliation

- **Classification and impact.** Potential historical mismatch and new work missing at rollover. Certification period matching works for stable source events, but annual row IDs depend on the first active event. A correction or backdated earlier event changes that anchor. Date-based urgency is calculated on reads, while several annual obligations are generated only when replay runs.
- **Evidence.** `lib/obligation-projections.ts:68–113,124–199`, `lib/compliance-projection/data.ts:10–19`, `lib/compliance-projection/status.ts:55–93`, `lib/deadline-view.ts:298–310`. `lib/queries.ts:599–625` separately generates annual cleaning display rows. Existing period tests do not prove anchor replacement or a year transition with no mutation.
- **Phase 3 · Large.** Define durable period identity and provide a read-only comparison of canonical replay and stored projections, with explicit as-of date and scoped output. Compare dashboard/planning/deadline/tower views at year boundaries and test correction/void of the first event, effective-assignment transitions, legacy unassigned filings and late or missed prior work. No repair mode in the first delivery. Any future repair or identity migration needs dry run, backup and reviewed link mapping.

### P2-03 · Access lifecycle and negative authorization coverage are incomplete

- **Classification and impact.** Confirmed password-reset operational gaps plus a coverage opportunity. Reset accepts the password as a CLI argument and updates its hash directly without session revocation or audit. An active account's existing unexpired token remains valid after reset. Role changes and deactivation are checked on subsequent requests. No cross-organization access defect was established in the sampled paths.
- **Evidence.** `scripts/reset-password.ts:3–13`, `lib/auth.ts:24–59`, `app/actions/users.ts:75–176`, `tests/tenant-scope.test.ts`, `e2e/admin-users.spec.ts:3–36`. Import handlers parse multipart before checking file size (`app/api/import/systems/route.ts:10–19`, `app/api/import/legacy-excel/analyze/route.ts:15–34`). The checked-in `Caddyfile` supplies security headers but no request body cap.
- **Phase 1 · Medium.** Use secure reset input, record a reset audit and invalidate sessions deliberately, by approved additive session-version mechanism or supported equivalent. Bound upload/request parsing, retain account throttling and evaluate a trusted-proxy request limit only if justified. Test role, tenant, changed/disabled accounts, direct-action identifiers and oversized/malformed bodies. Confirm production proxy topology and repo visibility/secret-rotation practice with CSI.

### P2-04 · Backup manifest consistency and retention permissions need verification

- **Classification and impact.** Confirmed mismatch between how dump/counts are obtained, with potential restoration false alarms under live writes. The guide also restricts storage deletion while the backup identity runs Restic retention. This can prevent a backup from reaching its success marker depending on deployment permissions.
- **Evidence.** `scripts/backup-database.sh:82–131` runs `pg_dump` and then separate live count queries. Lines 187–239 performs paired snapshots and forget/prune before marking success. `BACKUP_RESTORE.md:84–88,103–108` describes restricted deletion and Object Lock.
- **Phase 4 · Medium.** Derive counts from the same snapshot or the dump, and make retention permissions match the chosen encrypted repository policy. Test concurrent writes during dump, incomplete pairs and retention with role/object-lock restrictions. No database migration. Coordinate with P0-01 and document responsibility for pruning, PITR and restore drills.

### P2-05 · Operational diagnosis and migration recovery have gaps

- **Classification and impact.** Improvement opportunity. Connectivity and backup health checks exist, but the operator lacks a documented path to correlate a failed write, failed migration or stale projection with an incident. Auto-baselining uses one representative table to infer the initial schema.
- **Evidence.** `app/api/health/route.ts:3–16`, `app/(app)/error.tsx:10–15`, `scripts/database-state.ts:5–14`, `docker-entrypoint.sh:14–35`, and `DEPLOYMENT.md:46–57`. Error reporting in the application currently relies primarily on framework errors. The audit did not find an application-level correlation mechanism.
- **Phase 4 · Medium.** Add safe structured errors and operation IDs, health/backup escalation with contact ownership, and a practical runbook for failed migrations, deployment rollback, legacy baseline checks and records after recovery. Test database unavailable, failing write, incomplete legacy schema and migration failure in a disposable environment. No application migration required. Coordinate reconciliation reporting with Phase 3.

### P2-06 · Baseline tests couple unrelated clocks

- **Classification and impact.** Confirmed test isolation issue. Running the full suite under the browser's fixed-date environment causes a date-only unit failure. CI currently runs only selected PostgreSQL suites under the browser environment, so this does not establish a CI failure.
- **Evidence.** `lib/date.ts:31–35`, `tests/rules.test.ts:33–34`, `.github/workflows/quality.yml:44–60`. The standalone suite without the fixed clock passes its date test.
- **Phase 3 · Small.** Test deterministic instants and isolate the fixed clock to the browser workflow. Preserve the intended assertion in both non-UTC host and DST boundary cases. No migration. Related production startup guard remains in Phase 1 scope.

### P3-01 · Finish simplification by workflow

- **Classification and impact.** Improvement opportunity. Splitting by domain already happened. Editing, cancelling and completing a cleaning visit still span long action functions with repeated creation and linking; the service-event action mixes orchestration and domain decisions.
- **Evidence.** `app/actions/service-events.ts` (808 lines), `app/actions/rule-profiles.ts` (763), `app/actions/towers.ts` (706), `app/actions/scheduling.ts` (632), and `lib/service-event-command.ts` (216).
- **Phase 5 · Medium.** Extract one cohesive transactional workflow after its invariants are pinned by Phase 2/3 tests. Prefer a thin authenticated action calling a domain operation. Acceptance: stable authorization, writes, audit and redirects, and unit/integration coverage through the normal action. No migration expected.

### P3-02 · Measure unbounded work before optimizing

- **Classification and impact.** Performance risk. Organization-wide queries gather all matching towers and multiple collections before constructing view rows. Projection replays all active history and rewrites several derived tables under a transaction. This establishes growth paths, not measured latency or an N+1 defect.
- **Evidence.** `lib/queries.ts:43–111,345–456,457–821`, `lib/compliance-projection/context.ts:5–16`, `lib/compliance-projection/lifecycle.ts:5–115`, and `lib/compliance-projection/event-replay.ts:44–61`. See the existing synthetic fixture in `scripts/benchmark-compliance.ts:168–248`.
- **Phase 6 · Medium/large.** Capture query count, plans and end-to-end read/write latency at 100, 500 and 1,000 synthetic towers over multiple years. Include search, planning, correction and imports. Set thresholds with CSI, then demonstrate before/after improvement and unchanged rule outputs. Add only evidence-backed indexes or paging. Use additive migrations if needed.

### P3-03 · Prioritize operator time savings and handoff gaps

- **Classification and impact.** Improvement opportunity. Today, Calendar and Samples are working queues, and there is a planning export. No evidence was gathered of daily volumes or time lost to deeper workflows. The requested checklist is absent.
- **Evidence.** `app/(app)/page.tsx`, `app/(app)/calendar/page.tsx`, `app/(app)/samples/page.tsx`, `app/api/export/planning/route.ts`, and the tracked documentation inventory.
- **Phases 7–8 · Medium.** Confirm which task costs CSI the most time or missed follow-up. Prefer one small improvement with an observed acceptance metric and a real workflow test. Handoff must cover operation, rollback, recovery, approval and residual risks. Attachments require storage and backup design approval first. No migration assumed for the review.

## Phase sequencing

| Phase                       | Review gate                                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 0 — Audit                   | Baseline recorded, roadmap reviewed, no application changes.                                                                        |
| 1 — Security and deployment | Resolve throttle portability, audit runtime dependencies, verify session life cycle and negative tenant/role cases.                 |
| 2 — Integrity               | Serialize visit and import transitions, retain valid repeated events, and demonstrate atomic rollback.                              |
| 3 — Compliance              | Version historical edits, distinguish missing evidence, reconcile projections read-only, validate applicability and boundary cases. |
| 4 — Recovery and visibility | Reproducible isolated restore, verified production settings, tested alerts and an incident runbook.                                 |
| 5 — Maintainability         | Reduce complexity in operations whose behavior is already covered by tests.                                                         |
| 6 — Performance             | Reproducible synthetic benchmarks and measured fixes with unchanged projections.                                                    |
| 7 — Operational efficiency  | CSI selects an observed bottleneck and approves one workflow at a time.                                                             |
| 8 — Handoff                 | Recovery evidence, documentation and readiness sign-off with explicit residual risks.                                               |

## Domain-owner decisions

Confirm regulatory applicability for location and effective period, including
NJ monitoring, the separately tracked NYC plan-preparer certification, and
shutdown duties that continue. Confirm whether missing hourly evidence or
ambiguous DST inputs require manual review before any workflow changes.
Approve effective dates and treatment of historical profile changes or
unattributed certification periods. Confirm how to record out-of-sequence
chemical addition and cleaning without discarding valid field evidence. Assign
an operator for Supabase, Restic, deployment and secret rotation and obtain a
dated recovery drill. Production credentials or customer records are not needed
for any of the proposed regression tests.

## Quality baseline

Baseline executed against the current commit with Node 22.16 and local
PostgreSQL 14.18. GitHub's browser and backup jobs use PostgreSQL 17. Two new
disposable databases were seeded with the bundled demo fixtures. The suites
used test-only credentials and the browser ran against a loopback build with
test mode enabled. Neither production systems nor customer records were used.

| Check                                                                  | Result                                                                                                                                       |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format`                                                       | Passed, including this roadmap.                                                                                                              |
| `npm run lint`                                                         | Passed. Next.js reports that `next lint` is deprecated.                                                                                      |
| `npm run typecheck`                                                    | Passed.                                                                                                                                      |
| `npm test` without PostgreSQL integration                              | 339 passed, 11 skipped as designed.                                                                                                          |
| `npm test` with isolated UTC PostgreSQL sessions                       | 350 passed.                                                                                                                                  |
| `npm test` with isolated America/New_York PostgreSQL sessions          | 349 passed, 1 failed at `tests/login-rate-limit.test.ts:34`.                                                                                 |
| `npm test` with New York PostgreSQL and the browser's fixed test clock | 348 passed, 2 failed. The additional failure at `tests/rules.test.ts:34` is due to the browser fixture date overriding the supplied instant. |
| `npm run build`                                                        | Passed.                                                                                                                                      |
| `npm run test:e2e:prepare`                                             | Passed in both fresh databases.                                                                                                              |
| `npm run test:e2e`                                                     | All 51 Chromium tests passed in 2.2 minutes with the New York database and CI's July 13, 2026 test date.                                     |
| `npm audit --omit=dev`                                                 | Zero advisories returned.                                                                                                                    |
| `npm audit`                                                            | 12 advisory findings in the full dependency tree. See P1-05.                                                                                 |
| GitHub Quality                                                         | `checks` and `backup-recovery` passed. The GitHub browser job was still running at last observation.                                         |

The [GitHub Quality run](https://github.com/sinsanitized/TowerTrack/actions/runs/49055793396)
covers the audited commit. Local Docker daemon access was restricted, so the
container backup verification reported here comes from that run. No live
Supabase project, Caddy deployment, recovery credentials, off-site repository
or production restore were inspected. No benchmark size matrix was run.
No application files, tests, migrations, or deployment settings were changed.
Phase 0 stops here. Phase 1 is pending CSI review and approval.

## Phase 1 — Production security and deployment safety

CSI approved this phase after reviewing the Phase 0 findings. Regulatory
evaluation, event recording and projection behavior remain within their
existing boundaries.

| Finding            | Phase 1 disposition                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-01              | The raw throttling write explicitly converts instants to UTC before storing them in the existing timestamp column. Prisma's comparisons and cleanup use the same UTC representation. The existing counter schema and 15-minute policy are preserved. PostgreSQL tests cover concurrent connections, exact expiry and both UTC and New York sessions.                                                                       |
| P1-05              | The patched dependency tree removes all reported critical and high npm advisories. Prisma and tsx are explicit runtime dependencies because the image applies migrations and bootstraps on startup. The Docker build prunes development packages and the web process uses the image's non-root Node user.                                                                                                                  |
| P2-03              | Session versions invalidate older tokens after password reset or account deactivation. The reset command accepts the new password on stdin, requires a same-organization active administrator as the audit actor and writes the hash change and audit record atomically. Direct import routes return 403 for disallowed roles and retain organization filters. Login and import request bodies are bounded before parsing. |
| Production startup | The default entrypoint rejects the example secret, unsafe demo/seeding settings, a test clock and missing or templated database configuration. Only the local Compose stack opts into local mode. Shared production deployment retains Secure, HTTP-only cookies.                                                                                                                                                          |

### Migration and deployment

`20261213000000_user_session_version` adds a required integer with a default
of zero. The migration preserves the existing passwords and operational
records. Previously issued cookies lack the version claim and require a fresh
sign-in after deployment. The login throttling fix requires no migration.
Tested migration against the Phase 0 synthetic database preserved counts of
17 users, 71 service events and one audit record, and all existing users
received version zero. No production database or repository settings changed.
See [Deployment](../DEPLOYMENT.md) for reset and rotation operations.

### Remaining work and approvals

Nine moderate npm entries remain in the full development toolchain. Neither
the production audit nor the full audit reported any critical or high
advisories. Keep the development toolchain current as a separate compatible
upgrade and do not run development servers as a production service.

Request limits bound bytes received by HTTP. The administrator-only workbook
preview still depends on the workbook library for archive expansion. Assess
expanded workbook limits if CSI needs to accept untrusted workbooks. Keep
edge throttling and repository visibility decisions with the CSI operator.
The login route intentionally does not derive identity from proxy-forwarded
headers. Verify actual TLS termination, production secrets and deployment
access before release. The P0 recovery gate also remains open.

Phase 2 starts by serializing Calendar completion and cancellation at the
job boundary. Scope any rule about out-of-sequence field work to the approved
workflow before changing validation.

### Phase 1 regression coverage

- `tests/login-rate-limit.test.ts` checks the fifth failure and the exact expiry
  boundary under UTC and America/New_York PostgreSQL session settings.
- `tests/postgres-authorization.test.ts` exercises the real JWT check, role
  check and scoped user-role Server Action against two organizations. It
  asserts that neither a read-only request nor a foreign target writes a role
  change or audit entry. The PostgreSQL CI job runs this test.
- `tests/deployment-entrypoint.test.ts` checks that unsafe settings exit before
  any database command runs. `tests/request-body.test.ts` covers malformed JSON
  and a multipart stream exceeding the configured byte limit.
- `e2e/security.spec.ts` checks direct import role and tenant denial, real login
  blocking, oversized login requests and audited password reset with revocation
  of a previously valid session.

### Phase 1 review footprint

- Authentication and account lifecycle: `lib/auth.ts`, `lib/login-rate-limit.ts`,
  `app/api/login/route.ts`, `app/actions/users.ts`,
  `scripts/reset-password.ts`, `scripts/bootstrap-admin.ts`, and the Prisma
  user schema and session-version migration.
- Request boundaries: `lib/request-body.ts`, the CSV and Excel import route
  handlers, and the planning export handler.
- Runtime and verification: `Dockerfile`, `docker-compose.yml`,
  `docker-entrypoint.sh`, the npm manifests, the Quality workflow, the
  regression files listed above, `README.md` and `DEPLOYMENT.md`.

### Phase 1 quality results

| Check                                        | Result                                                                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Format, lint, typecheck and production build | Passed.                                                                                                                                                                                                   |
| Isolated browser database preparation        | Passed.                                                                                                                                                                                                   |
| Full unit and PostgreSQL suite               | 362 passed. The rate-limit and authorization subset also passed on the New York database.                                                                                                                 |
| Full Chromium workflow suite                 | 54 passed from the finished build on a freshly seeded database.                                                                                                                                           |
| npm dependency audit                         | Zero production advisories. Full dependency tree has nine moderate development findings and zero high or critical findings.                                                                               |
| Local and Supabase Compose validation        | Passed using disposable settings.                                                                                                                                                                         |
| Linux Docker build                           | Passed. The image identifies its runtime user as `node` (UID 1000) and retains Prisma and tsx while omitting the checked development packages.                                                            |
| Standalone production startup                | Pruned deployment migrated and bootstrapped an empty PostgreSQL database. Restart preserved the initialized organization.                                                                                 |
| Linux container startup                      | Passed. The non-root image migrated disposable PostgreSQL 17, bootstrapped an administrator, reported database health with test mode disabled, and issued a Secure, HTTP-only cookie on successful login. |

## Phase 2 — Data integrity and concurrency

| Finding | Result                                                                                                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P1-02   | Calendar writes now lock the organization-scoped job before reading visit state. Multi-tower operations acquire tower locks in a stable order. Single and bulk completion share one write path. A repeated completion leaves the original event and audit intact. Cancellation retains completed activities. |
| P1-06   | Confirm and rollback lock the organization-scoped batch. Confirmation uses a savepoint per row, so a row failure leaves other valid rows eligible and the batch summary commits with their provenance. Rollback locks towers and verifies references before removing imported records.                       |
| P2-01   | Work-entry forms supply a stable submission key per form. The server scopes it to the tower and actor, checks it under the tower lock, and stores it with the event. A deliberate second record with its own key remains valid.                                                                              |

A separate Calendar defect surfaced during verification. Service-event
correction and void updated the ledger and projections while leaving the
job's completion pointer and activity date attached to the original event.
The action now updates the linked Calendar evidence in the same transaction.
A void reopens the planned activity for a live visit and preserves a
cancellation. Replacing a linked cleaning with a different event type
requires an explicit void followed by entry of the correct activity.

The additive `20261214000000_service_event_submission_key` migration adds a
nullable column and a composite unique index. It preserved all 87 existing
service-event IDs on a representative isolated database. Existing events and
older form callers may have a null key. The change does not infer or merge
historical duplicates. Review the index build window before production rollout.

New tests in `tests/postgres-write-integrity.test.ts` cover single/bulk
overlap, duplicate chemical addition, cancellation versus completion, atomic
bulk rollback, correction and void, keyed service-event retries, overlapping
legacy confirmations, row rollback on a real unique-constraint failure, and a
new event committing before rollback can delete its tower. The tests run
against PostgreSQL and call the actual write paths. The Quality workflow runs
them with the existing database integration suites.

Changes are in `app/actions/scheduling.ts`, `app/actions/service-events.ts`,
`lib/cleaning-job-write.ts`, `components/event-recorder.tsx`,
`lib/legacy-import/service.ts`, the Prisma schema and migration, the
PostgreSQL integrity test and the Quality workflow.

CSI still owns the policy on whether field completion should be blocked or
flagged when chemical addition was recorded out of sequence. Phase 2 preserves
the existing ability to record actual work in that situation. Existing
historical duplicates or obsolete job pointers need read-only reconciliation
before considering a data repair.

### P1-07 · The one-off Lindiana CLI can leave stale projections

- **Classification and impact.** Confirmed code gap in the separate operator
  script. It accepts dates as verified, updates tower attributes and writes
  audited events in row transactions without rebuilding projections.
  The scope of any historical production impact is unverified.
- **Evidence.** `scripts/apply-lindiana-staging.ts:65–105,124–147,177–196,242–305`.
  The script also associates unmatched towers with the NYC baseline while
  explicitly marking their jurisdiction unconfirmed. Its matched-tower query
  uses the staged ID without repeating the batch organization filter.
- **Follow-up · Medium.** Establish whether CSI still uses the one-off command
  and which staged facts are approved. Require an organization-scoped tower
  lookup and per-tower lock. Keep provenance, event writes and applicable
  projection rebuilds in the same transaction. Test a foreign staged ID, an
  interrupted row, a matched verified event, and an unmatched tower with
  unconfirmed jurisdiction. No schema migration is expected. Review historical
  effects read-only before any production repair. The Phase 2 web import
  changes do not exercise or invoke this CLI.

### Phase 2 quality results

Formatting, lint, typecheck, production build and isolated database preparation
passed. All 368 unit and PostgreSQL tests and all 54 Chromium workflows passed.
The event-key upgrade also passed against a populated synthetic Phase 1
database. No production infrastructure, records, or credentials were used.
The interactive write changes are ready for review. The one-off CLI identified
in P1-07 remains a separate release risk if CSI still relies on it.

## Phase 3 — Compliance evidence, versions and reconciliation

| Finding | Result                                                                                                                                                                                                                                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-03   | Timing edits, rule edits and additions to an assigned organization profile make a new dated version. Previous rule definitions stay attached to the closed assignment. The current assignment advances atomically. Archived versions are read-only.                                                                                                           |
| P1-04   | Planning and dashboard queries use verified active evidence when showing prior work and evaluating the baseline. The shared status summary exposes unconfirmed applicability and retains outstanding work on a shut-down tower. Projection rebuilds also use that summary. These changes do not generate new statutory duties or alter configured thresholds. |
| P2-02   | Added a projection comparison command for a disposable local restore. It detects reproducible differences without committing the replay. The annual identity and no-mutation rollover questions remain open.                                                                                                                                                  |
| P2-06   | The regression tests use explicit dates. The full Vitest invocation must still run without the browser's fixed-date environment.                                                                                                                                                                                                                              |

For a profile already in use, the admin form explicitly confirms the current
effective date. The action rejects the version if any assigned tower already
has active work dated on or after that date. This protects date-only records
from retrospective same-day changes. Schedule the edit before recording work
on a later day if needed. No migration is required. Previously rewritten
history cannot be recovered from the current definition alone. CSI must
approve any reconstruction using the applicable sources and audit trail.

### Running a projection comparison

Use a fresh local restore with a database name containing a standalone
`restore`, `test` or `e2e` marker. Keep its credentials separate from live
credentials. Pick an as-of date on or after the latest active event on each
tower in the comparison. The command rejects non-loopback database hosts and
requires the organization ID and date explicitly.

```sh
PROJECTION_RESTORE_DATABASE_URL=postgresql://localhost/towertrack_restore \
  npm run ops:reconcile-projections -- ORGANIZATION_ID YYYY-MM-DD
```

The command compares stored obligations, lab-result links, operating periods,
and summary status with the existing rebuild logic. It rolls back every
comparison transaction in the restored copy. Output contains opaque tower IDs
and the categories that differ. Exit 0 means no differences were reproduced,
exit 1 means differences were found, and exit 2 means replay or configuration
failed. The command does not repair production or infer lost historic records
that the canonical rebuild preserves. Day-dependent status differences are
expected when the stored and requested as-of dates differ.

### Regression matrix and remaining interpretation decisions

| Coverage                                                               | Existing or added verification                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NYC + NYS and NYS-only                                                 | Chapter 8 trigger matrix, rule-profile composition tests, and PostgreSQL isolation and effective-version tests.                                                                                                                                                |
| NJ and out-of-state                                                    | Existing guidance/custom profile classification, precedence and non-inheritance tests. CSI must confirm the applicable authority before treating monitoring as a legal requirement.                                                                            |
| Routine and bacteriological sampling, cleaning, inspection and startup | Engine and PostgreSQL tests for type-specific windows, startup and seasonal shutdown, cleaning evidence, planned work and separate laboratory sample families.                                                                                                 |
| Elevated results and corrective work                                   | Chapter 8 and engine trigger tests, and workflow tests for retest, corrective work, late portal reporting and correction or void.                                                                                                                              |
| Reporting and certification                                            | PostgreSQL coverage for the sample-specific reporting link, late completion, rollback to outstanding after void, and NYS certification year rollover. Replacing the first annual anchor and rolling to a new year without a mutation still need targeted work. |
| Evidence and ownership                                                 | Added read-path and persisted-summary tests for unverified imports and unavailable baselines. Existing tests cover external responsibilities. The ledger's external performer attribution on correction still needs a focused review.                          |
| Time and history                                                       | Existing date-only tests cover UTC, New York dates, leap years and nonexistent local times. New version tests verify backdated replay before the effective boundary. Ambiguous fall-back hours and policy for late historical review remain for a follow-up.   |

Changed application code covers compliance evidence queries, status summaries,
rule versioning, the admin effective-date fields, and the restore comparison.
Core rule constants were preserved. CSI decisions remain open for live
regulatory applicability, historical reconstruction and annual rollover policy.

### Phase 3 quality results

Formatting, lint, typecheck, production build and isolated browser preparation
passed. All 372 unit and PostgreSQL tests and all 54 Playwright workflows
passed. The reconciliation CLI reproduced the seeded stale sample deadline
and returned exit 1 with no replay failure. The integration test verified
that the comparison did not commit a change. No schema migration or production
operation was required for Phase 3.

## Phase 4 — Recovery and operational visibility

| Finding | Result                                                                                                                                                                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P2-04   | The manifest counts the rows in the PostgreSQL archive itself. Database activity after the dump can no longer make a valid archive fail count verification. Retention can run under a separate operator identity through `BACKUP_RUN_RETENTION=false`.                             |
| P2-05   | Next.js server failures emit a structured time, reference, operation and route template. The error screen asks users to check the ledger before retrying a save. The [incident runbook](INCIDENT_RUNBOOK.md) documents health checks, migration recovery, rollback and escalation. |
| P0-01   | Synthetic recovery is verified. CSI production PITR, storage permissions, alerts and the dated production restore drill remain release gates.                                                                                                                                      |

Recovery skips incomplete pairs and validates the recovered upload inventory
when the archive includes it. The health check continues to flag an incomplete
latest backup so the operator can investigate the lost recovery point. The
database and uploads retain separate backup tags and recovery objectives.

The local drill used PostgreSQL 17, a disposable encrypted Restic repository,
and a synthetic upload. The restored manifest and archive both had 25 applied
migration rows after a simulated concurrent write raised the live count to 26. The drill verified checksums, constraints, all core row counts and the
upload bytes. Removing the latest upload snapshot caused health checks to
fail and recovery to select the previous complete pair. Snapshot-only mode
also passed. The restored application accepted a test login and opened Today.
The backup CI job now injects a post-dump write and exercises fallback.

Changed files include `scripts/backup-database.sh`,
`scripts/recover-offsite.sh`, both Compose configurations,
`.env.example`, the Quality workflow, `instrumentation.ts`, the application
error screen and its logging test, `BACKUP_RESTORE.md`, `DEPLOYMENT.md`,
and the incident runbook. No schema migration is needed. Production operators
need to choose the retention owner, verify storage permissions and execute
the documented drill using their controlled credentials and access.

### Phase 4 quality results

Formatting, lint, typecheck, production build and isolated database preparation
passed. All 373 unit and PostgreSQL tests and all 54 Playwright workflows
passed. Shell syntax, static production backup readiness and the synthetic
Docker/Restic drill passed. A failed Calendar render on the isolated app
produced a reference and route template without including its query or cookie.

The malformed Calendar month used in that check exposed a low-priority input
validation issue. The month pattern in `app/(app)/calendar/page.tsx` accepts a
nonexistent month before date parsing. A future fix should reject or normalize
invalid month parameters. A direct-link browser regression should verify the
default calendar remains available. No migration or operational change is needed.

## Phase 5 — Service-event maintainability

The 858-line service-event action combined data entry, corrections, voids,
responsibility settings, validation and navigation. New recording and history
actions now pass validated commands to separate transaction modules. One
shared validation module owns the existing laboratory sample and activity
conflict checks. Correction and void share the same active, tenant-scoped
event lookup.

The record and history action modules are now 154 and 80 lines respectively.
The recording and history transaction modules are 298 and 281 lines.
Authorization, locking, event and audit writes, projection rebuilds, and
success redirects moved through the same boundaries. The event editor and
tower record views use the new history action module. Existing tests still
exercise the actual write paths. No new dependency or migration is needed.

Updated `ARCHITECTURE.md` maps these boundaries. The eligibility decisions in
the recording transaction and the canonical obligation engine remain cohesive
follow-up areas. Further extraction is worthwhile when a specific workflow
change or test gap demonstrates the need.

### Phase 5 quality results

Formatting, lint, typecheck, the production build and isolated database
preparation passed. All 373 unit and PostgreSQL tests and all 54 browser
workflows passed. No tests were removed or weakened. The existing checks
cover linked cleaning corrections, tenant-scoped writes and rolled-back
bulk completions through the refactored entry points.

## Phase 6 — Synthetic performance baseline and Planning optimization

The local PostgreSQL 14 fixture contains 1,000 towers across 50 buildings and
10 customers. Each tower has 78 service events covering about three years.
The same fixture backed both runs. Each result is the median of three warm
measurements after one warm-up. Dashboard, Deadlines and Planning used
100-, 500-, and 1,000-tower scopes. These are query and view-model timings
without network, browser rendering, or concurrent-user load.

| Scoped towers | Planning before | Planning after | Dashboard before → after | Deadlines before → after |
| ------------- | --------------: | -------------: | -----------------------: | -----------------------: |
| 100           |          257 ms |         101 ms |             540 → 371 ms |             687 → 253 ms |
| 500           |        3,104 ms |         375 ms |           1,552 → 652 ms |         2,697 → 1,189 ms |
| 1,000         |        4,980 ms |         785 ms |         1,267 → 1,213 ms |         3,208 → 2,944 ms |

Planning needed the latest verified sample and cleaning dates and whether
startup evidence existed. It previously retrieved entire event records for
those fields. PostgreSQL now returns the most recent date per tower and event
type. Representative SQL plans returned 78,000 event rows before grouping
and 2,000 rows after grouping on this fixture. The DB execution times were of
the same order. The smaller result avoids transferring and materializing the
full history. Existing indexes supported the plans. No cache or index was added.

| Additional workload                      | Before → after | Scope                                                        |
| ---------------------------------------- | -------------: | ------------------------------------------------------------ |
| Single tower dashboard data              |      16 → 8 ms | Main tower summary query                                     |
| Global search                            |     31 → 24 ms | Production search query against the 1,000-tower organization |
| Legacy workbook parsing                  |       3 → 3 ms | Small sanitized fixture, excluding import confirmation       |
| Rebuild                                  |   143 → 177 ms | 78 active events, 332 queries                                |
| Sample write with audit and rebuild      |   151 → 178 ms | Synthetic transaction rolled back afterward                  |
| Sample correction with audit and rebuild |   193 → 167 ms | Synthetic transaction rolled back afterward                  |

One database connection was visible after each serial benchmark run. This is
neither a peak connection count nor a production pool sizing measurement.
Only Planning was optimized. Variation elsewhere should be treated as local
noise until measured with a more representative load.

Run `npx tsx scripts/benchmark-compliance.ts` against a migrated and seeded local
database named `towertrack_perf_test`. Capture `PERF_FIXTURE_ID` from the first
run and export it when comparing changes on the same fixture. The script
rejects remote databases. A PostgreSQL regression verifies the grouped query
still selects verified evidence across multiple cleaning activity types.
The work touches the Planning query, the shared search query and its endpoint,
the benchmark and its regression. No schema migration is required.

Phase 6 passed formatting, lint, typecheck, production build, isolated
PostgreSQL preparation, 373 Vitest tests and 54 Chromium tests.

## Phase 7 — Internal operational efficiency

Calendar now falls back to the current month when a saved or edited link
contains an invalid month. The page retains the visit-type filter. A Chromium
regression checks the response, displayed month and filter selection. This
P3 usability defect required no database change.

| Workflow                             | Existing support and remaining decision                                                                                                                                                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daily exceptions and corrective work | Today orders actionable obligations and displays tower, address, and due date. Review the queue with the dispatcher before adding a separate digest. A digest would need to link back to the same action and agree with its severity and deadline.        |
| Lab intake and report follow-up      | Samples defaults to results needed and directs staff to the oldest sample. Existing reporting regressions validate reporting and late submission behavior. Observe lab intake before adding more filters or a second queue.                               |
| Batch work and duplicate entry       | Calendar can close a linked job for multiple towers. Submission keys protect retries. Before adding bulk service entry, identify the event types with a shared date and evidence, and require a preview with tower identity and clear per-tower outcomes. |
| Field and mobile use                 | The existing narrow-screen test covers tower record entry in both themes. Confirm that a technician can find the right tower, record the date, and verify the saved record on their own device.                                                           |
| Attachments and exports              | Planning already has a scoped export. Confirm who needs a customer-facing report and which fields they reconcile manually. Confirm handling, access and restore coverage before expanding document storage or attachments.                                |
| Finding work                         | Current entry points include global tower search, Calendar filters and the Samples status filter. Existing browser tests cover navigation and record selection. Check actual operator search terms before adding more fields or controls.                 |

The review used source and automated browser evidence. Operator observation and
time-on-task measurements remain open. Feature additions require individual CSI
approval. No new feature or migration was added in this phase.

Phase 7 passed formatting, lint, typecheck, production build, both isolated
database preparations, 373 Vitest tests and 55 Chromium tests. Browser
coverage includes onboarding, entry, reporting, history, narrow-screen
recording and Calendar scheduling and completion.

## Phase 8 — Production handoff

The repository handoff is complete. CSI release approval remains pending.
The [production checklist](PRODUCTION_READINESS.md) assigns owners and
evidence to deployment, recovery, data review and operator acceptance.
Use the [incident runbook](INCIDENT_RUNBOOK.md) for failures, rollback and
recovery. A staged release should rehearse both additive migrations and the
need for existing users to sign in again. Phase 8 changes documentation only.

The unresolved items are production recovery validation (P0-01), Lindiana CLI
integrity if that path is required (P1-07), and annual identity and rollover
review (P2-02). An isolated restore comparison can help determine the extent
of historical discrepancies. CSI approval is required for any associated
rule interpretation or data repair. Feature requests from Phase 7 remain
subject to operator observation and individual approval.

The last application revision passed all Phase 7 gates. Phase 8 verifies
documentation formatting, links and whitespace. The local checks do not
establish live service readiness or the status of CI for these local changes.

## Final stabilization Phase 1 — Annual rollover and historical integrity

Reviewed remote and local `dev` at `5cc17c1` using only synthetic local
PostgreSQL data.

- **P1 · Confirmed rollover gap.** Reading the same eligible NYC tower on
  December 31, 2026 and January 1, 2027 exposes the same annual reporting rows
  without a rebuild. A January 1 rebuild creates the 2027 NYS certification and
  retains the 2026 rows while their anchor stays active. The 2027 summertime
  obligation still fails to appear on that fixture. Its constructor lacks a
  year-specific identity and the retained 2026 missed row occupies the same
  projection ID. See `lib/obligation-projections.ts`,
  `lib/obligation-engine.ts` and `lib/compliance-projection/data.ts`.
- **P1 · Confirmed annual history gap.** Correcting or voiding the first event
  removes the prior missed certification record at rebuild. Backdating a
  different event preserves the old missed row in the tested case but moves
  the next period to the new anchor. NYS certification has a year key, but
  projection identity still depends on the first active event. Filing replay
  additionally matches the stored obligation ID and trigger. Definitive
  reconstruction of older links needs a reviewed mapping. See
  `lib/compliance-projection/lifecycle.ts` and `event-replay.ts`.
- **P2 · Assignment interpretation.** NYS annual certification selects the
  configuration in force on November 1. The resolver chooses a covering
  historical assignment when one exists and otherwise falls back to the
  tower's configuration. Summer projection uses the configuration on the
  rebuild date. Confirm how midyear changes, assignment gaps and startup with
  no prior event should affect period creation before changing these policies.
- **P2 · External attribution fixed.** The correction form does not edit the
  performer. The replacement event and correction audit now preserve the
  original responsibility, external provider and source. The correction actor
  remains the recorder. No schema change or data rewrite is required.

The added PostgreSQL tests cover the December/January read boundary, explicit
rebuild, anchor correction, anchor void, backdating and external attribution.
The annual cases document current defects. Preferred follow-up is a stable
tower/type/year identity with a backward-compatible mapping for existing filing
links. Agree on when a new period becomes visible, which effective assignment
governs it, and how to handle no evidence or unresolvable historical links.
Preserve historical rows and avoid automatic compliance claims. No annual
calculation or applicability rule was changed in this phase.

Phase 1 quality gates passed. Formatting, lint, typecheck, production build,
both isolated PostgreSQL preparations, 378 Vitest tests and 55 Chromium tests
completed successfully. No production data was accessed.

### Approved rollover follow-up

Today, Deadlines, Planning and tower details now derive missing current-year
NYS certification and NYC summertime obligations from the scoped tower's
verified events and existing rule resolver. Reads leave the database untouched.
A normal certification submission can resolve the displayed obligation under
the tower lock. The existing event transaction records the filing and rebuilds
the projection.

New summertime projections use a year-specific key. Rebuild retains an
existing projection for the same period and marks expired annual rows missed
before removing rebuildable rows. Existing configured deadline dates and
filing identifiers remain in place. No migration is needed. First-event
correction or void and historical filing reconciliation remain open as tracked
above.

Rollover follow-up passed formatting, lint, typecheck, production build, both
isolated database preparations, 378 Vitest tests and 55 Chromium tests. The
PostgreSQL regression also files the January certification through the normal
write path and checks that the prior missed rows remain visible.

## Final stabilization Phase 2 — Retry and transaction verification

- **P1 · Confirmed and fixed.** Service-event recording treated any existing
  submission key for the tower and recorder as success, even when the submitted
  dates, notes, or linked evidence differed. A versioned fingerprint of the
  parsed command is now stored in the event details and checked under the
  existing tower lock before reporting success. The fingerprint reflects the
  original request, before linked evidence or default vendor values are
  resolved. Existing keys without a fingerprint require checking Tower records.
  Retries against corrected or voided records also direct the user to history.
  Separate keys still permit identical work. No schema migration is needed.
- **P2 · Confirmed and fixed.** The focused reporting form lacked a retry key.
  Both service-event entry routes now send one key per form. The interactive
  recorder disables save while its key initializes. Old forms without a valid
  key direct staff to Tower records with instructions to check before retrying.
- **P2 · Confirmed and fixed.** Calendar treated changed completion dates as
  exact retries for completed additions and all-completed cleanings. It now
  checks the saved date or linked active event before accepting a retry.
  Existing job-first and sorted tower locks, bulk rollback and audit
  boundaries are preserved.
- **Verified existing safeguard.** Legacy import confirmation serializes on an
  organization-scoped batch and rejects a second confirmation. Its savepoints
  isolate invalid rows. Rollback takes the same batch lock, locks towers in
  stable order and checks for later records before removing imported data.
  Existing PostgreSQL tests cover those paths and no import changes were needed.

PostgreSQL coverage exercises concurrent equivalent requests, a lost response
followed by an exact retry, simultaneous differing payloads, missing keys,
legacy unfingerprinted keys, retries after void, legitimate repeated work and
Calendar retries with different dates. Production data was outside this review.

Phase 2 passed formatting, lint, typecheck, production build, both isolated
database preparations, 379 Vitest tests and 55 Chromium tests. The next phase
is release preparation and requires approval.

## Final stabilization Phase 3 — Release preparation

- **Migration rehearsal.** Built the pre-hardening schema from the checked-in
  migrations at `62e6a3e`. Added a fictional organization, administrator and
  read-only user, tower, original and replacement events, and a correction
  audit. Archived it, restored it into a new local database, and applied the
  two additive migrations. Compared the existing user, tower, event and audit
  rows before and after. All six inspected rows matched. The two users received
  session version zero and the two existing events retained null submission
  keys. The small fixture does not establish production locking duration.
- **Dependency security.** The release candidate's lockfile returned zero
  production npm advisories and nine moderate development advisories. There
  were no high or critical npm advisories. This result covers npm
  dependencies. Verify base-image advisories under CSI's deployment process.
- **Promotion controls.** GitHub reports the repository is public with
  `main` as default. Remote `dev` at `5cc17c1` is 41 commits ahead of
  `main` and zero behind. Neither branch has active rules or branch protection.
  This leaves review and required checks unenforced by GitHub. CSI should
  confirm intended visibility and enable its chosen controls before promotion.
  No GitHub settings were changed.
- **Handoff.** The release candidate changes remain local. The green Quality
  run on `5cc17c1` predates these changes. Publish the approved candidate for
  its own Quality run before reviewing the `dev` to `main` promotion.
  The [deployment checklist](../DEPLOYMENT.md#promote-a-release) covers
  promotion, smoke tests and rollback. The [readiness checklist](PRODUCTION_READINESS.md#operator-only-verification)
  identifies the verification that requires CSI access.

The local production build accepted a new login on the restored database,
issued a Secure and HttpOnly cookie, and rendered Today with that session.
A correctly signed old-format session without a version was denied. The
password reset command wrote its audit event, revoked the previously valid
session, and allowed login with the replacement password. The smoke test
replayed the Secure cookie through loopback HTTP. CSI still needs to verify
the actual HTTPS deployment.

The image review reproduced a packaging defect on the previous hardened
image. Next.js lists Playwright as an optional peer and it was present after
development dependency pruning. The Dockerfile now strips Playwright from
both the pruned and standalone trees while leaving the lockfile and browser
test tooling intact. Prisma and tsx remain runtime dependencies.

Formatting, lint, typecheck, production build, both isolated database
preparations, 379 Vitest tests and 55 Chromium tests passed in the application
quality suite.

The Linux ARM64 production image built and exported locally. Its runtime
filesystem inspection and container smoke test could not complete. The
Docker daemon failed with an overlay metadata input/output error while
creating the disposable PostgreSQL 17 container. The host reported about
117 MiB free at the time. After clearing regenerable local build cache,
Docker Desktop still reported that it was unable to start. Re-run the built
image checks and PostgreSQL 17 smoke test on a healthy host before promoting
the candidate. AMD64 was not verified. The separately verified local
PostgreSQL restore and production-build sign-in tests passed.

## Final stabilization Phase 4 — Residual risk and release decision

| Priority | Classification and status                                                                                                                                                                                                                                                                                          | Release treatment                                                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-01    | **Open operator gate.** Synthetic migration and restore evidence exists. Live PITR, the encrypted database and uploads pair, restore access, timely alerts, and a recent successful full drill remain unverified.                                                                                                  | CSI backup operator completes and signs the recovery checklist before release.                                                                                                               |
| P1-05    | **Confirmed packaging defect addressed.** The Dockerfile removes Playwright retained as Next.js's optional peer. The local ARM64 build exported. Final runtime inspection was interrupted by Docker storage failure. The lockfile audit found zero production advisories and nine moderate development advisories. | Require runtime inspection and startup with a synthetic PostgreSQL 17 restore on the deployment architecture before promotion.                                                               |
| P1-07    | **Confirmed defect in an optional operator path.** The Lindiana apply CLI can update a matched tower without repeating the batch organization predicate, accept workbook dates as verified, and leave projections stale. The impact on any prior live import is unknown.                                           | Do not use the apply CLI for launch. CSI confirms whether any planned operation actually needs its staging-specific matching and whether historical batches need scoped reconciliation.      |
| P2-02    | **Rollover fixed. Historical defect remains.** A January read derives the current period and the normal write records certification. Correcting or voiding the first event can erase a previously missed certification projection. Filing links still depend on the previous event anchor.                         | Compliance owner reviews historical attribution and signs off on the correction workflow for affected towers. Any identity migration needs a reviewed mapping and a restored-copy rehearsal. |
| P2       | **Operational control gap.** GitHub reported a public repository and no active rules for `dev` or `main`. The local release changes lack their own CI run.                                                                                                                                                         | CSI confirms repository visibility and review requirements. The exact proposed release revision must pass Quality before promotion.                                                          |

The previously fixed login, authorization, visit concurrency, web import
rollback, rule versioning, unverified evidence, retry, and backup manifest
findings remain closed in the tested paths. Production configuration, data
volume and operator procedures require separate evidence.

### Lindiana launch decision

Repository references to the Lindiana commands are limited to the two npm
scripts and their CLI implementation. Application startup, deployment and the
web import flow have no dependency on either command. The requested
address-and-tower-only launch does not need the apply CLI. It can promote
spreadsheet dates to verified service events and assigns an unconfirmed NYC
baseline to unmatched towers. The staging script's matching can help an
operator reconcile legacy input, but the repository cannot establish CSI's
manual usage. For a date-free launch, use approved tower setup information and
confirm each jurisdiction. No Lindiana workbook, production records, or
credentials were accessed, and the command was neither run nor removed.

Evidence includes `scripts/apply-lindiana-staging.ts` and the separately
authorized preview and confirmation flow in `lib/legacy-import/service.ts`.
The web flow marks recognized dates unverified, so an operator preparing a
date-free launch still needs a source containing only approved setup fields.

### Projection and read-path latency

Re-ran the existing harness on the same 1,000-tower synthetic PostgreSQL
fixture with 78 events per tower. The wall time is the median of three warm
samples. The write measurements use rolled-back benchmark transactions.
Prisma's query events include transaction statements.

| Local workload                        |   Median | Queries |
| ------------------------------------- | -------: | ------: |
| Rebuild a 78-event tower              |   144 ms |     331 |
| Record sample, audit and rebuild      |   142 ms |     339 |
| Correct sample, audit and rebuild     |   146 ms |     336 |
| Planning across 1,000 towers          | 3,944 ms |      24 |
| Today data across 1,000 towers        | 3,036 ms |      26 |
| Deadline register across 1,000 towers | 5,732 ms |      24 |

The earlier corresponding rebuild was 177 ms and 332 queries. Query count
has remained close, and the replay loop still issues multiple statements by
event type while holding the tower transaction lock. This creates a plausible
risk with older histories, concurrent work on a tower and database network
latency. The local benchmark does not measure production latency or concurrent
load. Two idle or active connections were visible at the end of the run,
which does not establish peak pool use.

On the same fixture, earlier 1,000-tower Planning and Deadline medians were
785 ms and 2,944 ms, with 10 and 13 queries respectively. The current reads
also derive missing annual work and the Deadline result emitted 3,000 rows
instead of 1,500. Query counts establish extra work, and host conditions
differed across runs. Measure release-candidate p50 and p95 with a realistic
staging dataset and the intended database configuration before deciding on
a performance change. Record page load, write latency, event counts, lock
wait and connection utilization. No performance tuning or app behavior change
was made in Phase 4.

Phase 4 documentation passed format and whitespace checks. The prior
release-candidate quality run remains the application test evidence.
The Docker check was retried and did not return a daemon status within the
review window. Final container runtime verification remains open.

### Release verification follow-up

The exact Next.js standalone server artifact started against the isolated
migrated fixture. It served CSS, accepted a new login with a Secure and HttpOnly
cookie, rejected a pre-version session, and returned HTTP 200 for Today,
Deadlines, Calendar, tower details and search. The test replayed the session on
loopback and did not exercise a live TLS endpoint.

The Docker image inspection timed out after 12 seconds even with free disk
space restored. Host-level standalone evidence does not cover the Linux image
runtime or PostgreSQL 17 container startup. Those checks remain release gates.
The candidate remains local, awaiting a commit and its own GitHub Quality run.
