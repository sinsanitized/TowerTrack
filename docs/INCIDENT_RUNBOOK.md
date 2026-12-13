# TowerTrack production incident runbook

This runbook is for the CSI deployment operator and compliance owner. Use the
approved production Compose files and secrets. Use a separate disposable
database and storage for drills.

## First response

1. Record the start time, deployed revision, affected screens and a reference
   number from the error screen if available.
2. Check whether the problem affects one account, one tower or the whole
   application. If a save failed, check **All records** before retrying. A
   response can fail after the write succeeds.
3. Check Caddy and web-container status. A successful `/api/health` confirms
   database connectivity. Check backup health separately.
4. Tell CSI operations if deadlines or records may be incomplete. Use approved
   field records and reporting procedures while TowerTrack is unavailable.
   Preserve the incident timeline and any manual entries for reconciliation.

## Find the failure

Use the production project, including its deployed TLS override:

```sh
docker compose -f docker-compose.supabase.yml -f compose.tls.yml ps
docker compose -f docker-compose.supabase.yml -f compose.tls.yml logs --since 30m web backup caddy
docker compose -f docker-compose.supabase.yml -f compose.tls.yml exec -T backup /usr/local/bin/backup-healthcheck
```

- **Web or database unavailable.** Check the Caddy certificate, web startup log,
  Supabase availability and database credential configuration. Verify the
  database health endpoint and HTTPS sign-in after service returns.
- **A page or write fails.** Find the structured `towertrack.request_error`
  entry by the error reference. It records the route template, operation and
  time. Use restricted framework logs for deeper diagnosis. Redact paths or
  details containing customer information before sharing logs.
- **Backup unhealthy.** Inspect the last success and failure markers and the
  backup log. Confirm that both Restic snapshots share the same backup tag.
  Verify PITR separately in Supabase. A recent database snapshot alone cannot
  establish that the file restore is complete.
- **Deadlines look inconsistent.** Preserve the tower, event dates, expected
  obligation, applicable rule version and the current as-of date. Restore a
  copy and run the projection comparison described in the
  [Engineering Roadmap](ENGINEERING_ROADMAP.md#running-a-projection-comparison).
  Refer interpretation or repair to CSI's compliance owner.

## Failed deployment or migration

Stop the deployment before accepting writes if the new release is unhealthy.
Preserve logs and the failed database state. Review the checked-in migration
and its result in `_prisma_migrations`. Use a tested disposable restore to
rehearse a forward fix. The application applies migrations on startup.

Roll back the image and Compose configuration together only after confirming
that the earlier release works with the applied schema. A container rollback
does not reverse a PostgreSQL migration. If an incompatible migration or data
loss requires database recovery, agree on the recovery point and cutover with
CSI before restoring. Keep the failed environment available for investigation.
See [Deployment](../DEPLOYMENT.md) and [Backup and recovery](../BACKUP_RESTORE.md).

## Recovery and closure

Use the [production checklist](PRODUCTION_READINESS.md) to confirm the
recovery operator and compliance reviewer.

1. Recover a complete encrypted database and upload pair to empty staging.
2. Verify checksum, constraints, counts, and the uploaded file inventory.
   Restore to a disposable environment and confirm sign-in and representative
   workflows before any production cutover.
3. With CSI approval, cut over to the verified environment. Confirm the
   deployed version, HTTPS, database health, backup health, and operator
   access. Reconcile field work and reports recorded after the recovery point.
4. Record the recovery timestamp, tested restore point, observed data-loss
   window and service downtime. Record any corrective actions, owners and due
   dates. Retain only the operator-approved incident evidence.
