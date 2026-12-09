# Backup & Restore Runbook

> **Scope:** Postgres, Redis, uploaded files, and configuration secrets.  
> **Owner:** Platform / SRE.  
> **Review cadence:** Quarterly, or after any major schema/migration change.

## 1. Objectives

This runbook describes how to create, validate, and restore backups for the Ateva platform. Backups protect against operator error, application bugs, data corruption, and infrastructure failures.

## 2. What Must Be Backed Up

| Data store          | What to back up                                                               | Frequency                  | Retention          |
| ------------------- | ----------------------------------------------------------------------------- | -------------------------- | ------------------ |
| PostgreSQL          | Full logical dump (`pg_dump`) and continuous WAL archives                     | Daily full, continuous WAL | 30 days minimum    |
| Redis               | RDB snapshots and/or AOF                                                      | Hourly RDB                 | 7 days minimum     |
| Object/file storage | Campaign creative assets, export files                                        | Continuous replication     | 30 days minimum    |
| Secrets             | `JWT_SECRET`, `TOTP_SECRET_ENCRYPTION_KEY`, provider API keys, DB credentials | On change                  | Indefinite (vault) |
| Configuration       | Environment files, Terraform / k8s manifests                                  | On change                  | Version-controlled |

## 3. PostgreSQL Backups

### 3.1 Automated daily logical dump

`.github/workflows/backup.yml` runs daily at 03:17 UTC, and on demand from the
Actions tab (**Production Database Backup → Run workflow**). Each run:

1. dumps the production schema with `scripts/backup-db.sh`, using `pg_dump`
   from the `postgres:17-alpine` image;
2. encrypts the dump with [age](https://age-encryption.org) to the owner's
   public key;
3. stores only the encrypted file as a workflow artifact, kept 30 days;
4. restores the plaintext dump into a throwaway Postgres in the same job and
   fails if no tables or applied migrations come back.

The repository is public, so any signed-in GitHub user can download the
artifact. It is safe only because it is encrypted and the private key is
nowhere in GitHub.

**One-time setup (owner):**

1. On a machine you trust, create the key pair and keep the private key
   offline, for example in a password manager:
   ```bash
   age-keygen -o ateva-backup.key   # prints "Public key: age1..."
   ```
2. In GitHub: **Settings → Environments → New environment**, name it
   `production-backup`, with **no required reviewers** (a reviewer would hold
   every nightly run). Add two environment secrets:
   - `BACKUP_DATABASE_URL`: the production database through the Supabase
     **session pooler** (`:5432`, user `postgres.<project-ref>`). The
     transaction pooler (`:6543`) cannot serve `pg_dump`. Prisma parameters
     such as `pgbouncer` or `schema` are removed by the script.
   - `BACKUP_AGE_RECIPIENT`: the `age1...` public key from step 1.
3. If production Prisma uses a schema other than `public`, add an environment
   **variable** `BACKUP_SCHEMA` with its name.
4. Merge to `main` (schedules run only from the default branch), then run the
   workflow once by hand and confirm it is green.

**Failure alerts:** GitHub emails a failed scheduled run to the person who last
changed the schedule. GitHub also disables schedules on a public repository
after 60 days without commits; the Actions tab then shows a button to turn it
back on. The `pg_dump` log is never printed, because workflow logs on a public
repository are public; to diagnose a failing dump, run `scripts/backup-db.sh`
by hand against the same URL.

**Get a backup back:**

```bash
gh run list --workflow backup.yml --limit 5          # pick a run id
gh run download <run-id> --dir ./backup
age -d -i ateva-backup.key -o ateva-restore.dump.gz ./backup/*/ateva-db-*.dump.gz.age
```

Then restore it as in §3.3, starting from step 3 with `./ateva-restore.dump.gz`.

**Manual dump** (outside the schedule):

```bash
BACKUP_SCHEMA=public scripts/backup-db.sh ./backups "$SESSION_POOLER_URL"
```

### 3.2 Continuous WAL archiving (point-in-time recovery)

Ensure `postgresql.conf` contains:

```text
wal_level = replica
archive_mode = on
archive_command = 'aws s3 cp %p s3://ateva-backups/postgres/wal/%f'
```

### 3.3 Restore from logical dump

1. Stop application traffic (scale web/API pods to 0 or enable maintenance mode).
2. Create a fresh database:
   ```bash
   createdb -h "$PGHOST" -U "$PGUSER" ateva_restored
   ```
3. Get the dump back as in §3.1 (**Get a backup back**), then restore it:
   ```bash
   scripts/restore-db.sh \
     ./ateva-restore.dump.gz \
     "postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/ateva_restored" \
     --apply-migrations
   ```
4. Verify every durable Prisma model and the ledger invariant against a
   quiesced source (or a source snapshot taken at the same backup boundary):
   ```bash
   SOURCE_DATABASE_URL="$SOURCE_DATABASE_URL" \
   RESTORED_DATABASE_URL="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/ateva_restored" \
     node scripts/verify-backup.mjs
   ```
5. Verify application health checks.
6. Switch the application to the restored database.

## 4. Redis Backups

### 4.1 Manual RDB snapshot

```bash
redis-cli BGSAVE
# Copy the resulting dump.rdb to durable storage.
aws s3 cp /var/lib/redis/dump.rdb s3://ateva-backups/redis/dump-$(date -u +%Y%m%d-%H%M%S).rdb
```

### 4.2 Restore Redis

1. Stop the application or put it in maintenance mode.
2. Stop Redis.
3. Replace `dump.rdb` with the desired backup.
4. Start Redis.
5. Verify keys and TTLs.

## 5. Object Storage Backups

If creative assets or export files are stored in S3 / GCS / R2:

- Enable versioning on the bucket.
- Replicate to a second region or bucket.
- Test restore by downloading a sample object.

## 6. Backup Verification

At least once a month:

1. Restore the latest Postgres dump to a sandbox database.
2. Run `pnpm --filter @ateva/db migrate deploy`.
3. Run `node scripts/verify-backup.mjs` with `SOURCE_DATABASE_URL` and
   `RESTORED_DATABASE_URL`; it compares every durable Prisma model and the
   financial invariant.
4. Verify Redis restore by checking key counts.
5. Verify object storage restore by listing and downloading sample objects.

## 7. Retention & Cleanup

- Delete logical dumps older than retention policy.
- Delete WAL archives older than the oldest full backup.
- Document any exceptions for compliance holds.

## 8. Escalation

If a backup or restore fails:

1. Open a P1 incident.
2. Notify the on-call engineer and engineering lead.
3. Do not delete existing backups until the issue is resolved.
