/* global createTodos, parseMinutes */
// Demo cards only. Real cards would be plain text and images from Ateva's server.
const CARDS = [
  { title: 'Your ad could be here', body: 'This slot shows one sponsor at a time.' },
  { title: 'Demo sponsor card 2', body: 'Cards change at most once a minute in the demo.' },
  { title: 'Demo sponsor card 3', body: 'A view counts after 10 seconds of you being here.' },
];
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      // Ignore blocked or quota-exceeded localStorage in demo UI
    }
  },
};
const typing = () => document.activeElement?.matches('input[type="text"]');
const mod = (e) => e.ctrlKey || e.metaKey;

// ---- Tools shown -------------------------------------------------------
const tools = { timer: true, todo: true, ...store.get('tools', {}) };
function showTools() {
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = !tools[p.dataset.panel];
  $('empty').hidden = tools.timer || tools.todo;
}
for (const box of document.querySelectorAll('[data-tool]')) {
  box.checked = tools[box.dataset.tool];
  box.onchange = () => {
    tools[box.dataset.tool] = box.checked;
    store.set('tools', tools);
    if (!tools.timer && endsAt) stopTimer(leftNow()); // no hidden timer running unseen
    showTools();
  };
}
showTools();
function toggleSettings(open = $('settings').hidden) {
  $('settings').hidden = !open;
  $('customize').setAttribute('aria-pressed', String(open));
}
$('customize').onclick = () => toggleSettings();
$('hide').onclick = () => window.ateva.hide();
window.ateva
  .info()
  .then(({ globalKey }) => {
    if (globalKey) $('globalKey').textContent = globalKey;
    else
      $('globalKey').closest('dt').nextElementSibling.textContent =
        'Global key unavailable on this desktop';
  })
  .catch(() => {
    $('globalKey').closest('dt').nextElementSibling.textContent =
      'Global key unavailable on this desktop';
  });

// ---- Clock (title bar) ---------------------------------------------------
function clock() {
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString([], { timeStyle: 'short' });
  $('date').textContent = d.toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}
clock();
setInterval(clock, 1000);

// ---- Focus timer: counts against an end time, so a hidden window cannot slow it --
let lengthMin = parseMinutes(store.get('timerMin', 25)) ?? 25;
let endsAt = null;
let pausedLeft = lengthMin * 60;
let ticker = null;
const timerEl = $('timer'); // kept: the length field swaps it out of the page while editing
const leftNow = () => (endsAt ? Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)) : pausedLeft);
function drawTimer(label) {
  const s = leftNow();
  timerEl.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const fresh = !endsAt && pausedLeft === lengthMin * 60;
  $('timerLabel').textContent = label ?? (endsAt ? 'Focusing' : fresh ? 'Focus' : 'Paused');
  $('timerStart').textContent = endsAt ? 'Pause' : fresh ? 'Start' : 'Resume';
  for (const b of $('lengths').children) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.min) === lengthMin));
    b.disabled = Boolean(endsAt);
  }
  timerEl.disabled = Boolean(endsAt); // length is set while stopped
}
function stopTimer(left, label) {
  clearInterval(ticker);
  ticker = null;
  endsAt = null;
  pausedLeft = left;
  drawTimer(label);
}
function startPause() {
  if (endsAt) return stopTimer(leftNow());
  if (pausedLeft === 0) pausedLeft = lengthMin * 60;
  endsAt = Date.now() + pausedLeft * 1000;
  ticker = setInterval(() => {
    if (leftNow() > 0) return drawTimer();
    stopTimer(lengthMin * 60, 'Done');
    new Notification('Focus session done', {
      body: lengthMin === 1 ? '1 minute is up.' : `${lengthMin} minutes are up.`,
    });
  }, 250);
  drawTimer();
}
$('timerStart').onclick = startPause;
$('timerReset').onclick = () => stopTimer(lengthMin * 60);
function setLength(min) {
  lengthMin = min;
  store.set('timerMin', lengthMin);
  stopTimer(lengthMin * 60);
}
for (const b of $('lengths').children) b.onclick = () => setLength(Number(b.dataset.min));
// Custom length: the time itself is the control. Type "40", "1:30" or "1h 15m", press Return.
function editLength() {
  if (endsAt || !tools.timer) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'time-edit';
  input.value = String(lengthMin);
  input.setAttribute('aria-label', 'Timer length in minutes');
  input.placeholder = 'minutes';
  let closed = false;
  const close = (min) => {
    if (closed) return;
    closed = true;
    input.replaceWith(timerEl);
    if (min) setLength(min);
    $('timerStart').focus(); // Space now starts the timer, as it should
  };
  input.oninput = () => input.removeAttribute('aria-invalid');
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const min = parseMinutes(input.value);
      if (min) close(min);
      else input.setAttribute('aria-invalid', 'true');
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(null);
    }
  };
  input.onblur = () => close(parseMinutes(input.value));
  timerEl.replaceWith(input);
  input.focus();
  input.select();
}
timerEl.onclick = editLength;
drawTimer();

// ---- To-do: edit in place, Undo instead of "Are you sure?" ----------------
const todos = createTodos(store.get('todos', []));
let toastTimer;
function showUndo(text) {
  $('toastText').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 6000);
}
function undo() {
  if (!todos.undo()) return;
  $('toast').hidden = true;
  saveTodos();
}
$('undo').onclick = undo;
function saveTodos(focusIndex) {
  store.set('todos', todos);
  drawTodos(focusIndex);
}
function remove(t) {
  if (todos.remove(t)) {
    saveTodos();
    showUndo(`Deleted “${t.text}”`);
  }
}
function startEdit(li, t) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'edit';
  input.value = t.text;
  input.maxLength = 200;
  input.setAttribute('aria-label', 'Edit task');
  const span = li.querySelector('.text');
  let done = false;
  const finish = (save, fromBlur = false) => {
    if (done) return;
    done = true;
    const r = save ? todos.edit(t, input.value) : 'same';
    if (r === 'removed') {
      saveTodos();
      return showUndo(`Deleted “${t.text}”`);
    }
    // Swap the text back in place: a full redraw here would detach whatever the click was aimed at.
    span.textContent = t.text;
    input.replaceWith(span);
    if (r === 'edited') store.set('todos', todos);
    if (!fromBlur) span.focus();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') {
      e.stopPropagation();
      finish(false);
    }
  };
  input.onblur = () => finish(true, true);
  span.replaceWith(input);
  input.focus();
  input.select();
}
function drawTodos(focusIndex) {
  const items = todos.all();
  $('todoList').replaceChildren(
    ...items.map((t, i) => {
      const li = document.createElement('li');
      if (t.done) li.className = 'done';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'check';
      box.checked = t.done;
      box.setAttribute('aria-label', t.text);
      box.onchange = () => {
        todos.toggle(t);
        saveTodos();
      };
      const span = document.createElement('span');
      span.className = 'text';
      span.textContent = t.text; // textContent: no HTML injection
      span.tabIndex = 0;
      span.setAttribute('role', 'button');
      span.setAttribute('aria-label', `${t.text}. Press Return to edit, Delete to remove`);
      span.title = 'Double-click or press Return to edit';
      span.ondblclick = () => startEdit(li, t);
      span.onkeydown = (e) => {
        if (e.key === 'Enter') startEdit(li, t);
        if (e.key === 'Backspace' || e.key === 'Delete') remove(t);
      };
      const del = document.createElement('button');
      del.className = 'icon del';
      del.textContent = '×';
      del.setAttribute('aria-label', `Delete ${t.text}`);
      del.onclick = () => remove(t);
      li.append(box, span, del);
      li.dataset.index = String(i);
      return li;
    }),
  );
  $('noTodos').hidden = items.length > 0;
  const n = todos.doneCount();
  $('clearDone').hidden = n === 0;
  $('clearDone').textContent = `Clear ${n} done`;
  if (focusIndex != null) $('todoList').children[focusIndex]?.querySelector('.text')?.focus();
}
$('clearDone').onclick = () => {
  const n = todos.clearDone();
  if (n) {
    saveTodos();
    showUndo(`Cleared ${n} done task${n === 1 ? '' : 's'}`);
  }
};
$('todoForm').onsubmit = (e) => {
  e.preventDefault();
  if (todos.add($('todoInput').value)) {
    $('todoInput').value = '';
    saveTodos();
  }
};
drawTodos();

// ---- Keyboard ---------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  if (mod(e) && e.key === ',') {
    e.preventDefault();
    return toggleSettings();
  }
  if (mod(e) && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    if (tools.todo) $('todoInput').focus();
    return;
  }
  if (mod(e) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing()) {
    e.preventDefault();
    return undo();
  }
  if (e.key === 'Escape') {
    if (typing() && $('todoInput').value) return ($('todoInput').value = '');
    if (typing()) return document.activeElement.blur();
    if (!$('settings').hidden) return toggleSettings(false);
    return window.ateva.hide();
  }
  if (typing() || mod(e) || e.altKey) return;
  const onControl = document.activeElement?.matches('button, input, [tabindex]');
  if (e.key.toLowerCase() === 'n' && tools.todo) {
    e.preventDefault();
    $('todoInput').focus();
  } else if (e.key.toLowerCase() === 't' && tools.timer) {
    e.preventDefault();
    editLength();
  } else if (e.key === ' ' && !onControl && tools.timer) {
    e.preventDefault();
    startPause();
  }
});

// ---- Sponsor card + view status from the main process -----------------------
const plural = (n) => `${n} demo view${n === 1 ? '' : 's'}`;
window.ateva.onTick((t) => {
  const c = CARDS[t.card % CARDS.length];
  $('cardTitle').textContent = c.title;
  $('cardBody').textContent = c.body;

  const why = t.locked
    ? 'screen locked'
    : t.idleS >= t.rules.idleLimitS
      ? 'you seem away'
      : t.capped
        ? 'hourly limit reached'
        : !t.onTop && !t.focused
          ? 'may be covered (Keep on top is off)'
          : 'not visible';
  // Demo-only readout, kept in the tools panel so it never competes with the person's work.
  $('status').textContent =
    'Demo views: ' +
    (t.counted
      ? `this card counted · ${plural(t.views)}`
      : t.present && !t.capped
        ? `counting ${t.presentS} of ${t.rules.viewS}s · ${plural(t.views)}`
        : `paused, ${why} · ${plural(t.views)}`);
});
