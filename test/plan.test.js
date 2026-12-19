import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlan, planToText } from '../src/plan.js';

const M = ['claude-a', 'gem-1', 'codex-1'];

test('normalizePlan assigns unknown owners across members', () => {
  const r = normalizePlan({ plan: { tasks: [{ title: 'A', owner: 'claude-a' }, { title: 'B', owner: 'nobody' }, { title: 'C' }, { title: 'D', owner: 'GEM-1' }] } }, M);
  assert.deepEqual(r.tasks.map((t) => t.owner), ['claude-a', 'gem-1', 'codex-1', 'gem-1']);
  assert.deepEqual(r.tasks.map((t) => t.id), ['t1', 't2', 't3', 't4']);
  assert.equal(r.warnings.length, 2);
  assert.equal(r.tasks[0].status, 'pending');
});

test('normalizePlan keeps stages and review_by', () => {
  const r = normalizePlan({ stages: [{ name: 'Design' }, { id: 'impl', name: 'Build' }], tasks: [
    { id: 'a', title: 'Design the API', owner: 'claude-a', stage: 'Design', review_by: 'gem-1' },
    { id: 'b', title: 'Build the API', owner: 'codex-1', stage: 'impl', depends_on: ['a'], review_by: 'codex-1' },
    { id: 'c', title: '?', owner: 'gem-1', stage: 'no-such-stage' },
  ] }, M);
  assert.deepEqual(r.stages, [{ id: 's1', name: 'Design', goal: '' }, { id: 'impl', name: 'Build', goal: '' }]);
  assert.deepEqual(r.tasks.map((t) => t.stage), ['s1', 'impl', '']);
  assert.equal(r.tasks[0].review_by, 'gem-1');
  assert.equal(r.tasks[1].review_by, null);
  assert.match(planToText(r), /\[Design\][\s\S]*\[a\] \(claude-a, pending\) Design the API[\s\S]*\[Build\][\s\S]*\[b\]/);
});

test('normalizePlan breaks dependency cycle with warning and rejects empty', () => {
  const r = normalizePlan({ tasks: [{ id: 'a', owner: 'gem-1', depends_on: ['b'] }, { id: 'b', owner: 'gem-1', depends_on: ['a'] }] }, M);
  assert.equal(r.tasks.flatMap((t) => t.depends_on).length, 1);
  assert.ok(r.warnings.some((w) => /cycle/.test(w)));
  assert.equal(normalizePlan({ tasks: [] }, M), null);
  assert.equal(normalizePlan(null, M), null);
});

test('round 2 reviewers see what was said, and the lead is asked to answer by name', async () => {
  const P = await import('../src/team/prompts.js');
  const me = { name: 'gem-1', tool: 'agy', roles: 'auto' };
  const first = P.planReviewPrompt({ task: 'x', me, team: M, lead: 'claude-a', planText: 't1', planJson: '{}', round: 1, language: 'en' });
  assert.doesNotMatch(first, /last round/);
  const earlier = { rationale: 'Took codex-1 advice.', reviews: [{ member: 'codex-1', verdict: 'object', comments: 'Split testing out.' }, { member: 'gem-1', verdict: 'agree', comments: 'Fine.' }] };
  const second = P.planReviewPrompt({ task: 'x', me, team: M, lead: 'claude-a', planText: 't1', planJson: '{}', round: 2, language: 'en', earlier });
  assert.match(second, /codex-1 \(objected\): Split testing out\./);
  assert.match(second, /claude-a \(lead\), revising: Took codex-1 advice\./);
  const revise = P.planRevisePrompt({ task: 'x', me: { name: 'claude-a', tool: 'claude' }, team: M, planJson: '{}', objections: [{ member: 'codex-1', comments: 'Split testing out.' }], agreed: [{ member: 'gem-1', comments: 'Fine.' }], round: 2, language: 'en' });
  assert.match(revise, /Objections:\n- codex-1: Split testing out\./);
  assert.match(revise, /Agreed, with these comments:\n- gem-1: Fine\./);
  assert.match(revise, /at whose suggestion \(by name\)/);
});
