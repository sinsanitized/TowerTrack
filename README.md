# TowerTrack

TowerTrack tracks cooling-tower compliance dates, completed work, sample results,
reporting, and certification. It keeps an auditable history of corrections and
recalculates deadlines from qualifying records.

## Daily workflow

Start on **Today** for the work that needs attention. Open a tower, choose
**Record completed work**, and enter the actual date from the source record.
Review the save summary before confirming. Use **Deadlines** for a
portfolio-wide list of due dates, **Calendar** to plan cleaning jobs, and
**All records** to review saved work. Planned work does not reset a compliance
clock.

## Start locally with Docker

Install Docker with Compose. From a fresh checkout:

```bash
cp env/local.example .env
openssl rand -hex 32
```

Set `AUTH_SECRET` in `.env` to the generated value. Then run:

```bash
docker compose up --build -d
docker compose ps
```

Open [http://localhost](http://localhost) and sign in using
`INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` from `.env`. The demo
initializes only when the database is empty. PostgreSQL and uploads persist in
Docker volumes. `docker compose down` stops the services and keeps those volumes.
Use this stack on a development machine. See [Deployment](DEPLOYMENT.md) for a
shared installation.

## Start locally with Node.js

Use Node.js 22, npm 10, and an empty PostgreSQL 17 database. Create `.env` using
the same template and generated secret above. Set `DATABASE_URL` to the empty
local database, then run:

```bash
npm ci
npm run db:migrate
npx tsx scripts/seed-if-empty.ts
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in using the values
from `.env`. The example URL assumes that the local role and database have
already been created.

## Quality checks

```bash
npm run format
npm run lint
npm run typecheck
npm test
npm run build
```

For browser tests, create a separate PostgreSQL database with a standalone
`test` or `e2e` in its name, such as `towertrack_e2e`. Run the following in a
shell where `E2E_DATABASE_URL` points to that disposable database:

```bash
export DATABASE_URL="$E2E_DATABASE_URL"
export E2E_TEST_MODE=true DEMO_MODE=true
export AUTH_SECRET=isolated-e2e-secret-used-only-for-tests
export INITIAL_ADMIN_EMAIL=admin@towertrack.local INITIAL_ADMIN_PASSWORD='ChangeMe123!'
export TOWERTRACK_TEST_CLOCK=enabled TOWERTRACK_TEST_DATE=2026-07-13
npx playwright install chromium
npm run test:e2e:prepare
npm run test:e2e
npm test -- tests/postgres-compliance-regressions.test.ts tests/login-rate-limit.test.ts tests/postgres-authorization.test.ts tests/postgres-write-integrity.test.ts
```

The prepare command resets the test database. Playwright starts its own dev
server on port 3000 when the port is free and checks that the target advertises
test mode.

## Documentation

- [User guide](USER_GUIDE.md)
- [Deployment](DEPLOYMENT.md) and [Supabase connection](SUPABASE.md)
- [Backup and restore](BACKUP_RESTORE.md)
- [Production checklist](docs/PRODUCTION_READINESS.md) and [incident runbook](docs/INCIDENT_RUNBOOK.md)
- [Engineering roadmap](docs/ENGINEERING_ROADMAP.md)
- [Architecture](ARCHITECTURE.md) and [business rules](BUSINESS_RULES.md)
- [Regulatory sources and review limits](REGULATORY_REFERENCES.md)
- [Legacy Excel import](LEGACY_EXCEL_IMPORT.md)

Use fictional fixtures when sharing this repository. Keep live workbooks,
exports, recovery files, and credentials in approved private storage.
