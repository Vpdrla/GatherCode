// Suggestions while typing, the commands that run inside the UI (/role give|edit, /trust), and the
// compact panes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import { suggest, helpText, COMMANDS } from '../src/tui/complete.js';
import { runCommand, parseInput } from '../src/tui/commands.js';
import { displayRows, shortTool, labelText, wrapText, html } from '../src/tui/components.js';
import { editorCommand, editFile } from '../src/tui/run.js';
import { App } from '../src/tui/app.js';
import { createStore } from '../src/tui/store.js';
import { trustState } from '../src/trust.js';
import { makeEngine } from './team-helpers.js';
import { AccountStore } from '../src/accounts.js';
import { MemoryHub, tmpDir } from './helpers.js';

const CTX = {
  members: ['claude-mine', 'claude-two', 'agy-mine'],
  memberTools: { 'claude-mine': 'claude', 'claude-two': 'claude', 'agy-mine': 'agy' },
  roles: ['build', 'design', 'review', 'security'],
  tools: ['claude', 'agy', 'codex', 'opencode'],
  tasks: ['t1', 't2'],
  accounts: [{ tool: 'claude', name: 'mine' }, { tool: 'claude', name: 'work' }, { tool: 'agy', name: 'mine' }],
};
const labels = (v, ctx = CTX) => suggest(v, ctx).items.map((x) => x.label);
const inserts = (v, ctx = CTX) => suggest(v, ctx).items.map((x) => x.insert);

test('typing / lists commands; the start of one narrows it', () => {
  assert.ok(labels('/').length >= 15, 'every command is offered; the app shows a window of them');
  assert.deepEqual(inserts('/ro'), ['/role ']);
  assert.match(labels('/ro')[0], /^\/role list\|give\|show\|add\|edit\|remove$/);
  assert.deepEqual(inserts('/pl'), ['/plan'], 'a command with nothing more to type has no trailing space');
  assert.deepEqual(inserts('/TE'), ['/team '], 'case does not matter');
  assert.deepEqual(labels('/zzz'), []);
  assert.deepEqual(labels('hello'), [], 'plain text gets no suggestions');
});

test('after a command: its subcommands, then the values each argument takes', () => {
  assert.deepEqual(inserts('/role '), ['/role list', '/role give ', '/role show ', '/role add ', '/role edit ', '/role remove ']);
  assert.deepEqual(inserts('/role g'), ['/role give ']);
  assert.deepEqual(inserts('/role give cl'), ['/role give claude-mine ', '/role give claude-two ']);
  assert.deepEqual(inserts('/role give agy-mine '), ['/role give agy-mine auto', '/role give agy-mine build', '/role give agy-mine design', '/role give agy-mine review', '/role give agy-mine security']);
  assert.deepEqual(inserts('/role edit se'), ['/role edit security']);
  assert.deepEqual(inserts('/trust '), ['/trust yes', '/trust remove']);
  assert.deepEqual(inserts('/diff t'), ['/diff t1', '/diff t2']);
  assert.deepEqual(inserts('/roles sh'), ['/roles show '].map((x) => x.replace('/roles', '/roles')), 'aliases work');
});

test('accounts are those of the tool or member named before them', () => {
  assert.deepEqual(inserts('/switch claude-mine '), ['/switch claude-mine mine', '/switch claude-mine work']);
  assert.deepEqual(inserts('/switch agy-mine '), ['/switch agy-mine mine']);
  assert.deepEqual(inserts('/account set agy '), ['/account set agy mine ']);
  assert.deepEqual(inserts('/account add c'), ['/account add claude ', '/account add codex ']);
});

test('free text shows how the command goes instead of values', () => {
  const s = suggest('/role add tester ', CTX).items;
  assert.equal(s.length, 1);
  assert.equal(s[0].insert, null);
  assert.match(s[0].label, /\/role add <name> <what it does>/);
  assert.deepEqual(labels('/stop agy-mine x'), [], 'past the last argument: nothing');
});

test('@ suggests members; ctx values may be functions', () => {
  assert.deepEqual(inserts('@a'), ['@agy-mine ']);
  assert.deepEqual(inserts('@', { members: () => ['x', 'y'] }), ['@x ', '@y ']);
  assert.deepEqual(inserts('@agy-mine hi'), [], 'not while writing the message');
});

test('/help is built from the same table and is short', () => {
  const h = helpText();
  for (const c of COMMANDS) assert.ok(h.includes(`/${c.name}`), c.name);
  assert.ok(h.split('\n').length < 35);
  assert.deepEqual(runCommand(parseInput('/help')), { notice: h });
});

function teamCtx(root, extra = {}) {
  const saved = [];
  const accounts = new AccountStore({ home: tmpDir('gc-acc-') });
  accounts.add('claude', 'a');
  return {
    saved,
    ctx: {
      root,
      accounts,
      roleHome: tmpDir('gc-rh-'),
      team: { lead: 'auto', members: [{ name: 'cl', tool: 'claude', accounts: ['a'], roles: 'auto' }] },
      saveTeam: (t) => saved.push(t),
      ...extra,
    },
  };
}

test('/role give sets a member\'s roles and says when a role does not exist yet', () => {
  const root = tmpDir('gc-root-');
  const { ctx, saved } = teamCtx(root);
  let r = runCommand(parseInput('/role give cl design,review'), ctx);
  assert.match(r.notice, /cl: roles design, review/);
  assert.deepEqual(saved.at(-1).members[0].roles, ['design', 'review']);
  r = runCommand(parseInput('/role give cl design writer'), ctx);
  assert.deepEqual(saved.at(-1).members[0].roles, ['design', 'writer'], 'roles may be separated by spaces too');
  assert.match(r.notice, /writer is not a role yet: make it with \/role add/);
  r = runCommand(parseInput('/role give cl auto'), ctx);
  assert.equal(saved.at(-1).members[0].roles, 'auto');
  assert.match(runCommand(parseInput('/role give nobody build'), ctx).notice, /No such member: nobody/);
  assert.match(runCommand(parseInput('/role give cl'), ctx).notice, /Usage: \/role give/);
});

test('/role edit opens your file; a built-in role is copied into the project first', () => {
  const root = tmpDir('gc-root-');
  let reloaded = 0;
  const { ctx } = teamCtx(root, { engine: { reloadRoles: () => reloaded++ } });
  const r = runCommand(parseInput('/role edit testing'), ctx);
  const file = path.join(root, '.gathercode', 'roles', 'testing.md');
  assert.equal(r.action.type, 'edit');
  assert.equal(r.action.file, file);
  assert.match(fs.readFileSync(file, 'utf8'), /description: "Writes and runs tests/);
  assert.match(fs.readFileSync(file, 'utf8'), /Write tests that pin the behaviour/, 'the built-in instructions are the starting point');
  r.action.after();
  assert.ok(reloaded >= 2, 'members get the role again after the copy and after the edit');
  assert.equal(runCommand(parseInput('/role edit testing'), ctx).action.file, file, 'the second time it opens the same file');
  assert.match(runCommand(parseInput('/role edit nope'), ctx).notice, /No role called nope\. Make it first/);
  assert.match(runCommand(parseInput('/role add tester Finds bugs'), ctx).notice, /\/role edit tester.*\/role give <member> tester/);
});

test('/trust shows what the project would run, and yes/remove change it for running members', () => {
  const root = tmpDir('gc-root-');
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'db-server' } } }));
  const calls = [];
  const { ctx } = teamCtx(root, { engine: { refreshTrust: () => calls.push('refresh') }, heldBack: ['jira'] });
  assert.match(runCommand(parseInput('/trust'), ctx).notice, /Members run without these until you trust this project:\n[\s\S]*"db"[\s\S]*\/trust yes/);
  const yes = runCommand(parseInput('/trust yes'), ctx).notice;
  assert.match(yes, /Trusted\. From their next turn/);
  assert.match(yes, /\.gathercode\/config\.json \(jira\) are added the next time you start GatherCode/);
  assert.equal(trustState(root, { home: ctx.roleHome }).trusted, true);
  assert.match(runCommand(parseInput('/trust'), ctx).notice, /You trust this project/);
  assert.match(runCommand(parseInput('/trust remove'), ctx).notice, /no longer trusted/);
  assert.equal(trustState(root, { home: ctx.roleHome }).trusted, false);
  assert.deepEqual(calls, ['refresh', 'refresh']);
  assert.match(runCommand(parseInput('/trust maybe'), ctx).notice, /Usage: \/trust/);
  const plain = teamCtx(tmpDir('gc-root-')).ctx;
  assert.match(runCommand(parseInput('/trust'), plain).notice, /nothing to trust/);
});

test('/doctor and /skills run inside the UI when the app gives them', async () => {
  const r = runCommand(parseInput('/doctor'), { doctor: async () => 'all good\nreally' });
  assert.match(r.notice, /Checking/);
  assert.equal(await r.later, 'all good\nreally');
  assert.equal(runCommand(parseInput('/skills'), { skills: () => 'no skills' }).notice, 'no skills');
  assert.match(runCommand(parseInput('/doctor'), {}).notice, /gathercode doctor/);
});

test('engine.refreshTrust updates members without a restart', async () => {
  const { engine, root, home } = makeEngine({ members: [{ name: 'cl', tool: 'claude', accounts: ['A'], roles: 'auto' }] });
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'db-server' } } }));
  engine.approve = engine.approve.bind(engine);
  const started = engine.start();
  try {
    // Members are created asynchronously; a slow runner (Windows CI) needs more than a fixed pause.
    const t0 = Date.now();
    while (!engine.members.get('cl')) {
      if (Date.now() - t0 > 15000) throw new Error('timeout waiting for member cl');
      await new Promise((r) => setTimeout(r, 20));
    }
    const m = engine.members.get('cl');
    assert.equal(m.untrusted, true);
    const { trustProject } = await import('../src/trust.js');
    trustProject(root, { home });
    assert.deepEqual(engine.refreshTrust(), { trusted: true });
    assert.equal(m.untrusted, false);
  } finally {
    await engine.stop();
    await engine.close?.();
    await started.catch(() => {});
  }
});

test('compact panes keep what was said, tools used and errors; repeats show once', () => {
  const err = 'Error: --input-format stream-json reads prompts from stdin';
  const lines = [
    { kind: 'turn', text: 'work' },
    { kind: 'thinking', text: 'hmm' },
    { kind: 'tool', text: 'mcp__gathercode__wait_for_task t2' },
    { kind: 'tool_result', text: '0' },
    { kind: 'text', text: 'Approved t1.' },
    { kind: 'text', text: '```json\n{"vote": "cl"}\n```' },
    { kind: 'error', text: 'boom' },
    { kind: 'turn', text: 'work' },
    { kind: 'error', text: 'boom' },
    { kind: 'turn', text: 'work' },
    { kind: 'error', text: 'boom' },
    { kind: 'error', text: err },
  ];
  const compact = displayRows(lines, 10, 0, { compact: true, hide: err }).map((r) => r.text);
  assert.deepEqual(compact, ['⏺ wait_for_task t2', 'Approved t1.', 'boom (×3)']);
  const full = displayRows(lines, 20).map((r) => r.text);
  assert.ok(full.includes('── working on tasks ──') && full.includes('✻ hmm') && full.includes('  ⎿ 0'), 'zoomed: every line');
  assert.equal(shortTool('mcp__github__get_issue 4'), 'github·get_issue 4');
  assert.equal(shortTool('Bash ls'), 'Bash ls');
  assert.equal(labelText('lead:orphans+finish'), 'assigning tasks, checking if done');
  assert.equal(labelText('plan_review'), 'reviewing the plan');
  assert.equal(labelText('something_new'), 'something_new');
});

test('wrapText breaks at spaces and marks what does not fit', () => {
  assert.deepEqual(wrapText('one two three four', 9, 3), ['one two', 'three', 'four']);
  assert.deepEqual(wrapText('aaaa bbbb cccc dddd eeee', 9, 2), ['aaaa bbbb', 'cccc ddd…']);
  assert.deepEqual(wrapText('', 10, 2), []);
  assert.deepEqual(wrapText('abcd efgh ij', 9, 3), ['abcd efgh', 'ij'], 'a word that ends exactly at the edge stays on its row');
});

test('text fitting counts terminal cells: wide characters take two', async () => {
  const { cells, fitCells, wrapCells, wrapSegments } = await import('../src/tui/text.js');
  assert.equal(cells('한국어'), 6);
  assert.equal(fitCells('한국어 텍스트', 7), '한국어…');
  assert.equal(fitCells('short', 10), 'short');
  assert.deepEqual(wrapCells('가나 다라 마바', 5), ['가나', '다라', '마바']);
  assert.deepEqual(wrapCells('Reading the files in src now', 12, { indent: '    ', maxRows: 2 }), ['Reading the', '    files i…']);
  for (const row of wrapCells('x'.repeat(50), 7, { indent: '  ' })) assert.ok(cells(row) <= 7, row);
  const rows = wrapSegments([{ text: '◐ t1 ', color: 'yellow' }, { text: 'Build the login page ', color: 'yellow' }, { text: '(cl)', color: 'red' }], 14, { indent: '  ' });
  assert.deepEqual(rows.map((r) => r.map((s) => s.text).join('')), ['◐ t1 Build the', '  login page', '  (cl)']);
  assert.equal(rows[2].at(-1).color, 'red', 'each piece keeps its color across rows');
});

test('gridColumns: fewest columns that keep panes tall enough, never too narrow', async () => {
  const { gridColumns } = await import('../src/tui/components.js');
  assert.equal(gridColumns(1, 100, 30), 1);
  assert.equal(gridColumns(3, 66, 30), 1, 'three rows of 10 are tall enough');
  assert.equal(gridColumns(3, 66, 20), 2, 'three rows of 6 would be too short');
  assert.equal(gridColumns(2, 120, 40), 1, 'two tall panes stack');
  assert.ok(gridColumns(8, 200, 20) >= 4);
  assert.equal(gridColumns(4, 50, 20), 1, 'a pane is never under 30 columns wide');
});

test('paneHeader: name and status always fit; the tail is the fullest form that fits', async () => {
  const { paneHeader } = await import('../src/tui/components.js');
  const h = paneHeader({ name: 'claude-a', isLead: true, statusText: '○ idle', tail: ['Claude Code/opus @work · 12k tok', 'Claude Code @work', '@work'], width: 32 });
  assert.equal(`${h.head}${h.status}${h.tail}`, 'claude-a ★ ○ idle  @work');
  const wide = paneHeader({ name: 'claude-a', isLead: false, statusText: '○ idle', tail: ['Claude Code/opus @work · 12k tok', '@work'], width: 80 });
  assert.equal(wide.tail, '  Claude Code/opus @work · 12k tok');
  const tiny = paneHeader({ name: 'claude-a', isLead: false, statusText: '◐ working on t1,t2,t3', tail: '@work', width: 14 });
  assert.equal(`${tiny.head}${tiny.status}${tiny.tail}`, 'claude-a ◐ wo…');
});

test('the editor: $VISUAL/$EDITOR, else Notepad on Windows, else nano then vi', async () => {
  assert.deepEqual(editorCommand({ EDITOR: 'code -w' }, 'linux'), { command: 'code', args: ['-w'], fallback: null });
  assert.equal(editorCommand({ VISUAL: 'hx', EDITOR: 'vim' }, 'linux').command, 'hx');
  assert.equal(editorCommand({}, 'win32').command, 'notepad');
  assert.equal(editorCommand({}, 'linux').command, 'nano');
  const tried = [];
  const run = async ({ command, args }) => (tried.push([command, ...args]), command === 'nano' ? { ok: false, error: 'spawn nano ENOENT' } : { ok: true, code: 0 });
  const r = await editFile('/x/role.md', { run, env: {}, platform: 'linux' });
  assert.deepEqual(tried, [['nano', '/x/role.md'], ['vi', '/x/role.md']]);
  assert.equal(r.ok, true);
  assert.equal(r.editor, 'vi');
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('in the app: suggestions show as you type; Tab and Enter take them', async () => {
  const team = { members: [{ name: 'cl', tool: 'claude', accounts: ['a'], roles: 'auto' }, { name: 'ag', tool: 'agy', accounts: ['b'], roles: 'auto' }] };
  const hub = new MemoryHub();
  const calls = [];
  const engine = { task: 't', rawTeam: team, state: { phase: 'running' }, members: new Map([['cl', {}], ['ag', {}]]), userMessage: (...a) => calls.push(a) };
  const store = createStore(hub, { engine });
  const ui = render(html`<${App} store=${store} engine=${engine} cmdCtx=${{ root: tmpDir('gc-root-'), roleHome: tmpDir('gc-rh-') }} width=${100} height=${30} />`);
  const frame = () => stripAnsi(ui.lastFrame() ?? '');
  await tick();
  ui.stdin.write('/');
  await tick();
  assert.match(frame(), /› \/team list\|add\|set\|remove/, 'a bare / lists the commands');
  assert.match(frame(), /… \d+ more: keep typing, or ↑↓/);
  for (let i = 0; i < 9; i++) ui.stdin.write('\x1b[B');
  await tick();
  assert.doesNotMatch(frame(), /› \/team list/, 'the window follows the selection');
  ui.stdin.write('\x15');
  await tick();
  ui.stdin.write('/ro');
  await tick();
  assert.match(frame(), /› \/role list\|give\|show\|add\|edit\|remove\s+the roles members can have/);
  ui.stdin.write('\t');
  await tick();
  assert.ok(frame().split('\n').some((l) => l.trimEnd().endsWith('› /role')), 'Tab completed the command');
  assert.match(frame(), /\/role give <member> <roles>/);
  ui.stdin.write('\x1b[B'); // ↓ picks the next suggestion
  await tick();
  assert.match(frame(), /› \/role give <member> <roles>/);
  ui.stdin.write('\x15'); // Ctrl+U clears
  await tick();
  ui.stdin.write('/pl');
  await tick();
  ui.stdin.write('\r'); // Enter on a half-typed command with nothing more to type runs it
  await tick();
  assert.equal(store.getState().view, 'plan');
  ui.stdin.write('@a');
  await tick();
  ui.stdin.write('\r'); // Enter completes the name instead of sending "@a"
  await tick();
  ui.stdin.write('hello');
  await tick();
  ui.stdin.write('\r');
  await tick();
  assert.deepEqual(calls, [['hello', 'ag']]);
  ui.unmount();
});
