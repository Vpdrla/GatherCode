export const MAX_OUTPUT = 4000;

export function clip(s, n = MAX_OUTPUT) {
  if (s == null) return '';
  const str = typeof s === 'string' ? s : JSON.stringify(s);
  return str.length > n ? `${str.slice(0, n)}… (+${str.length - n} chars)` : str;
}
