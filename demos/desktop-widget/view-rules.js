// When does a sponsor card count as a qualified view? Pure logic, no Electron,
// so it can be tested with node:test.

const RULES = {
  idleLimitS: 60, // no input for this long = the person is away
  viewS: 10, // present this many seconds in a row while one card shows = one view
  rotateS: 60, // a card stays this long before the next one
  maxViewsPerHour: 30, // cap, so leaving it running all day does not scale earnings
};

/** Is the person there and is the card on screen? */
function isPresent(o) {
  return Boolean(o.visible) && !o.locked && o.idleS < RULES.idleLimitS;
}

const isValidRecentView = (t, nowMs) =>
  typeof t === 'number' && Number.isFinite(t) && t <= nowMs && nowMs - t < 3600_000;

/** `viewTimes`: views already counted (ms timestamps), e.g. restored after a restart. */
function initialState(nowMs, viewTimes = []) {
  const recent = (Array.isArray(viewTimes) ? viewTimes : []).filter((t) =>
    isValidRecentView(t, nowMs),
  );
  // A view counted less than one slot ago (then the app restarted) still owns this slot.
  const counted = recent.some((t) => nowMs - t < RULES.rotateS * 1000);
  return { card: 0, cardStartMs: nowMs, presentS: 0, counted, viewTimes: recent, views: 0 };
}

/**
 * Advance one second. Returns the next state; `qualified` is true on the tick
 * that earns a view.
 */
function step(state, o, nowMs) {
  const s = { ...state, viewTimes: state.viewTimes.filter((t) => isValidRecentView(t, nowMs)) };
  let qualified = false;

  if (nowMs - s.cardStartMs >= RULES.rotateS * 1000) {
    s.card += 1;
    s.cardStartMs = nowMs;
    s.presentS = 0;
    s.counted = false;
  }

  s.presentS = isPresent(o) ? s.presentS + 1 : 0;

  if (!s.counted && s.presentS >= RULES.viewS && s.viewTimes.length < RULES.maxViewsPerHour) {
    s.counted = true;
    s.viewTimes.push(nowMs);
    s.views += 1;
    qualified = true;
  }
  return { state: s, qualified };
}

module.exports = { RULES, isPresent, initialState, step };
