const test = require('node:test');
const assert = require('node:assert');
const { createTodos, MAX_LEN } = require('./todos');

const texts = (t) => t.all().map((x) => x.text);

test('add trims, ignores blanks and caps length', () => {
  const t = createTodos();
  assert.equal(t.add('  write spec  '), true);
  assert.equal(t.add('   '), false);
  t.add('x'.repeat(MAX_LEN + 50));
  assert.deepEqual(texts(t)[0], 'write spec');
  assert.equal(texts(t)[1].length, MAX_LEN);
});

test('done tasks sink below open ones', () => {
  const t = createTodos([{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
  t.toggle(t.all()[0]);
  assert.deepEqual(texts(t), ['b', 'c', 'a']);
});

test('delete and clear done can be undone, in reverse order', () => {
  const t = createTodos([{ text: 'a' }, { text: 'b', done: true }, { text: 'c' }]);
  t.remove(t.all()[0]); // a
  assert.equal(t.clearDone(), 1); // b
  assert.deepEqual(texts(t), ['c']);
  assert.equal(t.undo(), true);
  assert.deepEqual(texts(t), ['c', 'b']);
  assert.equal(t.undo(), true);
  assert.deepEqual(texts(t), ['a', 'c', 'b']);
  assert.equal(t.undo(), false);
});

test('editing to empty removes the task, and that is undoable', () => {
  const t = createTodos([{ text: 'a' }]);
  assert.equal(t.edit(t.all()[0], 'a'), 'same');
  assert.equal(t.edit(t.all()[0], ' b '), 'edited');
  assert.deepEqual(texts(t), ['b']);
  assert.equal(t.edit(t.all()[0], '  '), 'removed');
  assert.deepEqual(texts(t), []);
  t.undo();
  assert.deepEqual(texts(t), ['b']);
});

test('bad saved data is dropped, not crashed on', () => {
  const t = createTodos([null, 5, { text: '' }, { text: 'ok', done: 'yes' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(t)), [{ text: 'ok', done: true }]);
  assert.deepEqual(createTodos('junk').all(), []);
});

test('undo brings back only what was removed, keeping later adds and edits', () => {
  const t = createTodos([{ text: 'A' }, { text: 'B' }]);
  t.remove(t.all()[0]); // A
  t.add('Z');
  t.edit(t.all()[0], 'B2');
  t.undo();
  assert.deepEqual(texts(t), ['A', 'B2', 'Z']);
});
