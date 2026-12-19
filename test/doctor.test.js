import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AccountStore } from '../src/accounts.js';
import { saveTeam } from '../src/team/config.js';
import { runDoctor, formatDoctor } from '../src/doctor.js';
import { fakeToolCfg, tmpDir, makeRepo } from './helpers.js';

const MISSING = (cmd) => ({ command: cmd, prefixArgs: [], extraArgs: [] });

function store(list = []) {
  const s = new AccountStore({ home: tmpDir() });
  for (const [tool, name, signedIn = true] of list) {
    const a = s.add(tool, name);
    if (signedIn) fs.writeFileSync(path.join(a.dir, 'settings.json'), '{}');
  }
  return s;
}

const find = (r, re) => r.items.find((i) => re.test(i.label));

test('doctor fails a missing CLI that has accounts and marks a missing CLI without accounts optional', async () => {
  const accounts = store([['codex', 'personal']]);
  const toolCfgs = { claude: fakeToolCfg('claude'), opencode: fakeToolCfg('opencode'), codex: MISSING('gc-no-such-codex'), agy: MISSING('gc-no-such-agy') };
  const r = await runDoctor({ accounts, toolCfgs, workspace: tmpDir() });
  assert.equal(r.ok, false);
  const codex = find(r, /^Codex$/);
  assert.equal(codex.level, 'fail');
  assert.match(codex.detail, /not found \(gc-no-such-codex\)/);
  assert.match(codex.fix, /npm install -g @openai\/codex/);
  const agy = find(r, /^Antigravity$/);
  assert.equal(agy.level, 'info');
  assert.match(agy.detail, /not installed \(optional/);
});

test('doctor shows the version of an installed CLI and checks Node', async () => {
  const accounts = store([['claude', 'work']]);
  const r = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'] });
  const claude = find(r, /^Claude Code$/);
  assert.equal(claude.level, 'ok');
  assert.match(claude.detail, /fake-claude 2\.0\.0/);
  assert.equal(find(r, /^Node\.js$/).level, 'ok');
  const old = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'], nodeVersion: '20.11.0' });
  assert.equal(find(old, /^Node\.js$/).level, 'fail');
  assert.equal(old.ok, false);
});

test('doctor fails a CLI that lacks a flag GatherCode needs', async () => {
  const accounts = store([['claude', 'work']]);
  const capabilities = { claude: { installed: true, version: 'claude 0.1.0', flags: new Set(['--output-format']) } };
  const r = await runDoctor({ accounts, capabilities, workspace: tmpDir(), only: ['claude'] });
  const claude = find(r, /^Claude Code$/);
  assert.equal(claude.level, 'fail');
  assert.match(claude.detail, /--input-format/);
  assert.match(claude.fix, /update/i);
  const unused = await runDoctor({ accounts, capabilities: { codex: { installed: true, version: 'codex 0.0.1', flags: new Set(['--json']) } }, workspace: tmpDir(), only: ['codex'] });
  assert.equal(find(unused, /^Codex$/).level, 'warn', 'an outdated CLI nobody uses does not block a run');
});

test('doctor flags an account folder with nothing in it, without reading any file', async () => {
  const accounts = store([['claude', 'work', false], ['claude', 'backup']]);
  fs.writeFileSync(path.join(accounts.get('claude', 'backup').dir, '.credentials.json'), 'SECRET-DO-NOT-READ');
  const r = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'] });
  const empty = find(r, /claude\/work/);
  assert.equal(empty.level, 'warn');
  assert.match(empty.fix, /gathercode account login claude work/);
  assert.equal(find(r, /claude\/backup/).level, 'ok');
  assert.doesNotMatch(JSON.stringify(r), /SECRET/);
});

test('doctor with no accounts at all points to the setup wizard', async () => {
  const r = await runDoctor({ accounts: store(), toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'] });
  const a = find(r, /^Accounts$/);
  assert.equal(a.level, 'fail');
  assert.match(a.fix, /gathercode init/);
});

test('doctor checks the workspace and the team file', async () => {
  const accounts = store([['claude', 'work']]);
  const repo = makeRepo(path.join(tmpDir(), 'repo'));
  const r = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: repo, only: ['claude'] });
  assert.match(find(r, /^Workspace$/).detail, /git repository/);
  assert.match(find(r, /^Team$/).detail, /no team\.json/);
  saveTeam(repo, { members: [{ name: 'x', tool: 'claude', accounts: ['nope'] }] });
  const bad = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: repo, only: ['claude'] });
  assert.equal(find(bad, /^Team$/).level, 'fail');
  assert.match(find(bad, /^Team$/).detail, /unregistered claude account 'nope'/);
  const plain = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'] });
  assert.equal(find(plain, /^Workspace$/).level, 'warn');
  assert.match(find(plain, /^Workspace$/).detail, /shared-folder mode/);
});

test('doctor --live runs one real turn per account: ok, out of usage, error', async () => {
  const accounts = store([['claude', 'good'], ['claude', 'capped'], ['opencode', 'broken']]);
  const toolCfgs = { claude: fakeToolCfg('claude'), opencode: fakeToolCfg('opencode') };
  const env = { FAKE_LIMIT_ACCOUNT: 'capped', FAKE_FAIL: 'doctor-opencode-broken:chat' };
  const r = await runDoctor({ accounts, toolCfgs, workspace: tmpDir(), only: ['claude', 'opencode'], live: true, env });
  const good = find(r, /^live claude\/good$/);
  assert.equal(good.level, 'ok', JSON.stringify(good));
  assert.match(good.detail, /replied/);
  const capped = find(r, /^live claude\/capped$/);
  assert.equal(capped.level, 'warn');
  assert.match(capped.detail, /out of usage/);
  const broken = find(r, /^live opencode\/broken$/);
  assert.equal(broken.level, 'fail');
  assert.match(broken.detail, /simulated failure/);
  assert.equal(r.ok, false);
  assert.match(formatDoctor(r), /✗ live opencode\/broken/);
});

test('doctor counts the skills members will share', async () => {
  const home = tmpDir('gc-userhome-');
  fs.mkdirSync(path.join(home, '.claude/skills/alpha'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/skills/alpha/SKILL.md'), '---\nname: alpha\n---\n');
  const r = await runDoctor({ accounts: store([['claude', 'work']]), toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'], skills: { home } });
  const s = find(r, /^Skills$/);
  assert.equal(s.level, 'ok');
  assert.match(s.detail, /1 skill shared with every member \(claude 1\)/);
});

test('doctor shows your own login and what of your setup isolated accounts get', async () => {
  const userHome = tmpDir();
  fs.mkdirSync(path.join(userHome, '.claude/agents'), { recursive: true });
  fs.writeFileSync(path.join(userHome, '.claude/CLAUDE.md'), 'notes');
  const accounts = new AccountStore({ home: tmpDir(), userHome, env: {} });
  accounts.add('claude', 'mine', { system: true });
  fs.writeFileSync(path.join(accounts.add('claude', 'work').dir, 'x.json'), '{}');
  const r = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'], userHome, skills: { home: userHome } });
  assert.match(find(r, /^claude\/mine$/).detail, /your own login \(.*\.claude\)/);
  const s = find(r, /^Your setup$/);
  assert.equal(s.level, 'ok');
  assert.match(s.detail, /Claude Code: agents, CLAUDE\.md/);
  const off = await runDoctor({ accounts, toolCfgs: { claude: fakeToolCfg('claude') }, workspace: tmpDir(), only: ['claude'], userHome, personalSetup: false, skills: { home: userHome } });
  assert.match(find(off, /^Your setup$/).detail, /off/);
});
