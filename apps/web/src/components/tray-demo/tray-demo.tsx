'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import './tray-demo.css';

import { DEMO_RULES, initialViewState, isPresent, stepView, type ViewState } from './view-rule';

/* A working web copy of the desktop widget prototype (demos/desktop-widget):
   the same tools, the same fixed sponsor slot and the same view rule, so the
   page shows how the product is meant to behave rather than describing it.
   Everything stays in this tab; nothing is sent anywhere. */

// The prototype's own demo cards. Real cards would be plain text and images
// from Ateva's server.
const CARDS = [
  { title: 'Your ad could be here', body: 'This slot shows one sponsor at a time.' },
  { title: 'Demo sponsor card 2', body: 'Cards change at most once a minute in the demo.' },
  { title: 'Demo sponsor card 3', body: 'A view counts after 10 seconds of you being here.' },
];
const LENGTHS = [15, 25, 50];

interface Todo {
  id: number;
  text: string;
  done: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

function useNow() {
  // Null until mounted, so the server and first client render agree.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  // The setter lets an action stamp the same instant it acts on, so the
  // display never subtracts a tick that is up to a second old.
  return [now, setNow] as const;
}

export function TrayDemo() {
  const [now, setNow] = useNow();

  // ---- Focus timer: counts against an end time, as the widget does --------
  const [lengthMin, setLengthMin] = useState(25);
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [pausedLeft, setPausedLeft] = useState(25 * 60);
  const left = endsAt && now ? Math.max(0, Math.ceil((endsAt - now) / 1000)) : pausedLeft;
  const fresh = !endsAt && pausedLeft === lengthMin * 60;
  const done = endsAt !== null && left === 0;

  useEffect(() => {
    if (done) {
      setEndsAt(null);
      setPausedLeft(lengthMin * 60);
    }
  }, [done, lengthMin]);

  const toggleTimer = () => {
    const t = Date.now();
    setNow(t);
    if (endsAt) {
      setPausedLeft(Math.max(0, Math.ceil((endsAt - t) / 1000)));
      setEndsAt(null);
    } else {
      setEndsAt(t + pausedLeft * 1000);
    }
  };
  const resetTimer = () => {
    setEndsAt(null);
    setPausedLeft(lengthMin * 60);
  };
  const pickLength = (min: number) => {
    setLengthMin(min);
    setPausedLeft(min * 60);
  };

  // ---- To-do: Enter adds, Undo instead of a confirmation ------------------
  const [todos, setTodos] = useState<Todo[]>([
    { id: 1, text: 'Review the agent’s fix', done: false },
  ]);
  const [draft, setDraft] = useState('');
  const [removed, setRemoved] = useState<{ todo: Todo; index: number } | null>(null);
  const nextId = useRef(2);

  useEffect(() => {
    if (!removed) return;
    const id = setTimeout(() => setRemoved(null), 5000);
    return () => clearTimeout(id);
  }, [removed]);

  const addTodo = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setTodos((list) => [...list, { id: nextId.current++, text, done: false }]);
    setDraft('');
  };
  const removeTodo = (todo: Todo) => {
    setRemoved({ todo, index: todos.indexOf(todo) });
    setTodos((list) => list.filter((t) => t.id !== todo.id));
  };
  const undo = useCallback(() => {
    if (!removed) return;
    setTodos((list) => {
      const next = [...list];
      next.splice(Math.min(removed.index, next.length), 0, removed.todo);
      return next;
    });
    setRemoved(null);
  }, [removed]);
  // Ctrl/Cmd+Z restores the deleted task while the toast shows. Deleting
  // removes the focused button, so listen on the window, but leave text
  // fields their own text undo.
  useEffect(() => {
    if (!removed) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing = (e.target as Element | null)?.closest?.('input, textarea');
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !typing) {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [removed, undo]);

  // ---- Sponsor slot and the view rule -------------------------------------
  // Activity on this page stands in for the OS idle time the app would read.
  const [away, setAway] = useState(false);
  const awayRef = useRef(false);
  const [view, setView] = useState<ViewState | null>(null);
  const [here, setHere] = useState(true);
  const [views, setViews] = useState(0);

  useEffect(() => {
    awayRef.current = away;
  }, [away]);

  // One loop owns the rule: it reads input, visibility and "Step away" each
  // second, advances the view state and publishes what the page shows.
  useEffect(() => {
    let lastInput = Date.now();
    const mark = () => {
      lastInput = Date.now();
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const ev of events) window.addEventListener(ev, mark, { passive: true });

    let state = initialViewState(Date.now());
    setView(state);
    const id = setInterval(() => {
      const nowMs = Date.now();
      const presence = {
        visible: document.visibilityState === 'visible',
        idleS: awayRef.current ? DEMO_RULES.idleLimitS : Math.floor((nowMs - lastInput) / 1000),
      };
      const r = stepView(state, presence, nowMs);
      state = r.state;
      setView(state);
      setHere(isPresent(presence));
      if (r.qualified) setViews((v) => v + 1);
    }, 1000);
    return () => {
      clearInterval(id);
      for (const ev of events) window.removeEventListener(ev, mark);
    };
  }, []);

  const toggleAway = () => {
    setAway((a) => !a);
    setHere(away); // show the change at once, before the next tick
  };

  const card = CARDS[(view?.card ?? 0) % CARDS.length]!;
  // Only state changes are announced; the countdown sits outside the live
  // region, or a screen reader would read it out every second.
  let status = '';
  let countdown = '';
  if (!here) status = 'You’re away, so no view counts.';
  else if (view?.counted) status = 'This card has been counted. The next card gets its own view.';
  else
    countdown = `Counts as a view in ${Math.max(0, DEMO_RULES.viewS - (view?.presentS ?? 0))} s.`;

  const clock = now ? new Date(now) : null;

  return (
    <div className="tray-demo">
      <div className="tray-window" role="group" aria-label="Ateva widget demo">
        <div className="tray-window__bar">
          <p className="tray-window__title">
            {clock ? clock.toLocaleTimeString([], { timeStyle: 'short' }) : '--:--'}{' '}
            <span>
              {clock?.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}
            </span>
          </p>
        </div>

        <div className="tray-window__body">
          <section className="tray-group" aria-labelledby="tray-timer-label">
            <div className="tray-head">
              <h3 id="tray-timer-label">{endsAt ? 'Focusing' : fresh ? 'Focus' : 'Paused'}</h3>
              <div className="tray-seg" role="group" aria-label="Timer length">
                {LENGTHS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={m === lengthMin}
                    disabled={Boolean(endsAt)}
                    onClick={() => pickLength(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="tray-row">
              <span className="tray-hero" aria-live="off">
                {pad(Math.floor(left / 60))}:{pad(left % 60)}
              </span>
              <button type="button" className="tray-btn tray-btn--primary" onClick={toggleTimer}>
                {endsAt ? 'Pause' : fresh ? 'Start' : 'Resume'}
              </button>
              <button type="button" className="tray-btn" onClick={resetTimer} disabled={fresh}>
                Reset
              </button>
            </div>
          </section>

          <section className="tray-group" aria-labelledby="tray-todo-label">
            <h3 id="tray-todo-label">To-do</h3>
            <form onSubmit={addTodo} className="tray-row tray-row--form">
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                aria-label="New task"
                placeholder="New task…"
                maxLength={200}
                autoComplete="off"
              />
            </form>
            {todos.length === 0 ? (
              <p className="tray-none">Type a task and press Return.</p>
            ) : (
              <ul className="tray-list">
                {todos.map((t) => (
                  <li key={t.id} className={t.done ? 'is-done' : undefined}>
                    <input
                      type="checkbox"
                      className="tray-check"
                      checked={t.done}
                      aria-label={`Done: ${t.text}`}
                      onChange={() =>
                        setTodos((list) =>
                          list.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)),
                        )
                      }
                    />
                    <span className="tray-list__text">{t.text}</span>
                    <button
                      type="button"
                      className="tray-del"
                      aria-label={`Delete ${t.text}`}
                      onClick={() => removeTodo(t)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="tray-toast" role="status">
          {removed && (
            <>
              <span>Deleted “{removed.todo.text}”</span>
              <button type="button" onClick={undo}>
                Undo
              </button>
            </>
          )}
        </div>

        <aside className="tray-group tray-sponsor" aria-label="Sponsored">
          <p className="tray-sponsor__tag">Sponsored · demo</p>
          <strong>{card.title}</strong>
          <p>{card.body}</p>
        </aside>
      </div>

      <div className="tray-meter">
        <div className="tray-meter__row">
          <span className={here ? 'tray-dot is-here' : 'tray-dot'} aria-hidden="true" />
          <p>
            <span role="status">
              {here ? 'You’re here.' : 'Away.'}
              {status && <span className="tray-meter__detail"> {status}</span>}
            </span>
            {countdown && <span className="tray-meter__detail"> {countdown}</span>}
          </p>
        </div>
        <p className="tray-meter__count">
          Views counted on this page: <strong>{views}</strong>
        </p>
        <button type="button" className="tray-btn" onClick={toggleAway}>
          {away ? 'I’m back' : 'Step away'}
        </button>
        <p className="tray-meter__note">
          Demo values: a card counts once, after {DEMO_RULES.viewS} seconds of you being here, and
          the next card shows after {DEMO_RULES.rotateS} seconds. Leaving the tab or going idle for{' '}
          {DEMO_RULES.idleLimitS} seconds pauses it. Nothing on this page is sent anywhere.
        </p>
      </div>
    </div>
  );
}
