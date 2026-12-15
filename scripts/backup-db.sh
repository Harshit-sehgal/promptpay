#!/usr/bin/env bash
# Postgres logical backup for Ateva.
#
# Produces a gzipped custom-format pg_dump that can be restored with
# scripts/restore-db.sh. Designed to run unattended (cron / CI / operator):
#   - exits non-zero on any failure
#   - never embeds the password on the command line (uses PGPASSWORD env)
#   - timestamps the output file in UTC
#   - emits a manifest line parseable by verify-backup.mjs:
#       ATEVA_BACKUP <path> <bytes> <epoch_ms> <source_db>
#
# Usage:
#   scripts/backup-db.sh [OUTPUT_DIR] [DATABASE_URL]
#
# Env (DATABASE_URL takes precedence; falls back to PG* env):
#   DATABASE_URL        postgresql://user:pass@host:port/db
#   PGPASSWORD          used when DATABASE_URL is unset
#   PGHOST/PGPORT/PGUSER/PGDATABASE  standard libpq vars
#   BACKUP_SCHEMA       optional: dump only this schema (e.g. public). Use it
#                       on a managed host such as Supabase, whose own schemas
#                       (auth, storage, ...) do not restore into plain Postgres.
#                       Defaults to the URL's Prisma `schema=` parameter, if any.
#
# Exit codes: 0 success, 1 dump failed, 2 missing deps, 3 bad args
set -Eeuo pipefail
# Backups and verbose dump logs can contain sensitive schema/data metadata.
# New files and directories created by this process must be owner-only even
# when the invoking host has a permissive default umask.
umask 077

OUTPUT_DIR="${1:-./backups}"
DATABASE_URL="${2:-${DATABASE_URL:-}}"

command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump not found" >&2; exit 2; }
command -v gzip   >/dev/null 2>&1 || { echo "gzip not found" >&2;   exit 2; }

mkdir -p "$OUTPUT_DIR"

STAMP="$(date -u +%Y%m%d-%H%M%S)"
SOURCE_DB="ateva"
if [ -n "$DATABASE_URL" ]; then
  # Derive the db name from the URL for the manifest (best-effort).
  SOURCE_DB="$(printf '%s' "$DATABASE_URL" | sed -E 's#.*/([^/?]+)(\?.*)?$#\1#')"
  # Prisma-only query parameters make libpq refuse the URL. Take `schema=` as
  # the default schema filter, drop the rest, keep libpq ones (e.g. sslmode).
  URL_SCHEMA=""
  if [[ "$DATABASE_URL" == *\?* ]]; then
    BASE="${DATABASE_URL%%\?*}"
    KEPT=()
    IFS='&' read -ra PARAMS <<< "${DATABASE_URL#*\?}"
    for p in "${PARAMS[@]}"; do
      case "${p%%=*}" in
        schema) URL_SCHEMA="${p#*=}" ;;
        pgbouncer|connection_limit|pool_timeout|statement_cache_size|socket_timeout) ;;
        *) KEPT+=("$p") ;;
      esac
    done
    DATABASE_URL="$BASE"
    if [ "${#KEPT[@]}" -gt 0 ]; then DATABASE_URL="$BASE?$(IFS='&'; echo "${KEPT[*]}")"; fi
  fi
  BACKUP_SCHEMA="${BACKUP_SCHEMA:-$URL_SCHEMA}"
  if [[ "$DATABASE_URL" =~ ^([a-zA-Z0-9+.-]+://[^/@:]+):([^/@]+)@(.*)$ ]]; then
    raw_pw="${BASH_REMATCH[2]}"
    escaped_pw="${raw_pw//\\/\\\\}"
    PGPASSWORD="$(printf '%b' "${escaped_pw//%/\\x}")"
    export PGPASSWORD
    DATABASE_URL="${BASH_REMATCH[1]}@${BASH_REMATCH[3]}"
  fi
  export DATABASE_URL
else
  SOURCE_DB="${PGDATABASE:-ateva}"
fi

OUT="$OUTPUT_DIR/ateva-db-$STAMP.dump.gz"
SCHEMA_ARGS=()
if [ -n "${BACKUP_SCHEMA:-}" ]; then SCHEMA_ARGS=(--schema="$BACKUP_SCHEMA"); fi

trap 'rc=$?; if [ -f "${OUT:-}.log" ]; then tail -n 20 "$OUT.log" >&2 || true; fi; rm -f "${OUT:-}"; exit "$rc"' ERR

# pg_dump custom format (-Fc) is the most flexible for restore (parallel,
# selective). --no-owner avoids restore failures when the owning role differs.
# PGPASSWORD is honoured by libpq when DATABASE_URL has no embedded password.
if [ -n "$DATABASE_URL" ]; then
  pg_dump --format=custom --no-owner --verbose "${SCHEMA_ARGS[@]}" "$DATABASE_URL" 2>"$OUT.log" | gzip > "$OUT"
else
  pg_dump --format=custom --no-owner --verbose "${SCHEMA_ARGS[@]}" 2>"$OUT.log" | gzip > "$OUT"
fi

BYTES=$(wc -c < "$OUT")
EPOCH=$(date +%s%3N 2>/dev/null || true)
[[ "$EPOCH" =~ ^[0-9]+$ ]] || EPOCH="$(date +%s)000"
echo "ATEVA_BACKUP $OUT $BYTES $EPOCH $SOURCE_DB"
echo "Backup written: $OUT ($(numfmt --to=iec "$BYTES" 2>/dev/null || echo "$BYTES bytes"))"
