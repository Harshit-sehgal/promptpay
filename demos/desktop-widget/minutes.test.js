const test = require('node:test');
const assert = require('node:assert');
const { parseMinutes } = require('./minutes');

test('reads the ways people type a length', () => {
  assert.equal(parseMinutes('40'), 40);
  assert.equal(parseMinutes(' 40m '), 40);
  assert.equal(parseMinutes('45 min'), 45);
  assert.equal(parseMinutes('1:30'), 90);
  assert.equal(parseMinutes('1h'), 60);
  assert.equal(parseMinutes('1h 15m'), 75);
  assert.equal(parseMinutes('2h15'), 135);
});

test('rejects nonsense and out-of-range lengths', () => {
  for (const bad of ['', '0', 'abc', '-5', '181', '3h1m', '1:75', '12.5', null]) {
    assert.equal(parseMinutes(bad), null, String(bad));
  }
  assert.equal(parseMinutes('180'), 180);
});
