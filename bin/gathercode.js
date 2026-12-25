#!/usr/bin/env node
// gathercode — run a team of terminal AI agents (Claude Code, Antigravity, Codex, OpenCode) across many accounts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { AccountStore, gathercodeHome } from '../src/accounts.js';
import { EventHub } from '../src/events.js';
import { TOOLS, getTool } from '../src/tools/index.js';
import { loadTeam, saveTeam, defaultTeam, normalizeTeam, validateTeam, teamFile } from '../src/team/config.js';
import { TeamEngine } from '../src/team/engine.js';
import { listSessions, loadState } from '../src/team/state.js';
import { sessionDirFor } from '../src/team/setup.js';
import { createStore } from '../src/tui/store.js';
import { runTui, loginAccount, installSignalHandlers } from '../src/tui/run.js';
import { runDoctor, formatDoctor } from '../src/doctor.js';
import { findSkills, formatSkills } from '../src/skills.js';
import { createNotifier, attachNotifier } from '../src/notify.js';
import { headlessLog } from '../src/headless.js';
import { loadQueue, addToQueue, removeFromQueue, clearFinished, runQueue, formatQueue } from '../src/queue.js';
import { runWizard } from '../src/wizard.js';
import { startServeServer, readServeInfo, serveFile } from '../src/serve/server.js';
import { connectSession } from '../src/serve/client.js';
import { sandboxProblem, sandboxReady, sandboxChecks, buildImage } from '../src/sandbox.js';
import { trustState, trustProject, forgetProject, formatRunnables } from '../src/trust.js';
import { mergeSession, cleanSessions, formatClean, resultBranch } from '../src/workspace/result.js';
import { loadRoles, writeRole, removeRole, BUILTIN_ROLES } from '../src/roles.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_CLI = path.join(ROOT, 'src', 'mock', 'fake-cli.js');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const HELP = `GatherCode ${VERSION} — run a team of AI coding CLIs, across many accounts, from one terminal.

Usage:
  gathercode [options] [task]           open the terminal UI (type the task there if you leave it out)
  gathercode init                       first-run setup: find your CLIs, add accounts, sign in
  gathercode doctor [--live]            check tools, accounts and this folder (--live: one real turn per account)
  gathercode account add <tool> <name>  register an account and sign in to it (tools: ${Object.keys(TOOLS).join(', ')})
  gathercode account add <tool> <name> --system  use the login you already have in that tool, as it is
  gathercode account login <tool> <name> sign in to a registered account again (--sandbox: from inside the sandbox)
  gathercode account list               registered accounts and their status
  gathercode account set <tool> <name> share=<n>  members that may use one account at once
  gathercode account remove <tool> <name>
  gathercode team [init]                show the team (init: write a default team.json from your accounts)
  gathercode role list | show <name>    the roles members can have, and what each one means
  gathercode role add <name> "what it does" [--global]  make your own role (--global: for every project)
  gathercode role remove <name> [--global]
  gathercode skills                     the skills every member gets (yours, your Claude Code plugins', this project's)
  gathercode trust [remove]             the MCP servers, hooks and plugins this project would run: trust them, or stop
  gathercode sessions                   past sessions in this folder
  gathercode merge [session] [--squash]  bring a finished run's result into the branch you are on
  gathercode clean [session]            remove the work folders and branches of runs you have merged (--dry-run: only
                                        say what would go; --force with a session: even if its work would be lost)
  gathercode compare "task"             every member solves it on its own; the lead keeps the best solution
  gathercode serve [-d] "task"          run the team in the background and open the UI on it (-d: do not open it)
  gathercode attach [session] [--log]   open the UI on a background run (--log: print its progress instead)
  gathercode stop [session]             stop a background run
  gathercode --headless "task"          run without the UI: the plan is approved as agreed, nobody is asked anything
  gathercode queue add "task"           queue a task for this folder (queue list | remove <id> | clear)
  gathercode queue run                  run every queued task, one after another, without the UI
  gathercode sandbox build | check      build the container image --sandbox runs members in, or check it

Options:
  -w, --workspace <dir>  folder to work in (default: current folder)
      --resume [id]      resume a stopped session (the latest if no id); with a task after the id, the same team
                         takes it as the next request once the session is done
      --mock             demo mode: fake CLIs instead of real ones (uses no tokens)
      --yolo             skip every member's permission prompts (careful)
      --no-approve       run the agreed plan without asking for your approval
      --quick            plan without teammate review (fast, for small jobs)
      --full             every member weighs in, votes a lead and reviews the plan
      --sandbox          run every member and the gate in a container that sees only this project (Docker)
      --headless         no UI (see above) · --accept-terms: accept the terms notice without the UI
      --no-mouse         leave the mouse to the terminal (no wheel scrolling in the UI; also GATHERCODE_MOUSE=0)
  -h, --help / -v, --version
`;

const TERMS = `GatherCode only runs each tool's official CLI with your own accounts. It never reads or sends your login data.
Rotating several subscription accounts to get around usage limits may break the terms of service of Anthropic, Google, OpenAI or other providers.
Use only accounts that are yours, within what their terms allow. You are responsible for what you do with it.`;

function parseArgs(argv) {
  const o = { positional: [], approve: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a === '-w' || a === '--workspace') {
      o.workspace = argv[++i];
      if (!o.workspace) throw new Error(`${a} needs a folder.`);
    } else if (a === '--mock') o.mock = true;
    else if (a === '--yolo') o.yolo = true;
    else if (a === '--no-approve') o.approve = false;
    else if (a === '--live') o.live = true;
    else if (a === '--system') o.system = true;
    else if (a === '--headless') o.headless = true;
    else if (a === '--no-mouse') o.mouse = false;
    else if (a === '--compare') o.compare = true;
    else if (a === '--squash') o.squash = true;
    else if (a === '--force') o.force = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--sandbox') o.sandbox = true;
    else if (a === '--global') o.global = true;
    else if (a === '-d' || a === '--detach') o.detach = true;
    else if (a === '--log') o.log = true;
    else if (a === '--accept-terms') o.acceptTerms = true;
    else if (a === '--quick') o.planning = 'quick';
    else if (a === '--full') o.planning = 'full';
    else if (a === '--resume') o.resume = argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : true;
    else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else o.positional.push(a);
  }
  return o;
}

const newSessionId = () => `${new Date().toISOString().replace(/\D/g, '').slice(2, 14)}-${crypto.randomBytes(2).toString('hex')}`;
const hhmm = (t) => (t ? new Date(t).toLocaleString() : '');

function demoRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gathercode-demo-'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# GatherCode demo repository\n');
  const g = (...args) => execFileSync('git', ['-c', 'user.name=GatherCode', '-c', 'user.email=gathercode@localhost', ...args], { cwd: dir, stdio: 'ignore' });
  g('init', '-q');
  g('add', '-A');
  g('commit', '-q', '-m', 'demo workspace');
  return dir;
}

function mockSetup() {
  process.env.GATHERCODE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gathercode-home-'));
  const accounts = new AccountStore();
  for (const [t, n] of [['claude', 'work'], ['claude', 'personal'], ['agy', 'personal'], ['codex', 'personal'], ['opencode', 'free']]) accounts.add(t, n);
  const fake = (vendor) => ({ command: process.execPath, prefixArgs: [FAKE_CLI, '--vendor', vendor], extraArgs: [] });
  const team = normalizeTeam({
    lead: 'auto',
    members: [
      { name: 'claude-a', tool: 'claude', model: 'opus', roles: ['design', 'review'], accounts: ['work', 'personal'] },
      { name: 'gem-1', tool: 'agy', model: 'pro', roles: ['build'], accounts: ['personal'] },
      { name: 'codex-1', tool: 'codex', roles: ['testing'], accounts: ['personal'] },
      { name: 'open-1', tool: 'opencode', roles: ['research', 'docs'], accounts: ['free'] },
    ],
  });
  return {
    accounts,
    team,
    tools: { claude: fake('claude'), agy: fake('agy'), codex: fake('codex'), opencode: fake('opencode') },
    extraEnv: { FAKE_DELAY: process.env.FAKE_DELAY ?? '60', FAKE_LIMIT_ACCOUNT: 'work', FAKE_LIMIT_PHASE: 'work', FAKE_PROPOSE: 'codex-1', FAKE_VOTE: '*=claude-a', FAKE_SIZE: 'large', FAKE_OBJECT: 'codex-1' },
  };
}

function printAccounts(accounts) {
  const list = accounts.list();
  if (!list.length) return console.log('No accounts registered. Set up with gathercode init, or: gathercode account add claude work');
  const now = Date.now();
  for (const a of list) console.log(`${a.tool.padEnd(9)} ${a.name.padEnd(12)} ${(a.limitedUntil && a.limitedUntil > now ? `out of usage (resumes ${hhmm(a.limitedUntil)})` : 'available').padEnd(30)} share ${accounts.shareOf(a)}  ${a.dir}${a.system ? '  (your own login)' : ''}`);
}

async function accountCmd(args, o = {}) {
  const [sub, tool, name] = args;
  const accounts = new AccountStore();
  if (!sub || sub === 'list') return printAccounts(accounts);
  if (sub === 'add' || sub === 'login') {
    if (!TOOLS[tool] || !name) throw new Error(`Usage: gathercode account ${sub} <${Object.keys(TOOLS).join('|')}> <name>`);
    if (sub === 'login' && !accounts.get(tool, name)) throw new Error(`No such account: ${tool} ${name} (register it with gathercode account add ${tool} ${name})`);
    if (sub === 'add' && o.system) {
      const a = accounts.add(tool, name, { system: true });
      const empty = !fs.existsSync(a.dir) || !fs.readdirSync(a.dir).length;
      console.log(`Registered ${tool} account "${name}": it uses your own ${getTool(tool).label} login and setup (${a.dir}).`);
      if (empty) console.log(`Nothing is there yet. Sign in with: gathercode account login ${tool} ${name}`);
      return;
    }
    if (!accounts.get(tool, name)) accounts.add(tool, name);
    const cfg = loadConfig({ workspace: process.cwd() });
    const problem = o.sandbox ? sandboxProblem() : null;
    if (problem) throw new Error(problem);
    const r = await loginAccount({ tool, name, accounts, toolCfgs: cfg.tools, sandbox: o.sandbox ? cfg.sandbox : null });
    if (!r.ok) console.log(`\nThe sign-in program did not exit cleanly (${r.error ?? `exit ${r.code}`}). Try again later: gathercode account login ${tool} ${name}`);
    else console.log(sub === 'add' ? `\nRegistered ${tool} account "${name}".` : `\nSigned in to ${tool} account "${name}".`);
    return;
  }
  if (sub === 'set') {
    const m = /^share=(\d+)$/.exec(args[3] ?? '');
    if (!accounts.get(tool, name) || !m) throw new Error('Usage: gathercode account set <tool> <name> share=<members at once>');
    accounts.setShare(tool, name, Number(m[1]));
    return console.log(`${tool} account ${name} may now be used by ${m[1]} member${m[1] === '1' ? '' : 's'} at once.`);
  }
  if (sub === 'remove') {
    const a = accounts.get(tool, name);
    console.log(accounts.remove(tool, name) ? `Removed ${tool} account ${name} from the list (${a.system ? `your own ${tool} login is untouched` : 'its sign-in folder is kept'}).` : `No such account: ${tool} ${name}`);
    return;
  }
  throw new Error(`Unknown account command: ${sub}`);
}

// One readline per question, so a tool's own sign-in can take over the terminal in between.
// Without a terminal (answers piped in), stdin is read once and handed out line by line.
let piped = null;
async function ask(question) {
  if (!process.stdin.isTTY) {
    piped ??= (async () => {
      let text = '';
      for await (const chunk of process.stdin) text += chunk;
      return text.split(/\r?\n/);
    })();
    const answer = (await piped).shift() ?? '';
    process.stdout.write(`${question}${answer}\n`);
    return answer;
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on('SIGINT', () => process.exit(130));
    rl.on('close', () => answered || resolve(''));
    rl.question(question, (a) => {
      answered = true;
      rl.close();
      resolve(a);
    });
  });
}

// → true when trusted (or nothing to trust). Without a terminal, only gathercode trust asks.
async function askTrust(workspace) {
  const t = trustState(workspace);
  if (t.trusted) return true;
  console.log(`This project has its own MCP servers, hooks or plugins that members' CLIs would run:\n${formatRunnables(t.items)}\n`);
  const a = (await ask('Trust this project and let members run them? [y/N] ')).trim().toLowerCase();
  if (a === 'y' || a === 'yes') {
    trustProject(workspace);
    console.log('Trusted. If any of them changes, you will be asked again. (Take it back: gathercode trust remove)\n');
    return true;
  }
  console.log('Members will run without them. (Change your mind: gathercode trust)\n');
  return false;
}

// gathercode trust [remove]
async function trustCmd(workspace, sub) {
  if (sub === 'remove') return console.log(forgetProject(workspace) ? `${workspace} is no longer trusted: members run without its own MCP servers, hooks and plugins.` : `${workspace} was not trusted.`);
  if (sub) throw new Error('Usage: gathercode trust [remove]');
  const t = trustState(workspace);
  if (!t.items.length) return console.log('This project has no MCP servers, hooks or plugins of its own: there is nothing to trust.');
  if (t.explicit) return console.log(`You trust this project. Members may run:\n${formatRunnables(t.items)}\n(Take it back: gathercode trust remove)`);
  await askTrust(workspace);
}

// gathercode role list | show <name> | add <name> "description" [--global] | remove <name> [--global]
function roleCmd(args, workspace, o) {
  const [sub = 'list', name, ...words] = args;
  const where = { list: null, you: 'yours', project: 'this project', 'built-in': 'built-in' };
  if (sub === 'list') {
    const roles = [...loadRoles({ root: workspace }).values()];
    const w = Math.max(...roles.map((r) => r.name.length));
    for (const r of roles) console.log(`${r.name.padEnd(w)}  ${r.description || '(no description)'}  (${where[r.source]})`);
    return console.log('\nGive members roles in .gathercode/team.json or with /team set <name> roles=a,b. Make your own: gathercode role add <name> "what it does"');
  }
  if (sub === 'show') {
    const r = loadRoles({ root: workspace }).get(String(name ?? '').toLowerCase());
    if (!r) throw new Error(`No role called ${name} (see gathercode role list).`);
    return console.log(`${r.name} (${where[r.source]}${r.file ? `: ${r.file}` : ''})\n${r.description}\n\n${r.instructions || '(no instructions)'}`);
  }
  if (sub === 'add') {
    const description = words.join(' ').trim();
    if (!name || !description) throw new Error('Usage: gathercode role add <name> "what someone in this role does" [--global]');
    const file = writeRole({ root: workspace, name, description, global: !!o.global });
    return console.log(`Made the role ${name.toLowerCase()} ${o.global ? 'for all your projects' : 'for this project'}: ${file}\nWrite in that file, under the description, how someone in this role should work. Members with this role get all of it.`);
  }
  if (sub === 'remove') {
    if (removeRole({ root: workspace, name, global: !!o.global })) return console.log(`Removed the role ${name}${o.global ? ' from your roles' : ' from this project'}.`);
    if (BUILTIN_ROLES[String(name ?? '').toLowerCase()]) throw new Error(`${name} is built in and cannot be removed. To change it, make your own with the same name: gathercode role add ${name} "..."`);
    throw new Error(`No ${o.global ? 'role of yours' : 'role in this project'} called ${name}${o.global ? '' : ' (yours are removed with --global)'}.`);
  }
  throw new Error('Usage: gathercode role list | show <name> | add <name> "description" [--global] | remove <name> [--global]');
}

// /doctor, /skills and /trust inside the UI
function uiChecks(workspace, cfg, o = {}) {
  return {
    heldBack: cfg.heldBack ?? [],
    doctor: async () => {
      const sandboxed = o.sandbox || loadTeam(workspace)?.sandbox === true;
      return formatDoctor(await runDoctor({ accounts: new AccountStore(), toolCfgs: cfg.tools, workspace, skills: cfg.skills, personalSetup: cfg.personalSetup, sandbox: sandboxed ? cfg.sandbox : null }));
    },
    skills: () => (cfg.skills?.enabled === false ? 'Skill sharing is off (skills.enabled is false in config.json).' : formatSkills(findSkills(workspace, cfg.skills))),
  };
}

function initCmd(workspace, accounts = new AccountStore()) {
  const toolCfgs = loadConfig({ workspace }).tools;
  return runWizard({ accounts, toolCfgs, workspace, ask, login: ({ tool, name }) => loginAccount({ tool, name, accounts, toolCfgs }) });
}

function teamCmd(args, workspace) {
  const accounts = new AccountStore();
  const file = teamFile(workspace);
  let team = loadTeam(workspace);
  if (args[0] === 'init') {
    if (team) return console.log(`A team file already exists: ${file}`);
    team = defaultTeam(accounts);
    if (!team.members.length) throw new Error('No accounts registered. First run: gathercode init');
    saveTeam(workspace, team);
    console.log(`Wrote a default team: ${file}`);
  }
  const shown = team ?? defaultTeam(accounts);
  console.log(team ? `Team file: ${file}` : `No team file, so each registered account becomes one member (roles: auto). To change that: gathercode team init, then edit ${file}, or use /team in the UI`);
  console.log(`Lead: ${shown.lead} · max parallel ${shown.maxParallel} · plan approval ${shown.approvePlan ? 'on' : 'off'}`);
  for (const m of shown.members) console.log(`- ${m.name}: ${m.tool}${m.model ? `/${m.model}` : ''} · roles ${m.roles === 'auto' ? 'auto' : m.roles.join(',')} · accounts ${m.accounts.join(' → ')} · permission ${m.permission}`);
  const v = validateTeam(shown, { accounts });
  for (const e of v.errors) console.log(`✗ ${e}`);
  for (const w of v.warnings) console.log(`⚠ ${w}`);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) return console.log(HELP);
  if (o.version) return console.log(VERSION);
  const workspace = path.resolve(o.workspace ?? process.cwd());
  const [cmd, ...rest] = o.positional;
  if (cmd === 'account' || cmd === 'accounts') return accountCmd(rest, o);
  if (cmd === 'team') return teamCmd(rest, workspace);
  if (cmd === 'role' || cmd === 'roles') return roleCmd(rest, workspace, o);
  if (cmd === 'init') {
    const r = await initCmd(workspace);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'doctor') {
    const c = loadConfig({ workspace });
    const sandboxed = o.sandbox || loadTeam(workspace)?.sandbox === true;
    const r = await runDoctor({ accounts: new AccountStore(), toolCfgs: c.tools, workspace, live: !!o.live, skills: c.skills, personalSetup: c.personalSetup, sandbox: sandboxed ? c.sandbox : null });
    console.log(formatDoctor(r));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'trust') return trustCmd(workspace, rest[0]);
  if (cmd === 'skills') {
    const c = loadConfig({ workspace });
    if (c.skills.enabled === false) return console.log('Skill sharing is off (skills.enabled is false in config.json).');
    return console.log(formatSkills(findSkills(workspace, c.skills)));
  }
  if (cmd === 'sessions') {
    const list = listSessions(workspace);
    const known = new Set(list.map((s) => s.id));
    const starting = runningIds(workspace).filter((id) => !known.has(id));
    if (!list.length && !starting.length) return console.log('No saved sessions in this folder.');
    for (const id of starting) console.log(`${id}  ${'starting'.padEnd(17)} ${hhmm(readServeInfo(sessionDirFor(workspace, id)).startedAt)}  ${String(readServeInfo(sessionDirFor(workspace, id)).task).slice(0, 60)}  · running in the background`);
    for (const s of list) console.log(`${s.id}  ${s.phase.padEnd(17)} ${hhmm(s.updatedAt)}  ${String(s.task).slice(0, 60)}${runningInfo(workspace, s.id) ? '  · running in the background' : ''}`);
    return;
  }
  if (cmd === 'merge') return mergeCmd(workspace, rest[0], o);
  if (cmd === 'clean') {
    if (o.force && !rest[0]) throw new Error('--force removes work that is not merged, so name the session: gathercode clean <session> --force');
    const r = await cleanSessions(workspace, { id: rest[0] ?? null, force: !!o.force, dryRun: !!o.dryRun });
    console.log(formatClean(r, { dryRun: !!o.dryRun }));
    if (rest[0] && !r.removed.length) process.exitCode = 1;
    return;
  }
  if (cmd === '__serve') return serveChild();
  if (cmd === 'attach') return attachCmd(workspace, rest[0], o);
  if (cmd === 'stop') return stopCmd(workspace, rest[0]);
  // a project's own MCP servers, hooks and plugins: ask before a run you are watching
  if (!o.mock && !o.headless && cmd !== 'queue' && process.stdin.isTTY && process.stdout.isTTY) await askTrust(workspace);
  const cfg = loadConfig({ workspace });
  for (const k of cfg.ignored) console.error(`gathercode: ignoring ${k} in this project's .gathercode/config.json (set it in ~/.gathercode/config.json instead).`);
  if (cmd === 'queue') return queueCmd(rest, o, workspace, cfg);
  if (cmd === 'sandbox') return sandboxCmd(rest, cfg);
  if (cmd === 'compare') {
    o.compare = true;
    o.positional = rest;
  }
  if (cmd === 'serve') return serveCmd(rest, o, workspace, cfg);
  if (o.headless) return headlessCmd(o, workspace, cfg);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('The GatherCode UI needs an interactive terminal (TTY). Without one, use gathercode --headless "task".');

  const s = await teamSetup(o, workspace, cfg, { interactive: true });
  if (!s) return;
  const { accounts, team, tools, root } = s;
  let sessionId = o.resume === true ? listSessions(root)[0]?.id : o.resume || newSessionId();
  if (o.resume && !sessionId) throw new Error('No session to resume (see gathercode sessions).');
  const hub = new EventHub({ logFile: path.join(sessionDirFor(root, sessionId), 'events.jsonl') });
  const common = engineOptions(s, cfg, o, hub);
  let engine = o.resume ? null : new TeamEngine({ ...common, id: sessionId, task: o.positional.join(' ').trim(), team });
  if (o.resume) engine = await TeamEngine.resume({ ...common, sessionId });

  const store = createStore(hub, { engine });
  const nextTask = o.resume ? o.positional.join(' ').trim() : '';
  attachNotifier(hub, createNotifier(cfg.notify, { meta: { session: sessionId }, onError: (text) => store.dispatch({ type: 'ui/notice', level: 'warn', text }) }));
  const termsAccepted = o.mock || fs.existsSync(termsFile());
  const start = (eng) => {
    eng.start().catch(() => {});
  };
  const tui = runTui({
    mouse: o.mouse !== false && process.env.GATHERCODE_MOUSE !== '0',
    engine,
    store,
    cmdCtx: { accounts, team, saveTeam: (t) => (o.mock ? null : saveTeam(workspace, t)), listSessions: () => listSessions(root), tools, root, ...uiChecks(root, cfg, o) },
    startTask: (text) => {
      engine.task = text;
      start(engine);
    },
    resume: async (id) => {
      const cur = tui.actions.engine();
      if (id && id !== cur.id) return store.dispatch({ type: 'ui/notice', level: 'warn', text: `To open another session, quit and run gathercode --resume ${id}.` });
      if (!['stopped', 'error', 'paused'].includes(cur.state.phase)) return store.dispatch({ type: 'ui/notice', text: 'This session is still running.' });
      if (cur.state.phase === 'paused') return cur.unpause();
      await cur.close();
      const next = await TeamEngine.resume({ ...common, sessionId: cur.id });
      engine = next;
      tui.actions.setEngine(next);
    },
    onQuit: async () => {
      await tui.actions.engine()?.close();
      hub.close();
    },
  });
  installSignalHandlers(async () => {
    tui.unmount();
    await tui.actions.engine()?.close();
    hub.close();
  });
  // A task given on the command line waits until the terms notice is accepted.
  const startNow = !o.resume && !!engine.task;
  tui.actions.acceptTerms = () => {
    if (!o.mock) acceptTerms();
    if (startNow && !termsAccepted) start(engine);
  };
  if (!termsAccepted) store.dispatch({ type: 'ui/terms', text: TERMS });
  if (o.mock) store.dispatch({ type: 'ui/notice', text: 'Demo mode: running fake CLIs. The claude "work" account is rigged to run out of usage mid-task.' });
  if (nextTask) nextRequest(engine, nextTask);
  if (startNow && termsAccepted) start(engine);
  else if (!o.resume) store.dispatch({ type: 'ui/notice', text: `${team.members.length} member${team.members.length === 1 ? '' : 's'} ready. Describe the task and press Enter (e.g. add a login page)` });
  await tui.done;
  console.log(goodbye(engine, root, o));
  process.exit(0);
}

// The UI is gone from the screen: where the work is and how to go on.
function goodbye(engine, root, o) {
  if (!engine.ws || o.mock) return 'Bye.';
  const id = engine.id;
  if (!engine.hasResult) return `Session ${id} is not finished. Go on with: gathercode --resume ${id}`;
  if (engine.ws.mode !== 'git') return `Session ${id} is done; the result is in ${root}. Go on with: gathercode --resume ${id}`;
  return `Session ${id} is done; ${engine.merged ? `the result is in ${engine.merged.into}` : `the result is on ${resultBranch(id)}. Bring it into your branch with: gathercode merge ${id}`}\nGo on with: gathercode --resume ${id}`;
}

// gathercode --resume <id> "task": the next request for a session that has its result
function nextRequest(engine, text) {
  if (engine.state.phase !== 'done') throw new Error(`Session ${engine.id} is not finished (${engine.state.phase}), so it cannot take the next request yet. Resume it without a task first.`);
  engine.userMessage(text);
}

const termsFile = () => path.join(gathercodeHome(), 'accepted-terms');
function acceptTerms() {
  fs.mkdirSync(path.dirname(termsFile()), { recursive: true });
  fs.writeFileSync(termsFile(), new Date().toISOString());
}
// Without the UI the notice cannot be shown as a window: accept it with --accept-terms once.
function termsOk(o) {
  if (o.mock || fs.existsSync(termsFile())) return true;
  console.log(`${TERMS}\n`);
  if (o.acceptTerms) {
    acceptTerms();
    return true;
  }
  console.log('Run again with --accept-terms to accept this notice, or open gathercode once in a terminal.');
  process.exitCode = 1;
  return false;
}

// The team for this folder (or the demo team). → { accounts, team, tools, extraEnv, root } or null
async function teamSetup(o, workspace, cfg, { interactive }) {
  let accounts;
  let team;
  let tools;
  let extraEnv = {};
  let root = workspace;
  if (o.mock) {
    ({ accounts, team, tools, extraEnv } = mockSetup());
    root = o.workspace ? workspace : demoRepo();
  } else {
    accounts = new AccountStore();
    if (!accounts.list().length && !o.resume) {
      if (!interactive) throw new Error('No accounts yet. Set up first with gathercode init.');
      console.log('No accounts yet, so let us set things up first.\n');
      if (!(await initCmd(workspace, accounts)).ok) return null;
      console.log('');
    }
    team = loadTeam(workspace) ?? defaultTeam(accounts);
    tools = cfg.tools;
    if (!team.members.length) throw new Error('The team has no members. Run gathercode init to add accounts, or gathercode account add <tool> <name>. (To try it out without accounts: gathercode --mock)');
  }
  if (o.yolo) team = { ...team, members: team.members.map((m) => ({ ...m, permission: 'yolo' })) };
  if (!o.approve) team = { ...team, approvePlan: false };
  if (o.planning) team = { ...team, planning: o.planning };
  if (o.sandbox) team = { ...team, sandbox: true };
  return { accounts, team, tools, extraEnv, root };
}

const engineOptions = (s, cfg, o, hub, extra = {}) => ({
  accounts: s.accounts,
  hub,
  root: s.root,
  tools: s.tools,
  extraEnv: s.extraEnv,
  language: cfg.language,
  timeoutMin: cfg.turnTimeoutMin,
  mcpServers: cfg.mcpServers,
  skills: cfg.skills,
  personalSetup: o.mock ? false : cfg.personalSetup,
  compare: !!o.compare,
  sandbox: cfg.sandbox,
  ...extra,
});

// gathercode sandbox build | check
async function sandboxCmd(args, cfg) {
  const [sub] = args;
  const sb = cfg.sandbox;
  if (sub === 'build') {
    const problem = sandboxProblem();
    if (problem) throw new Error(problem);
    if (!buildImage(sb)) {
      process.exitCode = 1;
      return console.log(`\nThe build failed (see above). Is ${sb.runtime} running? Check with: ${sb.runtime} info`);
    }
    return console.log(`\nBuilt ${sb.image}. Run a team in it: gathercode --sandbox "task" (or "sandbox": true in .gathercode/team.json).`);
  }
  if (sub && sub !== 'check') throw new Error('Usage: gathercode sandbox build | check');
  const used = [...new Set(new AccountStore().list().map((a) => a.tool))].filter((t) => TOOLS[t]);
  const items = sandboxChecks(sb, used, { labels: Object.fromEntries(used.map((t) => [t, getTool(t).label])) }).map((i) => ({ section: 'Sandbox', ...i }));
  const ok = !items.some((i) => i.level === 'fail');
  if (ok) console.log(`${sb.image} is ready.`);
  console.log(formatDoctor({ items, ok }));
  if (!ok) process.exitCode = 1;
}

// gathercode --headless "task" (or --headless --resume [id])
async function headlessCmd(o, workspace, cfg) {
  if (!termsOk(o)) return;
  const task = o.positional.join(' ').trim();
  if (!task && !o.resume) throw new Error('Give the task: gathercode --headless "add a login page"');
  const s = await teamSetup(o, workspace, cfg, { interactive: false });
  const sessionId = o.resume === true ? listSessions(s.root)[0]?.id : o.resume || newSessionId();
  if (o.resume && !sessionId) throw new Error('No session to resume (see gathercode sessions).');
  const hub = new EventHub({ logFile: path.join(sessionDirFor(s.root, sessionId), 'events.jsonl') });
  attachNotifier(hub, createNotifier(cfg.notify, { meta: { session: sessionId, task }, onError: (w) => console.log(`! ${w}`) }));
  headlessLog(hub);
  console.log(`GatherCode ${VERSION} · session ${sessionId} · ${s.root}`);
  const common = engineOptions(s, cfg, o, hub, { unattended: true });
  const team = { ...s.team, approvePlan: false };
  const engine = o.resume ? await TeamEngine.resume({ ...common, sessionId }) : new TeamEngine({ ...common, id: sessionId, task, team });
  installSignalHandlers(async () => {
    await engine.close();
    hub.close();
  });
  if (o.resume && task) nextRequest(engine, task);
  const st = o.resume ? await engine.settled() : await engine.start();
  await engine.close();
  hub.close();
  if (st.phase !== 'done') {
    console.log(`Session ${sessionId} ended ${st.phase}${st.error ? `: ${st.error}` : ''}. Continue with: gathercode --resume ${sessionId}`);
    process.exitCode = 1;
  }
}

// gathercode queue add|list|remove|clear|run
async function queueCmd(args, o, workspace, cfg) {
  const [sub = 'list', ...words] = args;
  if (sub === 'list') return console.log(formatQueue(loadQueue(workspace).items));
  if (sub === 'add') {
    const item = addToQueue(workspace, words.join(' '));
    return console.log(`Queued ${item.id}: ${item.task}\nRun the queue with: gathercode queue run`);
  }
  if (sub === 'remove') return console.log(removeFromQueue(workspace, words[0]) ? `Removed ${words[0]}.` : `No queued task ${words[0] ?? ''} (see gathercode queue list).`);
  if (sub === 'clear') return console.log(`Removed ${clearFinished(workspace)} finished task(s).`);
  if (sub !== 'run') throw new Error(`Unknown queue command: ${sub} (add, list, remove, clear, run)`);
  if (!termsOk(o)) return;
  const s = await teamSetup(o, workspace, cfg, { interactive: false });
  const notifier = createNotifier(cfg.notify, { meta: { queue: true }, onError: (w) => console.log(`! ${w}`) });
  let current = null;
  installSignalHandlers(async () => {
    await current?.engine.close();
    current?.hub.close();
  });
  const r = await runQueue({
    workspace,
    notifier,
    makeRun: (item) => {
      const id = newSessionId();
      const hub = new EventHub({ logFile: path.join(sessionDirFor(s.root, id), 'events.jsonl') });
      attachNotifier(hub, createNotifier({ ...cfg.notify, events: (cfg.notify.events ?? []).filter((e) => e !== 'done') }, { meta: { session: id, task: item.task } }));
      const engine = new TeamEngine({ ...engineOptions(s, cfg, o, hub, { unattended: true }), id, task: item.task, team: { ...s.team, approvePlan: false } });
      current = { engine, hub };
      return { engine, hub };
    },
  });
  current?.hub.close();
  if (r.items.some((i) => i.status !== 'done')) process.exitCode = 1;
}

// ---- background runs: serve / attach / stop ---------------------------------------------------
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

// serve.json of a session whose serving process is still there (a stale one is removed).
function runningInfo(root, id) {
  const dir = sessionDirFor(root, id);
  const info = readServeInfo(dir);
  if (!info) return null;
  if (alive(info.pid)) return info;
  fs.rmSync(serveFile(dir), { force: true });
  return null;
}

// Sessions with a live serving process, newest first (also ones that have not saved their state yet).
function runningIds(root) {
  const base = path.join(root, '.gathercode', 'sessions');
  let ids = [];
  try {
    ids = fs.readdirSync(base).filter((id) => fs.existsSync(serveFile(path.join(base, id))));
  } catch {
    return [];
  }
  return ids.filter((id) => runningInfo(root, id)).sort((a, b) => (readServeInfo(sessionDirFor(root, b))?.startedAt ?? 0) - (readServeInfo(sessionDirFor(root, a))?.startedAt ?? 0));
}

function findRunning(root, id) {
  if (id) return { id, info: runningInfo(root, id) };
  const latest = runningIds(root)[0] ?? null;
  return { id: latest, info: latest ? runningInfo(root, latest) : null };
}

// gathercode serve [-d] "task" | serve --resume [id]: start the serving process, then open the UI on it.
async function serveCmd(args, o, workspace, cfg) {
  if (!termsOk(o)) return;
  const task = args.join(' ').trim();
  if (!task && !o.resume) throw new Error('Give the task: gathercode serve "add a login page"');
  const s = await teamSetup(o, workspace, cfg, { interactive: false });
  const id = o.resume === true ? listSessions(s.root)[0]?.id : o.resume || newSessionId();
  if (o.resume && !id) throw new Error('No session to resume (see gathercode sessions).');
  if (runningInfo(s.root, id)) throw new Error(`Session ${id} is already running in the background: gathercode attach ${id}`);
  const saved = (() => {
    try {
      return o.resume ? loadState(s.root, id) : null;
    } catch {
      return null; // the background process says what is wrong with it
    }
  })();
  const sandboxed = s.team.sandbox || saved?.team?.sandbox;
  const problem = sandboxed ? sandboxProblem() ?? sandboxReady(cfg.sandbox) : null; // say so here, not in the background
  if (problem) throw new Error(problem);
  const dir = sessionDirFor(s.root, id);
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, 'serve.log');
  const fd = fs.openSync(logFile, 'a');
  const spec = { id, workspace: s.root, task, resume: !!o.resume, mock: !!o.mock, yolo: !!o.yolo, approve: o.approve, planning: o.planning ?? null, compare: !!o.compare, sandbox: !!o.sandbox };
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '__serve'], {
    cwd: s.root,
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
    env: { ...process.env, GC_SERVE_SPEC: JSON.stringify(spec) },
  });
  fs.closeSync(fd);
  let exited = null;
  child.on('exit', (code) => (exited = code));
  child.unref();
  for (let i = 0; i < 300 && exited === null && !runningInfo(s.root, id); i++) await new Promise((r) => setTimeout(r, 100));
  if (!runningInfo(s.root, id)) {
    const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-8).join('\n') : '';
    throw new Error(`The background run did not start${exited !== null ? ` (exit ${exited})` : ''}.${tail ? `\n${tail}` : ''}`);
  }
  if (o.detach || !process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(`Running in the background: session ${id}\n  open the UI:  gathercode attach ${id}\n  progress:     gathercode attach ${id} --log\n  stop it:      gathercode stop ${id}\n  log:          ${logFile}`);
    return;
  }
  return attachCmd(s.root, id, o);
}

// The serving process (started by serveCmd, detached, output in serve.log).
async function serveChild() {
  const spec = JSON.parse(process.env.GC_SERVE_SPEC ?? 'null');
  if (!spec) throw new Error('__serve is started by gathercode serve.');
  delete process.env.GC_SERVE_SPEC;
  const o = { positional: [], approve: spec.approve !== false, mock: spec.mock, yolo: spec.yolo, planning: spec.planning ?? undefined, compare: spec.compare, sandbox: spec.sandbox, resume: spec.resume ? spec.id : undefined, workspace: spec.workspace };
  const cfg = loadConfig({ workspace: spec.workspace });
  const s = await teamSetup(o, spec.workspace, cfg, { interactive: false });
  const dir = sessionDirFor(s.root, spec.id);
  const hub = new EventHub({ logFile: path.join(dir, 'events.jsonl') });
  attachNotifier(hub, createNotifier(cfg.notify, { meta: { session: spec.id, task: spec.task }, onError: (w) => console.log(`! ${w}`) }));
  hub.subscribe((e) => e.type === 'approval_needed' && console.log(`? The plan waits for your approval: gathercode attach ${spec.id}`));
  headlessLog(hub);
  console.log(`GatherCode ${VERSION} · serving session ${spec.id} (pid ${process.pid}) · ${s.root}`);
  const common = engineOptions(s, cfg, o, hub);
  const engine = spec.resume ? await TeamEngine.resume({ ...common, sessionId: spec.id }) : new TeamEngine({ ...common, id: spec.id, task: spec.task, team: s.team });
  let server = null;
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await server?.close();
    await server?.engine().close();
    hub.close();
    console.log('Background run finished; serving process exits.');
    process.exit(0);
  };
  server = await startServeServer({
    engine,
    hub,
    dir,
    lingerMs: Number(process.env.GC_SERVE_LINGER_MS) || 5000,
    onIdle: shutdown,
    onResume: async (cur) => {
      await cur.close();
      return TeamEngine.resume({ ...common, sessionId: spec.id });
    },
  });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, shutdown);
  if (!spec.resume) engine.start().catch(() => {});
}

// gathercode attach [id] [--log]
async function attachCmd(root, idArg, o) {
  const { id, info } = findRunning(root, idArg);
  if (!info) {
    const st = idArg ? listSessions(root).find((x) => x.id === idArg) : null;
    if (st) return console.log(`Session ${idArg} is not running in the background (it is ${st.phase}). Continue it with: gathercode serve --resume ${idArg}`);
    return console.log(idArg ? `No session ${idArg} in this folder.` : 'No session is running in the background in this folder (see gathercode sessions).');
  }
  const c = await connectSession(info);
  if (o.log || !process.stdin.isTTY || !process.stdout.isTTY) {
    const offLog = headlessLog(c.hub, console.log, { replay: true });
    let off = () => {};
    await new Promise((resolve) => {
      const check = () => ['done', 'error', 'stopped'].includes(c.engine.state.phase) && resolve();
      off = c.hub.subscribe(check);
      check();
      c.closed.then(resolve);
      process.once('SIGINT', resolve);
    });
    off();
    offLog();
    c.close();
    return;
  }
  const cfg = loadConfig({ workspace: root });
  const store = createStore(c.hub, { engine: c.engine });
  const accounts = new AccountStore();
  const tui = runTui({
    mouse: o.mouse !== false && process.env.GATHERCODE_MOUSE !== '0',
    engine: c.engine,
    store,
    cmdCtx: { accounts, team: c.engine.team, saveTeam: (t) => saveTeam(root, t), listSessions: () => listSessions(root), tools: cfg.tools, root, ...uiChecks(root, cfg, o) },
    resume: async () => {
      const r = await c.engine.resume();
      if (r && !r.ok) store.dispatch({ type: 'ui/notice', text: r.error });
    },
    onQuit: async () => c.close(),
  });
  store.dispatch({ type: 'ui/notice', text: `Attached to session ${id}, running in the background. /quit leaves it running; /stop stops the team.` });
  c.closed.then(() => store.dispatch({ type: 'ui/notice', level: 'warn', text: 'The background run has ended (its process exited). /quit to leave.' }));
  installSignalHandlers(async () => {
    tui.unmount();
    c.close();
  });
  await tui.done;
  process.exit(0);
}

// gathercode merge [id]: by the process that has the session, or here when nobody has
async function mergeCmd(root, idArg, o) {
  const id = idArg ?? listSessions(root).find((s) => s.phase === 'done')?.id;
  if (!id) throw new Error('No finished session in this folder (see gathercode sessions).');
  const info = runningInfo(root, id);
  let r;
  if (info) {
    const c = await connectSession(info);
    r = await c.engine.mergeResult({ squash: !!o.squash });
    c.close();
  } else r = await mergeSession(root, id, { squash: !!o.squash });
  console.log(r.text);
  if (!r.ok) process.exitCode = 1;
}

// gathercode stop [id]
async function stopCmd(root, idArg) {
  const { id, info } = findRunning(root, idArg);
  if (!info) return console.log(idArg ? `Session ${idArg} is not running in the background.` : 'No session is running in the background in this folder.');
  const c = await connectSession(info);
  await c.engine.stop(null);
  c.close();
  console.log(`Stopped session ${id}. Continue it later with: gathercode serve --resume ${id}`);
}

main().catch((e) => {
  console.error(`gathercode: ${e.message}`);
  process.exit(1);
});
