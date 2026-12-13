#!/bin/sh
set -eu

recovery_dir="${RECOVERY_DIR:-/recovery}"
database_dir="$recovery_dir/database"
uploads_dir="$recovery_dir/uploads"

: "${RESTIC_REPOSITORY:?Set RESTIC_REPOSITORY}"
if [ -z "${RESTIC_PASSWORD:-}" ] && [ -n "${RESTIC_PASSWORD_FILE:-}" ]; then
  [ -r "$RESTIC_PASSWORD_FILE" ] || {
    echo "Restic password file is not readable: $RESTIC_PASSWORD_FILE" >&2
    exit 1
  }
  export RESTIC_PASSWORD="$(cat "$RESTIC_PASSWORD_FILE")"
fi
: "${RESTIC_PASSWORD:?Set RESTIC_PASSWORD or RESTIC_PASSWORD_FILE}"

mkdir -p "$database_dir" "$uploads_dir"
if [ -n "$(find "$database_dir" "$uploads_dir" -mindepth 1 -print -quit)" ]; then
  echo "Recovery directories must be empty: $recovery_dir" >&2
  exit 1
fi

snapshot_tar_path() {
  snapshot_id="$1"
  restic ls --json "$snapshot_id" | \
    jq -r 'select(.struct_type == "node" and (.path | endswith(".tar"))) | .path' | \
    head -n 1
}

snapshots="$(restic snapshots --json --tag towertrack)"
pair="$(printf '%s' "$snapshots" | jq -ce '
  map(. as $snapshot | .tags[] |
    select(test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}Z$")) |
    {tag: ., id: $snapshot.id, time: $snapshot.time, tags: $snapshot.tags}) |
  group_by(.tag) | map({
    tag: .[0].tag,
    database: (map(select(.tags | index("database"))) | sort_by(.time) | last | .id),
    uploads: (map(select(.tags | index("uploads"))) | sort_by(.time) | last | .id)
  }) | map(select(.database and .uploads)) | max_by(.tag)
')" || {
  echo "No complete database and uploads snapshot pair is available." >&2
  exit 1
}
backup_tag="$(printf '%s' "$pair" | jq -er '.tag')"
database_snapshot="$(printf '%s' "$pair" | jq -er '.database')"
uploads_snapshot="$(printf '%s' "$pair" | jq -er '.uploads')"
database_tar_path="$(snapshot_tar_path "$database_snapshot")"
uploads_tar_path="$(snapshot_tar_path "$uploads_snapshot")"

[ -n "$database_tar_path" ] || {
  echo "Latest database snapshot contains no recovery archive." >&2
  exit 1
}
[ -n "$uploads_tar_path" ] || {
  echo "Latest uploads snapshot contains no recovery archive." >&2
  exit 1
}

temporary_dir="$(mktemp -d)"
trap 'rm -rf "$temporary_dir"' EXIT HUP INT TERM
database_tar="$temporary_dir/database.tar"
uploads_tar="$temporary_dir/uploads.tar"
restic dump "$database_snapshot" "$database_tar_path" > "$database_tar"
restic dump "$uploads_snapshot" "$uploads_tar_path" > "$uploads_tar"

validate_archive_paths() {
  archive="$1"
  if tar -tf "$archive" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
    echo "Recovery archive contains an unsafe path." >&2
    exit 1
  fi
}

validate_archive_paths "$database_tar"
validate_archive_paths "$uploads_tar"
tar -xf "$database_tar" -C "$database_dir"
tar -xf "$uploads_tar" -C "$uploads_dir"

dump_file="$(find "$database_dir" -type f -name '*.dump' -print -quit)"
[ -n "$dump_file" ] || {
  echo "Recovered database set contains no dump." >&2
  exit 1
}
checksum_file="${dump_file%.dump}.sha256"
[ -f "$checksum_file" ] || {
  echo "Recovered database set contains no checksum." >&2
  exit 1
}
(cd "$database_dir" && sha256sum -c "$(basename "$checksum_file")")
pg_restore -l "$dump_file" >/dev/null

backup_manifest="${dump_file%.dump}.json"
if [ -f "$backup_manifest" ] && jq -e '.uploads' "$backup_manifest" >/dev/null 2>&1; then
  expected_files="$(jq -er '.uploads.files' "$backup_manifest")"
  expected_bytes="$(jq -er '.uploads.bytes' "$backup_manifest")"
  actual_files="$(find "$uploads_dir" -type f | wc -l | tr -d ' ')"
  actual_bytes="$(find "$uploads_dir" -type f -exec wc -c {} \; | awk '{total += $1} END {print total + 0}')"
  if [ "$actual_files" -ne "$expected_files" ] || [ "$actual_bytes" -ne "$expected_bytes" ]; then
    echo "Recovered upload counts or size do not match the backup manifest." >&2
    exit 1
  fi
fi

printf 'backup_tag=%s\ndatabase_snapshot=%s\nuploads_snapshot=%s\ndump=%s\n' \
  "$backup_tag" \
  "$database_snapshot" \
  "$uploads_snapshot" \
  "$(basename "$dump_file")" > "$recovery_dir/recovery-manifest"

echo "Recovered and validated latest off-site backup pair in $recovery_dir"
