#!/bin/sh
set -eu

umask 077

backup_dir="${BACKUP_DIR:-/backups}"
backup_prefix="${BACKUP_PREFIX:-towertrack}"
retention_days="${BACKUP_RETENTION_DAYS:-35}"
minimum_bytes="${BACKUP_MINIMUM_BYTES:-1024}"
lock_file="$backup_dir/.backup.lock"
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

read_secret_file() {
  variable_name="$1"
  file_variable_name="$2"
  eval "current_value=\${$variable_name:-}"
  eval "secret_file=\${$file_variable_name:-}"
  if [ -z "$current_value" ] && [ -n "$secret_file" ]; then
    [ -r "$secret_file" ] || {
      echo "Secret file is not readable: $secret_file" >&2
      exit 1
    }
    current_value="$(cat "$secret_file")"
    export "$variable_name=$current_value"
  fi
}

read_secret_file BACKUP_DATABASE_URL BACKUP_DATABASE_URL_FILE
read_secret_file RESTIC_PASSWORD RESTIC_PASSWORD_FILE

exec 9>"$lock_file"
if ! flock -n 9; then
  echo "A backup is already running; this invocation was skipped." >&2
  exit 0
fi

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
  if [ "$exit_code" -ne 0 ] && [ "${KEEP_LOCAL_BACKUPS:-true}" != "true" ]; then
    rm -f "$final_dump" "$final_manifest" "$checksum_file"
  fi
  if [ "$exit_code" -ne 0 ] && [ "$completed" -eq 0 ]; then
    write_failure "database backup failed at $stamp"
  fi
  exit "$exit_code"
}
trap cleanup EXIT HUP INT TERM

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

archive_counts() {
  # pg_dump's default COPY text format escapes newlines and tabs inside
  # values. The SQL stays in the pipe and awk emits only aggregate counts.
  {
    pg_restore --exit-on-error --data-only --schema=public \
      --table=_prisma_migrations --table=Customer --table=CoolingTowerSystem \
      --table=ServiceEvent --table=AuditLog --file=- "$partial_dump" ||
      printf '\n-- TowerTrack archive read failed\n'
  } | awk -F '\t' '
    /^-- TowerTrack archive read failed$/ { failed = 1; next }
    table == "" && /^COPY public\./ {
      split($0, header, " ")
      table = header[2]
      if (table == "public._prisma_migrations") {
        fields = substr($0, index($0, "(") + 1)
        sub(/\).*/, "", fields)
        field_count = split(fields, columns, ", ")
        for (i = 1; i <= field_count; i++)
          if (columns[i] == "finished_at") finished = i
      }
      next
    }
    $0 == "\\." && table != "" { seen[table] = 1; table = ""; next }
    table == "public._prisma_migrations" {
      if (finished > 0 && $finished != "\\N") count[table]++
      next
    }
    table != "" { count[table]++ }
    END {
      migration = "public._prisma_migrations"
      customer = "public.\"Customer\""
      tower = "public.\"CoolingTowerSystem\""
      event = "public.\"ServiceEvent\""
      audit = "public.\"AuditLog\""
      if (failed || table != "" || !finished || !seen[migration] || !seen[customer] ||
          !seen[tower] || !seen[event] || !seen[audit]) exit 1
      printf "%d %d %d %d %d\n", count[migration], count[customer], count[tower], count[event], count[audit]
    }
  '
}

created_epoch="$(date -u +%s)"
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
database_name="$(sed -n 's/^; *dbname: //p' "$catalog_file")"
if [ -z "$database_name" ]; then
  echo "Could not identify the database in the archive catalog." >&2
  exit 1
fi
if ! counts="$(archive_counts)"; then
  echo "Could not verify core table counts from the backup archive." >&2
  exit 1
fi
# archive_counts emits exactly five space-delimited integers.
set -- $counts
migration_count="$1"
customer_count="$2"
system_count="$3"
event_count="$4"
audit_count="$5"
uploads_dir="${UPLOADS_DIR:-/uploads}"
uploads_files=0
uploads_bytes=0
if [ -d "$uploads_dir" ]; then
  uploads_files="$(find "$uploads_dir" -type f | wc -l | tr -d ' ')"
  uploads_bytes="$(find "$uploads_dir" -type f -exec wc -c {} \; | awk '{total += $1} END {print total + 0}')"
elif [ -n "${RESTIC_REPOSITORY:-}" ] || [ "${REQUIRE_OFFSITE_BACKUP:-false}" = "true" ]; then
  echo "Required uploads directory is missing: $uploads_dir" >&2
  exit 1
fi

printf '%s  %s\n' "$checksum" "$(basename "$final_dump")" > "$checksum_file"
jq -n \
  --arg format "postgres-custom" \
  --arg createdAt "$stamp" \
  --argjson createdEpoch "$created_epoch" \
  --arg database "$database_name" \
  --arg file "$(basename "$final_dump")" \
  --argjson bytes "$bytes" \
  --arg sha256 "$checksum" \
  --argjson catalogEntries "$catalog_entries" \
  --argjson migrations "$migration_count" \
  --argjson customers "$customer_count" \
  --argjson systems "$system_count" \
  --argjson events "$event_count" \
  --argjson audits "$audit_count" \
  --argjson uploadFiles "$uploads_files" \
  --argjson uploadBytes "$uploads_bytes" \
  '{
    format: $format,
    createdAt: $createdAt,
    createdEpoch: $createdEpoch,
    database: $database,
    file: $file,
    bytes: $bytes,
    sha256: $sha256,
    catalogEntries: $catalogEntries,
    recordCounts: {
      migrations: $migrations,
      customers: $customers,
      systems: $systems,
      events: $events,
      audits: $audits
    },
    uploads: {
      files: $uploadFiles,
      bytes: $uploadBytes
    }
  }' > "$partial_manifest"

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
    --stdin-filename "database.tar" \
    --tag towertrack \
    --tag database \
    --tag "$stamp" \
    -- tar -C "$backup_dir" -cf - \
    "$(basename "$final_dump")" \
    "$(basename "$checksum_file")" \
    "$(basename "$final_manifest")"
  restic backup \
    --stdin-from-command \
    --stdin-filename "uploads.tar" \
    --tag towertrack \
    --tag uploads \
    --tag "$stamp" \
    -- tar -C "$uploads_dir" -cf - .
  case "${BACKUP_RUN_RETENTION:-true}" in
    true)
      if [ "${BACKUP_PRUNE_AFTER_RETENTION:-true}" = "true" ]; then
        set -- --prune
      else
        set --
      fi
      restic forget "$@" \
        --group-by paths \
        --tag towertrack \
        --keep-daily "${BACKUP_OFFSITE_DAILY_RETENTION:-35}" \
        --keep-monthly "${BACKUP_OFFSITE_MONTHLY_RETENTION:-12}"
      ;;
    false) ;;
    *) echo "BACKUP_RUN_RETENTION must be true or false." >&2; exit 1 ;;
  esac
  restic check --retry-lock 1m
elif [ "${REQUIRE_OFFSITE_BACKUP:-false}" = "true" ]; then
  echo "Off-site backup is required but RESTIC_REPOSITORY is not configured." >&2
  exit 1
fi

printf '%s\t%s\t%s\t%s\t%s\n' \
  "$created_epoch" \
  "$(basename "$final_dump")" \
  "$checksum" \
  "$bytes" \
  "$stamp" > "$success_marker.partial"
mv "$success_marker.partial" "$success_marker"
rm -f "$failure_marker"
completed=1
if [ "${BACKUP_NOTIFY_SUCCESS:-false}" = "true" ]; then
  notify "succeeded" "verified database and upload backup completed at $stamp"
fi

if [ "${KEEP_LOCAL_BACKUPS:-true}" = "true" ]; then
  # Delete complete backup sets only. The current backup is always newer than
  # the retention threshold, so at least one known-good set remains.
  find "$backup_dir" -type f -name "${backup_prefix}_*.dump" -mtime "+$retention_days" | while IFS= read -r expired; do
    expired_base="${expired%.dump}"
    rm -f "$expired" "$expired_base.sha256" "$expired_base.json"
  done
else
  rm -f "$final_dump" "$final_manifest" "$checksum_file"
fi

if [ "${KEEP_LOCAL_BACKUPS:-true}" = "true" ]; then
  echo "Created verified backup: $final_dump ($bytes bytes)"
else
  echo "Created and verified encrypted off-site backup: $stamp ($bytes bytes)"
fi
