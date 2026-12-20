// Team definition: <workspace>/.gathercode/team.json
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS } from '../tools/index.js';
import { starterRoles } from '../roles.js';

export const PLANNING = ['auto', 'quick', 'full'];
// gate: a command (e.g. "npm test") run in the owner's folder when a task is marked done.
// crossReview: tasks without a reviewer get one on another tool, when the team has one.
export const TEAM_DEFAULTS = Object.freeze({ lead: 'auto', planning: 'auto', maxParallel: 6, approvePlan: true, maxPlanRounds: 3, cooldownMin: 60, waitForReset: true, msgWakeCap: 3, gate: null, gateTimeoutMin: 10, crossReview: true, pr: false, sandbox: false, members: [] });
const NAME_RE = /^(?!\.)(?!.*\.\.)[\p{L}\p{N}_.-]{1,32}$/u;
const PERMISSIONS = new Set(['ask', 'auto', 'yolo']);

export const teamFile = (workspace) => path.join(workspace, '.gathercode', 'team.json');

export function normalizeMember(m = {}) {
  const roles = m.roles === 'auto' || m.roles == null || m.roles === '' ? 'auto' : (Array.isArray(m.roles) ? m.roles : String(m.roles).split(',')).map((r) => String(r).trim()).filter(Boolean);
  return {
    name: String(m.name ?? '').trim(),
    tool: String(m.tool ?? '').trim(),
    model: String(m.model ?? '').trim(),
    effort: String(m.effort ?? '').trim(),
    roles: Array.isArray(roles) && roles.length === 1 && roles[0] === 'auto' ? 'auto' : roles.length === 0 ? 'auto' : roles,
    accounts: (Array.isArray(m.accounts) ? m.accounts : m.accounts ? [m.accounts] : []).map((a) => String(a).trim()).filter(Boolean),
    permission: PERMISSIONS.has(m.permission) ? m.permission : 'auto',
  };
}

export function normalizeTeam(t = {}) {
  return { ...TEAM_DEFAULTS, ...t, members: (t.members ?? []).map(normalizeMember) };
}

export function loadTeam(workspace) {
  const f = teamFile(workspace);
  if (!fs.existsSync(f)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read team.json (${f}): ${e.message}`);
  }
  return normalizeTeam(raw);
}

export function saveTeam(workspace, team) {
  const f = teamFile(workspace);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(normalizeTeam(team), null, 2));
  return f;
}

export function validateTeam(raw, { accounts }) {
  const team = normalizeTeam(raw);
  const errors = [];
  const warnings = [];
  if (!team.members.length) errors.push('The team has no members. Add one with /team add.');
  const seen = new Set();
  for (const m of team.members) {
    if (!NAME_RE.test(m.name)) errors.push(`Member name '${m.name}' is not allowed (up to 32 letters, digits, '_', '.' or '-'; must not start with '.').`);
    if (seen.has(m.name)) errors.push(`Duplicate member name: ${m.name}`);
    seen.add(m.name);
    if (!TOOLS[m.tool]) {
      errors.push(`${m.name}: unsupported tool '${m.tool}' (supported: ${Object.keys(TOOLS).join(', ')})`);
      continue;
    }
    if (!m.accounts.length) errors.push(`${m.name}: no accounts assigned.`);
    for (const a of m.accounts) {
      if (accounts.get(m.tool, a)) continue;
      const other = accounts.list().find((x) => x.name === a);
      errors.push(other ? `${m.name}: account '${a}' is a ${other.tool} account; only ${m.tool} accounts can be used.` : `${m.name}: unregistered ${m.tool} account '${a}' (gathercode account add ${m.tool} ${a})`);
    }
    if (m.permission === 'ask' && m.tool !== 'claude') {
      warnings.push(`${m.name}: permission 'ask' is supported only by Claude; running with 'auto'.`);
      m.permission = 'auto';
    }
  }
  if (team.lead !== 'auto' && !team.members.some((m) => m.name === team.lead)) errors.push(`Lead '${team.lead}' is not on the team.`);
  if (!Number.isInteger(team.maxParallel) || team.maxParallel < 1) errors.push('maxParallel must be an integer of 1 or more.');
  if (!PLANNING.includes(team.planning)) errors.push(`planning must be one of ${PLANNING.join(', ')} (got '${team.planning}').`);
  if (team.gate !== null && (typeof team.gate !== 'string' || !team.gate.trim())) errors.push('gate must be a command such as "npm test", or null.');
  if (typeof team.gateTimeoutMin !== 'number' || !(team.gateTimeoutMin > 0)) errors.push('gateTimeoutMin must be a number of minutes above 0.');
  if (typeof team.crossReview !== 'boolean') errors.push('crossReview must be true or false.');
  if (![true, false, 'draft'].includes(team.pr)) errors.push('pr must be true, false or "draft".');
  if (typeof team.sandbox !== 'boolean') errors.push('sandbox must be true or false.');
  return { ok: errors.length === 0, errors, warnings, team };
}

const DEFAULT_TEAM_SIZE = 3;

// One member per account, each falling back to the other accounts of its tool. With fewer than
// three accounts, accounts that can be shared get extra members so one subscription is a team.
// Members start with roles (design and review for the first, then build, testing, …).
export function defaultTeam(accounts) {
  const base = (a) => `${a.tool}-${a.name}`.replace(/[^\p{L}\p{N}_.-]+/gu, '_').slice(0, 28);
  const list = accounts.list();
  const fallback = (a) => [a.name, ...list.filter((b) => b.tool === a.tool && b.name !== a.name).map((b) => b.name)];
  const members = list.map((a) => ({ name: base(a), tool: a.tool, accounts: fallback(a), roles: 'auto' }));
  const used = new Map(list.map((a) => [a.id, 1]));
  for (let round = 2; members.length < DEFAULT_TEAM_SIZE; round++) {
    const room = list.filter((a) => used.get(a.id) < accounts.shareOf(a));
    if (!room.length) break;
    for (const a of room) {
      if (members.length >= DEFAULT_TEAM_SIZE) break;
      used.set(a.id, used.get(a.id) + 1);
      members.push({ name: `${base(a)}-${round}`, tool: a.tool, accounts: fallback(a), roles: 'auto' });
    }
  }
  return normalizeTeam({ members: members.map((m, i) => ({ ...m, roles: starterRoles(i, members.length) })) });
}
