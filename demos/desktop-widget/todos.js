// To-do list logic without the DOM, shared by renderer.js and todos.test.js.
// Items are plain objects; operations take the object you got from all().
const MAX_LEN = 200;
const UNDO_DEPTH = 20;

function createTodos(saved = []) {
  let list = (Array.isArray(saved) ? saved : [])
    .filter((t) => t && typeof t.text === 'string' && t.text.trim())
    .map((t) => ({ text: t.text.trim().slice(0, MAX_LEN), done: Boolean(t.done) }));
  // Each Undo step holds only what one action removed (item + where it was),
  // so undoing never throws away tasks added or edited since.
  const history = [];
  const takeOut = (pred) => {
    const removed = list.map((item, index) => ({ item, index })).filter(({ item }) => pred(item));
    if (!removed.length) return 0;
    list = list.filter((x) => !pred(x));
    history.push(removed);
    if (history.length > UNDO_DEPTH) history.shift();
    return removed.length;
  };
  const remove = (t) => takeOut((x) => x === t) > 0;

  return {
    /** Open tasks first, then done ones, each in the order added (like Reminders). */
    all: () => [...list.filter((t) => !t.done), ...list.filter((t) => t.done)],
    doneCount: () => list.filter((t) => t.done).length,
    add(text) {
      const clean = String(text ?? '')
        .trim()
        .slice(0, MAX_LEN);
      if (!clean) return false;
      list.push({ text: clean, done: false });
      return true;
    },
    toggle(t) {
      t.done = !t.done;
    },
    /** Empty text removes the task (and can be undone). Returns 'edited' | 'removed' | 'same'. */
    edit(t, text) {
      const clean = String(text ?? '')
        .trim()
        .slice(0, MAX_LEN);
      if (!clean) return remove(t) ? 'removed' : 'same';
      if (clean === t.text) return 'same';
      t.text = clean;
      return 'edited';
    },
    remove,
    clearDone: () => takeOut((t) => t.done),
    canUndo: () => history.length > 0,
    undo() {
      if (!history.length) return false;
      for (const { item, index } of history.pop())
        list.splice(Math.min(index, list.length), 0, item);
      return true;
    },
    toJSON: () => list,
  };
}

if (typeof module !== 'undefined') module.exports = { createTodos, MAX_LEN };
