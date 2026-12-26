// After a run is done: the same team takes the next request, one member answers directly, and nothing
// the user types is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEngine, diag } from './team-helpers.js';
import { sh } from './helpers.js';
import { TeamEngine } from '../src/team/engine.js';
import { createStore } from '../src/tui/store.js';

const TEAM = { planning: 'quick', approvePlan: false };
async function until(pred, what = 'condition', ms = 20_000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const finals = (hub) => hub.of('final');
const show = (root, ref, file) => sh(root, 'show', `${ref}:${file}`);
const log = (root, ref) => sh(root, 'log', '--format=%s', ref);

test('a message after the run is done is the next request: the same team continues from the result', async () => {
  const { engine, hub, root } = makeEngine({ team: TEAM });
  try {
    await engine.start();
    assert.equal(engine.state.phase, 'done', diag(hub));
    const branch = finals(hub)[0].branch;
    const sessions = Object.fromEntries([...engine.members].map(([n, m]) => [n, m.sessionId]));
    const first = sh(root, 'rev-parse', branch);

    engine.userMessage('now also add a dark mode');
    assert.notEqual(engine.state.phase, 'done', 'it starts at once');
    await until(() => finals(hub).length === 2, 'the second result');
    assert.equal(engine.state.phase, 'done', diag(hub));

    assert.equal(engine.task, 'now also add a dark mode');
    assert.equal(finals(hub)[1].branch, branch, 'one result branch for the session');
    assert.equal(sh(root, 'merge-base', '--is-ancestor', first, branch), '', 'the first result is in it');
    assert.match(show(root, branch, 'cl-t1.md'), /Written by cl\.[\s\S]*Written by cl\./, 'the second round worked on top of the first');
    for (const [n, m] of engine.members) assert.equal(m.sessionId, sessions[n], `${n} keeps its conversation`);
    assert.equal(hub.of('plan').filter((e) => e.verdict === 'draft').length, 2, 'it was planned');
    assert.ok(engine.board.tasks.every((t) => t.status === 'done'));
    // each round has its own report, and what changed is counted from the start of that round
    assert.match(finals(hub)[0].reportPath, /REPORT\.md$/);
    assert.match(finals(hub)[1].reportPath, /REPORT-2\.md$/);
    assert.ok(fs.existsSync(finals(hub)[0].reportPath) && fs.existsSync(finals(hub)[1].reportPath));
    assert.doesNotMatch(await engine.diff('cl'), /^\+# t1[\s\S]*^\+# t1/m);
  } finally {
    await engine.close();
  }
});

test('the next request is planned knowing what came before, and shown on a fresh board', async () => {
  const prompts = [];
  const { engine, hub } = makeEngine({ team: { ...TEAM, approvePlan: true } });
  const store = createStore(hub, { engine });
  try {
    await engine.start();
    await engine.approve('');
    await until(() => engine.state.phase === 'done', 'the first result');
    assert.ok(store.getState().final);
    for (const m of engine.members.values()) {
      const turn = m.turn.bind(m);
      m.turn = (p, o) => (prompts.push([o.label, p]), turn(p, o));
    }
    engine.userMessage('add a dark mode');
    assert.equal(store.getState().final, null, 'the banner of the last result is gone');
    await until(() => engine.state.phase === 'awaiting_approval', 'the plan');
    const draft = prompts.find(([l]) => l === 'plan_draft')[1];
    assert.match(draft, /add a dark mode/);
    assert.match(draft, /already finished[\s\S]*Add a login page/);
    assert.match(draft, /Final report/, 'with the last report');
    assert.ok(store.getState().board.tasks.every((t) => t.status === 'pending'), 'no task of the last request counts as done');
    await engine.approve('');
    assert.equal(engine.state.phase, 'done', diag(hub));
  } finally {
    await engine.close();
  }
});

test('commits you made meanwhile are the base of the next request; a conflict with them only warns', async () => {
  const { engine, hub, root } = makeEngine({ team: TEAM });
  try {
    await engine.start();
    const branch = finals(hub)[0].branch;
    fs.writeFileSync(path.join(root, 'mine.md'), 'mine\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'my own change');
    engine.userMessage('next');
    await until(() => finals(hub).length === 2, 'the second result');
    assert.equal(show(root, branch, 'mine.md'), 'mine');

    fs.writeFileSync(path.join(root, 'cl-t1.md'), 'something else entirely\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'a clash');
    engine.userMessage('and more');
    await until(() => finals(hub).length === 3, 'the third result');
    assert.equal(engine.state.phase, 'done', diag(hub));
    assert.ok(hub.of('warning').some((w) => /commits.*conflict/i.test(w.text)));
    assert.match(show(root, branch, 'cl-t1.md'), /Written by cl/, 'the team went on from its own result');
  } finally {
    await engine.close();
  }
});

test('on another branch now: its commits stay out of the result, and the user is told', async () => {
  const { engine, hub, root } = makeEngine({ team: TEAM });
  try {
    await engine.start();
    sh(root, 'checkout', '-q', '-b', 'something-else');
    fs.writeFileSync(path.join(root, 'unrelated.md'), 'x\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'unrelated');
    engine.userMessage('next');
    await until(() => finals(hub).length === 2, 'the second result');
    assert.ok(!sh(root, 'ls-tree', '--name-only', finals(hub)[1].branch).includes('unrelated.md'));
    assert.ok(hub.of('warning').some((w) => /started on main[\s\S]*something-else/.test(w.text)));
  } finally {
    await engine.close();
  }
});

test('/stop when the run is done stops nothing, and the next request still works', async () => {
  const { runCommand, parseInput } = await import('../src/tui/commands.js');
  const { engine, hub } = makeEngine({ team: TEAM });
  try {
    await engine.start();
    assert.match(runCommand(parseInput('/stop'), { engine }).notice, /Nothing is running/);
    engine.stop();
    engine.userMessage('go on');
    await until(() => finals(hub).length === 2, 'the second result');
  } finally {
    await engine.close();
  }
});

test('@name after the run: that member answers in the chat; what it changes goes into the result', async () => {
  const { engine, hub, root } = makeEngine({ team: TEAM });
  const store = createStore(hub, { engine });
  try {
    await engine.start();
    const branch = finals(hub)[0].branch;
    const before = sh(root, 'rev-parse', branch);
    engine.userMessage('why this structure?', 'cx');
    engine.userMessage('please change the title', 'cl'); // the second waits for the first
    await until(() => hub.of('message').filter((m) => m.to === 'user').length === 2, 'two answers');
    await until(() => engine.state.phase === 'done');
    const said = store.getState().chat.filter((c) => c.kind === 'message' && c.to === 'user').map((c) => [c.from, c.text]);
    assert.deepEqual(said, [['cx', 'You asked: why this structure?'], ['cl', 'Changed as you asked: please change the title']]);
    assert.equal(hub.of('plan').filter((e) => e.verdict === 'draft').length, 1, 'no new plan');
    assert.notEqual(sh(root, 'rev-parse', branch), before);
    assert.equal(show(root, branch, 'direct-cl.md'), 'please change the title');
    assert.ok(store.getState().final, 'the result is still there');
    assert.equal(engine.memberStatus('cl'), 'idle');
  } finally {
    await engine.close();
  }
});

test('a message sent while the team is finishing is not lost: it starts when the result is there', async () => {
  const { engine, hub } = makeEngine({ team: TEAM });
  let sent = false;
  hub.subscribe((e) => {
    if (e.type === 'engine_phase' && e.phase === 'finishing' && !sent) (sent = true), engine.userMessage('and a footer');
  });
  try {
    await engine.start();
    await until(() => finals(hub).length === 2, 'the second result');
    assert.equal(engine.task, 'and a footer');
  } finally {
    await engine.close();
  }
});

test('a finished session can be resumed and continued', async () => {
  const { engine, hub, root, accounts, ...rest } = makeEngine({ team: TEAM });
  await engine.start();
  await engine.close();
  const n = finals(hub).length;
  const again = await TeamEngine.resume({ root, sessionId: engine.id, accounts, hub, tools: engine.toolCfgs, extraEnv: engine.extraEnv, skills: engine.skillOpts, userHome: engine.userHome, home: rest.home });
  try {
    assert.equal(again.state.phase, 'done', diag(hub));
    again.userMessage('one more thing');
    await until(() => finals(hub).length === n + 1, 'the next result');
    assert.equal(again.state.phase, 'done', diag(hub));
    assert.match(finals(hub).at(-1).reportPath, /REPORT-2\.md$/);
    assert.match(show(root, finals(hub).at(-1).branch, 'cl-t1.md'), /Written by cl\.[\s\S]*Written by cl\./);
  } finally {
    await again.close();
  }
});

test('compare: the next request goes on from the solution that was kept, not from the others', async () => {
  const { engine, hub, root } = makeEngine({ team: TEAM, compare: true });
  try {
    await engine.start();
    assert.equal(engine.state.phase, 'done', diag(hub));
    const winner = engine.winner.member;
    const loser = ['cl', 'ag', 'cx'].find((n) => n !== winner);
    const old = engine.ws.branches[loser];
    engine.userMessage('polish it');
    await until(() => finals(hub).length === 2, 'the second result');
    const branch = finals(hub)[1].branch;
    const files = sh(root, 'ls-tree', '--name-only', branch).split('\n');
    const losers = sh(root, 'diff', '--name-only', `main...${old}`).split('\n');
    assert.ok(losers.length && !losers.some((f) => files.includes(f) && !/-t\d+\.md$/.test(f)));
    assert.notEqual(engine.ws.branches[loser], old, 'the other solution stays on its own branch');
    assert.match(log(root, old), /gathercode\(/);
  } finally {
    await engine.close();
  }
});

test('shared folder (no git): the next request works too', async () => {
  const { tmpDir } = await import('./helpers.js');
  const { engine, hub } = makeEngine({ team: TEAM, root: tmpDir('gc-plain-') });
  try {
    await engine.start();
    engine.userMessage('more');
    await until(() => finals(hub).length === 2, 'the second result');
    assert.equal(engine.state.phase, 'done', diag(hub));
  } finally {
    await engine.close();
  }
});

test('typing to a stopped team says that nobody reads it, instead of nothing', async () => {
  const { engine, hub } = makeEngine({ team: { ...TEAM, approvePlan: true } });
  try {
    await engine.start();
    engine.stop();
    engine.userMessage('hello?');
    assert.match(hub.of('warning').at(-1).text, /stopped[\s\S]*\/resume/);
  } finally {
    await engine.close();
  }
});

test('gathercode --headless --resume <id> "task": the next request without the UI', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { ROOT, tmpDir } = await import('./helpers.js');
  const { listSessions } = await import('../src/team/state.js');
  const { makeRepo } = await import('./helpers.js');
  const root = makeRepo();
  const env = { ...process.env, FAKE_DELAY: '1', GATHERCODE_HOME: tmpDir() };
  const gc = (...args) => execFileSync(process.execPath, [path.join(ROOT, 'bin', 'gathercode.js'), '-w', root, '--mock', '--headless', '--quick', ...args], { encoding: 'utf8', env });
  gc('first job');
  const { id } = listSessions(root)[0];
  // each --mock run makes its own accounts, so the second one names them as the first did
  const out = gc('--resume', id, 'second job');
  assert.match(out, /second job|REPORT-2/);
  assert.equal(listSessions(root)[0].task, 'second job');
  assert.equal(listSessions(root)[0].phase, 'done');
  assert.ok(spawnSync('git', ['log', '-1', `gathercode/${id}/integration`], { cwd: root }).status === 0);
});
