#!/bin/sh
set -eu

echo "backup-loop.sh is retained as a compatibility entry point." >&2
exec /usr/local/bin/backup-scheduler
