# Deployment

Use [the local setup](README.md#start-locally-with-docker) for demos. The
production stack uses Supabase Postgres, a persistent uploads volume, Caddy,
and a separate backup service.

## Configure production

1. Copy `.env.example` to `.env`. Replace the example values with a dedicated
   database login, a unique admin password of at least 12 characters, and a
   random `AUTH_SECRET` of at least 32 characters. Follow the
   [Supabase connection guide](SUPABASE.md).
2. Point a DNS name at the deployment host and allow inbound TCP 80 and 443.
   In the checkout used for deployment, replace the site addresses in
   `Caddyfile` with that DNS name (for example, `towers.example.org`). Keep
   the existing reverse proxy and response headers. Caddy uses this name to
   obtain a certificate and redirect HTTP to HTTPS.
3. Create a deployment-local `compose.tls.yml` with the following content.
   The base file publishes port 80. The override adds port 443.

   ```yaml
   services:
     caddy:
       ports:
         - "443:443"
   ```

4. Configure the independent encrypted repository, secret files, and Supabase
   point-in-time recovery. Run the production backup readiness check and complete
   an isolated restore drill before accepting live records. See
   [Backup and restore](BACKUP_RESTORE.md#production-setup).
5. Validate and start the stack:

   ```bash
   docker compose -f docker-compose.supabase.yml -f compose.tls.yml config --quiet
   docker compose -f docker-compose.supabase.yml -f compose.tls.yml up --build -d
   docker compose -f docker-compose.supabase.yml -f compose.tls.yml ps
   curl --fail https://towers.example.org/api/health
   ```

   Use your deployment hostname for the health check and browser sign-in.
   The production session cookie requires HTTPS. The health endpoint checks
   database connectivity. Check the backup service separately using the backup
   guide and review its most recent successful backup.

The web container applies checked-in Prisma migrations on startup. An empty
production database receives the configured organization and administrator.
The production Compose file disables demo seeding. The entrypoint rejects demo
mode and demo seeding in its default production mode. It also rejects test mode,
the fixed test clock, example authentication secrets, and missing or placeholder
database URLs before connecting to PostgreSQL. The checked-in local Compose
stack explicitly selects local mode for its dedicated Docker database. Keep
production in the default mode.

The web image runs as the non-root Node user. Prisma and tsx are installed as
runtime dependencies for migration and bootstrap. The image prunes development
packages after build. Keep the deployment checkout's TLS configuration
available for redeploys and recovery.

## Operate the stack

Review pending migrations and take a verified backup before upgrading. Run the
same two-file Compose command after updating the checkout. Check web and backup
logs and confirm sign-in over HTTPS. Use the
[restore procedure](BACKUP_RESTORE.md) if recovery is needed. Use the
[production checklist](docs/PRODUCTION_READINESS.md) to record sign-off.

The service-event migration adds a nullable submission key and a unique index
scoped to the tower and recorder. Existing rows keep their IDs and have a null
key. Rehearse index creation on an isolated restore to estimate migration
duration before starting the live upgrade.

## Promote a release

1. Create a pull request from `dev` to `main` after the release candidate is
   committed. Review the exact diff, pending migrations, and GitHub **Quality**
   results. Require an explicit CSI release decision before merging. Confirm
   the resulting `main` revision passes its own checks and record its commit
   SHA and image digest for deployment.
2. Before deploying, verify the backup pair and obtain the last known-good
   image and deployment configuration. Rehearse the database upgrade on an
   isolated restore. Record the expected application interruption and tell
   staff to sign in again if the session migration is pending.
3. Deploy the approved revision with the production Compose and TLS
   configuration. Check that both migrations finish, the application starts,
   and `/api/health` returns success over HTTPS. Sign in with an authorized
   operator and confirm the account's organization, tower records, Today,
   Deadlines and Calendar. Compare a representative prior event and audit
   entry with the operation's baseline. Use an isolated environment for any
   test writes.
4. Verify backup health, its latest complete encrypted database and uploads
   pair, and independent alert delivery. Record the deployed revision and
   sign-off evidence in CSI's internal records.

If the rollout fails, stop new writes and capture the error reference,
deployed image and Prisma migration state. Roll back the image and Compose
configuration after checking the previous version against the applied schema
on an isolated restore. For a failed migration or incompatible schema,
retain the failed state and follow the incident runbook before attempting
a forward fix or recovery cutover. [Incident runbook](docs/INCIDENT_RUNBOOK.md)

## Accounts, secrets and request limits

The session-version migration adds one integer column to users. The first
deploy of this version requires everyone to sign in again. Existing users,
password hashes, roles and audit history are preserved. Disabling an account
or resetting its password invalidates all earlier sessions for that account.
Role changes take effect on subsequent requests.

A deployment operator can reset a password from a trusted terminal. Supply
the email of an active administrator in the same organization as the target.
The tool requires database access and records that administrator as the audit
actor. For a Bash operator shell, read the password without echo and pass it
on stdin:

```bash
read -r -s -p "New TowerTrack password: " towertrack_new_password
printf '\n'
printf '%s\n' "$towertrack_new_password" | npm run admin:reset-password -- administrator@example.org target@example.org
unset towertrack_new_password
```

In the deployed container, pipe stdin to
`docker compose -f docker-compose.supabase.yml exec -T web npm run admin:reset-password -- administrator@example.org target@example.org`.
Use the same project and overrides as the live stack. Do not put the password
in a command argument or environment file. Require at least 12 characters
and at most 72 UTF-8 bytes for new passwords.

Login throttling is persisted in PostgreSQL using a normalized account key.
It limits repeated failures across web processes. It does not accept
forwarded request headers as proof of client identity. If CSI adopts network
rate controls, configure them at the trusted edge after verifying the proxy
topology. Login and import routes enforce body limits before parsing, including
when no content length is supplied. CSV and Excel file limits remain 2 MB
and 10 MB respectively.

Confirm the GitHub repository is restricted to the intended collaborators.
Review collaborator and machine credentials when staff access changes. Keep
live workbooks, exports, database URLs and recovery credentials in approved
private storage. Rotate exposed credentials promptly. Rotating `AUTH_SECRET`
invalidates every active session, so coordinate the change with staff.

Use the [production incident runbook](docs/INCIDENT_RUNBOOK.md) for failed
deployments, application errors, recovery and incident closure.
