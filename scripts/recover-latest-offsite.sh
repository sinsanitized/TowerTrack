#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: ./scripts/recover-latest-offsite.sh recovery/empty-directory" >&2
  exit 1
fi

destination="$1"
case "$destination" in
  recovery/*) ;;
  *)
    echo "Recovery destination must be under recovery/." >&2
    exit 1
    ;;
esac

: "${RESTIC_REPOSITORY:?Set RESTIC_REPOSITORY}"
: "${RESTIC_PASSWORD:?Set RESTIC_PASSWORD}"

mkdir -p "$destination"
[ -z "$(find "$destination" -mindepth 1 -print -quit)" ] || {
  echo "Recovery destination must be empty: $destination" >&2
  exit 1
}

absolute_destination="$(cd "$destination" && pwd)"
docker compose -f docker-compose.supabase.yml run --rm --no-deps \
  -e RESTIC_REPOSITORY \
  -e RESTIC_PASSWORD \
  -e RECOVERY_DIR=/recovery \
  -v "$absolute_destination:/recovery" \
  --entrypoint /usr/local/bin/recover-offsite \
  backup
