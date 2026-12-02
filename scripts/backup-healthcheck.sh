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

IFS="	" read -r created_epoch filename expected_checksum bytes backup_tag < "$marker"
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
if [ "${KEEP_LOCAL_BACKUPS:-true}" = "true" ]; then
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
fi

if [ "${REQUIRE_OFFSITE_BACKUP:-false}" = "true" ]; then
  [ -n "${RESTIC_REPOSITORY:-}" ] || exit 1
  if [ -z "${RESTIC_PASSWORD:-}" ] && [ -n "${RESTIC_PASSWORD_FILE:-}" ]; then
    [ -r "$RESTIC_PASSWORD_FILE" ] || exit 1
    export RESTIC_PASSWORD="$(cat "$RESTIC_PASSWORD_FILE")"
  fi
  if [ -z "${backup_tag:-}" ]; then
    manifest="$backup_dir/${filename%.dump}.json"
    [ -s "$manifest" ] || {
      echo "Latest backup has no off-site pairing tag." >&2
      exit 1
    }
    backup_tag="$(jq -er '.createdAt' "$manifest")"
  fi
  snapshots="$(restic snapshots --no-lock --json --tag towertrack)"
  database_matches="$(printf '%s' "$snapshots" | jq -r --arg tag "$backup_tag" '[.[] | select((.tags | index("database")) and (.tags | index($tag)))] | length')"
  uploads_matches="$(printf '%s' "$snapshots" | jq -r --arg tag "$backup_tag" '[.[] | select((.tags | index("uploads")) and (.tags | index($tag)))] | length')"
  [ "$database_matches" -ge 1 ] || {
    echo "No off-site database snapshot matches latest success $backup_tag." >&2
    exit 1
  }
  [ "$uploads_matches" -ge 1 ] || {
    echo "No off-site uploads snapshot matches latest success $backup_tag." >&2
    exit 1
  }
fi
