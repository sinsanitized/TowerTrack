# Backup and recovery

TowerTrack protects two independent data sets:

1. PostgreSQL compliance records, audit history, users, and configuration.
2. Files in the `uploads` Docker volume.

A PostgreSQL dump does not contain uploaded files. Production recovery is not
complete until both sets have been restored and checked together.

## Recovery objectives

- Database RPO: 15 minutes or less with Supabase PITR.
- File RPO: 24 hours or less through the nightly encrypted Restic snapshot.
- Full-service RTO: four hours.
- Restore drill: monthly for the newest backup and quarterly for an older one.

Backups are disaster-recovery copies, not the regulatory record-retention
system. Required compliance history remains in the live application and audit
log.

## What the backup service guarantees

The Compose backup service:

- takes a backup immediately at startup and then at `BACKUP_CRON` in UTC;
- prevents overlapping runs;
- writes to a `.partial` file until `pg_dump` succeeds;
- validates the PostgreSQL archive catalog and minimum size;
- writes a SHA-256 checksum and JSON manifest;
- derives expected core-table counts from the exact archive and records the
  uploads inventory in the manifest;
- snapshots the dump and uploads volume to encrypted Restic storage when set;
- retains 35 daily and 12 monthly off-site snapshots by default;
- publishes a `latest-success` marker only after every required step succeeds;
- becomes unhealthy when the last success is too old, corrupt, or missing either
  member of its exact off-site database/uploads pair;
- optionally sends failure notifications to `BACKUP_ALERT_WEBHOOK`.

Local development dump sets are written under `backups/` and are ignored by
Git. Production removes the plaintext staging set after the encrypted off-site
pair is verified; failed staging files are also removed. Recovery therefore
starts with `recover-latest-offsite.sh`, while Supabase PITR supplies the second
database recovery layer.

## Local Docker operation

Build and start the hardened backup service:

```bash
docker compose up --build -d backup
```

Create a manual verified dump:

```bash
./scripts/backup.sh
```

Check health:

```bash
./scripts/check-backup-readiness.sh local
docker compose logs backup
```

The local stack does not require off-site storage. Set
`REQUIRE_OFFSITE_BACKUP=true` and the Restic variables to exercise the complete
production path.

## Production setup

1. Use a paid Supabase plan and enable Point-in-Time Recovery with at least a
   seven-day recovery window.
2. Put a dedicated, least-privilege direct database connection URL in
   `secrets/backup-database-url`. The production Compose file mounts it as a
   Docker secret and never falls back to the application pooler.
3. Create an off-host Restic repository in a separate storage account. Enable
   bucket versioning and immutable retention where supported.
4. Put a unique Restic password in `secrets/restic-password`. Put the storage
   account credentials in `secrets/backup-aws-credentials` using the standard
   AWS credentials-file format shown below. Keep both in the deployment secret
   store and separately from the repository. Losing the Restic password makes
   the backup unreadable.
5. Choose a retention owner. With `BACKUP_RUN_RETENTION=true` (the default),
   the backup identity needs permission to expire snapshot metadata and, when
   pruning is enabled, delete expired packs. For a restricted writer, set
   `BACKUP_RUN_RETENTION=false` and use a separate operator identity to run the
   same retention policy. Grant the writer the repository read, write and lock
   permissions Restic needs. Keep bucket policy and lifecycle changes restricted
   to the storage administrator.
6. Configure `BACKUP_ALERT_WEBHOOK` or monitor the Compose health state with the
   infrastructure alerting system.
7. Export the deployment settings for the readiness script and run the static
   check. Use a trusted operator-managed `.env` file with shell-compatible
   assignments.

```bash
(set -a; . ./.env; ./scripts/check-backup-readiness.sh production)
```

Start the production stack using the HTTPS instructions in
[Deployment](DEPLOYMENT.md).

The three secret files must be readable only by the deployment operator:

```text
# secrets/backup-database-url
postgresql://backup_user:password@db.project.supabase.co:5432/postgres?sslmode=require

# secrets/restic-password
a-long-unique-backup-encryption-password

# secrets/backup-aws-credentials
[default]
aws_access_key_id = ...
aws_secret_access_key = ...
```

When Object Lock prevents deleting expired packs but allows expiring snapshot
metadata, set `BACKUP_PRUNE_AFTER_RETENTION=false` and manage physical-object expiration with
the bucket lifecycle policy. Continue retaining Restic snapshot metadata under
the configured daily and monthly policy.

Initialize a new Restic repository once, before starting production backups:

```bash
docker compose -f docker-compose.supabase.yml run --rm \
  --entrypoint restic backup init
```

Supabase-managed backups are one recovery layer. The independent logical dumps
remain necessary because project deletion also removes provider-managed
backups. Supabase database backups do not include stored objects.

## Safe restore verification

Every release and monthly drill should restore the newest dump into a disposable
PostgreSQL container:

```bash
./scripts/verify-backup.sh backups/towertrack_YYYY-MM-DDTHH-MM-SSZ.dump
```

The command checks the checksum when available, restores with
`--exit-on-error`, confirms every restored constraint is valid, and compares
aggregate counts for customers, systems, events, and audit records with the
backup-time manifest. It never connects to the live database.

## Restore into a recovery database

Restore into a new database whose name contains `restore`, `recovery`, `test`,
or `e2e`:

```bash
RESTORE_CONFIRM=RESTORE_towertrack_recovery \
RESTORE_DATABASE_URL="postgresql://.../towertrack_recovery" \
  ./scripts/restore.sh backups/towertrack_YYYY-MM-DDTHH-MM-SSZ.dump
```

Every restore requires a typed confirmation containing the exact target
database name. The restore validates the archive and checksum before writing.
It removes dump ownership and grants so recovery does not depend on the source
server's roles.

Restoring over a database that looks live is refused. In a declared emergency,
stop the web and proxy, record incident approval, and supply both safeguards:

```bash
docker compose -f docker-compose.supabase.yml stop web caddy
ALLOW_LIVE_RESTORE=true \
RESTORE_CONFIRM=RESTORE_postgres \
RESTORE_DATABASE_URL="postgresql://.../postgres" \
  ./scripts/restore.sh backups/towertrack_YYYY-MM-DDTHH-MM-SSZ.dump
```

Afterward, rotate custom database-role passwords, apply migrations, start the
application, check `/api/health`, and reconcile records written after the
selected recovery point.

## Upload recovery

The backup service stores upload snapshots separately from database snapshots
but pairs them with the database snapshot using the same UTC backup tag. The
healthcheck requires that exact pair and does not accept unrelated older
snapshots. Recover and validate the newest complete pair into an empty staging
directory:

```bash
RESTIC_REPOSITORY="s3:..." RESTIC_PASSWORD="..." \
  ./scripts/recover-latest-offsite.sh recovery/latest
./scripts/verify-backup.sh recovery/latest/database/towertrack_*.dump
```

After verification, the recovered dump can be passed directly to
`scripts/restore.sh`; both `backups/` and `recovery/` are mounted into the
recovery container. The recovery helper builds and runs the backup tool image
directly, so it does not depend on a working production Compose project.

Database and file storage cannot form one PostgreSQL transaction. TowerTrack
does not currently write application uploads, so this is not an active data
consistency risk. Before adding an upload write path, require files to be stored
durably before committing their database references and add reference-to-file
reconciliation to the restore drill.

During recovery:

1. Restore the database into an isolated environment.
2. Restore the matching upload snapshot into an empty volume.
3. Verify referenced files before opening the application to users.
4. Preserve the damaged environment until the incident review is complete.

Example inspection commands:

```bash
restic snapshots --tag database
restic snapshots --tag uploads
restic check
```

Restic stores each database set and upload set as an encrypted tar stream. To
recover files from a selected snapshot, use `restic dump` and extract into an
empty staging directory; never extract directly over the live uploads volume:

```bash
restic dump SNAPSHOT_ID /uploads.tar | tar -xf - -C /empty/staging/uploads
restic dump SNAPSHOT_ID /database.tar | tar -xf - -C /empty/staging/database
```

## Drill record

Record each drill's backup timestamp, checksum, selected recovery point,
operator, start and finish times, restored row counts, upload verification,
actual RPO/RTO, defects, and corrective actions. Production launch requires one
successful full drill within the preceding 30 days. Assign the drill and alert
checks to a named operator in the [production checklist](docs/PRODUCTION_READINESS.md).

## Incident response

Use the [production incident runbook](docs/INCIDENT_RUNBOOK.md) for outages,
backup alerts, migration failures and recovery cutovers.
