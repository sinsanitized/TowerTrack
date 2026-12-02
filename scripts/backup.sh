#!/bin/sh
set -eu

docker compose exec -T backup /usr/local/bin/backup-database
