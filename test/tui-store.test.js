import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce, initialState, createStore } from '../src/tui/store.js';
import { parseInput, runCommand } from '../src/tui/commands.js';
import { assignColors, groupByTool, TOOL_INFO } from '../src/tui/colors.js';
import { AccountStore } from '../src/accounts.js';
import { MemoryHub, tmpDir } from './helpers.js';

const TEAM = { lead: 'auto', members: [
  { name: 'cl', tool: 'claude', accounts: ['work', 'backup'], roles: ['design'], model: 'opus' },
  { name: 'ag', tool: 'agy', accounts: ['personal'], roles: 'auto' },
] };
const fakeEngine = (extra = {}) => ({ task: 'login page', rawTeam: TEAM, state: { phase: 'idle', lead: null }, ...extra });
const s0 = () => initialState(fakeEngine());
const run = (events, st = s0()) => events.reduce(reduce, st);

test('initial state lists members from the team', () => {
  const s = s0();
  assert.deepEqual(s.order, ['cl', 'ag']);
  assert.equal(s.members.cl.tool, 'claude');
  assert.equal(s.members.cl.account, 'work');
  assert.deepEqual(s.members.cl.roles, ['design']);
  assert.equal(s.members.ag.roles, 'auto');
  assert.equal(s.focus, 'cl');
  assert.equal(s.view, 'team');
  assert.ok(s.colors.cl && s.colors.ag && s.colors.cl !== s.colors.ag);
});

test('assignColors gives each tool a color family and each member its own shade', () => {
  const ms = [
    { name: 'g1', tool: 'agy' },
    { name: 'c1', tool: 'claude' },
    { name: 'c2', tool: 'claude' },
    { name: 'x1', tool: 'codex' },
    { name: 'o1', tool: 'opencode' },
  ];
  const c = assignColors(ms);
  assert.equal(new Set(Object.values(c)).size, 5, 'all distinct');
  assert.equal(c.c1, TOOL_INFO.claude.shades[0]);
  assert.equal(c.c2, TOOL_INFO.claude.shades[1]);
  assert.equal(c.g1, TOOL_INFO.agy.shades[0]);
  assert.equal(c.x1, TOOL_INFO.codex.shades[0]);
  assert.equal(c.o1, TOOL_INFO.opencode.shades[0]);
  assert.deepEqual(assignColors(ms), c, 'stable');
  const groups = groupByTool(ms.map((m) => m.name), Object.fromEntries(ms.map((m) => [m.name, m])));
  assert.deepEqual(groups.map((g) => [g.tool, g.label, g.names]), [
    ['claude', 'Claude Code', ['c1', 'c2']],
    ['agy', 'Antigravity', ['g1']],
    ['codex', 'Codex', ['x1']],
    ['opencode', 'OpenCode', ['o1']],
  ]);
});

test('a member that appears later also gets a color', () => {
  const s = reduce(s0(), { type: 'turn_start', member: 'newbie', label: 'work' });
  assert.ok(s.colors.newbie);
});

test('reduce routes member text/tool/subagent events to that member', () => {
  const s = run([
    { type: 'turn_start', member: 'ag', turn: 1, label: 'work' },
    { type: 'text', member: 'ag', text: 'Reading ', delta: true },
    { type: 'text', member: 'ag', text: 'files', delta: true },
    { type: 'tool', member: 'ag', id: 'x', name: 'run_command', input: { command: 'npm test' } },
    { type: 'tool_result', member: 'ag', id: 'x', ok: true, output: 'ok' },
    { type: 'subagent', member: 'cl', id: 's1', name: 'reviewer', task: 'Review the UI', status: 'running' },
    { type: 'text', member: 'cl', text: 'subagent text', sub: 's1' },
    { type: 'subagent', member: 'cl', id: 's1', name: 'reviewer', task: 'Review the UI', status: 'done' },
  ]);
  assert.equal(s.members.ag.status, 'running');
  assert.equal(s.members.ag.currentLabel, 'work');
  const agText = s.members.ag.lines.filter((l) => l.kind === 'text').map((l) => l.text);
  assert.deepEqual(agText, ['Reading files'], 'agy deltas merge into one line');
  assert.ok(s.members.ag.lines.some((l) => l.kind === 'tool' && /run_command/.test(l.text) && /npm test/.test(l.text)));
  assert.ok(s.members.ag.lines.some((l) => l.kind === 'tool_result'));
  assert.equal(s.members.cl.subagents.s1.status, 'done');
  assert.ok(s.members.cl.lines.some((l) => l.kind === 'text' && l.sub === 's1'));
  assert.equal(s.members.cl.lines.filter((l) => l.kind === 'subagent').length, 2);
  assert.equal(s0().members.ag.lines.length, 0, 'reduce is pure');
});

test('member lines are capped at 2000', () => {
  let s = s0();
  for (let i = 0; i < 2100; i++) s = reduce(s, { type: 'tool', member: 'cl', id: String(i), name: 'Bash', input: {} });
  assert.equal(s.members.cl.lines.length, 2000);
});

test('reduce account_switched updates account and adds notice', () => {
  const s = run([
    { type: 'account_limited', member: 'cl', account: 'work', resetAt: Date.now() + 3600e3 },
    { type: 'account_switched', member: 'cl', from: 'work', to: 'backup', carried: 'transcript' },
  ]);
  assert.equal(s.members.cl.account, 'backup');
  assert.ok(s.notices.some((n) => /work/.test(n.text) && /backup/.test(n.text)));
  const ex = reduce(s, { type: 'member_exhausted', member: 'cl', resetAt: Date.now() + 60e3 });
  assert.equal(ex.members.cl.status, 'exhausted');
  assert.ok(ex.members.cl.resetAt > Date.now());
  const fail = reduce(ex, { type: 'member_failed', member: 'ag', reason: 'agy CLI not found' });
  assert.equal(fail.members.ag.status, 'failed');
  assert.match(fail.members.ag.failedReason, /agy/);
});

test('reduce permission_request opens overlay and queues the next one', () => {
  let s = run([
    { type: 'permission_request', id: 'perm1', member: 'cl', toolName: 'Bash', input: { command: 'rm -rf build' } },
    { type: 'permission_request', id: 'perm2', member: 'ag', toolName: 'Edit', input: {} },
  ]);
  assert.equal(s.overlays.permission.id, 'perm1');
  s = reduce(s, { type: 'permission_decided', id: 'perm1', decision: 'allow' });
  assert.equal(s.overlays.permission.id, 'perm2');
  s = reduce(s, { type: 'permission_decided', id: 'perm2', decision: 'deny' });
  assert.equal(s.overlays.permission, null);
});

test('reduce plan, approval, tasks, questions, messages and phase', () => {
  const plan = { stages: [{ id: 's1', name: 'Build', goal: '' }], tasks: [{ id: 't1', title: 'API', owner: 'cl', status: 'pending', depends_on: [], stage: 's1' }] };
  let s = run([
    { type: 'engine_phase', phase: 'planning' },
    { type: 'lead', member: 'cl', votes: { cl: 2 } },
    { type: 'plan_final', plan, dissent: [{ member: 'ag', comments: 'Disagree' }] },
    { type: 'approval_needed', plan },
    { type: 'message', from: 'cl', to: 'ag', text: 'The reply is {token}' },
    { type: 'question', id: 'q1', from: 'ag', text: 'Which DB?' },
  ]);
  assert.equal(s.phase, 'planning');
  assert.equal(s.lead, 'cl');
  assert.equal(s.board.tasks[0].title, 'API');
  assert.equal(s.board.dissent.length, 1);
  assert.ok(s.overlays.approval);
  assert.equal(s.overlays.question.id, 'q1');
  assert.ok(s.chat.some((c) => c.kind === 'message' && c.text === 'The reply is {token}'));
  s = reduce(s, { type: 'engine_phase', phase: 'running' });
  assert.equal(s.overlays.approval, null);
  s = reduce(s, { type: 'task', task: { ...plan.tasks[0], status: 'done' } });
  assert.equal(s.board.tasks[0].status, 'done');
  s = reduce(s, { type: 'question_answered', id: 'q1' });
  assert.equal(s.overlays.question, null);
  s = reduce(s, { type: 'final', report: '## Done', branch: 'gathercode/x/integration', dir: '/w', mode: 'git' });
  assert.equal(s.final.branch, 'gathercode/x/integration');
});

test('the planning talk shows in the chat as who → whom', async () => {
  const { chatLine } = await import('../src/tui/components.js');
  const plan = { stages: [], tasks: [{ id: 't1', title: 'API', owner: 'cl', status: 'pending', depends_on: [] }, { id: 't2', title: 'Tests', owner: 'ag', status: 'pending', depends_on: [] }] };
  const s = run([
    { type: 'lead', member: 'cl' },
    { type: 'kickoff', member: 'ag', data: { understanding: 'A REST API.', approach: 'Tests first' } },
    { type: 'plan', by: 'cl', round: 1, verdict: 'draft', plan, comments: 'ag, you take the tests.', size: 'medium' },
    { type: 'plan', by: 'ag', round: 1, verdict: 'object', comments: 'cl, split the docs out.', to: 'cl' },
    { type: 'plan', by: 'cl', round: 2, verdict: 'revised', plan, comments: "Took ag's suggestion." },
    { type: 'plan', by: 'ag', round: 2, verdict: 'agree', comments: 'Agreed.', to: 'cl' },
    { type: 'plan', by: 'cl', round: 'user', verdict: 'revised', plan, comments: 'Done.' },
  ]);
  const lines = s.chat.filter((c) => c.kind === 'plan' || c.kind === 'kickoff').map(chatLine);
  assert.deepEqual(lines, [
    'ag → team: A REST API. Approach: Tests first',
    'cl → team: Plan draft · medium job, 2 tasks: ag, you take the tests.',
    'ag → cl: objects: cl, split the docs out.',
    "cl → team: Revised plan (round 2) · 2 tasks: Took ag's suggestion.",
    'ag → cl: agrees: Agreed.',
    'cl → team: Revised plan (your changes) · 2 tasks: Done.',
  ]);
});

test('a message you send shows once, not again when it reaches the board', () => {
  const s = run([
    { type: 'user_message', to: null, text: 'did you finish?' },
    { type: 'message', from: 'user', to: 'cl', text: '[User instruction · whole team] did you finish?' },
    { type: 'message', from: 'cl', to: 'ag', text: 'your turn' },
  ]);
  assert.deepEqual(s.chat.filter((c) => c.kind === 'user' || c.kind === 'message').map((c) => [c.from, c.text]), [['user', 'did you finish?'], ['cl', 'your turn']]);
});

test('the activity line: a spinner, who is working and for how long, and who has gone quiet', async () => {
  const { activityLine, SPINNER } = await import('../src/tui/components.js');
  const t0 = 1_000_000;
  let s = run([
    { type: 'engine_phase', phase: 'running' },
    { type: 'turn_start', member: 'cl', label: 'work', ts: t0 },
    { type: 'work_tasks', member: 'cl', tasks: ['t1'] },
    { type: 'turn_start', member: 'ag', label: 'review', ts: t0 + 60_000 },
    { type: 'text', member: 'ag', text: 'Looking at it', ts: t0 + 70_000 },
    { type: 'tool', member: 'cl', name: 'Write', input: {}, ts: t0 + 150_000 },
  ]);
  const text = (segs) => segs.map((x) => x.text).join('');
  const now = t0 + 192_000; // cl: 3m 12s in, ag: 2m 12s in, last said something 2m 02s ago
  const line = activityLine(s, now, 3, 200);
  assert.equal(line[0].text, SPINNER[3]);
  assert.equal(text(line), `${SPINNER[3]} cl working on t1 3m 12s  ·  ag reviewing 2m 12s, no output for 2m 02s`);
  assert.equal(line.find((x) => /no output/.test(x.text)).color, 'yellow');
  assert.notEqual(activityLine(s, now, 4, 200)[0].text, line[0].text, 'the spinner turns');
  const narrow = text(activityLine(s, now, 0, 40));
  assert.ok(narrow.length <= 40, narrow);
  assert.match(narrow, /cl 3m 12s/);
  s = run([{ type: 'engine_phase', phase: 'awaiting_approval' }]);
  assert.match(text(activityLine(s, now, 0, 100)), /Waiting for you to approve the plan/);
  s = run([{ type: 'engine_phase', phase: 'idle' }]);
  assert.deepEqual(activityLine(s, now, 0, 100), []);
});

test('a member that has answered and waits for a background command says so', async () => {
  const { activityLine } = await import('../src/tui/components.js');
  const t0 = 1_000_000;
  const events = [
    { type: 'turn_start', member: 'cl', label: 'work', ts: t0 },
    { type: 'background', member: 'cl', tasks: ['npm test'] },
  ];
  const line = (s) => activityLine(s, t0 + 200_000, 0, 200).map((x) => x.text).join('');
  assert.match(line(run(events)), /working on tasks/, 'still at work itself');
  const waiting = run([...events, { type: 'result', member: 'cl', ok: true, text: 'Tests are running.' }]);
  assert.match(line(waiting), /cl waiting for npm test 3m 20s$/, 'and is not called quiet');
  const after = run([...events, { type: 'result', member: 'cl', ok: true }, { type: 'background', member: 'cl', tasks: [] }, { type: 'text', member: 'cl', text: 'All pass.' }]);
  assert.doesNotMatch(line(after), /waiting for/);
  const cut = run([...events, { type: 'background_stopped', member: 'cl', tasks: ['npm run dev'] }, { type: 'turn_end', member: 'cl', ok: true }]);
  assert.match(cut.members.cl.lines.at(-1).text, /was stopped: npm run dev/);
});

test('ui actions: focus cycle, view, notices', () => {
  let s = s0();
  s = reduce(s, { type: 'ui/focusNext', dir: 1 });
  assert.equal(s.focus, 'ag');
  s = reduce(s, { type: 'ui/focusNext', dir: 1 });
  assert.equal(s.focus, 'cl');
  s = reduce(s, { type: 'ui/focusNext', dir: -1 });
  assert.equal(s.focus, 'ag');
  s = reduce(s, { type: 'ui/view', view: 'focus' });
  assert.equal(s.view, 'focus');
  s = reduce(s, { type: 'ui/view', view: 'focus' });
  assert.equal(s.view, 'team', 'toggling focus again goes back to the team view');
  s = reduce(s, { type: 'ui/notice', text: 'Heads-up', level: 'info' });
  assert.equal(s.notices.at(-1).text, 'Heads-up');
});

test('createStore replays history and follows the hub', () => {
  const hub = new MemoryHub();
  hub.emit({ type: 'lead', member: 'ag' });
  const store = createStore(hub, { engine: fakeEngine() });
  assert.equal(store.getState().lead, 'ag');
  let calls = 0;
  const off = store.subscribe(() => calls++);
  hub.emit({ type: 'engine_phase', phase: 'kickoff' });
  store.dispatch({ type: 'ui/view', view: 'plan' });
  assert.equal(store.getState().phase, 'kickoff');
  assert.equal(store.getState().view, 'plan');
  assert.equal(calls, 2);
  off();
});

test('parseInput @mention / command / default lead', () => {
  const names = ['claude-a', 'gem-1'];
  assert.deepEqual(parseInput('  ', names), { kind: 'empty' });
  assert.deepEqual(parseInput('@gem-1 do the UI first', names), { kind: 'message', to: 'gem-1', text: 'do the UI first' });
  assert.deepEqual(parseInput('@GEM-1 hi', names), { kind: 'message', to: 'gem-1', text: 'hi' });
  assert.equal(parseInput('@nobody hi', names).kind, 'error');
  assert.deepEqual(parseInput('add tests too', names), { kind: 'message', to: 'lead', text: 'add tests too' });
  const c = parseInput('/switch claude-a backup', names);
  assert.equal(c.kind, 'command');
  assert.equal(c.name, 'switch');
  assert.deepEqual(c.args, ['claude-a', 'backup']);
  assert.equal(c.rest, 'claude-a backup');
  assert.deepEqual(parseInput('/approve add more tests', names).rest, 'add more tests');
});

function cmdCtx(extra = {}) {
  const accounts = new AccountStore({ home: tmpDir() });
  for (const [t, n] of [['claude', 'work'], ['claude', 'backup'], ['agy', 'personal']]) accounts.add(t, n);
  const saved = [];
  const calls = [];
  const engine = {
    approve: (fb) => calls.push(['approve', fb]),
    setLead: (n) => (calls.push(['lead', n]), n === 'cl'),
    stop: (n) => (calls.push(['stop', n]), true),
    switchAccount: (m, a) => (calls.push(['switch', m, a]), { ok: true, carried: 'transcript' }),
    members: new Map([['cl', {}], ['ag', {}]]),
  };
  return { ctx: { engine, accounts, team: structuredClone(TEAM), saveTeam: (t) => saved.push(structuredClone(t)), listSessions: () => [{ id: 's9', task: 'an old task', phase: 'done', updatedAt: Date.now() }], ...extra }, saved, calls, accounts };
}

test('/team add builds a member spec', () => {
  const { ctx, saved } = cmdCtx();
  const r = runCommand(parseInput('/team add rev claude work backup --model opus --roles review,testing --permission ask', ['cl', 'ag']), ctx);
  assert.match(r.notice, /rev/);
  const m = ctx.team.members.find((x) => x.name === 'rev');
  assert.deepEqual({ ...m }, { name: 'rev', tool: 'claude', model: 'opus', effort: '', roles: ['review', 'testing'], accounts: ['work', 'backup'], permission: 'ask' });
  assert.equal(saved.length, 1);
  const bad = runCommand(parseInput('/team add x claude no-such-account', []), ctx);
  assert.match(bad.notice, /no-such-account/);
  assert.equal(ctx.team.members.some((x) => x.name === 'x'), false);
  const auto = runCommand(parseInput('/team add helper agy personal', []), ctx);
  assert.match(auto.notice, /helper/);
  assert.equal(ctx.team.members.find((x) => x.name === 'helper').roles, 'auto');
});

test('/team set, remove, list', () => {
  const { ctx, saved } = cmdCtx();
  runCommand(parseInput('/team set ag roles=docs,research model=pro', []), ctx);
  const ag = ctx.team.members.find((m) => m.name === 'ag');
  assert.deepEqual(ag.roles, ['docs', 'research']);
  assert.equal(ag.model, 'pro');
  assert.match(runCommand(parseInput('/team list', []), ctx).notice, /cl.*claude/s);
  runCommand(parseInput('/team remove ag', []), ctx);
  assert.equal(ctx.team.members.length, 1);
  assert.equal(saved.length, 2);
});

test('other commands map to engine calls or actions', () => {
  const { ctx, calls, accounts } = cmdCtx();
  const p = (s) => parseInput(s, ['cl', 'ag']);
  assert.deepEqual(runCommand(p('/attach cl'), ctx).action, { type: 'attach', name: 'cl' });
  assert.match(runCommand(p('/attach zz'), ctx).notice, /zz/);
  assert.deepEqual(runCommand(p('/quit'), ctx).action, { type: 'quit' });
  assert.deepEqual(runCommand(p('/grid'), ctx).action, { type: 'view', view: 'team' });
  assert.deepEqual(runCommand(p('/team-view'), ctx).action, { type: 'view', view: 'team' });
  assert.deepEqual(runCommand(p('/focus'), ctx).action, { type: 'view', view: 'focus' });
  assert.deepEqual(runCommand(p('/plan'), ctx).action, { type: 'view', view: 'plan' });
  runCommand(p('/approve add tests'), ctx);
  runCommand(p('/lead cl'), ctx);
  runCommand(p('/stop ag'), ctx);
  runCommand(p('/switch cl backup'), ctx);
  assert.deepEqual(calls, [['approve', 'add tests'], ['lead', 'cl'], ['stop', 'ag'], ['switch', 'cl', 'backup']]);
  assert.match(runCommand(p('/account list'), ctx).notice, /work/);
  const work = accounts.get('claude', 'work');
  accounts.claim(work, 'cl');
  accounts.claim(work, 'x2');
  assert.match(runCommand(p('/account list'), ctx).notice, /claude work: in use by cl, x2 \(2\/3\)/);
  assert.match(runCommand(p('/account set claude work share=1'), ctx).notice, /share 1/);
  assert.equal(accounts.shareOf(work), 1);
  assert.match(runCommand(p('/account set claude work share=zero'), ctx).notice, /share must be/);
  accounts.add('codex', 'mine', { system: true });
  assert.match(runCommand(p('/account list'), ctx).notice, /codex mine \(your own login\): available/);
  assert.match(runCommand(p('/account remove codex mine'), ctx).notice, /your own codex login is untouched/);
  assert.match(runCommand(p('/sessions'), ctx).notice, /s9/);
  assert.match(runCommand(p('/help'), ctx).notice, /\/team/);
  assert.match(runCommand(p('/nope'), ctx).notice, /nope/);
});

test('reduce skills says which skills the team shares', () => {
  const s = run([{ type: 'skills', skills: [{ name: 'house-style', source: 'claude' }, { name: 'tdd', source: 'claude-plugin' }] }]);
  assert.match(s.notices.at(-1).text, /Shared skills \(2\): house-style, tdd/);
  const many = run([{ type: 'skills', skills: Array.from({ length: 12 }, (_, i) => ({ name: `s${i}`, source: 'claude' })) }]);
  assert.match(many.notices.at(-1).text, /Shared skills \(12\): s0, .*s7, … see gathercode skills/);
});

test('commands on an attached session report the outcome once the serving process answers', async () => {
  const eng = { members: new Map([['cl', {}]]), setLead: async (n) => n === 'cl', switchAccount: async () => ({ ok: false, error: 'Account x is in use by y.' }) };
  const lead = runCommand(parseInput('/lead cl', []), { engine: eng });
  assert.equal(await lead.later, 'The lead is now cl.');
  assert.equal(await runCommand(parseInput('/lead zz', []), { engine: eng }).later, 'zz cannot be the lead right now.');
  assert.equal(await runCommand(parseInput('/switch cl x', []), { engine: eng }).later, 'Account x is in use by y.');
});
