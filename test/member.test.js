import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Member } from '../src/member.js';
import { AccountStore } from '../src/accounts.js';
import { getTool } from '../src/tools/index.js';
import { fakeToolCfg, MemoryHub, tmpDir } from './helpers.js';

function setup(toolId, names, { spec = {}, prepare } = {}) {
  const accounts = new AccountStore({ home: tmpDir() });
  for (const n of names) accounts.add(toolId, n);
  const hub = new MemoryHub();
  const member = new Member({
    spec: { name: 'm1', tool: toolId, model: '', effort: '', roles: 'auto', accounts: names, permission: 'auto', ...spec },
    tool: getTool(toolId),
    toolCfg: fakeToolCfg(toolId),
    flags: null,
    accounts,
    hub,
    cooldownMin: 60,
    handoff: () => '[handoff] so far: t1 in progress',
    prepareTurn: prepare ?? (async () => ({ argOpts: {}, rulesPrefix: '' })),
    cwd: tmpDir(),
  });
  return { member, accounts, hub };
}

test('claude member fails over and keeps session via transcript', async () => {
  const { member, accounts, hub } = setup('claude', ['work', 'backup']);
  const first = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] first turn', { label: 'a' });
  assert.equal(first.ok, true, first.error);
  assert.equal(member.account.name, 'work');
  const sid = member.sessionId;
  const second = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] second turn', { label: 'b', env: { FAKE_LIMIT_ACCOUNT: 'work' } });
  assert.equal(second.ok, true, second.error);
  assert.equal(member.account.name, 'backup');
  assert.equal(member.sessionId, sid);
  assert.ok(accounts.get('claude', 'work').limitedUntil > Date.now());
  assert.equal(hub.of('account_limited', 'm1').length, 1);
  const sw = hub.of('account_switched', 'm1')[0];
  assert.deepEqual([sw.from, sw.to, sw.carried], ['work', 'backup', 'transcript']);
  assert.equal(accounts.holder(accounts.get('claude', 'work')), null);
  assert.equal(accounts.holder(accounts.get('claude', 'backup')), 'm1');
});

test('agy member fails over with handoff summary', async () => {
  const { member, hub } = setup('agy', ['A', 'B']);
  await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] first turn', { label: 'a' });
  const r = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] continue', { label: 'b', env: { FAKE_LIMIT_ACCOUNT: 'A' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(member.account.name, 'B');
  assert.match(r.text, /handoff/);
  assert.equal(hub.of('account_switched', 'm1')[0].carried, 'summary');
});

test('all accounts limited returns limited with resetAt', async () => {
  const { member, hub } = setup('codex', ['A', 'B']);
  const r = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] x', { label: 'a', env: { FAKE_LIMIT_ACCOUNT: 'A,B' } });
  assert.equal(r.ok, false);
  assert.equal(r.limited, true);
  assert.ok(r.resetAt > Date.now());
  assert.equal(member.status, 'exhausted');
  assert.equal(hub.of('member_exhausted', 'm1').length, 1);
  assert.equal(hub.of('account_limited', 'm1').length, 2);
  assert.ok(member.exhaustedUntil() > Date.now());
});

test('account held by another member is skipped', async () => {
  const { member, accounts } = setup('opencode', ['X', 'Y']);
  accounts.setShare('opencode', 'X', 1);
  accounts.claim(accounts.get('opencode', 'X'), 'other');
  const r = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] x', { label: 'a' });
  assert.equal(r.ok, true, r.error);
  assert.equal(member.account.name, 'Y');
});

test('non-limit failure does not switch account', async () => {
  const { member, hub } = setup('claude', ['A', 'B']);
  const r = await member.turn('[[GC:PHASE=work]] [[GC:MEMBER=m1]] [[GC:TASKS=t1]]', { label: 'a', env: { FAKE_FAIL: 'm1:work' } });
  assert.equal(r.ok, false);
  assert.ok(!r.limited);
  assert.equal(member.account.name, 'A');
  assert.equal(hub.of('account_switched').length, 0);
  assert.equal(member.status, 'idle');
});

test('codex member prepends rules only on new sessions', async () => {
  const { member } = setup('codex', ['A'], { prepare: async () => ({ argOpts: {}, rulesPrefix: 'RULES-XYZ' }) });
  const a = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] one', { label: 'a' });
  assert.match(a.text, /RULES-XYZ/);
  const b = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] two', { label: 'b' });
  assert.doesNotMatch(b.text, /RULES-XYZ/);
});

test('member with no usable account reports it without spawning', async () => {
  const { member } = setup('claude', ['ghost']);
  member.spec.accounts = ['no-such-account'];
  const r = await member.turn('[[GC:PHASE=followup]] x', { label: 'a' });
  assert.equal(r.ok, false);
  assert.match(r.error, /no usable account/);
});

test('switchTo moves a claude member to another account and keeps the conversation', async () => {
  const { member, accounts, hub } = setup('claude', ['work', 'backup']);
  await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] first turn', { label: 'a' });
  const sid = member.sessionId;
  const r = member.switchTo(accounts.get('claude', 'backup'));
  assert.deepEqual(r, { ok: true, carried: 'transcript' });
  assert.equal(member.account.name, 'backup');
  assert.equal(hub.of('account_switched', 'm1')[0].manual, true);
  const next = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] second', { label: 'b' });
  assert.equal(next.ok, true, next.error);
  assert.equal(member.sessionId, sid);
  assert.equal(member.account.name, 'backup');
  accounts.setShare('claude', 'work', 1);
  accounts.claim(accounts.get('claude', 'work'), 'other');
  assert.equal(member.switchTo(accounts.get('claude', 'work')).ok, false);
});

test('switchTo on a tool without transcripts carries a summary', async () => {
  const { member, accounts } = setup('agy', ['A', 'B']);
  await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] first turn', { label: 'a' });
  assert.equal(member.switchTo(accounts.get('agy', 'B')).carried, 'summary');
  const r = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] continue', { label: 'b' });
  assert.match(r.text, /handoff/);
});

test('account held by another member means waiting, not exhausted', async () => {
  const { member, accounts, hub } = setup('claude', ['work']);
  accounts.setShare('claude', 'work', 1);
  accounts.claim(accounts.get('claude', 'work'), 'other');
  const r = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] x', { label: 'a' });
  assert.equal(r.ok, false);
  assert.equal(r.waiting, true);
  assert.match(r.error, /other/);
  assert.equal(member.status, 'idle');
  assert.equal(hub.of('member_exhausted').length, 0);
  assert.equal(hub.of('turn_start').length, 0);
  accounts.release(accounts.get('claude', 'work'), 'other');
  const ok = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] y', { label: 'b' });
  assert.equal(ok.ok, true, ok.error);
});

test('two members share one claude account at the same time', async () => {
  const { member, accounts, hub } = setup('claude', ['work']);
  const other = new Member({ spec: { ...member.spec, name: 'm2' }, tool: getTool('claude'), toolCfg: fakeToolCfg('claude'), accounts, hub, prepareTurn: async () => ({ argOpts: {}, rulesPrefix: '' }), cwd: tmpDir() });
  const [a, b] = await Promise.all([
    member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] one', { label: 'a', env: { FAKE_DELAY: '30' } }),
    other.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m2]] two', { label: 'b', env: { FAKE_DELAY: '30' } }),
  ]);
  assert.equal(a.ok, true, a.error);
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(accounts.holders(accounts.get('claude', 'work')).sort(), ['m1', 'm2']);
});

test('a turn that times out is not taken for an account out of usage, whatever the member wrote', async () => {
  const { member, accounts, hub } = setup('claude', ['work', 'backup']);
  member.timeoutMin = 0.01;
  const r = await member.turn('[[GC:PHASE=followup]] [[GC:MEMBER=m1]] add rate limiting', {
    label: 'a',
    env: { FAKE_HANG: 'm1:followup', FAKE_HANG_TEXT: 'Adding a rate limit: over quota the API answers 429 Too Many Requests.' },
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'timeout');
  assert.notEqual(r.limited, true);
  assert.equal(member.account.name, 'work');
  assert.equal(accounts.get('claude', 'work').limitedUntil, null);
  assert.equal(hub.of('account_limited', 'm1').length, 0);
});
