import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadTeam, saveTeam, validateTeam, defaultTeam, TEAM_DEFAULTS } from '../src/team/config.js';
import { AccountStore } from '../src/accounts.js';
import { tmpDir } from './helpers.js';

function store() {
  const s = new AccountStore({ home: tmpDir() });
  s.add('claude', 'work');
  s.add('claude', 'backup');
  s.add('agy', 'personal');
  return s;
}

test('team defaults', () => {
  assert.deepEqual({ ...TEAM_DEFAULTS, members: undefined }, { lead: 'auto', planning: 'auto', maxParallel: 6, approvePlan: true, maxPlanRounds: 3, cooldownMin: 60, waitForReset: true, msgWakeCap: 3, gate: null, gateTimeoutMin: 10, crossReview: true, pr: false, sandbox: false, members: undefined });
});

test('save and load round trip', () => {
  const ws = tmpDir();
  assert.equal(loadTeam(ws), null);
  saveTeam(ws, { members: [{ name: 'claude-a', tool: 'claude', accounts: ['work'], roles: 'design, review' }] });
  const t = loadTeam(ws);
  assert.equal(t.maxParallel, 6);
  assert.deepEqual(t.members[0].roles, ['design', 'review']);
  assert.equal(t.members[0].permission, 'auto');
  assert.ok(fs.existsSync(path.join(ws, '.gathercode', 'team.json')));
  fs.writeFileSync(path.join(ws, '.gathercode', 'team.json'), '{oops');
  assert.throws(() => loadTeam(ws), /team\.json/);
});

test('validateTeam flags wrong-tool account and duplicate names', () => {
  const v = validateTeam({ members: [
    { name: 'x', tool: 'claude', accounts: ['personal'] },
    { name: 'x', tool: 'agy', accounts: ['personal'] },
    { name: 'bad name', tool: 'notatool', accounts: [] },
  ], lead: 'nobody' }, { accounts: store() });
  assert.equal(v.ok, false);
  const e = v.errors.join('\n');
  assert.match(e, /personal.*claude/);
  assert.match(e, /Duplicate/);
  assert.match(e, /notatool/);
  assert.match(e, /Member name/);
  assert.match(e, /account/);
  assert.match(e, /Lead 'nobody'/);
});

test('planning defaults to auto and only accepts auto, quick or full', () => {
  assert.equal(TEAM_DEFAULTS.planning, 'auto');
  const ok = validateTeam({ planning: 'quick', members: [{ name: 'x', tool: 'claude', accounts: ['work'] }] }, { accounts: store() });
  assert.equal(ok.ok, true, ok.errors.join());
  const bad = validateTeam({ planning: 'weird', members: [{ name: 'x', tool: 'claude', accounts: ['work'] }] }, { accounts: store() });
  assert.match(bad.errors.join(), /planning must be one of auto, quick, full/);
});

test('member names that could escape a path are rejected', () => {
  for (const name of ['..', '.hidden', 'a..b', 'a/b']) {
    const v = validateTeam({ members: [{ name, tool: 'claude', accounts: ['work'] }] }, { accounts: store() });
    assert.equal(v.ok, false, name);
    assert.match(v.errors.join(), /Member name/, name);
  }
});

test('member names may use letters from any script', () => {
  for (const name of ['zoë', 'José-2', '漢字']) {
    const v = validateTeam({ members: [{ name, tool: 'claude', accounts: ['work'] }] }, { accounts: store() });
    assert.equal(v.ok, true, `${name}: ${v.errors.join()}`);
  }
});

test('ask permission on non-claude warns and becomes auto', () => {
  const v = validateTeam({ members: [{ name: 'g', tool: 'agy', accounts: ['personal'], permission: 'ask' }, { name: 'c', tool: 'claude', accounts: ['work', 'backup'], permission: 'ask', roles: 'auto' }] }, { accounts: store() });
  assert.equal(v.ok, true, v.errors.join());
  assert.equal(v.team.members[0].permission, 'auto');
  assert.equal(v.team.members[1].permission, 'ask');
  assert.equal(v.team.members[1].roles, 'auto');
  assert.match(v.warnings.join(), /ask/);
  assert.equal(validateTeam({ members: [] }, { accounts: store() }).ok, false);
});

test('defaultTeam creates one member per account, each falling back to its tool\'s other accounts', () => {
  const t = defaultTeam(store());
  assert.deepEqual(t.members.map((m) => [m.name, m.tool, m.accounts, m.roles]), [
    ['claude-work', 'claude', ['work', 'backup'], ['design', 'review']],
    ['claude-backup', 'claude', ['backup', 'work'], ['build']],
    ['agy-personal', 'agy', ['personal'], ['testing']],
  ]);
});

test('starter roles: every member of a new team has some, all of them built in', async () => {
  const { starterRoles, BUILTIN_ROLES } = await import('../src/roles.js');
  assert.deepEqual(starterRoles(0, 1), ['design', 'build', 'testing']);
  assert.deepEqual([starterRoles(0, 2), starterRoles(1, 2)], [['design', 'build', 'review'], ['build', 'testing']]);
  for (let n = 3; n <= 12; n++) {
    for (let i = 0; i < n; i++) {
      const r = starterRoles(i, n);
      assert.ok(r.length > 0 && r.every((x) => x in BUILTIN_ROLES), `${i}/${n}: ${r}`);
    }
  }
  assert.deepEqual(starterRoles(20, 21), ['build']);
});

test('defaultTeam fills a team of three from fewer accounts when they can be shared', () => {
  const one = new AccountStore({ home: tmpDir() });
  one.add('claude', 'main');
  assert.deepEqual(defaultTeam(one).members.map((m) => [m.name, m.accounts]), [
    ['claude-main', ['main']],
    ['claude-main-2', ['main']],
    ['claude-main-3', ['main']],
  ]);
  const mixed = new AccountStore({ home: tmpDir() });
  mixed.add('agy', 'g');
  mixed.add('codex', 'c');
  assert.deepEqual(defaultTeam(mixed).members.map((m) => m.name), ['agy-g', 'codex-c', 'codex-c-2'], 'agy (share 1) is not doubled');
  const solo = new AccountStore({ home: tmpDir() });
  solo.add('agy', 'g');
  assert.deepEqual(defaultTeam(solo).members.map((m) => [m.name, m.roles]), [['agy-g', ['design', 'build', 'testing']]]);
});
