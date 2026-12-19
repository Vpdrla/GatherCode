// Proof, not promises: the gate command and cross-model review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/board.js';
import { normalizePlan } from '../src/plan.js';
import { createBridgeHandlers } from '../src/bridge/handlers.js';
import { TOOLS as BRIDGE_TOOLS } from '../src/bridge/tools.js';
import { validateTeam, TEAM_DEFAULTS } from '../src/team/config.js';
import { reduce, initialState } from '../src/tui/store.js';
import { makeEngine, diag } from './team-helpers.js';
import { MemoryHub } from './helpers.js';

const run = (opts = {}) => makeEngine({ ...opts, team: { approvePlan: false, ...(opts.team ?? {}) } });
const NODE = JSON.stringify(process.execPath);
// fails (with a message) until the member's folder has gate-ok.txt
const GATE = `${NODE} -e "if (require('fs').existsSync('gate-ok.txt')) process.exit(0); console.error('GATE: missing gate-ok.txt'); process.exit(1)"`;
const TOOL_OF = { cl: 'claude', ag: 'agy', cx: 'codex' };

async function waitFor(pred, ms = 20000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

// ---- bridge ----------------------------------------------------------------------------------
function bridgeCtx(checks) {
  const names = ['a', 'b'];
  const board = new Board({ members: names });
  board.setLead('a');
  board.setPlan(normalizePlan({ tasks: [{ id: 't1', title: 'Core', owner: 'a', review_by: 'b' }, { id: 't2', title: 'UI', owner: 'b' }] }, names));
  const members = new Map(names.map((n) => [n, { dir: '.', injector: { paths: () => [] } }]));
  const verdicts = [];
  const reopened = [];
  const handle = createBridgeHandlers({
    board,
    hub: new MemoryHub(),
    members,
    checks: {
      needsCheck: (t) => checks(t),
      verdict: (me, t, verdict, notes) => (verdicts.push({ me, id: t.id, verdict, notes }), { ok: true }),
      reopened: (t) => reopened.push(t.id),
    },
  });
  return { board, handle, verdicts, reopened };
}

test('marking a task done puts it in review while checks are due', async () => {
  const { board, handle } = bridgeCtx((t) => (t.id === 't1' ? 'cmd, then b reviews it' : null));
  const r = await handle('a', 'task_update', { task_id: 't1', status: 'done', summary: 'ok' });
  assert.equal(board.getTask('t1').status, 'review');
  assert.match(r.text, /t1 is in review: cmd, then b reviews it/);
  await handle('b', 'task_update', { task_id: 't2', status: 'done' });
  assert.equal(board.getTask('t2').status, 'done');
  // an owner cannot skip review by setting it directly
  await handle('b', 'task_update', { task_id: 't2', status: 'review' });
  assert.equal(board.getTask('t2').status, 'done');
});

test('review_verdict is for the task\'s reviewer, on a task in review', async () => {
  const { board, handle, verdicts } = bridgeCtx(() => 'b reviews it');
  assert.ok(BRIDGE_TOOLS.some((t) => t.name === 'review_verdict'));
  assert.match((await handle('b', 'review_verdict', { task_id: 't1', verdict: 'approve' })).text, /not waiting for review/);
  await handle('a', 'task_update', { task_id: 't1', status: 'done' });
  assert.match((await handle('a', 'review_verdict', { task_id: 't1', verdict: 'approve' })).text, /reviewed by b, not you/);
  assert.match((await handle('b', 'review_verdict', { task_id: 't1', verdict: 'maybe' })).text, /approve or changes/);
  assert.match((await handle('b', 'review_verdict', { task_id: 't1', verdict: 'changes' })).text, /notes/);
  const ok = await handle('b', 'review_verdict', { task_id: 't1', verdict: 'changes', notes: 'Handle empty input' });
  assert.equal(ok.isError, false);
  assert.deepEqual(verdicts, [{ me: 'b', id: 't1', verdict: 'changes', notes: 'Handle empty input' }]);
  assert.equal(board.getTask('t1').status, 'review');
});

// ---- config / UI ------------------------------------------------------------------------------
test('gate, gateTimeoutMin and crossReview are checked in team.json', () => {
  assert.equal(TEAM_DEFAULTS.gate, null);
  assert.equal(TEAM_DEFAULTS.crossReview, true);
  assert.equal(TEAM_DEFAULTS.gateTimeoutMin, 10);
  const members = [{ name: 'a', tool: 'claude', accounts: ['x'] }];
  const accounts = { get: () => ({ tool: 'claude' }), list: () => [{ tool: 'claude', name: 'x' }] };
  assert.equal(validateTeam({ members, gate: 'npm test' }, { accounts }).ok, true);
  assert.match(validateTeam({ members, gate: '  ' }, { accounts }).errors.join(), /gate must be a command/);
  assert.match(validateTeam({ members, gate: 5 }, { accounts }).errors.join(), /gate must be a command/);
  assert.match(validateTeam({ members, gateTimeoutMin: 0 }, { accounts }).errors.join(), /gateTimeoutMin/);
  assert.match(validateTeam({ members, crossReview: 'yes' }, { accounts }).errors.join(), /crossReview must be true or false/);
});

test('the UI tells gate results and review verdicts', () => {
  const st = initialState({ task: 'x', rawTeam: { members: [{ name: 'cl', tool: 'claude', accounts: ['a'] }] }, state: { phase: 'running' } });
  let s = reduce(st, { type: 'gate', member: 'cl', tasks: ['t1'], ok: false, code: 1, command: 'npm test' });
  assert.match(s.notices.at(-1).text, /npm test failed for t1 \(cl\): back to cl/);
  s = reduce(s, { type: 'gate', member: 'cl', tasks: ['t1'], ok: true, command: 'npm test' });
  assert.match(s.notices.at(-1).text, /npm test passed for t1/);
  s = reduce(s, { type: 'review', member: 'cx', task: 't1', owner: 'cl', verdict: 'changes', notes: 'Handle empty input' });
  assert.match(s.chat.at(-1).text, /Asked cl for changes on t1: Handle empty input/);
  s = reduce(s, { type: 'review', member: 'cx', task: 't1', owner: 'cl', verdict: 'approve' });
  assert.match(s.chat.at(-1).text, /Approved t1/);
});

// ---- engine -----------------------------------------------------------------------------------
test('a failing gate sends the task back with its output; a fix passes it and only then it counts', async () => {
  const { engine, hub } = run({ team: { gate: GATE, crossReview: false }, env: { FAKE_GATE_FIX: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const gates = hub.of('gate');
    assert.ok(gates.some((g) => !g.ok && /GATE: missing gate-ok\.txt/.test(g.tail)), `a gate failed with its output${diag(hub)}`);
    for (const t of engine.board.tasks) {
      assert.equal(t.status, 'done');
      const mine = gates.filter((g) => g.tasks.includes(t.id));
      assert.ok(mine.length && mine.at(-1).ok, `${t.id}'s last gate passed`);
      // done only after a passing gate
      const doneAt = hub.events.findIndex((e) => e.type === 'task' && e.task.id === t.id && e.task.status === 'done');
      const passAt = hub.events.findIndex((e) => e.type === 'gate' && e.ok && e.tasks.includes(t.id));
      assert.ok(passAt >= 0 && passAt < doneAt, `${t.id}: gate passed before done`);
    }
    // the dependent task starts only after its dependencies passed the gate
    const last = engine.board.tasks.at(-1);
    const startAt = hub.events.findIndex((e) => e.type === 'work_tasks' && e.tasks.includes(last.id));
    for (const d of last.depends_on) assert.ok(hub.events.findIndex((e) => e.type === 'gate' && e.ok && e.tasks.includes(d)) < startAt, `${d} passed before ${last.id} started`);
    const fin = hub.of('final')[0];
    assert.match(fin.report, /## Checks[\s\S]*passed on try 2/);
  } finally {
    await engine.close();
  }
});

test('a gate that keeps failing blocks the task after three tries', async () => {
  const { engine, hub } = run({ team: { gate: `${NODE} -e "process.exit(3)"`, crossReview: false, lead: 'cl' } });
  const started = engine.start();
  try {
    await waitFor(() => engine.board?.tasks?.some((t) => t.status === 'blocked'));
    const t = engine.board.tasks.find((x) => x.status === 'blocked');
    assert.match(t.summary, /gate/);
    assert.equal(hub.of('gate').filter((g) => g.tasks.includes(t.id) && !g.ok).length, 3);
  } finally {
    engine.stop();
    await started;
    await engine.close();
  }
});

test('cross-model review: a member on another tool approves each task before it counts as done', async () => {
  const { engine, hub } = run({ team: { crossReview: true } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const reviews = hub.of('review');
    for (const t of engine.board.tasks) {
      assert.ok(t.review_by, `${t.id} has a reviewer`);
      assert.notEqual(TOOL_OF[t.review_by], TOOL_OF[t.owner], `${t.id}: reviewer on another tool`);
      const r = reviews.find((x) => x.task === t.id && x.verdict === 'approve');
      assert.ok(r, `${t.id} approved${diag(hub)}`);
      assert.equal(r.member, t.review_by);
      const doneAt = hub.events.findIndex((e) => e.type === 'task' && e.task.id === t.id && e.task.status === 'done');
      assert.ok(hub.events.indexOf(r) < doneAt, `${t.id}: approved before done`);
    }
    assert.match(hub.of('final')[0].report, /## Checks[\s\S]*approved by/);
  } finally {
    await engine.close();
  }
});

test('requested changes go back to the owner with the reviewer\'s notes', async () => {
  const { engine, hub } = run({ team: { crossReview: true }, env: { FAKE_CHANGES: 'cl,ag,cx' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const t1 = engine.board.getTask('t1');
    const verdicts = hub.of('review').filter((r) => r.task === 't1').map((r) => r.verdict);
    assert.deepEqual(verdicts, ['changes', 'approve']);
    assert.ok(hub.events.some((e) => e.type === 'text' && e.member === t1.owner && /fixing: Please handle empty input/.test(e.text)), `owner saw the notes${diag(hub)}`);
  } finally {
    await engine.close();
  }
});

test('a reviewer that gives no verdict does not hold the work forever', async () => {
  const { engine, hub } = run({ team: { crossReview: true }, env: { FAKE_NO_VERDICT: 'cl,ag,cx' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.ok(engine.board.tasks.every((t) => t.status === 'done'));
    assert.ok(hub.of('warning').some((w) => /gave no review verdict/.test(w.text)));
    assert.match(hub.of('final')[0].report, /no verdict/);
  } finally {
    await engine.close();
  }
});

test('an owner who reopens a task in review gets its checks run again', async () => {
  const { board, handle, reopened } = bridgeCtx(() => 'cmd');
  await handle('a', 'task_update', { task_id: 't1', status: 'done' });
  assert.equal(board.getTask('t1').status, 'review');
  await handle('a', 'task_update', { task_id: 't1', status: 'in_progress' });
  assert.equal(board.getTask('t1').status, 'in_progress');
  assert.deepEqual(reopened, ['t1']);
});
