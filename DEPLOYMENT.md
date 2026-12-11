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
The production Compose file disables demo seeding and the entrypoint rejects
test mode. Keep the deployment checkout's TLS configuration available for
redeploys and recovery.

## Operate the stack

Review pending migrations and take a verified backup before upgrading. Run the
same two-file Compose command after updating the checkout. Check web and backup
logs and confirm sign-in over HTTPS. Use the
[restore procedure](BACKUP_RESTORE.md) if recovery is needed.
