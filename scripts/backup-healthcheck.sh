#!/bin/sh
set -eu

backup_dir="${BACKUP_DIR:-/backups}"
maximum_age="${BACKUP_MAXIMUM_AGE_SECONDS:-93600}"
marker="$backup_dir/latest-success"
failure_marker="$backup_dir/latest-failure"

[ -s "$marker" ] || {
  echo "No successful backup marker exists." >&2
  exit 1
}

IFS="	" read -r created_epoch filename expected_checksum bytes < "$marker"
if [ -s "$failure_marker" ]; then
  IFS="	" read -r failure_epoch failure_message < "$failure_marker"
  if [ "$failure_epoch" -gt "$created_epoch" ]; then
    echo "A backup failed after the latest success: $failure_message" >&2
    exit 1
  fi
fi
now="$(date -u +%s)"
age=$((now - created_epoch))

[ "$age" -le "$maximum_age" ] || {
  echo "Latest backup is $age seconds old; maximum is $maximum_age." >&2
  exit 1
}
[ -s "$backup_dir/$filename" ] || {
  echo "Latest backup file is missing." >&2
  exit 1
}
[ "$bytes" -eq "$(wc -c < "$backup_dir/$filename" | tr -d ' ')" ] || {
  echo "Latest backup size does not match its success marker." >&2
  exit 1
}
actual_checksum="$(sha256sum "$backup_dir/$filename" | awk '{print $1}')"
[ "$actual_checksum" = "$expected_checksum" ] || {
  echo "Latest backup checksum is invalid." >&2
  exit 1
}

if [ "${REQUIRE_OFFSITE_BACKUP:-false}" = "true" ]; then
  [ -n "${RESTIC_REPOSITORY:-}" ] || exit 1
  restic snapshots --latest 1 --tag database >/dev/null
  restic snapshots --latest 1 --tag uploads >/dev/null
fi
