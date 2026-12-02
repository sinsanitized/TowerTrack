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
if [ -z "${RESTIC_PASSWORD:-}" ] && [ -z "${RESTIC_PASSWORD_FILE:-}" ]; then
  echo "Set RESTIC_PASSWORD or RESTIC_PASSWORD_FILE." >&2
  exit 1
fi

mkdir -p "$destination"
[ -z "$(find "$destination" -mindepth 1 -print -quit)" ] || {
  echo "Recovery destination must be empty: $destination" >&2
  exit 1
}

absolute_destination="$(cd "$destination" && pwd)"
image="${BACKUP_TOOL_IMAGE:-towertrack-backup-tools:local}"
docker build -q -f Dockerfile.backup -t "$image" . >/dev/null

set -- docker run --rm \
  -e RESTIC_REPOSITORY \
  -e RECOVERY_DIR=/recovery \
  --mount "type=bind,src=$absolute_destination,dst=/recovery" \
  --entrypoint /usr/local/bin/recover-offsite

if [ -n "${RESTIC_PASSWORD_FILE:-}" ]; then
  absolute_password_file="$(cd "$(dirname "$RESTIC_PASSWORD_FILE")" && pwd)/$(basename "$RESTIC_PASSWORD_FILE")"
  [ -r "$absolute_password_file" ] || {
    echo "Restic password file is not readable: $absolute_password_file" >&2
    exit 1
  }
  set -- "$@" \
    -e RESTIC_PASSWORD_FILE=/run/secrets/restic_password \
    --mount "type=bind,src=$absolute_password_file,dst=/run/secrets/restic_password,readonly"
else
  set -- "$@" -e RESTIC_PASSWORD
fi

if [ -n "${BACKUP_AWS_CREDENTIALS_FILE:-}" ]; then
  absolute_aws_file="$(cd "$(dirname "$BACKUP_AWS_CREDENTIALS_FILE")" && pwd)/$(basename "$BACKUP_AWS_CREDENTIALS_FILE")"
  [ -r "$absolute_aws_file" ] || {
    echo "AWS credentials file is not readable: $absolute_aws_file" >&2
    exit 1
  }
  set -- "$@" \
    -e AWS_SHARED_CREDENTIALS_FILE=/run/secrets/aws_credentials \
    --mount "type=bind,src=$absolute_aws_file,dst=/run/secrets/aws_credentials,readonly"
else
  set -- "$@" \
    -e AWS_ACCESS_KEY_ID \
    -e AWS_SECRET_ACCESS_KEY \
    -e AWS_DEFAULT_REGION
fi

set -- "$@" "$image"
exec "$@"
