// Pull the JSON object an agent was asked to end its answer with.
// Prefers the last ```json fenced block that parses; falls back to the last
// balanced {...} span in free text that parses.

const FENCE_RE = /```(?:json|JSON)?\s*\n([\s\S]*?)```/g;

function tryParse(s) {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function balancedObjects(text) {
  const spans = [];
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          spans.push({ start, end: i + 1 });
          break;
        }
      }
    }
  }
  return spans;
}

export function extractJson(text) {
  if (typeof text !== 'string' || !text) return null;
  const fenced = [...text.matchAll(FENCE_RE)].map((m) => m[1]);
  for (let i = fenced.length - 1; i >= 0; i--) {
    const v = tryParse(fenced[i].trim());
    if (v) return v;
  }
  // Last-ending candidate wins; among those, the outermost (earliest start).
  const spans = balancedObjects(text).sort((a, b) => b.end - a.end || a.start - b.start);
  for (const { start, end } of spans) {
    const v = tryParse(text.slice(start, end));
    if (v) return v;
  }
  return null;
}
