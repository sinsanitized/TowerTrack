#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: RESTORE_DATABASE_URL=postgresql://... ./scripts/restore.sh backups/file.dump" >&2
  exit 1
fi

dump_file="$1"
case "$dump_file" in
  backups/*)
    container_file="/backups/${dump_file#backups/}"
    ;;
  recovery/*)
    container_file="/recovery/${dump_file#recovery/}"
    ;;
  *)
    echo "Backup must be inside the repository backups/ or recovery/ directory." >&2
    exit 1
    ;;
esac

: "${RESTORE_DATABASE_URL:?Set RESTORE_DATABASE_URL to the recovery target}"

docker compose run --rm --no-deps \
  -e RESTORE_DATABASE_URL \
  -e ALLOW_LIVE_RESTORE="${ALLOW_LIVE_RESTORE:-false}" \
  -e RESTORE_CONFIRM="${RESTORE_CONFIRM:-}" \
  --entrypoint /usr/local/bin/restore-database \
  backup \
  "$container_file"
