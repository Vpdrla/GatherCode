import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import stripAnsi from 'strip-ansi';
import { html, paneStyle } from '../src/tui/components.js';
import { App } from '../src/tui/app.js';
import { createStore } from '../src/tui/store.js';
import { applyKey } from '../src/tui/input.js';
import { MemoryHub } from './helpers.js';

const TEAM = { lead: 'auto', members: [
  { name: 'cl', tool: 'claude', accounts: ['main', 'backup'], roles: ['design', 'review'], model: 'opus' },
  { name: 'ag', tool: 'agy', accounts: ['personal'], roles: 'auto', model: 'pro' },
  { name: 'cx', tool: 'codex', accounts: ['team'], roles: ['testing'] },
] };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function setup({ width = 100, height = 32, actions = {}, cmdCtx } = {}) {
  const hub = new MemoryHub();
  const calls = [];
  const engine = {
    task: 'login page',
    rawTeam: TEAM,
    state: { phase: 'running', lead: 'cl' },
    members: new Map(TEAM.members.map((m) => [m.name, {}])),
    userMessage: (text, to) => calls.push(['userMessage', text, to]),
    decidePermission: (id, d) => calls.push(['decidePermission', id, d]),
    approve: (fb) => calls.push(['approve', fb]),
    answer: (id, t) => calls.push(['answer', id, t]),
    stop: (n) => calls.push(['stop', n]),
    applyTeam: (t) => calls.push(['applyTeam', t]),
  };
  const store = createStore(hub, { engine });
  const ui = render(html`<${App} store=${store} engine=${engine} actions=${actions} cmdCtx=${cmdCtx} width=${width} height=${height} />`);
  return { hub, store, engine, calls, ui };
}

const frame = (ui) => stripAnsi(ui.lastFrame() ?? '');

test('applyKey edits the input line', () => {
  const k = (o = {}) => ({ return: false, backspace: false, delete: false, ctrl: false, meta: false, ...o });
  assert.deepEqual(applyKey('ab', 'c', k()), { value: 'abc' });
  assert.deepEqual(applyKey('漢字', '', k({ backspace: true })), { value: '漢' });
  assert.deepEqual(applyKey('abc', '', k({ delete: true })), { value: 'ab' });
  assert.deepEqual(applyKey('hello world', 'w', k({ ctrl: true })), { value: 'hello ' });
  assert.deepEqual(applyKey('hello', 'u', k({ ctrl: true })), { value: '' });
  assert.deepEqual(applyKey('hi', '', k({ return: true })), { value: '', submit: 'hi' });
  assert.deepEqual(applyKey('', 'line1\r\nline2', k()), { value: 'line1 line2' });
  assert.deepEqual(applyKey('a', 'x', k({ ctrl: true })), { value: 'a' });
});

test('panes show each member\'s status, tool and account', async () => {
  const { hub, ui } = setup({ width: 140 });
  hub.emit({ type: 'lead', member: 'cl', reason: 'votes' });
  hub.emit({ type: 'turn_start', member: 'cl', turn: 1, label: 'work' });
  hub.emit({ type: 'text', member: 'cl', text: 'Building the login form' });
  hub.emit({ type: 'account_switched', member: 'ag', from: 'personal', to: 'spare', carried: 'summary' });
  hub.emit({ type: 'member_exhausted', member: 'cx', resetAt: Date.now() + 3600e3 });
  hub.emit({ type: 'plan_final', plan: { stages: [{ id: 's1', name: 'Build', goal: '' }], tasks: [{ id: 't1', title: 'Design the API', owner: 'cl', status: 'in_progress', depends_on: [], stage: 's1' }] }, dissent: [] });
  await tick();
  const f = frame(ui);
  assert.match(f, /cl ★ ◐ working on tasks/);
  assert.match(f, /ag ○ idle\s+Antigravity\/pro/);
  assert.match(f, /cx ⏸ out of usage until \d\d:\d\d/);
  assert.doesNotMatch(f, /design, review ·/, 'the small panes leave roles out');
  assert.match(f, /Building the login form/);
  assert.match(f, /◐ t1 Design the API \(cl\)/);
  assert.match(f, /personal → spare/);
  ui.stdin.write('\x07'); // one member large: the full header, roles included
  await tick();
  assert.match(frame(ui), /design, review · Claude Code\/opus @main/);
  ui.unmount();
});

test('a narrow pane keeps its header on one line: the tool goes before the account does', async () => {
  const { hub, ui } = setup({ width: 100 });
  hub.emit({ type: 'account_switched', member: 'ag', from: 'personal', to: 'spare', carried: 'summary' });
  await tick();
  const f = frame(ui);
  assert.match(f, /ag ○ idle\s+@spare/);
  assert.match(f, /cx ○ idle\s+Codex @team/, 'a short tool name still fits');
  assert.doesNotMatch(f, /idle….*│/, 'nothing cut with …');
  ui.unmount();
});

test('typing @name routes to engine.userMessage', async () => {
  const { ui, calls } = setup();
  await tick();
  ui.stdin.write('@ag do the UI first');
  await tick();
  assert.match(frame(ui), /@ag do the UI first/);
  ui.stdin.write('\r');
  await tick();
  ui.stdin.write('add tests too');
  await tick();
  ui.stdin.write('\r');
  await tick();
  assert.deepEqual(calls, [['userMessage', 'do the UI first', 'ag'], ['userMessage', 'add tests too', null]]);
  ui.stdin.write('@zz hello');
  await tick();
  ui.stdin.write('\r');
  await tick();
  assert.match(frame(ui), /zz/);
  assert.equal(calls.length, 2);
  ui.unmount();
});

test('slash command output and Tab focus', async () => {
  const { ui, store } = setup();
  await tick();
  ui.stdin.write('/help');
  await tick();
  ui.stdin.write('\r');
  await tick();
  let f = frame(ui);
  assert.match(f, /\/team list\|add\|set\|remove/, 'multi-line output is shown in full, not cut to one chat row');
  assert.match(f, /more lines \(↓ or PgDn\)/);
  for (let i = 0; i < 12; i++) ui.stdin.write('\x1b[B');
  await tick();
  f = frame(ui);
  assert.match(f, /\/sessions/, 'long output scrolls');
  assert.match(f, /\/quit/);
  assert.match(f, /Enter or Esc to close/);
  ui.stdin.write('\r');
  await tick();
  f = frame(ui);
  assert.doesNotMatch(f, /Enter or Esc to close/);
  assert.match(f, /cl ★/, 'team panes are back');
  ui.stdin.write('\t');
  await tick();
  assert.equal(store.getState().focus, 'ag');
  ui.unmount();
});

test('roles changed in the UI stick, reach the engine and show on screen', async () => {
  const { AccountStore } = await import('../src/accounts.js');
  const { tmpDir } = await import('./helpers.js');
  const accounts = new AccountStore({ home: tmpDir() });
  for (const [t, n] of [['claude', 'main'], ['claude', 'backup'], ['agy', 'personal'], ['codex', 'team']]) accounts.add(t, n);
  const saved = [];
  const cmdCtx = { accounts, team: structuredClone(TEAM), saveTeam: (t) => saved.push(t), root: tmpDir() };
  const { ui, store, calls } = setup({ width: 160, height: 40, cmdCtx });
  await tick();
  const type = async (line) => {
    ui.stdin.write(line);
    await tick();
    ui.stdin.write('\r');
    await tick();
    ui.stdin.write('\x1b');
    await tick();
  };
  await type('/role give ag frontend');
  await type('/role give cx testing,security');
  assert.deepEqual(cmdCtx.team.members.map((m) => m.roles), [['design', 'review'], ['frontend'], ['testing', 'security']], 'the second change starts from the first');
  assert.deepEqual(saved.at(-1).members.find((m) => m.name === 'ag').roles, ['frontend']);
  assert.deepEqual(calls.filter((c) => c[0] === 'applyTeam').at(-1)[1].members.find((m) => m.name === 'cx').roles, ['testing', 'security']);
  assert.deepEqual(store.getState().members.ag.roles, ['frontend']);
  assert.deepEqual(store.getState().members.cx.roles, ['testing', 'security']);
  ui.unmount();
});

test('before a plan, the board lists the team and what each member does', async () => {
  const { ui } = setup({ width: 160, height: 40 });
  await tick();
  const f = frame(ui);
  assert.match(f, /Team/);
  assert.match(f, /cl ★ Claude Code: design, review/);
  assert.match(f, /ag Antigravity: auto \(the lead decides\)/);
  assert.match(f, /\/role give <member> <roles> to change/);
  ui.unmount();
});

test('the mouse wheel scrolls the chat or the pane under it; a click selects a pane', async () => {
  const { hub, ui, store } = setup({ width: 140, height: 40 });
  for (let i = 1; i <= 30; i++) hub.emit({ type: 'message', from: 'cl', to: 'ag', text: `note ${i}` });
  for (let i = 1; i <= 50; i++) hub.emit({ type: 'text', member: 'ag', text: `ag line ${i}` });
  await tick();
  const at = (re) => {
    const lines = frame(ui).split('\n');
    const y = lines.findIndex((l) => re.test(l));
    return { x: lines[y].search(re) + 1, y: y + 1 }; // the terminal counts from 1
  };
  const chat = at(/note 30/);
  ui.stdin.write(`\x1b[<64;5;${chat.y}M`); // wheel up over the chat
  await tick();
  assert.equal(store.getState().chatScroll, 1);
  assert.doesNotMatch(frame(ui), /note 30/);
  assert.match(frame(ui), /↓ 1 newer message/);
  assert.match(frame(ui), /note 29/);
  ui.stdin.write(`\x1b[<65;5;${chat.y}M`); // and back down
  await tick();
  assert.equal(store.getState().chatScroll, 0);
  assert.match(frame(ui), /note 30/);

  const pane = at(/ag line 50/);
  ui.stdin.write(`\x1b[<64;${pane.x};${pane.y}M`); // wheel up over ag's pane
  await tick();
  assert.equal(store.getState().members.ag.scroll, 3);
  assert.equal(store.getState().members.cl.scroll, 0, 'only the pane under the mouse');
  assert.equal(store.getState().focus, 'cl');
  ui.stdin.write(`\x1b[<0;${pane.x};${pane.y}M\x1b[<0;${pane.x};${pane.y}m`); // click
  await tick();
  assert.equal(store.getState().focus, 'ag');
  assert.doesNotMatch(frame(ui), /\[<\d/, 'mouse reports never reach the input line');

  ui.stdin.write('\x1b[5;2~'); // Shift+PgUp
  await tick();
  assert.equal(store.getState().chatScroll, 3);
  ui.unmount();
});

test('/chat shows the whole chat, newest first in view, and scrolls back', async () => {
  const { hub, ui } = setup({ width: 120, height: 32 });
  hub.emit({ type: 'message', from: 'cl', to: 'ag', text: `first ${'long '.repeat(60)}end-of-first` });
  for (let i = 2; i <= 40; i++) hub.emit({ type: 'message', from: 'cl', to: 'ag', text: `note ${i}` });
  await tick();
  ui.stdin.write('/chat');
  await tick();
  ui.stdin.write('\r');
  await tick();
  let f = frame(ui);
  assert.match(f, /note 40/, 'opens on the newest');
  assert.match(f, /Enter or Esc to close/);
  for (let i = 0; i < 6; i++) ui.stdin.write('\x1b[5~'); // PgUp
  await tick();
  f = frame(ui);
  const box = f.slice(0, f.indexOf('Enter or Esc to close')); // the /chat window, not the live chat below it
  assert.match(box, /end-of-first/, 'a long message is there in full, wrapped');
  assert.doesNotMatch(box, /note 40/);
  assert.match(box, /more lines \(↓ or PgDn\)/);
  ui.unmount();
});

test('renderApp takes the whole terminal and gives it back', async () => {
  const { renderApp, MOUSE_ON, MOUSE_OFF } = await import('../src/tui/app.js');
  const { Writable } = await import('node:stream');
  let out = '';
  const stdout = new Writable({ write(c, _e, cb) { out += c; cb(); } });
  Object.assign(stdout, { isTTY: true, columns: 100, rows: 30 });
  const hub = new MemoryHub();
  const engine = { task: 't', rawTeam: TEAM, state: { phase: 'running' }, members: new Map() };
  const ink = renderApp({ store: createStore(hub, { engine }), engine, actions: {}, cmdCtx: {}, stdout });
  await tick();
  assert.ok(out.includes('\x1b[?1049h'), 'the alternate screen: no earlier shell output above');
  assert.ok(out.includes(MOUSE_ON));
  ink.unmount();
  await tick();
  assert.ok(out.indexOf(MOUSE_OFF) > out.indexOf(MOUSE_ON), 'the mouse is given back');
  assert.ok(out.includes('\x1b[?1049l'), 'the shell screen comes back');
  out = '';
  const plain = renderApp({ store: createStore(new MemoryHub(), { engine }), engine, actions: {}, cmdCtx: {}, stdout, mouse: false });
  await tick();
  assert.ok(!out.includes(MOUSE_ON));
  plain.unmount();
});

test('permission overlay y calls decidePermission allow', async () => {
  const { hub, ui, calls } = setup();
  hub.emit({ type: 'permission_request', id: 'perm1', member: 'cl', toolName: 'Bash', input: { command: 'rm -rf build' } });
  await tick();
  const f = frame(ui);
  assert.match(f, /Permission request · cl/);
  assert.match(f, /Bash: rm -rf build/);
  ui.stdin.write('y');
  await tick();
  assert.deepEqual(calls, [['decidePermission', 'perm1', 'allow']]);
  hub.emit({ type: 'permission_decided', id: 'perm1', decision: 'allow' });
  hub.emit({ type: 'permission_request', id: 'perm2', member: 'ag', toolName: 'Edit', input: {} });
  await tick();
  ui.stdin.write('a');
  await tick();
  assert.deepEqual(calls.at(-1), ['decidePermission', 'perm2', 'allow_session']);
  ui.unmount();
});

test('approval Enter calls approve; typed text sends feedback', async () => {
  const { hub, ui, calls } = setup();
  const plan = { stages: [], tasks: [{ id: 't1', title: 'Design the API', owner: 'cl', status: 'pending', depends_on: [] }, { id: 't2', title: 'UI', owner: 'ag', status: 'pending', depends_on: ['t1'] }] };
  hub.emit({ type: 'engine_phase', phase: 'awaiting_approval' });
  hub.emit({ type: 'approval_needed', plan });
  await tick();
  const f = frame(ui);
  assert.match(f, /Approve the plan · 2 tasks/);
  assert.match(f, /t2 UI \(ag\) ← t1/);
  ui.stdin.write('add a testing task');
  await tick();
  ui.stdin.write('\r');
  await tick();
  ui.stdin.write('\r');
  await tick();
  assert.deepEqual(calls, [['approve', 'add a testing task'], ['approve', '']]);
  ui.unmount();
});

test('question overlay sends the typed answer', async () => {
  const { hub, ui, calls } = setup();
  hub.emit({ type: 'question', id: 'q1', from: 'cx', text: 'Which DB should we use?' });
  await tick();
  assert.match(frame(ui), /Question from cx/);
  ui.stdin.write('SQLite');
  await tick();
  ui.stdin.write('\r');
  await tick();
  assert.deepEqual(calls, [['answer', 'q1', 'SQLite']]);
  ui.unmount();
});

test('renders at 60 columns', async () => {
  const { hub, ui } = setup({ width: 60, height: 24 });
  hub.emit({ type: 'turn_start', member: 'cl', turn: 1, label: 'work' });
  hub.emit({ type: 'text', member: 'cl', text: '很长的一行 '.repeat(30) });
  hub.emit({ type: 'plan_final', plan: { stages: [], tasks: [{ id: 't1', title: 'とても長いタスク名 '.repeat(8), owner: 'cl', status: 'pending', depends_on: [] }] }, dissent: [] });
  hub.emit({ type: 'message', from: 'cl', to: 'ag', text: 'a long message '.repeat(30) });
  await tick();
  const f = frame(ui);
  assert.ok(f.length > 0);
  for (const line of f.split('\n')) assert.ok(stringWidth(line) <= 60, `line too wide (${stringWidth(line)}): ${line}`);
  assert.match(f, /Board/);
  ui.unmount();
});

test('team view shows every member in its own pane, grouped by tool', async () => {
  const { ui } = setup({ width: 140 });
  await tick();
  const f = frame(ui);
  for (const h of ['cl ★ ○ idle\\s+Claude Code', 'ag ○ idle\\s+Antigravity', 'cx ○ idle\\s+Codex']) assert.match(f, new RegExp(h));
  assert.match(f, /Board/, 'board stays visible on the right');
  assert.ok(f.indexOf('cl ★') < f.indexOf('ag ○') && f.indexOf('ag ○') < f.indexOf('cx ○'));
  for (const line of f.split('\n')) assert.ok(stringWidth(line) <= 140, `line too wide: ${line}`);
  ui.unmount();
});

test('panes follow tool order, not team order, and Ctrl+G opens one member large', async () => {
  const team = { members: [
    { name: 'g1', tool: 'agy', accounts: ['a'], roles: 'auto' },
    { name: 'c1', tool: 'claude', accounts: ['b'], roles: 'auto' },
    { name: 'c2', tool: 'claude', accounts: ['c'], roles: 'auto' },
  ] };
  const hub = new MemoryHub();
  const engine = { task: 't', rawTeam: team, state: { phase: 'running' }, members: new Map() };
  const store = createStore(hub, { engine });
  const ui = render(html`<${App} store=${store} engine=${engine} width=${100} height=${30} />`);
  await tick();
  let f = frame(ui);
  assert.ok(f.indexOf('c1 ○') < f.indexOf('c2 ○') && f.indexOf('c2 ○') < f.indexOf('g1 ○'), f);
  ui.stdin.write('\x07');
  await tick();
  assert.equal(store.getState().view, 'focus');
  f = frame(ui);
  assert.match(f, /c1 ○ idle\s+Claude Code/, 'the first pane (tool order) is selected');
  assert.doesNotMatch(f, /g1 ○ idle\s+Antigravity/);
  assert.match(f, /▸c1/, 'the member bar shows who is selected when one member is large');
  ui.stdin.write('\x07');
  await tick();
  assert.equal(store.getState().view, 'team');
  ui.unmount();
});

test('paneStyle uses the member color and marks the focused pane', () => {
  const st = paneStyle({ status: 'running' }, '#E07A4F', true);
  assert.equal(st.borderColor, '#E07A4F');
  assert.equal(st.borderStyle, 'double');
  assert.equal(paneStyle({ status: 'failed' }, '#E07A4F', false).borderStyle, 'round');
  assert.equal(paneStyle({ status: 'failed' }, '#E07A4F', false).borderColor, 'red');
});

test('runInteractive reports the exit code; loginAccount uses the account folder', async () => {
  const { runInteractive, loginAccount } = await import('../src/tui/run.js');
  assert.deepEqual(await runInteractive({ command: process.execPath, args: ['-e', 'process.exit(3)'] }), { ok: false, code: 3 });
  const { AccountStore } = await import('../src/accounts.js');
  const { tmpDir } = await import('./helpers.js');
  const accounts = new AccountStore({ home: tmpDir() });
  const acct = accounts.add('codex', 'personal');
  const seen = [];
  await loginAccount({ tool: 'codex', name: 'personal', accounts, toolCfgs: { codex: { command: 'codex-x', prefixArgs: ['--p'] } }, run: async (o) => (seen.push(o), { ok: true }), log: () => {} });
  assert.equal(seen[0].command, 'codex-x');
  assert.deepEqual(seen[0].args, ['--p', 'login']);
  assert.equal(seen[0].env.CODEX_HOME, acct.dir);
  await assert.rejects(loginAccount({ tool: 'codex', name: 'nobody', accounts }), /nobody/);
});

test('terms notice shows until dismissed', async () => {
  let accepted = 0;
  const { ui, store, calls } = setup({ actions: { acceptTerms: () => accepted++ } });
  store.dispatch({ type: 'ui/terms', text: 'Terms notice: rotating accounts may break the terms of service.' });
  await tick();
  assert.match(frame(ui), /terms of service/);
  ui.stdin.write('hello');
  await tick();
  ui.stdin.write('\r');
  await tick();
  assert.equal(calls.length, 0, 'typing does not reach the engine while the notice is open');
  assert.equal(accepted, 1);
  assert.equal(store.getState().overlays.terms, null);
  assert.doesNotMatch(frame(ui), /break the terms/);
  ui.unmount();
});

test('Esc on the terms notice quits without accepting it', async () => {
  let accepted = 0;
  let quit = 0;
  const { ui, store } = setup({ actions: { acceptTerms: () => accepted++, quit: () => quit++ } });
  store.dispatch({ type: 'ui/terms', text: 'Terms notice: rotating accounts may break the terms of service.' });
  await tick();
  assert.match(frame(ui), /Esc/);
  ui.stdin.write('\u001b');
  await tick(80);
  assert.equal(accepted, 0);
  assert.equal(quit, 1);
  ui.unmount();
});

test('JSON answers are left out of the small panes and collapsed when one member is large', async () => {
  const { hub, ui } = setup();
  const json = JSON.stringify({ plan: { tasks: Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, title: `Task${i}` })) } }, null, 2);
  hub.emit({ type: 'text', member: 'cl', text: `Here is the plan.\n\`\`\`json\n${json}\n\`\`\`\nThe end.` });
  hub.emit({ type: 'text', member: 'cl', text: `\`\`\`json\n{"verdict": "agree"}\n\`\`\`` });
  await tick();
  let f = frame(ui);
  assert.match(f, /Here is the plan/);
  assert.match(f, /The end\./);
  assert.doesNotMatch(f, /"title"|JSON|verdict/);
  ui.stdin.write('\x07');
  await tick();
  f = frame(ui);
  assert.match(f, /⟨JSON, \d+ lines⟩/);
  assert.doesNotMatch(f, /"title": "Task3"/);
  ui.unmount();
});

test('signal handlers close the engine once, then exit', async () => {
  const { installSignalHandlers } = await import('../src/tui/run.js');
  const { EventEmitter } = await import('node:events');
  const proc = new EventEmitter();
  const exits = [];
  proc.exit = (c) => exits.push(c);
  let closed = 0;
  const off = installSignalHandlers(async () => closed++, proc);
  proc.emit('SIGTERM');
  proc.emit('SIGHUP');
  await tick();
  assert.equal(closed, 1);
  assert.deepEqual(exits, [143]);
  off();
  assert.equal(proc.listenerCount('SIGINT'), 0);
});

test('the approval screen names each reviewer and the gate command', async () => {
  const { hub, ui } = setup();
  const plan = { stages: [], tasks: [{ id: 't1', title: 'Design the API', owner: 'cl', status: 'pending', depends_on: [], review_by: 'ag' }] };
  hub.emit({ type: 'engine_phase', phase: 'awaiting_approval' });
  hub.emit({ type: 'approval_needed', plan, gate: 'npm test', pr: 'draft' });
  await tick();
  const f = frame(ui);
  assert.match(f, /t1 Design the API \(cl\) · review ag/);
  assert.match(f, /Gate: npm test runs in each member's folder when a task is marked done/);
  assert.match(f, /At the end: push to origin and open a draft pull request/);
  ui.unmount();
});

test('/diff opens the member\'s changes in the info pane', async () => {
  const { ui, engine } = setup();
  engine.diff = async (target) => `cl's changes since the start\n\n## changed files\n api.js | 3 +++ (${target})`;
  ui.stdin.write('/diff cl');
  await tick();
  ui.stdin.write('\r');
  await tick();
  await tick();
  assert.match(frame(ui), /api\.js \| 3 \+\+\+ \(cl\)/);
  ui.unmount();
});
