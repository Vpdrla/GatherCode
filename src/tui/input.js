// Editing what you type: a value and a cursor in it (counted in characters), over one or more lines.
import { cells } from './text.js';

const chars = (s) => Array.from(s);
export const length = (s) => chars(s).length;

// Newlines stay; other control characters do not. Terminals paste a line break as \r.
export const clean = (s) => String(s).replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '');

export function insert(value, cursor, text) {
  const c = chars(value);
  const add = chars(clean(text));
  return { value: [...c.slice(0, cursor), ...add, ...c.slice(cursor)].join(''), cursor: cursor + add.length };
}

const isWord = (ch) => ch !== undefined && !/\s/.test(ch);
function wordLeft(c, i) {
  while (i > 0 && !isWord(c[i - 1])) i--;
  while (i > 0 && isWord(c[i - 1])) i--;
  return i;
}
function wordRight(c, i) {
  while (i < c.length && !isWord(c[i])) i++;
  while (i < c.length && isWord(c[i])) i++;
  return i;
}
const lineStart = (c, i) => c.lastIndexOf('\n', i - 1) + 1; // i 0: lastIndexOf(…, -1) would look at the last one
const startOf = (c, i) => (i === 0 ? 0 : lineStart(c, i));
const endOf = (c, i) => {
  const e = c.indexOf('\n', i);
  return e < 0 ? c.length : e;
};

// One key press. → { value, cursor }, plus `submit` when Enter sent it.
// Enter sends; Alt+Enter, Ctrl+J, Shift+Enter (where the terminal reports it) or \ then Enter break the line.
export function applyKey(value, ch, key, cursor = length(value)) {
  const c = chars(value);
  const at = Math.max(0, Math.min(cursor, c.length));
  const cut = (from, to) => ({ value: [...c.slice(0, from), ...c.slice(to)].join(''), cursor: from });
  const go = (i) => ({ value, cursor: i });
  if (key.return) {
    if (key.meta || key.shift) return insert(value, at, '\n');
    if (c[at - 1] === '\\' && at === c.length) return insert(cut(at - 1, at).value, at - 1, '\n');
    return { value: '', cursor: 0, submit: value };
  }
  if (key.leftArrow) return go(key.ctrl || key.meta ? wordLeft(c, at) : Math.max(0, at - 1));
  if (key.rightArrow) return go(key.ctrl || key.meta ? wordRight(c, at) : Math.min(c.length, at + 1));
  if (key.home) return go(startOf(c, at));
  if (key.end) return go(endOf(c, at));
  if (key.backspace) return at === 0 ? go(0) : key.meta || key.ctrl ? cut(wordLeft(c, at), at) : cut(at - 1, at);
  if (key.delete) return cut(at, Math.min(c.length, at + 1));
  if (key.upArrow || key.downArrow) return moveLine(value, at, key.upArrow ? -1 : 1) ?? go(at);
  if (key.ctrl) {
    if (ch === 'a') return go(startOf(c, at));
    if (ch === 'e') return go(endOf(c, at));
    if (ch === 'b') return go(Math.max(0, at - 1));
    if (ch === 'f') return go(Math.min(c.length, at + 1));
    if (ch === 'u') return cut(startOf(c, at), at);
    if (ch === 'k') return cut(at, endOf(c, at));
    if (ch === 'w') return cut(wordLeft(c, at), at);
    return go(at);
  }
  if (key.meta) {
    if (ch === 'b') return go(wordLeft(c, at));
    if (ch === 'f') return go(wordRight(c, at));
    return go(at);
  }
  return ch ? insert(value, at, ch) : go(at);
}

// The line above (-1) or below (1), at the same column. null: there is none.
export function moveLine(value, cursor, dir) {
  const c = chars(value);
  const from = startOf(c, cursor);
  const column = cursor - from;
  if (dir < 0) {
    if (from === 0) return null;
    const up = startOf(c, from - 1);
    return { value, cursor: Math.min(up + column, from - 1) };
  }
  const end = endOf(c, cursor);
  if (end === c.length) return null;
  return { value, cursor: Math.min(end + 1 + column, endOf(c, end + 1)) };
}

// The value in rows of at most `width` cells, at most `maxRows` of them around the cursor.
// → { rows, row, x }: the cursor's row among them, and the cells before it. A row keeps one cell free,
// so the cursor always has a place after its last character.
export function inputRows(value, cursor, width, maxRows = 5) {
  const room = Math.max(4, width - 1);
  const rows = [''];
  let used = 0;
  let row = 0;
  let x = 0;
  chars(value).forEach((ch, i) => {
    const w = ch === '\n' ? 0 : cells(ch);
    if (ch !== '\n' && used + w > room) {
      rows.push('');
      used = 0;
    }
    if (i === cursor) [row, x] = [rows.length - 1, used];
    if (ch === '\n') {
      rows.push('');
      used = 0;
    } else {
      rows[rows.length - 1] += ch;
      used += w;
    }
  });
  if (cursor >= length(value)) [row, x] = [rows.length - 1, used];
  const start = Math.max(0, Math.min(row - maxRows + 1, rows.length - maxRows), rows.length > maxRows ? Math.min(row, rows.length - maxRows) - Math.floor(maxRows / 2) : 0);
  const first = rows.length <= maxRows ? 0 : Math.max(0, Math.min(start, rows.length - maxRows, row));
  return { rows: rows.slice(first, first + maxRows), row: row - first, x, above: first, below: Math.max(0, rows.length - first - maxRows) };
}
