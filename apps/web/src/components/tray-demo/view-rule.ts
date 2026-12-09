/**
 * When the demo sponsor card counts a view. The same rule and demo numbers as
 * the desktop widget prototype (demos/desktop-widget/view-rules.js); the real
 * thresholds are not set yet, so the page labels them as demo values.
 */
export const DEMO_RULES = {
  /** No input for this long and the person counts as away. */
  idleLimitS: 60,
  /** Present this many seconds in a row while one card shows = one view. */
  viewS: 10,
  /** A card stays this long before the next one. */
  rotateS: 60,
  /** Cap, so leaving it running all day does not scale earnings. */
  maxViewsPerHour: 30,
} as const;

export interface Presence {
  /** The widget is on screen (here: the tab is visible). */
  visible: boolean;
  /** Seconds since the person last used the keyboard or pointer. */
  idleS: number;
}

export interface ViewState {
  card: number;
  cardStartMs: number;
  presentS: number;
  /** This card already earned its view. */
  counted: boolean;
  /** When views were counted in the last hour (ms). */
  viewTimes: number[];
}

export function isPresent(p: Presence): boolean {
  return p.visible && p.idleS < DEMO_RULES.idleLimitS;
}

export function initialViewState(nowMs: number): ViewState {
  return { card: 0, cardStartMs: nowMs, presentS: 0, counted: false, viewTimes: [] };
}

/** Advance one second; `qualified` is true on the tick that counts a view. */
export function stepView(
  state: ViewState,
  presence: Presence,
  nowMs: number,
): { state: ViewState; qualified: boolean } {
  const s: ViewState = {
    ...state,
    viewTimes: state.viewTimes.filter((t) => nowMs - t < 3_600_000),
  };

  if (nowMs - s.cardStartMs >= DEMO_RULES.rotateS * 1000) {
    s.card += 1;
    s.cardStartMs = nowMs;
    s.presentS = 0;
    s.counted = false;
  }

  s.presentS = isPresent(presence) ? s.presentS + 1 : 0;

  let qualified = false;
  if (
    !s.counted &&
    s.presentS >= DEMO_RULES.viewS &&
    s.viewTimes.length < DEMO_RULES.maxViewsPerHour
  ) {
    s.counted = true;
    s.viewTimes = [...s.viewTimes, nowMs];
    qualified = true;
  }
  return { state: s, qualified };
}
