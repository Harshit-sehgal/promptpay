import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const restoreScript = resolve('scripts/restore-db.sh');

test('restore fails closed when pg_restore reports a partial failure', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'ateva-restore-test-'));
  try {
    const fakeBin = join(fixtureRoot, 'bin');
    await mkdir(fakeBin);
    const dump = join(fixtureRoot, 'backup.dump.gz');
    await writeFile(dump, 'fixture');
    const commands = {
      gunzip: '#!/bin/sh\nprintf "fake dump"\n',
      pg_restore: '#!/bin/sh\ncat >/dev/null\nexit 7\n',
      // The former implementation accepted this partial restore merely
      // because psql reported at least one table. Keep the fake present so
      // this test specifically prevents that fallback from returning.
      psql: '#!/bin/sh\nprintf "1\\n"\n',
    };
    for (const [name, source] of Object.entries(commands)) {
      const path = join(fakeBin, name);
      await writeFile(path, source);
      await chmod(path, 0o700);
    }

    const result = spawnSync(
      'bash',
      [restoreScript, dump, 'postgresql://test:test@localhost:5432/restore'],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
      },
    );

    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /Restore complete/);
    assert.doesNotMatch(result.stderr, /checking whether restore actually succeeded/);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('redacts target database passwords from stdout and stderr on both success and failure', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'ateva-restore-redact-'));
  const secret = 'super-secret-db-pass-999';
  const targetUrl = `postgresql://admin:${secret}@db.example.com:5432/restore`;
  try {
    const fakeBin = join(fixtureRoot, 'bin');
    await mkdir(fakeBin);
    const dump = join(fixtureRoot, 'backup.dump.gz');
    await writeFile(dump, 'fixture');
    await writeFile(join(fakeBin, 'gunzip'), '#!/bin/sh\nprintf "fake dump"\n');
    await chmod(join(fakeBin, 'gunzip'), 0o700);
    await writeFile(join(fakeBin, 'pg_restore'), '#!/bin/sh\ncat >/dev/null\nexit 0\n');
    await chmod(join(fakeBin, 'pg_restore'), 0o700);

    const okResult = spawnSync('bash', [restoreScript, dump, targetUrl], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
    });
    assert.equal(okResult.status, 0);
    assert.match(okResult.stdout, /postgresql:\/\/admin:\*\*\*@db\.example\.com:5432\/restore/);
    assert.doesNotMatch(`${okResult.stdout}\n${okResult.stderr}`, new RegExp(secret));

    await writeFile(join(fakeBin, 'pg_restore'), '#!/bin/sh\ncat >/dev/null\nexit 7\n');
    const failResult = spawnSync('bash', [restoreScript, dump, targetUrl], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
    });
    assert.notEqual(failResult.status, 0);
    assert.doesNotMatch(`${failResult.stdout}\n${failResult.stderr}`, new RegExp(secret));
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
