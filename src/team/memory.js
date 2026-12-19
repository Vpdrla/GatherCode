// What a project's teams keep between sessions, in the project's .gathercode folder:
// rules.md (yours: every member reads it, whatever its tool) and decisions.md (the team's:
// record_decision appends a line; the latest ones are read at the start of every session).
import fs from 'node:fs';
import path from 'node:path';

export const rulesFile = (root) => path.join(root, '.gathercode', 'rules.md');
export const decisionsFile = (root) => path.join(root, '.gathercode', 'decisions.md');

const HEADER = '# Decisions\n\nDecisions GatherCode teams made in this project, newest last. Members read the latest ones before they start; edit or remove lines freely.\n\n';

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

export function projectRules(root, max = 20_000) {
  const text = read(rulesFile(root)).trim();
  return text.length > max ? `${text.slice(0, max)}\n… (rules.md is longer; only the start is used)` : text;
}

// The newest decision lines, up to about max characters.
export function recentDecisions(root, max = 8_000) {
  const lines = read(decisionsFile(root))
    .split(/\r?\n/)
    .filter((l) => l.startsWith('- '));
  const out = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0 && size + lines[i].length + 1 <= max; i--) {
    out.unshift(lines[i]);
    size += lines[i].length + 1;
  }
  return out.join('\n');
}

const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function recordDecision(root, { by, text, at = new Date() }) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!t) throw new Error('The decision is empty.');
  const file = decisionsFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, HEADER);
  fs.appendFileSync(file, `- ${day(at)} · ${by} · ${t}\n`);
  return t;
}
