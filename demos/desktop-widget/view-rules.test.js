const test = require('node:test');
const assert = require('node:assert');
const { RULES, isPresent, initialState, step } = require('./view-rules');
const { buildDesktopEntry } = require('./autostart');

const here = { visible: true, locked: false, idleS: 2 };

function run(state, obs, startMs, seconds) {
  let s = state;
  let earned = 0;
  for (let i = 1; i <= seconds; i++) {
    const r = step(s, obs, startMs + i * 1000);
    s = r.state;
    if (r.qualified) earned++;
  }
  return { s, earned };
}

test('presence needs the card visible, screen unlocked and recent input', () => {
  assert.equal(isPresent(here), true);
  assert.equal(isPresent({ ...here, visible: false }), false);
  assert.equal(isPresent({ ...here, locked: true }), false);
  assert.equal(isPresent({ ...here, idleS: RULES.idleLimitS }), false);
});

test('one card earns at most one view, after viewS present seconds', () => {
  const { earned: before } = run(initialState(0), here, 0, RULES.viewS - 1);
  assert.equal(before, 0);
  const { earned } = run(initialState(0), here, 0, RULES.rotateS - 1);
  assert.equal(earned, 1);
});

test('an away moment resets the streak', () => {
  let s = initialState(0);
  s = run(s, here, 0, RULES.viewS - 1).s;
  s = step(s, { ...here, idleS: 999 }, RULES.viewS * 1000).state;
  assert.equal(s.presentS, 0);
  assert.equal(s.views, 0);
});

test('away all the time earns nothing', () => {
  assert.equal(run(initialState(0), { ...here, locked: true }, 0, 3600).earned, 0);
});

test('a full hour present is capped at maxViewsPerHour', () => {
  const hourOfCards = 3600 / RULES.rotateS;
  const { earned } = run(initialState(0), here, 0, 3600 * 2);
  assert.ok(hourOfCards * 2 > RULES.maxViewsPerHour * 2, 'cap must bind in this test');
  assert.equal(earned, RULES.maxViewsPerHour * 2);
});

test('restarting keeps the hourly cap: restored views still count against it', () => {
  const now = 10 * 3600_000;
  const earlier = Array.from({ length: RULES.maxViewsPerHour }, (_, i) => now - 60_000 * (i + 1));
  const { earned } = run(initialState(now, earlier), here, now, RULES.rotateS * 3);
  assert.equal(earned, 0);
  const stale = earlier.map((t) => t - 3600_000);
  assert.equal(initialState(now, stale).viewTimes.length, 0);
  assert.deepEqual(initialState(now, 'junk').viewTimes, []);
});

test('a restart right after a counted view does not count the same slot again', () => {
  const now = 10 * 3600_000;
  const justCounted = initialState(now, [now - 20_000]);
  assert.equal(justCounted.counted, true);
  assert.equal(run(justCounted, here, now, RULES.rotateS - 21).earned, 0);
  assert.equal(initialState(now, [now - RULES.rotateS * 1000]).counted, false);
});

test('ignores Infinity and future timestamps so they cannot consume the hourly cap', () => {
  const now = 10 * 3600_000;
  const restored = initialState(now, [Infinity, NaN, now + 60_000, now - 5_000]);
  assert.deepEqual(restored.viewTimes, [now - 5_000]);

  const ticked = step(
    { ...restored, viewTimes: [Infinity, now + 10_000, now - 5_000] },
    here,
    now + 1000,
  );
  assert.deepEqual(ticked.state.viewTimes, [now - 5_000]);
});

test('desktop entry builder rejects control-character injection and escapes quotes', () => {
  assert.throws(
    () =>
      buildDesktopEntry({
        execPath: '/tmp/evil\n[Desktop Action X]',
        appPath: '/app',
        isPackaged: false,
      }),
    /control characters/i,
  );
  assert.throws(
    () =>
      buildDesktopEntry({
        execPath: '/tmp/electron',
        appPath: '/tmp/a\rb',
        isPackaged: false,
      }),
    /control characters/i,
  );
  const desktop = buildDesktopEntry({
    execPath: '/tmp/a"b\\c$d%e`f/electron',
    appPath: '/app',
    isPackaged: true,
  });
  assert.match(desktop, /Exec="\/tmp\/a\\\\"b\\\\\\\\c\\\\\$d%%e\\\\`f\/electron"/);
});
