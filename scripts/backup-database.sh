#!/bin/sh
set -eu

umask 077

backup_dir="${BACKUP_DIR:-/backups}"
backup_prefix="${BACKUP_PREFIX:-towertrack}"
retention_days="${BACKUP_RETENTION_DAYS:-35}"
minimum_bytes="${BACKUP_MINIMUM_BYTES:-1024}"
lock_dir="$backup_dir/.backup.lock"
lock_acquired=0
stamp="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
base="$backup_dir/${backup_prefix}_${stamp}"
partial_dump="$base.dump.partial"
final_dump="$base.dump"
partial_manifest="$base.json.partial"
final_manifest="$base.json"
checksum_file="$base.sha256"
catalog_file="$base.catalog.partial"
success_marker="$backup_dir/latest-success"
failure_marker="$backup_dir/latest-failure"
completed=0

mkdir -p "$backup_dir"

notify() {
  status="$1"
  message="$2"
  [ -n "${BACKUP_ALERT_WEBHOOK:-}" ] || return 0
  curl --fail --silent --show-error \
    --max-time 15 \
    --header "Content-Type: application/json" \
    --data "{\"status\":\"$status\",\"service\":\"towertrack-backup\",\"message\":\"$message\"}" \
    "$BACKUP_ALERT_WEBHOOK" >/dev/null || \
    echo "Backup notification could not be delivered." >&2
}

write_failure() {
  failure_epoch="$(date -u +%s)"
  failure_message="${1:-backup failed}"
  printf '%s\t%s\n' "$failure_epoch" "$failure_message" > "$failure_marker.partial"
  mv "$failure_marker.partial" "$failure_marker"
  notify "failed" "$failure_message"
}

cleanup() {
  exit_code=$?
  rm -f "$partial_dump" "$partial_manifest" "$catalog_file"
  if [ "$lock_acquired" -eq 1 ]; then
    rm -f "$lock_dir/started-epoch"
    rmdir "$lock_dir" 2>/dev/null || true
  fi
  if [ "$exit_code" -ne 0 ] && [ "$completed" -eq 0 ]; then
    write_failure "database backup failed at $stamp"
  fi
  exit "$exit_code"
}
trap cleanup EXIT HUP INT TERM

if ! mkdir "$lock_dir" 2>/dev/null; then
  lock_started="$(cat "$lock_dir/started-epoch" 2>/dev/null || printf '0')"
  case "$lock_started" in
    *[!0-9]*) lock_started=0 ;;
  esac
  lock_age=$(($(date -u +%s) - lock_started))
  if [ "$lock_age" -gt "${BACKUP_LOCK_STALE_SECONDS:-21600}" ]; then
    echo "Removing stale backup lock that is $lock_age seconds old." >&2
    rm -f "$lock_dir/started-epoch"
    rmdir "$lock_dir" 2>/dev/null || true
    mkdir "$lock_dir"
  else
    write_failure "database backup skipped because another backup holds the lock"
    echo "Another backup is already running." >&2
    exit 1
  fi
fi
lock_acquired=1
date -u +%s > "$lock_dir/started-epoch"

dump_database() {
  if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
    pg_dump "$BACKUP_DATABASE_URL" -Fc -f "$partial_dump"
  else
    pg_dump \
      -h "${PGHOST:-db}" \
      -p "${PGPORT:-5432}" \
      -U "${PGUSER:-towertrack}" \
      -d "${PGDATABASE:-towertrack}" \
      -Fc \
      -f "$partial_dump"
  fi
}

query_database() {
  query="$1"
  if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
    psql "$BACKUP_DATABASE_URL" -Atqc "$query"
  else
    psql \
      -h "${PGHOST:-db}" \
      -p "${PGPORT:-5432}" \
      -U "${PGUSER:-towertrack}" \
      -d "${PGDATABASE:-towertrack}" \
      -Atqc "$query"
  fi
}

dump_database

bytes="$(wc -c < "$partial_dump" | tr -d ' ')"
if [ "$bytes" -lt "$minimum_bytes" ]; then
  echo "Backup is only $bytes bytes; minimum is $minimum_bytes." >&2
  exit 1
fi

pg_restore -l "$partial_dump" > "$catalog_file"
catalog_entries="$(grep -vc '^;' "$catalog_file" || true)"
if [ "$catalog_entries" -lt 1 ]; then
  echo "Backup archive contains no restorable entries." >&2
  exit 1
fi

checksum="$(sha256sum "$partial_dump" | awk '{print $1}')"
database_name="$(query_database 'SELECT current_database();')"
migration_count="$(query_database 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;' 2>/dev/null || printf 'unknown')"
created_epoch="$(date -u +%s)"

printf '%s  %s\n' "$checksum" "$(basename "$final_dump")" > "$checksum_file"
printf '{\n  "format": "postgres-custom",\n  "createdAt": "%s",\n  "createdEpoch": %s,\n  "database": "%s",\n  "file": "%s",\n  "bytes": %s,\n  "sha256": "%s",\n  "catalogEntries": %s,\n  "migrationCount": "%s"\n}\n' \
  "$stamp" \
  "$created_epoch" \
  "$database_name" \
  "$(basename "$final_dump")" \
  "$bytes" \
  "$checksum" \
  "$catalog_entries" \
  "$migration_count" > "$partial_manifest"

mv "$partial_dump" "$final_dump"
mv "$partial_manifest" "$final_manifest"
rm -f "$catalog_file"

if [ -n "${RESTIC_REPOSITORY:-}" ]; then
  if ! command -v restic >/dev/null 2>&1; then
    echo "RESTIC_REPOSITORY is configured but restic is unavailable." >&2
    exit 1
  fi
  restic backup \
    --stdin-from-command \
    --stdin-filename "database-$stamp.tar" \
    --tag towertrack \
    --tag database \
    --tag "$stamp" \
    -- tar -C "$backup_dir" -cf - \
    "$(basename "$final_dump")" \
    "$(basename "$checksum_file")" \
    "$(basename "$final_manifest")"
  if [ -d "${UPLOADS_DIR:-/uploads}" ]; then
    restic backup \
      --stdin-from-command \
      --stdin-filename "uploads-$stamp.tar" \
      --tag towertrack \
      --tag uploads \
      --tag "$stamp" \
      -- tar -C "${UPLOADS_DIR:-/uploads}" -cf - .
  fi
  if [ "${BACKUP_PRUNE_AFTER_RETENTION:-true}" = "true" ]; then
    restic forget \
      --prune \
      --group-by host,paths \
      --tag towertrack \
      --keep-daily "${BACKUP_OFFSITE_DAILY_RETENTION:-35}" \
      --keep-monthly "${BACKUP_OFFSITE_MONTHLY_RETENTION:-12}"
  else
    restic forget \
      --group-by host,paths \
      --tag towertrack \
      --keep-daily "${BACKUP_OFFSITE_DAILY_RETENTION:-35}" \
      --keep-monthly "${BACKUP_OFFSITE_MONTHLY_RETENTION:-12}"
  fi
  restic check --retry-lock 1m
elif [ "${REQUIRE_OFFSITE_BACKUP:-false}" = "true" ]; then
  echo "Off-site backup is required but RESTIC_REPOSITORY is not configured." >&2
  exit 1
fi

printf '%s\t%s\t%s\t%s\n' \
  "$created_epoch" \
  "$(basename "$final_dump")" \
  "$checksum" \
  "$bytes" > "$success_marker.partial"
mv "$success_marker.partial" "$success_marker"
rm -f "$failure_marker"
completed=1
if [ "${BACKUP_NOTIFY_SUCCESS:-false}" = "true" ]; then
  notify "succeeded" "verified database and upload backup completed at $stamp"
fi

# Delete complete backup sets only. The current backup is always newer than the
# retention threshold, so at least one known-good set remains.
find "$backup_dir" -type f -name "${backup_prefix}_*.dump" -mtime "+$retention_days" | while IFS= read -r expired; do
  expired_base="${expired%.dump}"
  rm -f "$expired" "$expired_base.sha256" "$expired_base.json"
done

echo "Created verified backup: $final_dump ($bytes bytes)"
