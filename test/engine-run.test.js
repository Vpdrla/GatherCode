import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TeamEngine } from '../src/team/engine.js';
import { makeEngine, concurrency, diag } from './team-helpers.js';
import { sh, fakeToolCfg } from './helpers.js';

const run = (opts = {}) => makeEngine({ ...opts, team: { approvePlan: false, ...(opts.team ?? {}) } });

async function waitFor(pred, ms = 15000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const branchFiles = (root, branch) => sh(root, 'ls-tree', '-r', '--name-only', branch).split('\n').filter(Boolean);

test('team finishes and integration branch has every member\'s files', async () => {
  const { engine, hub, root } = run();
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const fin = hub.of('final')[0];
    assert.equal(fin.mode, 'git');
    assert.equal(fin.branch, 'gathercode/s1/integration');
    assert.match(fin.report, /Final report/);
    assert.ok(fs.existsSync(fin.reportPath));
    const files = branchFiles(root, fin.branch);
    for (const f of ['cl-t1.md', 'ag-t2.md', 'cx-t3.md', 'README.md']) assert.ok(files.includes(f), `${f} in ${files}${diag(hub)}`);
    assert.ok(!files.some((f) => f.startsWith('.agents/') || f.startsWith('.claude/') || f === 'opencode.json'), `no injected files: ${files}`);
    assert.ok(engine.board.tasks.every((t) => t.status === 'done'));
    // injected files are removed from worktrees at the end
    assert.equal(fs.existsSync(path.join(engine.ws.dirs.ag, '.agents', 'rules', 'gathercode.md')), false);
    assert.equal(hub.of('engine_phase').at(-1).phase, 'done');
  } finally {
    await engine.close();
  }
});

test('every member sees the user\'s skills in its own skill folder, and none are committed', async () => {
  const userHome = path.join(path.dirname(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-'))), `gc-skillhome-${process.pid}-${Date.now()}`);
  fs.mkdirSync(path.join(userHome, '.claude/skills/house-style'), { recursive: true });
  fs.writeFileSync(path.join(userHome, '.claude/skills/house-style/SKILL.md'), '---\nname: house-style\ndescription: our code style\n---\nUse tabs.\n');
  const { engine, hub, root } = run({ skills: { home: userHome }, env: { FAKE_LS_SKILLS: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    for (const m of ['cl', 'ag', 'cx']) assert.ok(hub.events.some((e) => e.type === 'text' && e.member === m && /skills: .*house-style/.test(e.text)), `${m} saw the skill${diag(hub)}`);
    assert.match(engine.rules, /Shared skills[\s\S]*house-style: our code style/);
    const files = branchFiles(root, hub.of('final')[0].branch);
    assert.ok(!files.some((f) => /skills\//.test(f)), `no skill links committed: ${files}`);
  } finally {
    await engine.close();
  }
});

test('a member on an isolated account gets your plugins, agents and instructions', async () => {
  const userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-userhome-'));
  fs.mkdirSync(path.join(userHome, '.claude/agents'), { recursive: true });
  fs.writeFileSync(path.join(userHome, '.claude/agents/reviewer.md'), '---\nname: reviewer\n---\n');
  fs.writeFileSync(path.join(userHome, '.claude/CLAUDE.md'), 'Always write tests.');
  fs.writeFileSync(path.join(userHome, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'tdd@mkt': true }, env: { SECRET: 'x' } }));
  const { engine, hub } = run({ userHome, env: { FAKE_LS_SETUP: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.ok(hub.events.some((e) => e.type === 'text' && e.member === 'cl' && /setup: agents,CLAUDE\.md; plugins on: tdd@mkt/.test(e.text)), `cl got the setup${diag(hub)}`);
  } finally {
    await engine.close();
  }
});

test('maxParallel 1 runs one turn at a time', async () => {
  const { engine, hub } = run({ team: { maxParallel: 1 } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    assert.equal(concurrency(hub), 1);
  } finally {
    await engine.close();
  }
});

test('dependency branch merged before dependent work', async () => {
  const { engine, hub } = run({ env: { FAKE_VOTE: '*=cl' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    const review = engine.board.tasks.find((t) => t.depends_on.length === 3);
    assert.equal(review.owner, 'cl');
    const idx = (pred) => hub.events.findIndex(pred);
    const reviewTurn = idx((e) => e.type === 'turn_start' && e.member === 'cl' && e.label === 'work' && hub.events.some((x) => x.type === 'work_tasks' && x.turn === e.turn && x.member === 'cl' && x.tasks.includes(review.id)));
    assert.ok(reviewTurn > 0, 'review turn found');
    for (const from of ['ag', 'cx']) {
      const m = idx((e) => e.type === 'merge' && e.member === 'cl' && e.from === from && e.ok);
      assert.ok(m >= 0 && m < reviewTurn, `merge from ${from} before review work`);
    }
    const files = sh(engine.ws.dirs.cl, 'ls-files');
    assert.match(files, /ag-t2\.md/);
    assert.match(files, /cx-t3\.md/);
  } finally {
    await engine.close();
  }
});

test('proposal accepted by lead updates plan', async () => {
  const { engine } = run({ env: { FAKE_PROPOSE: 'cx' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    assert.equal(engine.board.proposals.length, 1);
    assert.equal(engine.board.proposals[0].status, 'accepted');
    const added = engine.board.tasks.find((t) => /Extra tests/.test(t.title));
    assert.ok(added, 'task added by edit_plan');
    assert.equal(added.status, 'done');
  } finally {
    await engine.close();
  }
});

test('mid-run limit switches account and continues', async () => {
  const members = [
    { name: 'cl', tool: 'claude', accounts: ['A', 'A2'], roles: 'auto' },
    { name: 'cx', tool: 'codex', accounts: ['C'], roles: 'auto' },
  ];
  const { engine, hub } = run({ members, env: { FAKE_LIMIT_ACCOUNT: 'A', FAKE_LIMIT_PHASE: 'work' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    const sw = hub.of('account_switched', 'cl')[0];
    assert.deepEqual([sw.from, sw.to, sw.carried], ['A', 'A2', 'transcript']);
    assert.ok(engine.board.tasks.every((t) => t.status === 'done'));
  } finally {
    await engine.close();
  }
});

test('all-exhausted team waits for reset then resumes', async () => {
  const members = [
    { name: 'cl', tool: 'claude', accounts: ['A'], roles: 'auto' },
    { name: 'cx', tool: 'codex', accounts: ['C'], roles: 'auto' },
  ];
  const { engine, hub } = run({ members, team: { cooldownMin: 0.02 }, env: { FAKE_LIMIT_ACCOUNT: 'A,C', FAKE_LIMIT_PHASE: 'work', FAKE_LIMIT_ONCE: '1', FAKE_LIMIT_TEXT: 'usage limit reached' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    const phases = hub.of('engine_phase').map((e) => e.phase);
    const p = phases.indexOf('paused');
    assert.ok(p > 0, `paused in ${phases}`);
    assert.ok(phases.slice(p).includes('running'), 'resumed after pause');
    assert.ok(hub.of('paused')[0].resumeAt > 0);
    assert.ok(hub.of('member_exhausted').length >= 2);
    assert.ok(engine.board.tasks.every((t) => t.status === 'done'));
  } finally {
    await engine.close();
  }
});

test('lead handover when lead is exhausted', async () => {
  const { engine, hub } = run({ team: { lead: 'cl' }, env: { FAKE_LIMIT_ACCOUNT: 'A', FAKE_LIMIT_PHASE: 'work' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    const leads = hub.of('lead');
    assert.equal(leads[0].member, 'cl');
    const hand = leads.find((e) => e.reason === 'exhausted');
    assert.ok(hand, 'handover event');
    assert.equal(hand.member, 'ag');
    assert.equal(engine.state.lead, 'ag');
    assert.match(engine.memberStatus('cl'), /exhausted/);
    assert.ok(engine.board.tasks.every((t) => t.status === 'done'));
    assert.ok(engine.board.tasks.every((t) => t.owner !== 'cl'), 'orphaned tasks reassigned');
  } finally {
    await engine.close();
  }
});

test('message ping-pong capped', async () => {
  const { engine, hub } = run({ team: { msgWakeCap: 2 }, env: { FAKE_CHATTY: 'ag,cx' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', st.error);
    for (const m of ['ag', 'cx']) {
      const n = hub.of('turn_start', m).filter((e) => e.label === 'messages').length;
      assert.ok(n <= 4, `${m} woke ${n} times for messages`);
    }
    assert.ok(hub.of('wake_capped').length >= 1);
  } finally {
    await engine.close();
  }
});

test('stall asks lead then user', async () => {
  const { engine, hub } = run({ team: { lead: 'cl' }, env: { FAKE_BLOCK: 'ag' } });
  const started = engine.start();
  try {
    await waitFor(() => hub.of('question').length > 0);
    const stallTurn = hub.of('turn_start', 'cl').find((e) => /stall/.test(e.label));
    assert.ok(stallTurn, 'lead woken for the stall first');
    const q = hub.of('question')[0];
    assert.equal(q.from, 'cl');
    assert.match(q.text, /stuck/);
    assert.ok(hub.events.indexOf(stallTurn) < hub.events.indexOf(q));
    assert.equal(engine.state.phase, 'running');
  } finally {
    engine.stop();
    await started;
    await engine.close();
  }
});

test('resume continues an interrupted session', async () => {
  const { engine, hub, root, accounts } = run({ env: { FAKE_HANG: 'ag:work' } });
  const started = engine.start();
  await waitFor(() => engine.board.tasks.filter((t) => t.status === 'done').length >= 2 && engine.members.get('ag').status === 'running');
  engine.stop();
  await started;
  await engine.close();
  assert.equal(engine.state.phase, 'stopped');
  const doneBefore = engine.board.tasks.filter((t) => t.status === 'done').map((t) => t.id);

  const { MemoryHub } = await import('./helpers.js');
  const hub2 = new MemoryHub();
  const tools = { claude: fakeToolCfg('claude'), agy: fakeToolCfg('agy'), codex: fakeToolCfg('codex') };
  const eng2 = await TeamEngine.resume({ root, sessionId: 's1', accounts, hub: hub2, tools, extraEnv: { FAKE_DELAY: '5' } });
  try {
    const st = await eng2.settled();
    assert.equal(st.phase, 'done', st.error);
    assert.equal(hub2.events.filter((e) => e.type === 'turn_start' && /kickoff|plan_/.test(e.label)).length, 0);
    assert.ok(eng2.board.tasks.every((t) => t.status === 'done'));
    for (const id of doneBefore) {
      const owner = eng2.board.getTask(id).owner;
      const redo = hub2.events.some((e) => e.type === 'work_tasks' && e.member === owner && e.tasks.includes(id));
      assert.equal(redo, false, `${id} not redone`);
    }
    assert.equal(hub2.of('final').length, 1);
    assert.equal(hub.of('final').length, 0);
  } finally {
    await eng2.close();
  }
});
