// Fitting text into terminal cells: wide characters (Korean, Chinese, emoji) take two cells.
import stringWidth from 'string-width';

export const cells = (s) => stringWidth(String(s ?? ''));

// Rows of [start, end) code-point ranges: breaks at a space where it can, continuation rows are
// `indent` cells narrower, at most maxRows rows. → { ranges, chars, cut } (cut: text was left over)
function layout(text, width, maxRows, indentCells) {
  const chars = Array.from(String(text ?? ''));
  const ranges = [];
  let i = 0;
  while (i < chars.length && ranges.length < maxRows) {
    if (ranges.length) while (i < chars.length && chars[i] === ' ') i++;
    if (i >= chars.length) break;
    const room = Math.max(1, width - (ranges.length ? indentCells : 0));
    let w = 0;
    let j = i;
    let space = -1;
    while (j < chars.length) {
      const cw = stringWidth(chars[j]);
      if (w + cw > room) break;
      if (chars[j] === ' ') space = j;
      w += cw;
      j++;
    }
    let end = j;
    // the row is full mid-word: go back to the last space (unless that wastes most of the row)
    if (j < chars.length && chars[j] !== ' ' && space > i && space - i >= room / 3) end = space;
    if (end === i) end = i + 1;
    ranges.push([i, end]);
    i = end;
  }
  while (i < chars.length && chars[i] === ' ') i++;
  return { ranges, chars, cut: i < chars.length };
}

// Cut to `width` cells, ending in … when something was left out.
export function fitCells(text, width) {
  const s = String(text ?? '');
  if (cells(s) <= width) return s;
  if (width <= 1) return width === 1 ? '…' : '';
  const out = [];
  let w = 0;
  for (const ch of Array.from(s)) {
    const cw = stringWidth(ch);
    if (w + cw > width - 1) break;
    out.push(ch);
    w += cw;
  }
  return `${out.join('')}…`;
}

// Text broken into rows of at most `width` cells; continuation rows start with `indent`.
export function wrapCells(text, width, { maxRows = Infinity, indent = '' } = {}) {
  const { ranges, chars, cut } = layout(text, width, maxRows, cells(indent));
  const rows = ranges.map(([a, b], k) => (k ? indent : '') + chars.slice(a, b).join(''));
  if (cut && rows.length) rows[rows.length - 1] = fitCells(`${rows[rows.length - 1]}…`, width);
  return rows;
}

// Colored pieces [{ text, ...style }] broken into rows of pieces, the same way.
export function wrapSegments(segments, width, { maxRows = Infinity, indent = '' } = {}) {
  const owner = [];
  const all = [];
  segments.forEach((s, k) => {
    for (const ch of Array.from(String(s.text ?? ''))) {
      all.push(ch);
      owner.push(k);
    }
  });
  const { ranges, cut } = layout(all.join(''), width, maxRows, cells(indent));
  const rows = ranges.map(([a, b], r) => {
    const row = r && indent ? [{ text: indent }] : [];
    for (let i = a; i < b; i++) {
      const last = row[row.length - 1];
      if (last && last.k === owner[i]) last.text += all[i];
      else row.push({ ...segments[owner[i]], text: all[i], k: owner[i] });
    }
    return row.map(({ k, ...s }) => s);
  });
  if (cut && rows.length) {
    const row = rows[rows.length - 1];
    const used = row.reduce((n, s) => n + cells(s.text), 0);
    if (used + 1 <= width) row.push({ text: '…' });
    else if (row.length) row[row.length - 1] = { ...row[row.length - 1], text: fitCells(`${row[row.length - 1].text}…`, cells(row[row.length - 1].text)) };
  }
  return rows;
}
