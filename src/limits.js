// Recognize "this account is out of usage" failures and when they reset.

const LIMIT_RES = [
  /hit your (session|weekly|daily|usage) limit/i,
  /usage limit/i,
  /rate[ _-]?limit/i,
  /\bquota\b/i,
  /resource[_ ]exhausted/i,
  /limit reached/i,
  /\b429\b/,
  /too many requests/i,
];

export function parseResetAt(text, now = Date.now()) {
  if (!text) return null;
  const s = String(text);
  let m;
  if ((m = /\|(\d{10})\b/.exec(s))) return Number(m[1]) * 1000;
  if ((m = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/.exec(s))) {
    const t = Date.parse(m[1]);
    if (!Number.isNaN(t)) return t;
  }
  if ((m = /\bin\s+(\d+)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)\b/i.exec(s))) {
    const n = Number(m[1]);
    return now + n * (m[2].toLowerCase().startsWith('h') ? 3600e3 : 60e3);
  }
  if ((m = /(?:resets?|again)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(s))) {
    let h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    const ap = m[3]?.toLowerCase();
    if (!ap && m[2] === undefined) return null; // a bare number is not a time
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    let t = d.getTime();
    if (t <= now) t += 24 * 3600e3;
    return t;
  }
  return null;
}

export function detectLimit({ text = '', errors = [], stderr = '' } = {}, now = Date.now()) {
  const parts = [...errors, text, stderr].filter(Boolean).map(String);
  for (const p of parts) {
    if (LIMIT_RES.some((re) => re.test(p))) {
      return { limited: true, resetAt: parseResetAt(p, now) ?? parts.map((x) => parseResetAt(x, now)).find(Boolean) ?? null, reason: p.slice(0, 300) };
    }
  }
  return { limited: false, resetAt: null, reason: '' };
}
