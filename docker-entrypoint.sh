#!/bin/sh
set -eu

auth_secret=${AUTH_SECRET:-}
if [ "${#auth_secret}" -lt 32 ] || [ "$auth_secret" = "dev-only-change-this-secret-please-1234" ]; then
  echo "AUTH_SECRET must be set to a unique value of at least 32 characters." >&2
  exit 1
fi
if [ "${E2E_TEST_MODE:-false}" = "true" ] || [ "${TOWERTRACK_TEST_CLOCK:-}" = "enabled" ]; then
  echo "The deployment entrypoint does not allow test mode or a fixed test clock." >&2
  exit 1
fi

set +e
npx tsx scripts/database-state.ts
database_state=$?
set -e

if [ "$database_state" -eq 10 ]; then
  echo "Existing TowerTrack schema detected; baselining the initial migration."
  npx prisma migrate resolve --applied 20260713190000_initial
elif [ "$database_state" -ne 0 ]; then
  echo "Unable to inspect database migration state."
  exit "$database_state"
fi

npx prisma migrate deploy

if [ "${SEED_ON_EMPTY:-false}" = "true" ]; then
  npx tsx scripts/seed-if-empty.ts
else
  npx tsx scripts/bootstrap-admin.ts
fi

exec node server.js
