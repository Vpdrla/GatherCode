// Compare mode: every member solves the same request on its own; the lead keeps the best one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine, diag } from './team-helpers.js';
import { sh, tmpDir } from './helpers.js';

const run = (opts = {}) => makeEngine({ ...opts, compare: true, team: { approvePlan: false, lead: 'cl', crossReview: true, ...(opts.team ?? {}) } });
const files = (root, branch) => sh(root, 'ls-tree', '-r', '--name-only', branch).split('\n').filter(Boolean);

test('compare: each member solves it alone, the lead picks one, only that one is integrated', async () => {
  const { engine, hub, root } = run({ env: { FAKE_WINNER: 'ag' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const tasks = engine.board.tasks;
    assert.deepEqual(tasks.map((t) => [t.id, t.owner]), [['t1', 'cl'], ['t2', 'ag'], ['t3', 'cx'], ['compare', 'cl']]);
    assert.ok(tasks.every((t) => !t.review_by), 'no cross review of independent solutions');
    assert.deepEqual(tasks.at(-1).depends_on, ['t1', 't2', 't3']);
    assert.match(tasks.find((t) => t.id === 't2').description, /on your own/);
    const kept = hub.of('compared')[0];
    assert.equal(kept.winner, 'ag');
    const fin = hub.of('final')[0];
    const got = files(root, fin.branch);
    assert.ok(got.includes('ag-t2.md'), `winner's work integrated: ${got}`);
    assert.ok(!got.includes('cl-t1.md') && !got.includes('cx-t3.md'), `only the winner: ${got}`);
    assert.match(fin.report, /## Solutions[\s\S]*ag .*★ kept/);
    assert.match(fin.report, /gathercode\/s1\/cx/);
    // nobody merged the others' solutions into their folder
    assert.equal(hub.of('merge').filter((m) => m.member !== 'integration').length, 0);
  } finally {
    await engine.close();
  }
});

test('compare: without a valid winner the lead\'s own solution is kept', async () => {
  const { engine, hub, root } = run({ env: { FAKE_WINNER: 'nobody' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.ok(hub.of('warning').some((w) => /no valid winner/.test(w.text)));
    const got = files(root, hub.of('final')[0].branch);
    assert.ok(got.includes('cl-t1.md') && !got.includes('ag-t2.md'), `${got}`);
  } finally {
    await engine.close();
  }
});

test('compare needs a git repository', async () => {
  const { engine, hub } = run({ root: tmpDir('gc-plain-') });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'error');
    assert.match(st.error, /Compare mode needs a git repository/);
  } finally {
    await engine.close();
  }
  void hub;
});
