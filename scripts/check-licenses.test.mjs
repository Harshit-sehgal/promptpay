import assert from 'node:assert/strict';
import test from 'node:test';

import { classify, evaluateLicenseInventory } from './check-licenses.mjs';

test('accepts the reviewed EPL family', () => {
  assert.equal(classify('EPL-2.0'), 'accepted');
});

test('accepts exact reviewed non-SPDX package versions', () => {
  const result = evaluateLicenseInventory({
    Unknown: [
      { name: 'pause', versions: ['0.0.1'] },
      { name: '@vscode/vsce-sign', versions: ['2.0.9'] },
      { name: '@vscode/vsce-sign-linux-x64', versions: ['2.0.6'] },
    ],
  });

  assert.equal(result.unresolvedReviews.length, 0);
  assert.equal(result.reviewedOverrides.length, 3);
});

test('fails closed when an unknown package or reviewed package version changes', () => {
  const result = evaluateLicenseInventory({
    Unknown: [
      { name: 'new-unknown-package', versions: ['1.0.0'] },
      { name: 'pause', versions: ['0.0.2'] },
    ],
  });

  assert.deepEqual(
    result.unresolvedReviews.map(({ name, version }) => `${name}@${version}`),
    ['new-unknown-package@1.0.0', 'pause@0.0.2'],
  );
});

test('keeps denied licenses fatal', () => {
  const result = evaluateLicenseInventory({
    'AGPL-3.0': [{ name: 'network-copyleft', versions: ['1.0.0'] }],
  });

  assert.equal(result.offenders.length, 1);
  assert.equal(result.unresolvedReviews.length, 0);
});

test('evaluates SPDX OR/AND expressions with boolean semantics and precedence', () => {
  assert.equal(classify('(MIT OR GPL-3.0)'), 'accepted');
  assert.equal(classify('(MIT AND GPL-3.0)'), 'denied');
  assert.equal(classify('(MIT AND UnknownCustomLicense)'), 'review');
  assert.equal(classify('((MIT OR Apache-2.0) AND ISC)'), 'accepted');
  assert.equal(classify('(GPL-3.0 OR AGPL-3.0)'), 'denied');
  assert.equal(classify('MIT OR Apache-2.0 AND GPL-3.0'), 'accepted');
  assert.equal(classify('(MIT OR UnknownCustomLicense)'), 'accepted');
  assert.equal(classify('(GPL-3.0 OR UnknownCustomLicense)'), 'review');
  assert.equal(classify('(MIT WITH LLVM-exception OR GPL-3.0)'), 'accepted');
});

test('fails closed on malformed SPDX expressions', () => {
  assert.equal(classify('(MIT OR'), 'review');
  assert.equal(classify('(MIT AND GPL-3.0'), 'denied');
});
