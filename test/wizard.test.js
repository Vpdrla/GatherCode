import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AccountStore } from '../src/accounts.js';
import { saveTeam, teamFile, loadTeam } from '../src/team/config.js';
import { runWizard } from '../src/wizard.js';
import { tmpDir } from './helpers.js';

const caps = (installed) => Object.fromEntries(['claude', 'agy', 'codex', 'opencode'].map((id) => [id, installed.includes(id) ? { installed: true, version: `${id} 1.0`, flags: null } : { installed: false, version: '', flags: null }]));

// ask() that checks each question against the script, in order, and answers it
function script(steps) {
  const asked = [];
  const ask = async (q) => {
    asked.push(q);
    const step = steps.shift();
    assert.ok(step, `unexpected question: ${q}`);
    assert.match(q, step[0]);
    return step[1];
  };
  return { ask, asked, left: () => steps.length };
}

function setup({ installed, steps, login = async () => ({ ok: true, code: 0 }), userHome = tmpDir() }) {
  const accounts = new AccountStore({ home: tmpDir(), userHome, env: {} });
  const workspace = tmpDir();
  const s = script(steps);
  const logs = [];
  const logins = [];
  const run = (extra = {}) =>
    runWizard({ accounts, workspace, capabilities: caps(installed), ask: s.ask, login: async (o) => (logins.push(o), login(o)), log: (t) => logs.push(t), ...extra });
  return { accounts, workspace, s, logs, logins, run, out: () => logs.join('\n') };
}

test('wizard skips missing tools, adds an account for an installed one and writes team.json', async () => {
  const w = setup({
    installed: ['claude', 'agy'],
    steps: [
      [/Add a Claude Code account\? \[Y\/n\]/, ''],
      [/Name for this Claude Code account \[main\]/, 'work'],
      [/Add another Claude Code account\? \[y\/N\]/, 'n'],
      [/Add an Antigravity account\? \[Y\/n\]/, 'no'],
      [/Write .*team\.json.*\[Y\/n\]/, ''],
    ],
  });
  const r = await w.run();
  assert.equal(r.ok, true);
  assert.equal(w.s.left(), 0);
  assert.deepEqual(w.accounts.list().map((a) => a.id), ['claude:work']);
  assert.deepEqual(w.logins, [{ tool: 'claude', name: 'work' }]);
  assert.match(w.out(), /Codex: not installed[\s\S]*npm install -g @openai\/codex/);
  assert.match(w.out(), /never reads/);
  const team = loadTeam(w.workspace);
  assert.deepEqual(team.members.map((m) => [m.name, m.tool, m.accounts]), [['claude-work', 'claude', ['work']], ['claude-work-2', 'claude', ['work']], ['claude-work-3', 'claude', ['work']]], 'one subscription already makes a team of three');
  assert.match(w.out(), /gathercode doctor/);
});

test('a failed sign-in keeps the account and says how to retry', async () => {
  const w = setup({
    installed: ['claude'],
    login: async () => ({ ok: false, code: 1 }),
    steps: [
      [/Add a Claude Code account/, 'y'],
      [/Name for this Claude Code account/, 'work'],
      [/Add another/, ''],
      [/team\.json/, 'n'],
    ],
  });
  const r = await w.run();
  assert.equal(r.ok, true);
  assert.ok(w.accounts.get('claude', 'work'));
  assert.match(w.out(), /gathercode account login claude work/);
  assert.equal(fs.existsSync(teamFile(w.workspace)), false, 'answering no writes no team file');
});

test('an existing team file is kept and the default name avoids taken names', async () => {
  const w = setup({
    installed: ['claude'],
    steps: [
      [/You have 1 Claude Code account \(main\)\. Add another\? \[y\/N\]/, 'y'],
      [/Name for this Claude Code account \[main-2\]/, ''],
      [/Add another Claude Code account\? \[y\/N\]/, ''],
    ],
  });
  w.accounts.add('claude', 'main');
  saveTeam(w.workspace, { lead: 'x', members: [{ name: 'x', tool: 'claude', accounts: ['main'] }] });
  const before = fs.readFileSync(teamFile(w.workspace), 'utf8');
  const r = await w.run();
  assert.equal(r.ok, true);
  assert.ok(w.accounts.get('claude', 'main-2'));
  assert.equal(fs.readFileSync(teamFile(w.workspace), 'utf8'), before);
  assert.match(w.out(), /Keeping your team file/);
});

test('with no CLI installed the wizard explains what to install and asks nothing', async () => {
  const w = setup({ installed: [], steps: [] });
  const r = await w.run();
  assert.equal(r.ok, false);
  assert.equal(w.s.asked.length, 0);
  for (const hint of ['@anthropic-ai/claude-code', 'antigravity.google', '@openai/codex', 'opencode-ai']) assert.match(w.out(), new RegExp(hint.replace('.', '\\.')));
  assert.match(w.out(), /--mock/);
});

test('declining every tool ends without accounts', async () => {
  const w = setup({ installed: ['codex'], steps: [[/Add a Codex account/, 'n']] });
  const r = await w.run();
  assert.equal(r.ok, false);
  assert.equal(w.accounts.list().length, 0);
});

test('a tool already set up on this computer can be used with your own login', async () => {
  const userHome = tmpDir();
  fs.mkdirSync(`${userHome}/.claude`, { recursive: true });
  fs.writeFileSync(`${userHome}/.claude/settings.json`, '{}');
  const w = setup({
    userHome,
    installed: ['claude', 'codex'],
    steps: [
      [/Claude Code is already set up on this computer \(.*\.claude\)\. Use that login, with your plugins and settings as they are\? \[Y\/n\]/, ''],
      [/Add another Claude Code account \(a separate login\)\? \[y\/N\]/, ''],
      [/Add a Codex account\? \[Y\/n\]/, 'n'],
      [/Write \.gathercode\/team\.json/, 'n'],
    ],
  });
  const r = await w.run();
  assert.equal(r.ok, true);
  const mine = w.accounts.get('claude', 'mine');
  assert.equal(mine.system, true);
  assert.equal(w.logins.length, 0, 'no sign-in needed');
  assert.match(w.out(), /Claude Code: using your own login \(account "mine"\)/);
  assert.equal(w.s.left(), 0);
});

test('declining your own login falls back to a separate account', async () => {
  const userHome = tmpDir();
  fs.mkdirSync(`${userHome}/.claude`, { recursive: true });
  fs.writeFileSync(`${userHome}/.claude/settings.json`, '{}');
  const w = setup({
    userHome,
    installed: ['claude'],
    steps: [
      [/Use that login/, 'n'],
      [/Add a Claude Code account\? \[Y\/n\]/, ''],
      [/Name for this Claude Code account \[main\]/, ''],
      [/Add another Claude Code account\? \[y\/N\]/, ''],
      [/Write \.gathercode\/team\.json/, 'n'],
    ],
  });
  await w.run();
  assert.equal(w.accounts.get('claude', 'main').system, false);
  assert.equal(w.logins.length, 1);
});
