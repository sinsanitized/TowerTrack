#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: restore-database /backups/file.dump" >&2
  exit 1
fi

dump_file="$1"
[ -s "$dump_file" ] || {
  echo "Backup does not exist or is empty: $dump_file" >&2
  exit 1
}
: "${RESTORE_DATABASE_URL:?Set RESTORE_DATABASE_URL to the recovery target}"

pg_restore -l "$dump_file" >/dev/null

checksum_file="${dump_file%.dump}.sha256"
if [ -f "$checksum_file" ]; then
  expected="$(awk 'NR == 1 {print $1}' "$checksum_file")"
  actual="$(sha256sum "$dump_file" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || {
    echo "Backup checksum validation failed." >&2
    exit 1
  }
fi

target_database="$(psql "$RESTORE_DATABASE_URL" -Atqc 'SELECT current_database();')"
required_confirmation="RESTORE_${target_database}"
[ "${RESTORE_CONFIRM:-}" = "$required_confirmation" ] || {
  echo "Refusing to restore database '$target_database' without RESTORE_CONFIRM=$required_confirmation." >&2
  exit 1
}
case "$target_database" in
  *test*|*e2e*|*restore*|*recovery*) ;;
  *)
    if [ "${ALLOW_LIVE_RESTORE:-false}" != "true" ]; then
      echo "Refusing to restore database '$target_database'." >&2
      echo "Use an isolated target whose name contains test, e2e, restore, or recovery." >&2
      echo "Emergency live restore also requires ALLOW_LIVE_RESTORE=true." >&2
      exit 1
    fi
    ;;
esac

pg_restore \
  --exit-on-error \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --dbname "$RESTORE_DATABASE_URL" \
  "$dump_file"

migrations="$(psql "$RESTORE_DATABASE_URL" -Atqc 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;')"
systems="$(psql "$RESTORE_DATABASE_URL" -Atqc 'SELECT count(*) FROM "CoolingTowerSystem";')"
events="$(psql "$RESTORE_DATABASE_URL" -Atqc 'SELECT count(*) FROM "ServiceEvent";')"
audits="$(psql "$RESTORE_DATABASE_URL" -Atqc 'SELECT count(*) FROM "AuditLog";')"

echo "Restore completed: database=$target_database migrations=$migrations systems=$systems events=$events audits=$audits"
