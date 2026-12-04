#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: ./scripts/verify-backup.sh backups/file.dump" >&2
  exit 1
fi

dump_file="$1"
[ -s "$dump_file" ] || {
  echo "Backup does not exist or is empty: $dump_file" >&2
  exit 1
}

dump_dir="$(cd "$(dirname "$dump_file")" && pwd)"
dump_name="$(basename "$dump_file")"
container_name="towertrack-restore-verify-$$"
database_name="towertrack_restore_verify"

cleanup() {
  docker rm -f "$container_name" >/dev/null 2>&1 || true
}
trap cleanup EXIT HUP INT TERM

docker run \
  --name "$container_name" \
  -e POSTGRES_DB="$database_name" \
  -e POSTGRES_USER=towertrack \
  -e POSTGRES_PASSWORD=restore-verification-only \
  -v "$dump_dir:/backups:ro" \
  -d postgres:17-alpine >/dev/null

attempt=0
# The temporary init server only listens on a Unix socket.
until docker exec "$container_name" pg_isready -h 127.0.0.1 -U towertrack -d "$database_name" >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "Disposable PostgreSQL did not become ready." >&2
    exit 1
  fi
  sleep 1
done

checksum_file="${dump_file%.dump}.sha256"
if [ -f "$checksum_file" ]; then
  expected="$(awk 'NR == 1 {print $1}' "$checksum_file")"
  actual="$(docker exec "$container_name" sha256sum "/backups/$dump_name" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || {
    echo "Backup checksum validation failed." >&2
    exit 1
  }
fi

docker exec "$container_name" pg_restore \
  --exit-on-error \
  --no-owner \
  --no-privileges \
  -U towertrack \
  -d "$database_name" \
  "/backups/$dump_name"

summary="$(docker exec "$container_name" psql -U towertrack -d "$database_name" -Atqc \
  'SELECT json_build_object(
    '\''migrations'\'', (SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL),
    '\''customers'\'', (SELECT count(*) FROM "Customer"),
    '\''systems'\'', (SELECT count(*) FROM "CoolingTowerSystem"),
    '\''events'\'', (SELECT count(*) FROM "ServiceEvent"),
    '\''audits'\'', (SELECT count(*) FROM "AuditLog")
  );')"

invalid_constraints="$(docker exec "$container_name" psql -U towertrack -d "$database_name" -Atqc \
  'SELECT count(*) FROM pg_constraint WHERE NOT convalidated;')"
[ "$invalid_constraints" -eq 0 ] || {
  echo "Restored database contains $invalid_constraints unvalidated constraints." >&2
  exit 1
}

manifest_file="${dump_file%.dump}.json"
if [ -f "$manifest_file" ] && jq -e '.recordCounts' "$manifest_file" >/dev/null 2>&1; then
  expected="$(jq -cS '.recordCounts' "$manifest_file")"
  actual="$(printf '%s' "$summary" | jq -cS '.')"
  [ "$actual" = "$expected" ] || {
    echo "Restored row counts do not match the backup manifest." >&2
    echo "Expected: $expected" >&2
    echo "Actual:   $actual" >&2
    exit 1
  }
else
  echo "Legacy backup has no expected row counts; restore integrity was checked without count comparison." >&2
fi

echo "Backup restored and verified in an isolated database: $summary"
