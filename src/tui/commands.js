// Input line parsing and slash commands.
import { cleanSessions, formatClean } from '../workspace/result.js';
import { normalizeMember, validateTeam } from '../team/config.js';
import { TOOLS } from '../tools/index.js';
import { loadRoles, writeRole, removeRole, BUILTIN_ROLES } from '../roles.js';
import { gathercodeHome } from '../accounts.js';
import { trustState, trustProject, forgetProject, formatRunnables } from '../trust.js';
import { helpText } from './complete.js';

const hhmm = (t) => (t ? new Date(t).toTimeString().slice(0, 5) : '?');

export function parseInput(text, memberNames = []) {
  const t = String(text ?? '').trim();
  if (!t) return { kind: 'empty' };
  if (t.startsWith('/')) {
    const [head, ...rest] = t.slice(1).split(/\s+/);
    const raw = t.slice(1 + head.length).trim();
    return { kind: 'command', name: head.toLowerCase(), args: rest.filter(Boolean), rest: raw };
  }
  const m = /^@(\S+)\s*([\s\S]*)$/.exec(t);
  if (m) {
    const to = memberNames.find((n) => n === m[1]) ?? memberNames.find((n) => n.toLowerCase() === m[1].toLowerCase());
    if (!to) return { kind: 'error', text: `No member named '${m[1]}'. (Members: ${memberNames.join(', ') || 'none'})` };
    if (!m[2].trim()) return { kind: 'error', text: `Type a message after @${to}.` };
    return { kind: 'message', to, text: m[2].trim() };
  }
  return { kind: 'message', to: 'lead', text: t };
}

export const HELP = helpText();

// --team add flags → partial member spec
function parseFlags(args) {
  const out = { positional: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) out[a.slice(2)] = args[++i] ?? '';
    else out.positional.push(a);
  }
  return out;
}

const parseRoles = (v) => (v === undefined ? undefined : v === 'auto' ? 'auto' : v.split(',').map((s) => s.trim()).filter(Boolean));

function teamOp(ctx, mutate, okText) {
  const next = structuredClone(ctx.team ?? { members: [] });
  next.members ??= [];
  const err = mutate(next);
  if (err) return { notice: err };
  const v = validateTeam(next, { accounts: ctx.accounts });
  if (!v.ok) return { notice: `Team config not changed:\n${v.errors.join('\n')}` };
  next.members = next.members.map(normalizeMember);
  ctx.team = next;
  ctx.saveTeam?.(next);
  const text = `${okText}${v.warnings.length ? `\n${v.warnings.join('\n')}` : ''}`;
  const running = ctx.engine && !['idle', 'error', 'stopped'].includes(ctx.engine.state?.phase);
  const when = (later) => (!running ? '' : later?.length ? `(${later.join(', ')}: from the next run. Other changes apply from each member's next turn.)` : "(Applies from each member's next turn.)");
  let r;
  try {
    r = ctx.engine?.applyTeam?.(next) ?? [];
  } catch (e) {
    return { notice: `${text}\nSaved, but the running team did not take it: ${e.message}`, team: next };
  }
  // attached to a background run: the team is in another process, so say it once that one has answered
  if (typeof r.then === 'function') return { later: r.then((l) => [text, when(l)].filter(Boolean).join('\n'), (e) => `${text}\nSaved, but the running team did not take it: ${e.message}`), team: next };
  return { notice: [text, when(r)].filter(Boolean).join('\n'), team: next };
}

function team(cmd, ctx) {
  const [sub = 'list', ...rest] = cmd.args;
  if (sub === 'list') {
    const ms = ctx.team?.members ?? [];
    if (!ms.length) return { notice: 'The team has no members. Add one with /team add <name> <tool> <account>.' };
    return {
      notice: `Lead: ${ctx.team.lead ?? 'auto'} · max parallel ${ctx.team.maxParallel ?? 6}\n${ms
        .map((m) => {
          const n = normalizeMember(m);
          return `- ${n.name}: ${n.tool}${n.model ? `/${n.model}` : ''} · roles ${n.roles === 'auto' ? 'auto' : n.roles.join(',')} · accounts ${n.accounts.join(' → ')} · permission ${n.permission}`;
        })
        .join('\n')}`,
    };
  }
  if (sub === 'add') {
    const f = parseFlags(rest);
    const [name, tool, ...accounts] = f.positional;
    if (!name || !tool) return { notice: 'Usage: /team add <name> <tool> <account...> [--model m] [--roles a,b|auto]' };
    const spec = { name, tool, accounts, model: f.model ?? '', effort: f.effort ?? '', roles: parseRoles(f.roles) ?? 'auto', permission: f.permission ?? 'auto' };
    return teamOp(ctx, (t) => (t.members.some((m) => m.name === name) ? `Member already exists: ${name}` : void t.members.push(spec)), `Added member ${name}.`);
  }
  if (sub === 'set') {
    const [name, ...pairs] = rest;
    return teamOp(
      ctx,
      (t) => {
        const m = t.members.find((x) => x.name === name);
        if (!m) return `No such member: ${name}`;
        for (const p of pairs) {
          const i = p.indexOf('=');
          if (i < 1) return `Use the form key=value: ${p}`;
          const k = p.slice(0, i);
          const v = p.slice(i + 1);
          if (k === 'roles') m.roles = parseRoles(v);
          else if (k === 'accounts') m.accounts = v.split(',').map((s) => s.trim()).filter(Boolean);
          else if (['model', 'effort', 'permission', 'tool'].includes(k)) m[k] = v;
          else if (k === 'lead') t.lead = v;
          else return `Cannot change: ${k} (allowed: roles, accounts, model, effort, permission, tool)`;
        }
      },
      `Updated ${name}.`,
    );
  }
  if (sub === 'remove') {
    const [name] = rest;
    return teamOp(ctx, (t) => (t.members.some((m) => m.name === name) ? void (t.members = t.members.filter((m) => m.name !== name)) : `No such member: ${name}`), `Removed ${name} from the team.`);
  }
  return { notice: `Unknown /team command: ${sub}` };
}

function account(cmd, ctx) {
  const [sub = 'list', tool, name] = cmd.args;
  const store = ctx.accounts;
  if (sub === 'list') {
    const list = store?.list() ?? [];
    if (!list.length) return { notice: 'No accounts registered. /account add <tool> <name>' };
    const now = Date.now();
    return {
      notice: list
        .map((a) => {
          const holders = store.holders(a);
          const share = store.shareOf(a);
          const st = a.limitedUntil && a.limitedUntil > now ? `out of usage (resumes ${hhmm(a.limitedUntil)})` : holders.length ? `in use by ${holders.join(', ')} (${holders.length}/${share})` : `available (shared by up to ${share})`;
          return `- ${a.tool} ${a.name}${a.system ? ' (your own login)' : ''}: ${st}`;
        })
        .join('\n'),
    };
  }
  if (sub === 'add') {
    if (!TOOLS[tool] || !name) return { notice: `Usage: /account add <${Object.keys(TOOLS).join('|')}> <name>` };
    try {
      store.add(tool, name);
    } catch (e) {
      return { notice: e.message };
    }
    return { notice: `Registered ${tool} account ${name}. Opening the sign-in.`, action: { type: 'login', tool, name } };
  }
  if (sub === 'set') {
    const m = /^share=(.*)$/.exec(cmd.args[3] ?? '');
    if (!store.get(tool, name) || !m) return { notice: 'Usage: /account set <tool> <name> share=<members at once>' };
    try {
      store.setShare(tool, name, /^\d+$/.test(m[1]) ? Number(m[1]) : NaN);
    } catch (e) {
      return { notice: e.message };
    }
    return { notice: `${tool} account ${name}: share ${store.shareOf(store.get(tool, name))} (members that may use it at once).` };
  }
  if (sub === 'remove') {
    const a = store.get(tool, name);
    return { notice: store.remove(tool, name) ? `Removed ${tool} account ${name} from the list (${a.system ? `your own ${tool} login is untouched` : 'its sign-in folder is kept'}).` : `No such account: ${tool} ${name}` };
  }
  return { notice: `Unknown /account command: ${sub}` };
}

// /role: the roles members can have (this project's, yours, built in); /role add makes one for this project
const SOURCE = { project: 'this project', you: 'yours', 'built-in': 'built-in' };
function role(cmd, ctx) {
  const [sub = 'list', name] = cmd.args ?? [];
  const where = { root: ctx.root ?? process.cwd(), home: ctx.roleHome ?? gathercodeHome() };
  const reload = () => ctx.engine?.reloadRoles?.();
  try {
    if (sub === 'list') return { notice: [...loadRoles(where).values()].map((r) => `- ${r.name}: ${r.description || '(no description)'} (${SOURCE[r.source]})`).join('\n') };
    if (sub === 'show') {
      const r = loadRoles(where).get(String(name ?? '').toLowerCase());
      return { notice: r ? `${r.name} (${SOURCE[r.source]}): ${r.description}\n${r.instructions || '(no instructions)'}` : `No role called ${name} (see /role list).` };
    }
    if (sub === 'give') {
      const roles = cmd.args.slice(2).join(',');
      if (!name || !roles) return { notice: 'Usage: /role give <member> <role,role…|auto>' };
      const known = loadRoles(where);
      const list = parseRoles(roles);
      const unknown = list === 'auto' ? [] : list.filter((r) => !known.has(r.toLowerCase()));
      const r = teamOp(ctx, (t) => {
        const m = t.members.find((x) => x.name === name);
        if (!m) return `No such member: ${name}`;
        m.roles = list;
      }, `${name}: roles ${list === 'auto' ? 'auto (the lead decides)' : list.join(', ')}.`);
      return unknown.length ? { notice: `${r.notice}\n${unknown.join(', ')} ${unknown.length === 1 ? 'is not a role yet' : 'are not roles yet'}: make it with /role add <name> <what it does>.` } : r;
    }
    if (sub === 'edit') {
      const key = String(name ?? '').toLowerCase();
      const r = loadRoles(where).get(key);
      if (!r) return { notice: `No role called ${name}. Make it first: /role add ${name ?? '<name>'} <what it does>` };
      let file = r.source === 'built-in' ? null : r.file;
      // a built-in role is copied into this project first; your copy then takes its place here
      if (!file) file = writeRole({ ...where, name: key, description: r.description, instructions: r.instructions });
      reload();
      return { notice: `Opening ${file}`, action: { type: 'edit', file, after: reload } };
    }
    if (sub === 'add') {
      const description = (cmd.rest ?? '').replace(/^\s*add\s+\S+\s*/, '').trim();
      if (!name || !description) return { notice: 'Usage: /role add <name> <what someone in this role does>' };
      const file = writeRole({ ...where, name, description });
      reload();
      return { notice: `Made the role ${name.toLowerCase()} for this project (${file}). Write how it works with /role edit ${name.toLowerCase()}, then give it with /role give <member> ${name.toLowerCase()}.` };
    }
    if (sub === 'remove') {
      if (removeRole({ ...where, name })) {
        reload();
        return { notice: `Removed the role ${name} from this project.` };
      }
      return { notice: BUILTIN_ROLES[String(name ?? '').toLowerCase()] ? `${name} is built in; to change it, make your own with /role add ${name} …` : `No role in this project called ${name}.` };
    }
  } catch (e) {
    return { notice: e.message };
  }
  return { notice: 'Usage: /role list | give <member> <roles> | show <role> | add <name> <what it does> | edit <role> | remove <role>' };
}

// /trust: the project's own MCP servers, hooks and plugins (members run them only once you trust it)
function trust(sub, ctx) {
  const where = { home: ctx.roleHome ?? gathercodeHome() };
  const root = ctx.root ?? process.cwd();
  const apply = () => ctx.engine?.refreshTrust?.();
  if (sub === 'remove') {
    const was = forgetProject(root, where);
    apply();
    return { notice: was ? 'This project is no longer trusted: from their next turn, members run without its own MCP servers, hooks and plugins.' : 'This project was not trusted.' };
  }
  const t = trustState(root, where);
  if (!t.items.length) return { notice: 'This project has no MCP servers, hooks or plugins of its own: there is nothing to trust.' };
  if (sub === 'yes') {
    trustProject(root, where);
    apply();
    const held = ctx.heldBack?.length ? `\nThe MCP servers in .gathercode/config.json (${ctx.heldBack.join(', ')}) are added the next time you start GatherCode.` : '';
    return { notice: `Trusted. From their next turn, members may run:\n${formatRunnables(t.items)}\nIf any of them changes, you are asked again. Take it back: /trust remove${held}` };
  }
  if (sub) return { notice: 'Usage: /trust [yes|remove]' };
  return { notice: t.trusted ? `You trust this project. Members may run:\n${formatRunnables(t.items)}\nTake it back: /trust remove` : `Members run without these until you trust this project:\n${formatRunnables(t.items)}\nTrust it: /trust yes` };
}

export function runCommand(cmd, ctx = {}) {
  const eng = ctx.engine;
  const has = (n) => !!eng?.members?.has?.(n);
  const [a0, a1] = cmd.args ?? [];
  switch (cmd.name) {
    case 'help':
    case '?':
      return { notice: HELP };
    case 'quit':
    case 'exit':
      return { action: { type: 'quit' } };
    case 'plan':
      return { action: { type: 'view', view: 'plan' } };
    case 'chat':
      return { action: { type: 'chat' } };
    case 'usage':
      return { action: { type: 'usage' } };
    case 'grid':
    case 'team-view':
      return { action: { type: 'view', view: 'team' } };
    case 'focus':
      return { action: { type: 'view', view: 'focus' } };
    case 'team':
      return team(cmd, ctx);
    case 'account':
    case 'accounts':
      return account(cmd, ctx);
    case 'role':
    case 'roles':
      return role(cmd, ctx);
    case 'trust':
      return trust(a0, ctx);
    case 'doctor':
      return ctx.doctor ? { notice: 'Checking tools, accounts and setup…', later: ctx.doctor() } : { notice: 'Run gathercode doctor in a terminal.' };
    case 'skills':
      return { notice: ctx.skills?.() ?? 'Run gathercode skills in a terminal.' };
    case 'attach':
      if (!a0) return { notice: 'Usage: /attach <name>' };
      return has(a0) ? { action: { type: 'attach', name: a0 } } : { notice: `No such member: ${a0}` };
    case 'switch': {
      if (!a0 || !a1) return { notice: 'Usage: /switch <name> <account>' };
      const said = (r) => (r?.ok ? `${a0}: switched to account ${a1}.` : r?.error ?? 'Cannot switch.');
      const r = eng?.switchAccount?.(a0, a1);
      return typeof r?.then === 'function' ? { later: r.then(said, (e) => e.message) } : { notice: said(r) };
    }
    case 'stop':
      if (a0 && !has(a0)) return { notice: `No such member: ${a0}` };
      if (!a0 && eng?.state?.phase === 'done') return { notice: 'Nothing is running: the result is there.' };
      eng?.stop?.(a0 ?? null);
      return { notice: a0 ? `Paused ${a0}. Send @${a0} a message to get them working again.` : 'Stopped all work. Continue later with /resume.' };
    case 'lead':
      if (!a0) return { notice: 'Usage: /lead <name>' };
      const said = (ok) => (ok ? `The lead is now ${a0}.` : `${a0} cannot be the lead right now.`);
      const r = eng?.setLead?.(a0);
      return typeof r?.then === 'function' ? { later: r.then(said, (e) => e.message) } : { notice: said(r) };
    case 'approve':
      eng?.approve?.(cmd.rest ?? '');
      return { notice: cmd.rest ? 'Sent your changes to the lead.' : 'Plan approved.' };
    case 'sessions': {
      const list = ctx.listSessions?.() ?? [];
      if (!list.length) return { notice: 'No saved sessions.' };
      return { notice: list.slice(0, 15).map((s) => `- ${s.id} · ${s.phase} · ${new Date(s.updatedAt).toLocaleString()} · ${String(s.task).slice(0, 50)}`).join('\n') };
    }
    case 'resume':
      return { action: { type: 'resume', id: a0 ?? null } };
    case 'diff':
      return { action: { type: 'diff', target: a0 ?? 'result' } };
    case 'merge': {
      if (a0 && a0 !== 'squash') return { notice: 'Usage: /merge [squash]' };
      if (!eng?.mergeResult) return { notice: 'No task has started yet.' };
      return { later: eng.mergeResult({ squash: a0 === 'squash' }).then((r) => r.text, (e) => e.message) };
    }
    case 'clean':
      // other runs of this folder; this one is open
      return { later: cleanSessions(ctx.root ?? process.cwd(), { except: eng?.id ? [eng.id] : [] }).then(formatClean, (e) => e.message) };
    default:
      return { notice: `Unknown command: /${cmd.name} (see /help)` };
  }
}
