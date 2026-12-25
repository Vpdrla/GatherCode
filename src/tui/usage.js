// /usage: what this session has used so far, by member and by account.
import { toolLabel } from './colors.js';
import { cells } from './text.js';

export const count = (n) => (n < 1000 ? String(Math.round(n)) : n < 10_000 ? `${(n / 1000).toFixed(1)}k` : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1)}M`);
const money = (n) => (n > 0 ? (n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`) : '–');
const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);
const plus = (a, b) => ({ input: a.input + b.input, output: a.output + b.output, costUsd: a.costUsd + b.costUsd });
const NONE = { input: 0, output: 0, costUsd: 0 };

// Columns lined up by terminal width: the first one to the left, the others to the right.
function table(rows) {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => cells(r[i]))));
  return rows.map((r) => r.map((c, i) => (i ? ' '.repeat(w[i] - cells(c)) + c : c + ' '.repeat(w[i] - cells(c)))).join('   ').trimEnd());
}

export function usageText(state, accounts = []) {
  const members = state.order.map((n) => state.members[n]).filter((m) => m.turns > 0);
  if (!members.length) return 'Nothing used yet: no member has finished a turn.';
  const row = (name, u, turns) => [name, turns === undefined ? '' : String(turns), u.input ? count(u.input) : '–', count(u.output), money(u.costUsd)];
  const total = members.reduce((s, m) => plus(s, m.usage), NONE);
  const byMember = table([['Member', 'turns', 'tokens in', 'out', 'cost'], ...members.map((m) => row(`${m.name} (${toolLabel(m.tool)})`, m.usage, m.turns)), row('Total', total, members.reduce((s, m) => s + m.turns, 0))]);

  const used = new Map(); // tool:account → usage, over the members that share it
  for (const m of members) for (const [name, u] of Object.entries(m.byAccount ?? {})) used.set(`${m.tool}:${name}`, plus(used.get(`${m.tool}:${name}`) ?? NONE, u));
  const status = (key) => {
    const a = accounts.find((x) => `${x.tool}:${x.name}` === key);
    return a?.limitedUntil > Date.now() ? `out of usage until ${hhmm(a.limitedUntil)}` : '';
  };
  const byAccount = table([['Account', 'tokens in', 'out', 'cost', ''], ...[...used].map(([key, u]) => [`${toolLabel(key.split(':')[0])} @${key.slice(key.indexOf(':') + 1)}`, u.input ? count(u.input) : '–', count(u.output), money(u.costUsd), status(key)])]);
  return [
    ...byMember,
    '',
    ...byAccount,
    '',
    'Tokens in include what was read from the cache. The cost is what the CLI reports, at API prices: with a',
    'subscription you are not billed for it. –: the CLI does not report it.',
  ].join('\n');
}
