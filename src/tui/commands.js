// Input line parsing and slash commands.
import { normalizeMember, validateTeam } from '../team/config.js';
import { TOOLS } from '../tools/index.js';
import { loadRoles, writeRole, removeRole, BUILTIN_ROLES } from '../roles.js';
import { gathercodeHome } from '../accounts.js';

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

export const HELP = [
  'Plain text goes to the lead (whole team) · @name text goes to one member · /command',
  '/team list · /team add <name> <tool> <account...> [--model m] [--roles a,b|auto]',
  '              [--effort e] [--permission ask|auto|yolo]',
  '/team set <name> key=value... · /team remove <name>',
  '/role list · /role show <name> · /role add <name> <what it does> · /role remove <name>',
  '/account list · /account add <tool> <name> · /account remove <tool> <name>',
  '/account set <tool> <name> share=<n>  how many members may use one account at once',
  '/attach <name>            open that member\'s CLI directly (you return when you quit it)',
  '/switch <name> <account>  switch account by hand',
  '/stop [name]              pause that member (no name: stop everything)',
  '/lead <name>              make that member the lead',
  '/approve [changes]        approve the plan, or request changes',
  '/diff <name|task>         what that member (or the task\'s owner) has changed so far',
  '/plan board · /focus zoom one member · /grid all panes',
  '/sessions past sessions · /resume [id] resume · /help · /quit',
  'Keys: Tab/Shift+Tab select member · Ctrl+G all panes ↔ zoom · PgUp/PgDn scroll · Esc close',
].join('\n');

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
  const running = ctx.engine && ['running', 'kickoff', 'planning', 'awaiting_approval', 'paused'].includes(ctx.engine.state?.phase);
  return { notice: `${okText}${v.warnings.length ? `\n${v.warnings.join('\n')}` : ''}${running ? '\n(Running work picks this up from its next turn.)' : ''}` };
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
    if (sub === 'add') {
      const description = (cmd.rest ?? '').replace(/^\s*add\s+\S+\s*/, '').trim();
      if (!name || !description) return { notice: 'Usage: /role add <name> <what someone in this role does>' };
      const file = writeRole({ ...where, name, description });
      reload();
      return { notice: `Made the role ${name.toLowerCase()} for this project (${file}). Write how it should work in that file; members get it from their next turn. Give it with /team set <member> roles=${name.toLowerCase()}.` };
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
  return { notice: 'Usage: /role list | show <name> | add <name> <what it does> | remove <name>' };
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
      if (!a0) return { notice: 'Usage: /diff <member|task>' };
      return { action: { type: 'diff', target: a0 } };
    default:
      return { notice: `Unknown command: /${cmd.name} (see /help)` };
  }
}
