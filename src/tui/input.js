// Single-line input editing. Returns the new value, plus `submit` when Enter was pressed.
const chars = (s) => Array.from(s);

export function applyKey(value, ch, key) {
  if (key.return) return { value: '', submit: value };
  if (key.backspace || key.delete) return { value: chars(value).slice(0, -1).join('') };
  if (key.ctrl) {
    if (ch === 'u') return { value: '' };
    if (ch === 'w') return { value: value.replace(/\S+\s*$/, '') };
    return { value };
  }
  if (key.meta || !ch) return { value };
  // pasted text may contain newlines or control characters: keep it on one line
  const clean = ch.replace(/\r?\n|\r/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '');
  return { value: value + clean };
}
