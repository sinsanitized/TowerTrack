#!/bin/sh
set -eu

mode="${1:-local}"

for script in \
  scripts/backup.sh \
  scripts/backup-database.sh \
  scripts/backup-healthcheck.sh \
  scripts/backup-scheduler.sh \
  scripts/recover-latest-offsite.sh \
  scripts/recover-offsite.sh \
  scripts/restore.sh \
  scripts/restore-database.sh \
  scripts/verify-backup.sh; do
  [ -x "$script" ] || {
    echo "Backup tool is not executable: $script" >&2
    exit 1
  }
done

case "$mode" in
  local)
    docker compose config --quiet
    docker compose exec -T backup /usr/local/bin/backup-healthcheck
    echo "Local backup configuration and latest verified backup are healthy."
    ;;
  production)
    : "${RESTIC_REPOSITORY:?Set an encrypted off-site Restic repository}"
    database_secret="${BACKUP_DATABASE_URL_SECRET_FILE:-./secrets/backup-database-url}"
    restic_secret="${RESTIC_PASSWORD_SECRET_FILE:-./secrets/restic-password}"
    aws_secret="${BACKUP_AWS_CREDENTIALS_FILE:-./secrets/backup-aws-credentials}"
    for secret_file in "$database_secret" "$restic_secret" "$aws_secret"; do
      [ -s "$secret_file" ] || {
        echo "Production backup secret is missing or empty: $secret_file" >&2
        exit 1
      }
    done
    case "$(cat "$database_secret")" in
      postgresql://*|postgres://*) ;;
      *)
        echo "Backup database secret must contain a PostgreSQL connection URL." >&2
        exit 1
        ;;
    esac
    case "$RESTIC_REPOSITORY" in
      /*|./*|../*)
        echo "Production RESTIC_REPOSITORY must be off-host, not a local path." >&2
        exit 1
        ;;
    esac
    [ "${REQUIRE_OFFSITE_BACKUP:-true}" = "true" ] || {
      echo "Production must set REQUIRE_OFFSITE_BACKUP=true." >&2
      exit 1
    }
    docker compose -f docker-compose.supabase.yml config --quiet
    echo "Production backup configuration passes static readiness checks."
    echo "Enable Supabase PITR and complete a restore drill before launch."
    ;;
  *)
    echo "Usage: ./scripts/check-backup-readiness.sh [local|production]" >&2
    exit 1
    ;;
esac
