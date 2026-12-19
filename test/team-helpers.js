// Builds a TeamEngine over fake CLIs: claude "cl", agy "ag", codex "cx" by default.
import path from 'node:path';
import { TeamEngine } from '../src/team/engine.js';
import { AccountStore } from '../src/accounts.js';
import { fakeToolCfg, MemoryHub, tmpDir, makeRepo } from './helpers.js';

export const DEFAULT_MEMBERS = [
  { name: 'cl', tool: 'claude', accounts: ['A'], roles: ['design', 'review'] },
  { name: 'ag', tool: 'agy', accounts: ['B'], roles: 'auto' },
  { name: 'cx', tool: 'codex', accounts: ['C'], roles: ['testing'] },
];

export function makeEngine({ members = DEFAULT_MEMBERS, team = {}, env = {}, tools = {}, accounts: extraAccounts = [], register = true, root, id = 's1', task = 'Add a login page', userHome = tmpDir('gc-nouser-'), skills = { home: userHome }, ...rest } = {}) {
  const home = tmpDir('gc-home-');
  const accounts = new AccountStore({ home });
  const seen = new Set();
  if (register) for (const m of members) for (const a of m.accounts) if (!seen.has(`${m.tool}:${a}`)) (seen.add(`${m.tool}:${a}`), accounts.add(m.tool, a));
  for (const [tool, name] of extraAccounts) accounts.add(tool, name);
  const hub = new MemoryHub();
  root ??= makeRepo(path.join(tmpDir(), 'work folder ü one'));
  const toolCfgs = { claude: fakeToolCfg('claude'), agy: fakeToolCfg('agy'), codex: fakeToolCfg('codex'), opencode: fakeToolCfg('opencode'), gemini: fakeToolCfg('gemini'), qwen: fakeToolCfg('qwen'), copilot: fakeToolCfg('copilot'), amp: fakeToolCfg('amp'), ...tools };
  const engine = new TeamEngine({
    id,
    task,
    team: { lead: 'auto', planning: 'full', crossReview: false, maxParallel: 6, approvePlan: true, maxPlanRounds: 3, members, ...team },
    accounts,
    hub,
    root,
    tools: toolCfgs,
    extraEnv: { FAKE_DELAY: '5', ...env },
    home,
    skills,
    userHome,
    ...rest,
  });
  return { engine, hub, accounts, root, home };
}

export function concurrency(hub, filter = () => true) {
  let cur = 0;
  let max = 0;
  for (const e of hub.events) {
    if (!filter(e)) continue;
    if (e.type === 'turn_start') max = Math.max(max, ++cur);
    if (e.type === 'turn_end') cur--;
  }
  return max;
}

// What went wrong in a run, for assertion messages (failures, warnings, failed turns, CLI stderr).
export function diag(hub) {
  const lines = hub.events
    .filter((e) => ['member_failed', 'warning', 'engine_error'].includes(e.type) || (e.type === 'turn_end' && !e.ok) || e.type === 'stderr')
    .map((e) => `${e.type} ${e.member ?? ''}: ${e.reason ?? e.text ?? e.error ?? ''}`.slice(0, 300));
  return lines.length ? `\n${lines.slice(-25).join('\n')}` : '';
}
