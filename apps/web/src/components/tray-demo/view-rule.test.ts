import { describe, expect, it } from 'vitest';

import { DEMO_RULES, initialViewState, type Presence, stepView } from './view-rule';

const here: Presence = { visible: true, idleS: 0 };
const away: Presence = { visible: true, idleS: DEMO_RULES.idleLimitS };
const hidden: Presence = { visible: false, idleS: 0 };

function run(presences: Presence[], start = 0) {
  let state = initialViewState(start);
  let views = 0;
  presences.forEach((p, i) => {
    const r = stepView(state, p, start + (i + 1) * 1000);
    state = r.state;
    if (r.qualified) views += 1;
  });
  return { state, views };
}

describe('demo view rule', () => {
  it('counts one view after the person is present long enough', () => {
    expect(run(Array(DEMO_RULES.viewS - 1).fill(here)).views).toBe(0);
    expect(run(Array(DEMO_RULES.viewS).fill(here)).views).toBe(1);
  });

  it('counts a card once, however long it stays', () => {
    expect(run(Array(DEMO_RULES.rotateS - 1).fill(here)).views).toBe(1);
  });

  it('counts nothing while the person is away or the widget is hidden', () => {
    expect(run(Array(30).fill(away)).views).toBe(0);
    expect(run(Array(30).fill(hidden)).views).toBe(0);
  });

  it('restarts the count when presence breaks', () => {
    const broken = [...Array(DEMO_RULES.viewS - 1).fill(here), away, ...Array(3).fill(here)];
    expect(run(broken).views).toBe(0);
  });

  it('gives the next card its own view, up to the hourly cap', () => {
    expect(run(Array(DEMO_RULES.rotateS * 2).fill(here)).views).toBe(2);
    const hour = run(Array(3600).fill(here));
    expect(hour.views).toBeLessThanOrEqual(DEMO_RULES.maxViewsPerHour);
  });
});
