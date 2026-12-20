import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine, concurrency, diag } from './team-helpers.js';

test('kickoff runs all members in parallel', async () => {
  const { engine, hub } = makeEngine({ env: { FAKE_DELAY: '40' } });
  try {
    await engine.start();
    assert.equal(engine.state.phase, 'awaiting_approval', engine.state.error);
    const kicks = hub.of('kickoff');
    assert.deepEqual(kicks.map((k) => k.member).sort(), ['ag', 'cl', 'cx'], diag(hub));
    assert.ok(kicks.every((k) => k.data && typeof k.data.understanding === 'string'));
    assert.ok(concurrency(hub, (e) => e.label === 'kickoff') >= 2, 'kickoff turns overlapped');
    const phases = hub.of('engine_phase').map((e) => e.phase);
    assert.deepEqual(phases.slice(0, 4), ['setup', 'kickoff', 'planning', 'awaiting_approval']);
    assert.equal(hub.of('approval_needed').length, 1);
  } finally {
    await engine.close();
  }
});

test('lead elected by votes', async () => {
  const { engine, hub } = makeEngine({ env: { FAKE_VOTE: '*=ag' } });
  try {
    await engine.start();
    assert.equal(engine.state.lead, 'ag');
    assert.equal(engine.board.lead, 'ag');
    const ev = hub.of('lead')[0];
    assert.equal(ev.member, 'ag');
    assert.deepEqual(ev.votes, { ag: 3 });
    const draft = hub.of('plan').find((p) => p.verdict === 'draft');
    assert.equal(draft.by, 'ag');
    assert.equal(draft.round, 1);
  } finally {
    await engine.close();
  }
});

test('vote ties go to the earlier member in team order', async () => {
  const { engine } = makeEngine({ env: { FAKE_VOTE: 'cl=cx,ag=ag,cx=cl' } });
  try {
    await engine.start();
    assert.equal(engine.state.lead, 'cl');
  } finally {
    await engine.close();
  }
});

test('fixed lead respected', async () => {
  const { engine, hub } = makeEngine({ team: { lead: 'cx' }, env: { FAKE_VOTE: '*=ag' } });
  try {
    await engine.start();
    assert.equal(engine.state.lead, 'cx');
    assert.equal(hub.of('lead')[0].member, 'cx');
  } finally {
    await engine.close();
  }
});

test('objection triggers a revise round', async () => {
  const { engine, hub } = makeEngine({ env: { FAKE_OBJECT: 'cx' } });
  try {
    await engine.start();
    const plans = hub.of('plan');
    const objections = plans.filter((p) => p.verdict === 'object');
    assert.deepEqual(objections.map((p) => [p.by, p.round]), [['cx', 1]]);
    assert.match(objections[0].comments, /test/i);
    assert.equal(plans.filter((p) => p.verdict === 'revised').length, 1);
    assert.equal(plans.filter((p) => p.verdict === 'agree' && p.round === 2).length, 2);
    const fin = hub.of('plan_final')[0];
    assert.deepEqual(fin.dissent, []);
    assert.ok(fin.plan.tasks.length >= 3);
    assert.equal(engine.board.planFinal, true);
    assert.ok(engine.board.tasks.every((t) => ['cl', 'ag', 'cx'].includes(t.owner)));
  } finally {
    await engine.close();
  }
});

test('round limit keeps the last plan and records dissent', async () => {
  const { engine, hub } = makeEngine({ team: { maxPlanRounds: 1 }, env: { FAKE_OBJECT: 'cx' } });
  try {
    await engine.start();
    assert.equal(hub.of('plan').filter((p) => p.verdict === 'revised').length, 0);
    const fin = hub.of('plan_final')[0];
    assert.deepEqual(fin.dissent.map((d) => d.member), ['cx']);
    assert.equal(engine.state.phase, 'awaiting_approval');
  } finally {
    await engine.close();
  }
});

test('approval feedback triggers revise and waits again', async () => {
  const { engine, hub } = makeEngine();
  try {
    await engine.start();
    const v1 = engine.board.planVersion;
    await engine.approve('Please add one more testing task');
    assert.equal(engine.state.phase, 'awaiting_approval');
    assert.ok(engine.board.planVersion > v1);
    assert.ok(hub.of('turn_start').some((e) => e.label === 'approve_revise' && e.member === engine.state.lead));
    assert.equal(hub.of('approval_needed').length, 2);
    assert.equal(hub.of('plan_final').length, 2);
  } finally {
    await engine.close();
  }
});

test('failed member does not stop the team', async () => {
  const { engine, hub } = makeEngine({ env: { FAKE_FAIL: 'ag:kickoff' }, tools: { codex: { command: '/nonexistent/gc-codex', prefixArgs: [] } } });
  try {
    await engine.start();
    assert.equal(engine.state.phase, 'awaiting_approval', engine.state.error);
    assert.equal(engine.state.lead, 'cl');
    const failed = hub.of('member_failed').map((e) => e.member).sort();
    assert.deepEqual(failed, ['ag', 'cx']);
    assert.match(hub.of('member_failed', 'cx')[0].reason, /CLI not found/);
    assert.ok(hub.of('warning').length >= 2);
    assert.ok(engine.board.tasks.every((t) => t.owner === 'cl'));
    assert.equal(engine.memberStatus('ag'), 'failed');
  } finally {
    await engine.close();
  }
});

test('no usable member is an error', async () => {
  const { engine, hub } = makeEngine({ members: [{ name: 'solo', tool: 'claude', accounts: ['A'], roles: 'auto' }], env: { FAKE_FAIL: 'solo:kickoff' } });
  try {
    await engine.start();
    assert.equal(engine.state.phase, 'error');
    assert.match(engine.state.error, /member/);
    assert.equal(hub.of('error').length, 1);
  } finally {
    await engine.close();
  }
});

test('invalid team is an error before anything runs', async () => {
  const { engine, hub } = makeEngine({ members: [{ name: 'x', tool: 'claude', accounts: ['no-such-account'], roles: 'auto' }], register: false, accounts: [['claude', 'A']] });
  try {
    await engine.start();
    assert.equal(engine.state.phase, 'error');
    assert.match(engine.state.error, /no-such-account/);
    assert.equal(hub.of('turn_start').length, 0);
  } finally {
    await engine.close();
  }
});

test('text typed while awaiting approval is plan feedback; @messages wait for the run', async () => {
  const { engine, hub } = makeEngine();
  try {
    await engine.start();
    engine.userMessage('Please split the UI work into one more task', 'ag');
    await engine.userMessage('Please add a testing task too');
    assert.equal(engine.state.phase, 'awaiting_approval');
    assert.ok(hub.of('turn_start').some((e) => e.label === 'approve_revise'));
    assert.equal(engine.board.messages.length, 0);
    const started = engine.approve();
    await new Promise((r) => setTimeout(r, 50));
    const mail = engine.board.messages.find((m) => m.to === 'ag' && m.from === 'user');
    assert.ok(mail, 'pending @message delivered when the run starts');
    assert.match(mail.text, /split/);
    engine.stop();
    await started;
  } finally {
    await engine.close();
  }
});

const labels = (hub) => hub.of('turn_start').map((e) => `${e.member}:${e.label}`);

test('auto planning skips the kickoff; teammates still talk over even a small plan', async () => {
  const { engine, hub } = makeEngine({ team: { planning: 'auto' }, env: { FAKE_SIZE: 'small' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'awaiting_approval', `${st.error}${diag(hub)}`);
    assert.equal(hub.of('kickoff').length, 0);
    assert.deepEqual(labels(hub).sort(), ['ag:plan_review', 'cl:plan_draft', 'cx:plan_review']);
    assert.equal(hub.of('lead')[0].reason, 'auto');
    assert.equal(hub.of('plan').find((e) => e.verdict === 'draft').size, 'small');
  } finally {
    await engine.close();
  }
});

test('a lone member plans without a review', async () => {
  const { engine, hub } = makeEngine({ team: { planning: 'auto' }, members: [{ name: 'solo', tool: 'claude', accounts: ['A'], roles: 'auto' }] });
  try {
    await engine.start();
    assert.deepEqual(labels(hub), ['solo:plan_draft']);
  } finally {
    await engine.close();
  }
});

test('the planning talk: reviewers answer the lead, the lead answers them by name', async () => {
  const { engine, hub } = makeEngine({ team: { planning: 'auto' }, env: { FAKE_OBJECT: 'cx' } });
  try {
    await engine.start();
    const plans = hub.of('plan');
    const objection = plans.find((p) => p.verdict === 'object');
    assert.equal(objection.to, 'cl', 'a review is addressed to the lead');
    const revised = plans.find((p) => p.verdict === 'revised');
    assert.match(revised.comments, /cx/, "the lead's reply names whose suggestion it took");
    assert.ok(engine.board.tasks.some((t) => t.owner === 'cx' && /test/i.test(t.title)), 'the revision took the suggestion');
    // round 2 reviewers see what was said in round 1
    const r2 = hub.of('turn_start').filter((e) => e.label === 'plan_review').slice(-2);
    assert.equal(r2.length, 2);
    assert.ok(plans.filter((p) => p.verdict === 'agree' && p.round === 2).every((p) => p.to === 'cl'));
  } finally {
    await engine.close();
  }
});

test('quick planning never reviews and keeps a configured lead', async () => {
  const { engine, hub } = makeEngine({ team: { planning: 'quick', lead: 'cx' }, env: { FAKE_SIZE: 'large' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'awaiting_approval', `${st.error}${diag(hub)}`);
    assert.deepEqual(labels(hub), ['cx:plan_draft']);
    assert.equal(hub.of('lead')[0].reason, 'fixed');
  } finally {
    await engine.close();
  }
});

test('team changes from the UI: roles apply to the running team, new members wait for the next run', async () => {
  const { engine } = makeEngine({ team: { planning: 'quick' } });
  try {
    await engine.start();
    const next = structuredClone(engine.rawTeam);
    next.members.find((m) => m.name === 'cx').roles = ['security'];
    next.members.push({ name: 'extra', tool: 'claude', accounts: ['A'], roles: 'auto' });
    const later = engine.applyTeam(next);
    assert.deepEqual(later, ['extra']);
    assert.deepEqual(engine.specs().find((s) => s.name === 'cx').roles, ['security']);
    assert.deepEqual(engine.members.get('cx').spec.roles, ['security']);
    assert.equal(engine.rawTeam, next, 'a restart or the next run uses the whole change');
  } finally {
    await engine.close();
  }
});
