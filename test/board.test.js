import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/board.js';
import { normalizePlan } from '../src/plan.js';
import { readyTasks, isDeadlocked, allSettled } from '../src/scheduler.js';

const M = ['a', 'b', 'c'];
function board() {
  const bd = new Board({ members: M });
  bd.setLead('a');
  bd.setPlan(normalizePlan({ stages: [{ name: 'Build' }], tasks: [
    { id: 't1', title: 'X', owner: 'a' },
    { id: 't2', title: 'Y', owner: 'b' },
    { id: 't3', title: 'Z', owner: 'c', depends_on: ['t2'] },
  ] }, M), { by: 'a', final: true });
  return bd;
}

test('editPlan adds/updates/removes and keeps status', () => {
  const bd = board();
  bd.updateTask('a', 't1', { status: 'done', summary: 'done' });
  const r = bd.editPlan('a', { add_stages: [{ name: 'Review' }], add_tasks: [{ title: 'Code review', owner: 'b', stage: 'Review', depends_on: ['t1'] }], update_tasks: [{ id: 't3', owner: 'a' }], remove_task_ids: ['t2'] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.added, ['t4']);
  assert.equal(bd.getTask('t1').status, 'done');
  assert.equal(bd.getTask('t1').summary, 'done');
  assert.equal(bd.getTask('t2'), null);
  assert.deepEqual(bd.getTask('t3').depends_on, []);
  assert.equal(bd.getTask('t3').owner, 'a');
  assert.equal(bd.getTask('t4').stage, 's2');
  assert.equal(bd.planVersion, 2);
  assert.equal(bd.editPlan('a', { add_tasks: [{ title: 'q', owner: 'zzz' }] }).ok, false);
  assert.equal(bd.editPlan('a', { update_tasks: [{ id: 't1', depends_on: ['t4'] }, { id: 't4', depends_on: ['t1'] }] }).ok, false);
  assert.equal(bd.getTask('t4').depends_on.length, 1, 'rejected edit leaves board untouched');
});

test('editPlan refuses removing in_progress task', () => {
  const bd = board();
  bd.updateTask('system', 't2', { status: 'in_progress' });
  const r = bd.editPlan('a', { remove_task_ids: ['t2'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /in_progress/);
});

test('board rejects update from non-owner', () => {
  const bd = board();
  assert.equal(bd.updateTask('b', 't1', { status: 'done' }).ok, false);
  assert.equal(bd.updateTask('system', 't1', { status: 'weird' }).ok, false);
});

test('messages to all and lead reach the right unread', () => {
  const bd = board();
  bd.addMessage({ from: 'b', to: 'all', text: 'to everyone' });
  bd.addMessage({ from: 'c', to: 'lead', text: 'to the lead' });
  bd.addMessage({ from: 'user', to: 'c', text: 'to c' });
  assert.deepEqual(bd.unread('a').map((m) => m.text), ['to everyone', 'to the lead']);
  assert.deepEqual(bd.unread('b').map((m) => m.text), []);
  assert.deepEqual(bd.unread('c', { consume: true }).map((m) => m.text), ['to everyone', 'to c']);
  assert.deepEqual(bd.unread('c').map((m) => m.text), []);
  assert.equal(bd.unread('a').length, 2, 'reading by c does not mark a');
});

test('proposal decide accept/reject', () => {
  const bd = board();
  const p = bd.propose({ by: 'b', kind: 'add_task', description: 'Add tests', payload: { title: 'T' } });
  assert.equal(p.id, 'p1');
  assert.equal(bd.pendingProposals().length, 1);
  assert.equal(bd.decide('p1', { by: 'a', accept: true, note: 'ok' }).ok, true);
  assert.equal(bd.pendingProposals().length, 0);
  assert.equal(bd.decide('p1', { by: 'a', accept: false }).ok, false);
  assert.equal(bd.decide('p9', { by: 'a', accept: true }).ok, false);
});

test('questions answered and reviews create messages', () => {
  const bd = board();
  const q = bd.ask({ from: 'b', text: 'Which DB?' });
  assert.equal(bd.openQuestions().length, 1);
  bd.answer(q.id, 'SQLite');
  assert.equal(bd.openQuestions().length, 0);
  assert.equal(bd.unread('b').at(-1).text, '[Answer to question q1] SQLite');
  bd.requestReview({ from: 'a', to: 'c', task_id: 't1', note: 'please look' });
  assert.match(bd.unread('c').at(-1).text, /Review request.*t1/);
});

test('scheduler: ready, deadlock, settled', () => {
  const bd = board();
  assert.deepEqual(readyTasks(bd, 'c').map((t) => t.id), []);
  bd.updateTask('b', 't2', { status: 'done' });
  assert.deepEqual(readyTasks(bd, 'c').map((t) => t.id), ['t3']);
  bd.updateTask('system', 't3', { status: 'failed' });
  bd.updateTask('a', 't1', { status: 'done' });
  assert.equal(allSettled(bd), true);
  assert.equal(isDeadlocked(bd, new Set()), false);
});
