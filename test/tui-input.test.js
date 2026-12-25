// The input line: moving in what you typed, several lines, pasting, wide characters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import { applyKey, moveLine, inputRows, insert } from '../src/tui/input.js';
import { html } from '../src/tui/components.js';
import { App } from '../src/tui/app.js';
import { createStore } from '../src/tui/store.js';
import { MemoryHub } from './helpers.js';

const k = (o = {}) => ({ ...o });
// "he|llo": the bar is the cursor
const at = (s) => ({ value: s.replace('|', ''), cursor: Array.from(s.slice(0, s.indexOf('|'))).length });
const shown = ({ value, cursor }) => `${Array.from(value).slice(0, cursor).join('')}|${Array.from(value).slice(cursor).join('')}`;
const press = (s, ch, key = {}) => {
  const { value, cursor } = at(s);
  return shown(applyKey(value, ch, k(key), cursor));
};

test('typing and deleting happen at the cursor', () => {
  assert.equal(press('he|lo', 'l'), 'hel|lo');
  assert.equal(press('hel|lo', '', { backspace: true }), 'he|lo');
  assert.equal(press('he|xllo', '', { delete: true }), 'he|llo');
  assert.equal(press('|hello', '', { backspace: true }), '|hello');
  assert.equal(press('hello|', '', { delete: true }), 'hello|');
  assert.equal(press('漢|字', '', { backspace: true }), '|字');
  assert.equal(press('한|글', '국'), '한국|글');
  assert.equal(press('a👩|b', '', { backspace: true }), 'a|b');
});

test('the cursor moves by character, word and line', () => {
  assert.equal(press('hel|lo', '', { leftArrow: true }), 'he|llo');
  assert.equal(press('hel|lo', '', { rightArrow: true }), 'hell|o');
  assert.equal(press('add a login| page', '', { leftArrow: true, ctrl: true }), 'add a |login page');
  assert.equal(press('add| a login', '', { rightArrow: true, meta: true }), 'add a| login');
  assert.equal(press('add a|', 'b', { meta: true }), 'add |a');
  assert.equal(press('one\ntwo th|ree', '', { home: true }), 'one\n|two three');
  assert.equal(press('o|ne\ntwo', '', { end: true }), 'one|\ntwo');
  assert.equal(press('one\ntwo|', 'a', { ctrl: true }), 'one\n|two');
  assert.equal(press('|one', '', { leftArrow: true }), '|one');
});

test('Ctrl+W, Ctrl+U and Ctrl+K cut a word, to the start and to the end of the line', () => {
  assert.equal(press('add a login| page', 'w', { ctrl: true }), 'add a | page');
  assert.equal(press('one\ntwo th|ree', 'u', { ctrl: true }), 'one\n|ree');
  assert.equal(press('o|ne\ntwo', 'k', { ctrl: true }), 'o|\ntwo');
});

test('Enter sends; Alt+Enter, Shift+Enter, Ctrl+J or a backslash before Enter make a new line', () => {
  assert.deepEqual(applyKey('go', '', { return: true }), { value: '', cursor: 0, submit: 'go' });
  assert.equal(press('go|', '', { return: true, meta: true }), 'go\n|');
  assert.equal(press('go|', '', { return: true, shift: true }), 'go\n|');
  assert.equal(press('go|', '\n'), 'go\n|');
  assert.equal(press('go\\|', '', { return: true }), 'go\n|');
});

test('up and down move between lines, keeping the column', () => {
  const up = (s) => {
    const { value, cursor } = at(s);
    const r = moveLine(value, cursor, -1);
    return r && shown(r);
  };
  const down = (s) => {
    const { value, cursor } = at(s);
    const r = moveLine(value, cursor, 1);
    return r && shown(r);
  };
  assert.equal(up('first\nsec|ond'), 'fir|st\nsecond');
  assert.equal(up('ab\nlonger|'), 'ab|\nlonger');
  assert.equal(up('fi|rst'), null, 'nothing above: earlier input instead');
  assert.equal(down('fir|st\nab\nc'), 'first\nab|\nc');
  assert.equal(down('first\nab|'), null);
});

test('pasted text keeps its lines; other control characters go', () => {
  assert.equal(shown(insert('ab', 1, 'def f():\r\n\treturn 1\r\x1b\x07')), 'adef f():\n  return 1\n|b');
});

test('inputRows wraps by terminal columns and keeps the cursor in view', () => {
  assert.deepEqual(inputRows('hello', 5, 20), { rows: ['hello'], row: 0, x: 5, above: 0, below: 0 });
  assert.deepEqual(inputRows('한국어', 2, 20), { rows: ['한국어'], row: 0, x: 4, above: 0, below: 0 });
  assert.deepEqual(inputRows('abcdefgh', 8, 6), { rows: ['abcde', 'fgh'], row: 1, x: 3, above: 0, below: 0 });
  assert.deepEqual(inputRows('a\n', 2, 20), { rows: ['a', ''], row: 1, x: 0, above: 0, below: 0 });
  const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  for (const cursor of [0, 30, 70, long.length]) {
    const r = inputRows(long, cursor, 40, 5);
    assert.equal(r.rows.length, 5);
    assert.equal(r.above + 5 + r.below, 20);
    assert.ok(r.row >= 0 && r.row < 5, `cursor ${cursor} is on row ${r.row}`);
    const line = long.slice(0, cursor).split('\n').length - 1;
    assert.equal(r.rows[r.row], `line ${line}`);
  }
});

const TEAM = { members: [{ name: 'cl', tool: 'claude', accounts: ['a'], roles: 'auto' }] };
function app() {
  const hub = new MemoryHub();
  const sent = [];
  const engine = { task: 't', rawTeam: TEAM, state: { phase: 'running' }, members: new Map([['cl', {}]]), userMessage: (...a) => sent.push(a) };
  const store = createStore(hub, { engine });
  const ui = render(html`<${App} store=${store} engine=${engine} width=${100} height=${30} />`);
  const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  const type = async (s) => (ui.stdin.write(s), tick());
  return { ui, sent, type, tick, frame: () => stripAnsi(ui.lastFrame() ?? '') };
}

test('in the app: fix a typo in the middle, write two lines, paste code, bring back an earlier message', async () => {
  const { ui, sent, type, tick, frame } = app();
  await tick();
  await type('helo world');
  await type('\x1b[D'.repeat(7));
  await type('l');
  assert.match(frame(), /› hello world/);
  await type('\r');
  assert.deepEqual(sent.at(-1), ['hello world', null]);

  await type('first line');
  await type('\x1b\r');
  await type('second line');
  assert.match(frame(), /› first line\s*\n\s+second line/);
  const height = frame().split('\n').length;
  await type('\r');
  assert.deepEqual(sent.at(-1), ['first line\nsecond line', null]);
  assert.equal(frame().split('\n').length, height, 'the screen keeps its height as the input grows and shrinks');

  await type('\x1b[200~function f() {\r  return 1;\r}\x1b[201~');
  assert.equal(sent.length, 2, 'a paste with line breaks is not sent by them');
  await type('\r');
  assert.deepEqual(sent.at(-1), ['function f() {\n  return 1;\n}', null]);

  await type('\x1b[A'); // the last message again
  assert.match(frame(), /› function f\(\) \{/);
  await type('\x1b[A\x1b[A'); // up through its lines
  await type('\x1b[A'); // and on to the one before
  assert.match(frame(), /› first line/);
  ui.unmount();
});

test('in the app: text and Enter that arrive in one piece are sent', async () => {
  const { ui, sent, type, tick } = app();
  await tick();
  await type('quick answer\r');
  assert.deepEqual(sent.at(-1), ['quick answer', null]);
  ui.unmount();
});

test('in the app: a command or a name with a line break after it still works', async () => {
  const { ui, sent, type, tick } = app();
  await tick();
  await type('@cl look at this:');
  await type('\n');
  await type('and this');
  await type('\r');
  assert.deepEqual(sent.at(-1), ['look at this:\nand this', 'cl']);
  ui.unmount();
});
