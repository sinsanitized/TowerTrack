#!/bin/sh
set -eu

schedule="${BACKUP_CRON:-8 2 * * *}"

case "$schedule" in
  *[!0-9,*/\ -]*)
    echo "BACKUP_CRON contains unsupported characters." >&2
    exit 1
    ;;
esac

# Take a verified backup at startup so a newly deployed service is protected
# immediately, then let cron anchor later runs to a predictable UTC time.
/usr/local/bin/backup-database
printf '%s /usr/local/bin/backup-database >> /proc/1/fd/1 2>> /proc/1/fd/2\n' \
  "$schedule" > /etc/crontabs/root
exec crond -f -l 2
