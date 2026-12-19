// `gathercode doctor`: checks everything a run depends on and says how to fix what is missing.
// Account folders are only listed (is anything there?), never read. --live runs one short real
// turn per account through the normal headless pipeline.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TOOLS, getTool, envFor } from './tools/index.js';
import { probeTools, toolConfig } from './team/setup.js';
import { loadTeam, validateTeam } from './team/config.js';
import { isRepo, isRepoWithCommits } from './workspace/git.js';
import { findSkills, skillCounts } from './skills.js';
import { personalSummary, normalizePersonal } from './personal.js';
import { runTurn } from './runner.js';
import { detectTurnLimit } from './limits.js';
import { clip } from './tools/common.js';
import { sandboxChecks } from './sandbox.js';
import { trustState } from './trust.js';
import { loadRoles } from './roles.js';

const MIN_NODE = 22;
const LIVE_PROMPT = 'This is a connection check from GatherCode. Reply with the single word OK and do not use any tools.';
const AUTH_RE = /auth|log ?in|sign ?in|unauthori[sz]ed|forbidden|credential|api key|\b401\b|\b403\b/i;
const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);

function gitVersion() {
  try {
    return execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return null;
  }
}

function hasFiles(dir) {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

async function liveCheck(acct, { toolCfgs, caps, env, timeoutMs }) {
  const tool = getTool(acct.tool);
  const cfg = toolConfig(toolCfgs, acct.tool);
  const label = `live ${acct.tool}/${acct.name}`;
  const accountEnv = envFor(tool, acct);
  if (!acct.system) for (const v of Object.values(accountEnv)) if (typeof v === 'string' && v.startsWith(acct.dir)) fs.mkdirSync(v, { recursive: true });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gathercode-doctor-'));
  const started = Date.now();
  try {
    const r = await runTurn({
      command: cfg.command,
      args: [...cfg.prefixArgs, ...tool.buildArgs({ permission: 'auto', argOpts: {}, extraArgs: cfg.extraArgs }, caps.get(acct.tool)?.flags ?? null)],
      stdin: tool.stdin(LIVE_PROMPT),
      cwd,
      env: { ...process.env, ...env, ...accountEnv, GC_MEMBER: `doctor-${acct.tool}-${acct.name}` },
      parser: tool.createParser(),
      timeoutMs,
    });
    if (r.ok) return { level: 'ok', label, detail: `replied in ${((Date.now() - started) / 1000).toFixed(1)}s` };
    const lim = detectTurnLimit(r);
    if (lim.limited) return { level: 'warn', label, detail: `out of usage${lim.resetAt ? ` (resets ${hhmm(lim.resetAt)})` : ''}`, fix: 'GatherCode switches to another account automatically; nothing to do unless every account is out.' };
    const error = clip(r.error || 'failed', 200);
    return {
      level: 'fail',
      label,
      detail: error,
      fix: AUTH_RE.test(error) ? `Sign in again: gathercode account login ${acct.tool} ${acct.name}` : `Run ${cfg.command} by hand with this account to see the full error.`,
    };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

// → { items: [{ section, level: 'ok'|'info'|'warn'|'fail', label, detail, fix? }], ok }
export async function runDoctor({
  accounts,
  toolCfgs = {},
  workspace = process.cwd(),
  live = false,
  capabilities = null,
  only = null,
  nodeVersion = process.versions.node,
  env = {},
  timeoutMs = 120_000,
  skills = {},
  personalSetup = true,
  userHome = undefined,
  sandbox = null, // config.json "sandbox", when the team runs in it
  trustHome = undefined, // where your trust answers are kept (GATHERCODE_HOME)
  roleHome = undefined, // where your own roles are (GATHERCODE_HOME/roles)
} = {}) {
  const items = [];
  const add = (section, item) => items.push({ section, ...item });
  const ids = only ?? Object.keys(TOOLS);

  // system
  const major = Number(String(nodeVersion).split('.')[0]);
  add('System', major >= MIN_NODE ? { level: 'ok', label: 'Node.js', detail: nodeVersion } : { level: 'fail', label: 'Node.js', detail: `${nodeVersion} is too old`, fix: `Install Node.js ${MIN_NODE} or newer (https://nodejs.org).` });
  const gv = gitVersion();
  add('System', gv ? { level: 'ok', label: 'git', detail: gv } : { level: 'warn', label: 'git', detail: 'not found: members will share one folder instead of getting their own worktrees', fix: 'Install git (https://git-scm.com).' });

  // tools
  const caps = await probeTools(ids, toolCfgs, capabilities);
  for (const id of ids) {
    const tool = getTool(id);
    const cfg = toolConfig(toolCfgs, id);
    const c = caps.get(id) ?? { installed: false };
    const used = accounts.list(id).length > 0;
    if (!c.installed && sandbox) {
      add('Tools', { level: 'info', label: tool.label, detail: `not on this computer (${cfg.command}); with the sandbox, members use the one in the image (see Sandbox below)` });
      continue;
    }
    if (!c.installed) {
      add('Tools', used
        ? { level: 'fail', label: tool.label, detail: `not found (${cfg.command}), but you have ${id} accounts`, fix: `Install it: ${tool.install}. Or set tools.${id}.command in config.json to its full path.` }
        : { level: 'info', label: tool.label, detail: `not installed (optional; install it to add ${id} members)`, fix: tool.install });
      continue;
    }
    const missing = c.flags ? (tool.requiredFlags ?? []).filter((f) => !c.flags.has(f)) : [];
    add('Tools', missing.length
      ? { level: used ? 'fail' : 'warn', label: tool.label, detail: `${c.version || cfg.command} lacks ${missing.join(', ')}`, fix: `Update ${tool.label} to the latest version (${tool.install}).` }
      : { level: 'ok', label: tool.label, detail: c.version || `found (${cfg.command})` });
  }

  // accounts (folder listing only: credentials are never opened)
  const all = accounts.list().filter((a) => TOOLS[a.tool]);
  if (!all.length) add('Accounts', { level: 'fail', label: 'Accounts', detail: 'none registered', fix: 'Run gathercode init to pick your tools and sign in.' });
  const now = Date.now();
  for (const a of all) {
    const label = `${a.tool}/${a.name}`;
    if (a.system) {
      if (!hasFiles(a.dir)) add('Accounts', { level: 'warn', label, detail: `your own login (${a.dir}), but nothing is there yet`, fix: `gathercode account login ${a.tool} ${a.name}` });
      else if (a.limitedUntil && a.limitedUntil > now) add('Accounts', { level: 'warn', label, detail: `your own login; out of usage until ${hhmm(a.limitedUntil)}` });
      else add('Accounts', { level: 'ok', label, detail: `your own login (${a.dir})` });
      continue;
    }
    if (!hasFiles(a.dir)) add('Accounts', { level: 'warn', label, detail: 'folder is empty: not signed in yet', fix: `gathercode account login ${a.tool} ${a.name}` });
    else if (a.limitedUntil && a.limitedUntil > now) add('Accounts', { level: 'warn', label, detail: `out of usage until ${hhmm(a.limitedUntil)}` });
    else add('Accounts', { level: 'ok', label, detail: 'signed in (folder has files)' });
  }

  // workspace + team
  if (!fs.existsSync(workspace)) add('Workspace', { level: 'fail', label: 'Workspace', detail: `${workspace} does not exist` });
  else if (await isRepoWithCommits(workspace)) add('Workspace', { level: 'ok', label: 'Workspace', detail: 'git repository: each member works in its own worktree' });
  else if (await isRepo(workspace)) add('Workspace', { level: 'warn', label: 'Workspace', detail: 'git repository without commits: shared-folder mode', fix: 'Make a first commit so each member gets its own worktree.' });
  else add('Workspace', { level: 'warn', label: 'Workspace', detail: 'not a git repository: shared-folder mode (members share one folder)', fix: 'git init and commit once so each member gets its own worktree.' });
  // what the project's own files would make members run (gathercode trust)
  const trust = fs.existsSync(workspace) ? trustState(workspace, trustHome ? { home: trustHome } : {}) : null;
  if (trust?.items.length) {
    add('Workspace', trust.trusted
      ? { level: 'ok', label: 'Project trust', detail: `you trust this project's own MCP servers, hooks and plugins (${trust.items.length})` }
      : { level: 'warn', label: 'Project trust', detail: `${trust.items.length} MCP server(s), hook(s) or plugin(s) of this project are not trusted: members run without them`, fix: 'Look at them and decide: gathercode trust' });
  }
  try {
    const raw = fs.existsSync(workspace) ? loadTeam(workspace) : null;
    if (!raw) add('Workspace', { level: 'ok', label: 'Team', detail: 'no team.json: a team built from your accounts (at least three members), roles auto' });
    else {
      const v = validateTeam(raw, { accounts });
      if (!v.ok) add('Workspace', { level: 'fail', label: 'Team', detail: v.errors.join('; '), fix: 'Fix .gathercode/team.json, or use /team in the UI.' });
      else add('Workspace', { level: v.warnings.length ? 'warn' : 'ok', label: 'Team', detail: [`${v.team.members.length} member(s) from team.json`, ...v.warnings].join('; ') });
      {
        const defined = loadRoles({ root: workspace, ...(roleHome ? { home: roleHome } : {}) });
        const named = (raw.members ?? []).flatMap((m) => (m.roles === 'auto' || !m.roles ? [] : Array.isArray(m.roles) ? m.roles : String(m.roles).split(',')));
        const unknown = [...new Set(named.map((r) => String(r).trim().toLowerCase()).filter((r) => r && r !== 'auto'))].filter((r) => !defined.has(r));
        if (unknown.length) add('Workspace', { level: 'info', label: 'Roles', detail: `${unknown.join(', ')}: no description, so members only see the name`, fix: unknown.map((r) => `gathercode role add ${r} "what it does"`).join(' · ') });
      }
    }
  } catch (e) {
    add('Workspace', { level: 'fail', label: 'Team', detail: e.message });
  }

  // skills every member will share (SKILL.md headers only)
  if (skills.enabled === false) add('Workspace', { level: 'info', label: 'Skills', detail: 'off (skills.enabled is false in config.json)' });
  else {
    try {
      const found = findSkills(fs.existsSync(workspace) ? workspace : null, { ...skills, home: skills.home ?? userHome });
      add('Workspace', found.length
        ? { level: 'ok', label: 'Skills', detail: `${found.length} skill${found.length === 1 ? '' : 's'} shared with every member (${skillCounts(found)})` }
        : { level: 'info', label: 'Skills', detail: 'none found: members start with only their built-in abilities', fix: 'Put SKILL.md folders in ~/.claude/skills or .gathercode/skills; see gathercode skills.' });
    } catch (e) {
      add('Workspace', { level: 'warn', label: 'Skills', detail: `could not look for skills: ${e.message}` });
    }
  }

  // your plugins, agents and instructions for members on isolated accounts (folder listing only)
  const isolatedTools = [...new Set(all.filter((a) => !a.system).map((a) => a.tool))];
  if (isolatedTools.length) {
    const share = normalizePersonal(personalSetup);
    if (!share) add('Workspace', { level: 'info', label: 'Your setup', detail: 'off (personalSetup is false in config.json): isolated accounts start bare' });
    else {
      const have = personalSummary(isolatedTools, { home: userHome, share });
      const parts = Object.entries(have).map(([id, list]) => `${getTool(id).label}: ${list.join(', ')}`);
      const chosen = [share.permissions && 'permission rules', share.hooks && 'hooks', share.mcpServers && 'MCP servers'].filter(Boolean);
      const notChosen = [!share.hooks && 'hooks', !share.mcpServers && 'MCP servers'].filter(Boolean);
      const tail = `${chosen.length ? `; also your ${chosen.join(', ')}` : ''}${notChosen.length ? ` (not your ${notChosen.join(' or ')}: personalSetup in config.json)` : ''}`;
      add('Workspace', parts.length
        ? { level: 'ok', label: 'Your setup', detail: `shared with isolated accounts (${parts.join('; ')})${tail}` }
        : { level: 'info', label: 'Your setup', detail: 'no plugins, custom agents or commands, or personal instructions found to share' });
    }
  }

  // the container image members run in (--sandbox)
  if (sandbox) {
    const used = [...new Set(all.map((a) => a.tool))].filter((t) => ids.includes(t));
    const labels = Object.fromEntries(used.map((t) => [t, getTool(t).label]));
    for (const item of sandboxChecks(sandbox, used, { env: { ...process.env, ...env }, labels })) add('Sandbox', item);
  }

  // one real turn per account
  if (live) {
    for (const a of all) {
      if (!ids.includes(a.tool) || !caps.get(a.tool)?.installed) {
        add('Live check', { level: 'info', label: `live ${a.tool}/${a.name}`, detail: 'skipped: CLI not installed' });
        continue;
      }
      add('Live check', await liveCheck(a, { toolCfgs, caps, env, timeoutMs }));
    }
  }

  return { items, ok: !items.some((i) => i.level === 'fail') };
}

const SYMBOL = { ok: '✓', info: '·', warn: '!', fail: '✗' };

export function formatDoctor({ items, ok }) {
  const out = [];
  let section = null;
  for (const i of items) {
    if (i.section !== section) {
      section = i.section;
      out.push('', section);
    }
    out.push(`  ${SYMBOL[i.level] ?? '?'} ${i.label}: ${i.detail}`);
    if (i.fix && i.level !== 'ok') out.push(`      → ${i.fix}`);
  }
  const fails = items.filter((i) => i.level === 'fail').length;
  const warns = items.filter((i) => i.level === 'warn').length;
  out.push('', ok ? `Ready${warns ? ` (${warns} warning${warns === 1 ? '' : 's'})` : ''}.` : `${fails} problem${fails === 1 ? '' : 's'} to fix${warns ? `, ${warns} warning${warns === 1 ? '' : 's'}` : ''}.`);
  return out.join('\n').trimStart();
}
