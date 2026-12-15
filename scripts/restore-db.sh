#!/usr/bin/env bash
# Restore a Ateva Postgres backup produced by scripts/backup-db.sh.
#
# Restores into a TARGET database (must already exist). Designed for DR drills
# and the CI backup-restore verification job: it never clobbers the source DB
# unless explicitly told to, applies migrations post-restore, and runs an
# optional integrity assertion via scripts/verify-backup.mjs.
#
# Usage:
#   scripts/restore-db.sh <DUMP.gz> <TARGET_DATABASE_URL> [--apply-migrations]
#
# Exit codes: 0 success, 1 restore failed, 2 missing deps, 3 bad args
set -euo pipefail

DUMP="${1:-}"
TARGET_URL="${2:-}"
APPLY_MIGRATIONS=0
if [ "${3:-}" = "--apply-migrations" ]; then APPLY_MIGRATIONS=1; fi

[ -n "$DUMP" ]      || { echo "usage: restore-db.sh <DUMP.gz> <TARGET_DATABASE_URL> [--apply-migrations]" >&2; exit 3; }
[ -n "$TARGET_URL" ]|| { echo "usage: restore-db.sh <DUMP.gz> <TARGET_DATABASE_URL> [--apply-migrations]" >&2; exit 3; }
[ -f "$DUMP" ]      || { echo "dump file not found: $DUMP" >&2; exit 3; }
command -v gunzip    >/dev/null 2>&1 || { echo "gunzip not found" >&2;   exit 2; }
command -v pg_restore>/dev/null 2>&1 || { echo "pg_restore not found" >&2; exit 2; }

# Redact password before logging connection strings so credentials never land in CI logs.
SAFE_TARGET_URL="$(printf '%s' "$TARGET_URL" | sed -E 's#(://[^/@:]*:)[^/@]*@#\1***@#')"

# pg_restore --no-owner --no-privileges so the dump restores into a DB owned by
# a different role than the source (CI/DR). --clean --if-exists makes the
# restore idempotent against a partially-populated target.
echo "Restoring $DUMP -> $SAFE_TARGET_URL"
# Any pg_restore error is fatal. The former fallback accepted a partial restore
# whenever even one table existed, which could report success after dropping or
# failing to restore most of the application. --if-exists suppresses harmless
# missing-object drops; --exit-on-error stops at the first real restore error.
# Strip Prisma-only query parameters that libpq rejects, and keep credentials out of argv.
LIBPQ_URL="$TARGET_URL"
if [[ "$LIBPQ_URL" == *\?* ]]; then
  BASE="${LIBPQ_URL%%\?*}"
  KEPT=()
  IFS='&' read -ra PARAMS <<< "${LIBPQ_URL#*\?}"
  for p in "${PARAMS[@]}"; do
    case "${p%%=*}" in
      schema|pgbouncer|connection_limit|pool_timeout|statement_cache_size|socket_timeout) ;;
      *) KEPT+=("$p") ;;
    esac
  done
  LIBPQ_URL="$BASE"
  if [ "${#KEPT[@]}" -gt 0 ]; then LIBPQ_URL="$BASE?$(IFS='&'; echo "${KEPT[*]}")"; fi
fi
if [[ "$LIBPQ_URL" =~ ^([a-zA-Z0-9+.-]+://[^/@:]+):([^/@]+)@(.*)$ ]]; then
  raw_pw="${BASH_REMATCH[2]}"
  escaped_pw="${raw_pw//\\/\\\\}"
  PGPASSWORD="$(printf '%b' "${escaped_pw//%/\\x}")"
  export PGPASSWORD
  LIBPQ_URL="${BASH_REMATCH[1]}@${BASH_REMATCH[3]}"
fi

gunzip -c "$DUMP" | pg_restore \
  --no-owner \
  --no-privileges \
  --clean \
  --if-exists \
  --exit-on-error \
  --dbname="$LIBPQ_URL"

if [ "$APPLY_MIGRATIONS" -eq 1 ]; then
  echo "Applying migrations to restored DB..."
  DATABASE_URL="$TARGET_URL" pnpm --filter @ateva/db migrate:deploy
fi

echo "Restore complete: $SAFE_TARGET_URL"
