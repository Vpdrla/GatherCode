import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AccountStore } from '../src/accounts.js';
import { getTool, envFor } from '../src/tools/index.js';
import { linkPersonalSetup, claudePluginSettings, personalSummary, normalizePersonal } from '../src/personal.js';
import { makePrepareTurn } from '../src/team/setup.js';
import { Injector } from '../src/workspace/inject.js';
import { tmpDir } from './helpers.js';

const write = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// A user home with personal setup for every tool, next to login files that must never move.
function userHome() {
  const home = tmpDir();
  const c = path.join(home, '.claude');
  write(path.join(c, 'plugins/installed_plugins.json'), '{"version":2,"plugins":{}}');
  write(path.join(c, 'agents/reviewer.md'), '---\nname: reviewer\n---\n');
  write(path.join(c, 'commands/ship.md'), 'ship it');
  write(path.join(c, 'CLAUDE.md'), 'Always write tests.');
  write(path.join(c, '.credentials.json'), '{"secret":"never"}');
  write(path.join(c, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tdd@mkt': true, 'off@mkt': false }, extraKnownMarketplaces: { mkt: { source: { source: 'github', repo: 'o/r' } } }, env: { API_KEY: 'never' }, apiKeyHelper: 'never', permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'], defaultMode: 'bypassPermissions' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-me' }] }] } }));
  write(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { email: 'never' }, mcpServers: { mine: { command: 'my-mcp' } }, projects: { '/x': { mcpServers: { local: { command: 'never' } } } } }));
  write(path.join(home, '.codex/prompts/fix.md'), 'fix');
  write(path.join(home, '.codex/AGENTS.md'), 'Codex rules');
  write(path.join(home, '.codex/auth.json'), '{"token":"never"}');
  write(path.join(home, '.config/opencode/agent/helper.md'), 'helper');
  write(path.join(home, '.config/opencode/opencode.json'), '{"provider":{"key":"never"}}');
  write(path.join(home, '.config/opencode/AGENTS.md'), 'OpenCode rules');
  write(path.join(home, '.gemini/config/plugins/p/plugin.json'), '{}');
  write(path.join(home, '.gemini/oauth_creds.json'), '{"token":"never"}');
  write(path.join(home, '.gemini/GEMINI.md'), 'Gemini rules');
  write(path.join(home, '.gemini/config/AGENTS.md'), 'Agy rules');
  write(path.join(home, '.gemini/config/rules/style.md'), 'Use tabs');
  write(path.join(home, '.gemini/config/hooks.json'), '{"hooks":{}}');
  write(path.join(home, '.gemini/config/mcp_config.json'), '{"mcpServers":{"agymine":{"command":"a"}}}');
  write(path.join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ permissions: { allow: ['command(git)'] }, trustedWorkspaces: ['/never'], modelProvider: { apiKey: 'never' } }));
  return home;
}

const real = (p) => fs.realpathSync(p);

test('system accounts use the tool\'s own folder, and nothing overrides its environment', () => {
  const home = tmpDir();
  const userHomeDir = tmpDir();
  const store = new AccountStore({ home, userHome: userHomeDir, env: {} });
  const mine = store.add('claude', 'mine', { system: true });
  assert.equal(mine.system, true);
  assert.equal(mine.dir, path.join(userHomeDir, '.claude'));
  assert.deepEqual(envFor(getTool('claude'), mine), {});
  const iso = store.add('claude', 'work');
  assert.equal(iso.system, false);
  assert.deepEqual(envFor(getTool('claude'), iso), { CLAUDE_CONFIG_DIR: iso.dir });
  assert.throws(() => store.add('claude', 'again', { system: true }), /already uses your own Claude Code login: mine/);
  const again = new AccountStore({ home, userHome: userHomeDir, env: {} });
  assert.equal(again.get('claude', 'mine').system, true);
  assert.equal(again.get('claude', 'work').system, false);
  // the tool's own config location follows the env vars the tool itself reads
  const custom = new AccountStore({ home: tmpDir(), userHome: userHomeDir, env: { CODEX_HOME: '/opt/codex-home' } });
  assert.equal(custom.add('codex', 'mine', { system: true }).dir, '/opt/codex-home');
  assert.equal(custom.add('opencode', 'mine', { system: true }).dir, path.join(userHomeDir, '.local/share/opencode'));
});

test('an isolated Claude Code account gets your plugins, agents, commands and CLAUDE.md, never your login', () => {
  const home = userHome();
  const acct = { tool: 'claude', name: 'work', dir: tmpDir(), system: false };
  const r = linkPersonalSetup(getTool('claude'), acct, { home, env: {} });
  assert.deepEqual(r.sort(), ['CLAUDE.md', 'agents', 'commands', 'plugins']);
  assert.equal(real(path.join(acct.dir, 'plugins')), real(path.join(home, '.claude/plugins')));
  assert.equal(real(path.join(acct.dir, 'agents')), real(path.join(home, '.claude/agents')));
  assert.equal(fs.readFileSync(path.join(acct.dir, 'CLAUDE.md'), 'utf8'), 'Always write tests.');
  assert.equal(fs.existsSync(path.join(acct.dir, '.credentials.json')), false);
  assert.equal(fs.existsSync(path.join(acct.dir, 'settings.json')), false);
  // again: nothing changes; an edit to your CLAUDE.md reaches the copy
  write(path.join(home, '.claude/CLAUDE.md'), 'Always write tests first.');
  linkPersonalSetup(getTool('claude'), acct, { home, env: {} });
  assert.equal(fs.readFileSync(path.join(acct.dir, 'CLAUDE.md'), 'utf8'), 'Always write tests first.');
});

test('what the account already has of its own is left alone', () => {
  const home = userHome();
  const dir = tmpDir();
  write(path.join(dir, 'agents/own.md'), 'own');
  write(path.join(dir, 'CLAUDE.md'), 'This account\'s own notes');
  const r = linkPersonalSetup(getTool('claude'), { tool: 'claude', dir, system: false }, { home, env: {} });
  assert.deepEqual(r.sort(), ['commands', 'plugins']);
  assert.equal(fs.lstatSync(path.join(dir, 'agents')).isSymbolicLink(), false);
  assert.ok(fs.existsSync(path.join(dir, 'agents/own.md')));
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), 'This account\'s own notes');
});

test('codex, opencode and agy accounts get their own kind of personal setup', () => {
  const home = userHome();
  const cx = { tool: 'codex', dir: tmpDir(), system: false };
  assert.deepEqual(linkPersonalSetup(getTool('codex'), cx, { home, env: {} }).sort(), ['AGENTS.md', 'prompts']);
  assert.equal(real(path.join(cx.dir, 'prompts')), real(path.join(home, '.codex/prompts')));
  assert.equal(fs.existsSync(path.join(cx.dir, 'auth.json')), false);
  const oc = { tool: 'opencode', dir: tmpDir(), system: false };
  assert.deepEqual(linkPersonalSetup(getTool('opencode'), oc, { home, env: {} }).sort(), ['AGENTS.md', 'agent']);
  assert.equal(fs.readFileSync(path.join(oc.dir, 'config/opencode/AGENTS.md'), 'utf8'), 'OpenCode rules');
  assert.equal(real(path.join(oc.dir, 'config/opencode/agent')), real(path.join(home, '.config/opencode/agent')));
  assert.equal(fs.existsSync(path.join(oc.dir, 'config/opencode/opencode.json')), false);
  const ag = { tool: 'agy', dir: tmpDir(), system: false };
  assert.deepEqual(linkPersonalSetup(getTool('agy'), ag, { home, env: {} }).sort(), ['AGENTS.md', 'GEMINI.md', 'permissions', 'plugins', 'rules']);
  assert.equal(fs.readFileSync(path.join(ag.dir, 'home/.gemini/GEMINI.md'), 'utf8'), 'Gemini rules', 'your global rules');
  assert.equal(fs.readFileSync(path.join(ag.dir, 'home/.gemini/config/AGENTS.md'), 'utf8'), 'Agy rules');
  assert.equal(real(path.join(ag.dir, 'home/.gemini/config/rules')), real(path.join(home, '.gemini/config/rules')));
  for (const f of ['config/hooks.json', 'config/mcp_config.json']) assert.equal(fs.existsSync(path.join(ag.dir, 'home/.gemini', f)), false, `${f} only when you choose`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ag.dir, 'home/.gemini/antigravity-cli/settings.json'), 'utf8')), { permissions: { allow: ['command(git)'] } }, 'your permission rules, by default, and nothing else');
  assert.equal(real(path.join(ag.dir, 'home/.gemini/config/plugins')), real(path.join(home, '.gemini/config/plugins')));
  assert.equal(fs.existsSync(path.join(ag.dir, 'home/.gemini/oauth_creds.json')), false);
});

test('a system account is never touched', () => {
  const home = userHome();
  const dir = tmpDir();
  assert.deepEqual(linkPersonalSetup(getTool('claude'), { tool: 'claude', dir, system: true }, { home, env: {} }), []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('only enabledPlugins and extraKnownMarketplaces are read from your Claude Code settings', () => {
  const home = userHome();
  const s = claudePluginSettings({ home, env: {} });
  assert.deepEqual(Object.keys(s).sort(), ['enabledPlugins', 'extraKnownMarketplaces']);
  assert.deepEqual(s.enabledPlugins, { 'tdd@mkt': true, 'off@mkt': false });
  assert.deepEqual(claudePluginSettings({ home: tmpDir(), env: {} }), {});
});

test('a member on an isolated Claude Code account starts with your plugins enabled', async () => {
  const home = userHome();
  const dir = tmpDir();
  const ws = { dirs: { m: dir }, injectors: { m: new Injector(dir) } };
  const prepare = makePrepareTurn({ ws, sessionDir: tmpDir(), server: { url: 'http://127.0.0.1:1', token: 't' }, rules: 'R', personal: { home, env: {} } });
  const acct = { tool: 'claude', name: 'work', dir: tmpDir(), system: false };
  const { argOpts } = await prepare({ name: 'm', tool: getTool('claude') }, acct);
  const settings = JSON.parse(fs.readFileSync(argOpts.settingsPath, 'utf8'));
  assert.deepEqual(settings.enabledPlugins, { 'tdd@mkt': true, 'off@mkt': false });
  assert.ok(settings.extraKnownMarketplaces.mkt);
  assert.ok(settings.hooks.PostToolUse);
  assert.equal(settings.env, undefined);
  assert.ok(fs.lstatSync(path.join(acct.dir, 'plugins')).isSymbolicLink());
  // without personal setup: no plugin keys, no links
  const plain = makePrepareTurn({ ws, sessionDir: tmpDir(), server: { url: 'http://127.0.0.1:1', token: 't' }, rules: 'R' });
  const acct2 = { tool: 'claude', name: 'w2', dir: tmpDir(), system: false };
  const r2 = await plain({ name: 'm', tool: getTool('claude') }, acct2);
  assert.equal(JSON.parse(fs.readFileSync(r2.argOpts.settingsPath, 'utf8')).enabledPlugins, undefined);
  assert.equal(fs.existsSync(path.join(acct2.dir, 'plugins')), false);
});

test('personalSummary says what isolated accounts will get', () => {
  const home = userHome();
  assert.deepEqual(personalSummary(['claude', 'codex', 'opencode', 'agy'], { home, env: {} }), {
    claude: ['plugins', 'agents', 'commands', 'CLAUDE.md'],
    codex: ['prompts', 'AGENTS.md'],
    opencode: ['agent', 'AGENTS.md'],
    agy: ['plugins', 'rules', 'AGENTS.md', 'GEMINI.md'],
  });
  assert.deepEqual(personalSummary(['claude'], { home: tmpDir(), env: {} }), {});
});

test('your Claude Code permission rules are shared by default; hooks and MCP servers only when you choose', async () => {
  const home = userHome();
  const run = async (personalSetup) => {
    const dir = tmpDir();
    const ws = { dirs: { m: dir }, injectors: { m: new Injector(dir) } };
    const prepare = makePrepareTurn({ ws, sessionDir: tmpDir(), server: { url: 'http://127.0.0.1:1', token: 't' }, rules: 'R', mcpServers: { team: { command: 'team-mcp' } }, personal: { home, env: {}, share: normalizePersonal(personalSetup) } });
    const acct = { tool: 'claude', name: 'work', dir: tmpDir(), system: false };
    const { argOpts } = await prepare({ name: 'm', tool: getTool('claude') }, acct);
    return { settings: JSON.parse(fs.readFileSync(argOpts.settingsPath, 'utf8')), mcp: JSON.parse(fs.readFileSync(argOpts.mcpConfigPath, 'utf8')).mcpServers };
  };
  const def = await run(true);
  assert.deepEqual(def.settings.permissions, { allow: ['Bash(npm test)'], deny: ['Read(./.env)'] }, 'rules yes, defaultMode no: the team setting decides the mode');
  assert.deepEqual(Object.keys(def.settings.hooks), ['PostToolUse'], 'only GatherCode\'s own hook');
  assert.deepEqual(Object.keys(def.mcp).sort(), ['gathercode', 'team']);
  const all = await run({ hooks: true, mcpServers: true });
  assert.equal(all.settings.hooks.Stop[0].hooks[0].command, 'notify-me', 'your hooks');
  assert.ok(all.settings.hooks.PostToolUse.some((g) => JSON.stringify(g).includes('mail-hook')), 'next to GatherCode\'s');
  assert.deepEqual(Object.keys(all.mcp).sort(), ['gathercode', 'mine', 'team'], 'your user-level servers; never a project\'s from ~/.claude.json');
  const none = await run({ permissions: false });
  assert.equal(none.settings.permissions, undefined);
  for (const r of [def, all, none]) assert.ok(!JSON.stringify(r).includes('never'), 'no env, helpers, account or other projects');
});

test('your Antigravity hooks, MCP servers and permission rules reach agy accounts only when you choose, and leave when you stop', () => {
  const home = userHome();
  const ag = { tool: 'agy', dir: tmpDir(), system: false };
  const g = (f) => path.join(ag.dir, 'home/.gemini', f);
  linkPersonalSetup(getTool('agy'), ag, { home, env: {}, share: normalizePersonal({ hooks: true, mcpServers: true }) });
  assert.equal(fs.readFileSync(g('config/hooks.json'), 'utf8'), '{"hooks":{}}');
  assert.match(fs.readFileSync(g('config/mcp_config.json'), 'utf8'), /agymine/);
  const st = JSON.parse(fs.readFileSync(g('antigravity-cli/settings.json'), 'utf8'));
  assert.deepEqual(st, { permissions: { allow: ['command(git)'] } }, 'only the rules, never trusted folders or keys');
  st.trustedWorkspaces = ['/its/own'];
  fs.writeFileSync(g('antigravity-cli/settings.json'), JSON.stringify(st));
  linkPersonalSetup(getTool('agy'), ag, { home, env: {}, share: normalizePersonal({ permissions: false }) });
  assert.equal(fs.existsSync(g('config/hooks.json')), false);
  assert.equal(fs.existsSync(g('config/mcp_config.json')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(g('antigravity-cli/settings.json'), 'utf8')), { trustedWorkspaces: ['/its/own'] }, 'what agy wrote itself stays');
});

test('on your own Claude Code login, an untrusted project still leaves your user-level MCP servers in place', async () => {
  const home = userHome();
  const run = async ({ untrusted, personal }) => {
    const dir = tmpDir();
    const ws = { dirs: { m: dir }, injectors: { m: new Injector(dir) } };
    const prepare = makePrepareTurn({ ws, sessionDir: tmpDir(), server: { url: 'http://127.0.0.1:1', token: 't' }, rules: 'R', personal, userHome: home, userEnv: {} });
    const acct = { tool: 'claude', name: 'mine', dir: path.join(home, '.claude'), system: true };
    const { argOpts } = await prepare({ name: 'm', tool: getTool('claude'), untrusted }, acct);
    return Object.keys(JSON.parse(fs.readFileSync(argOpts.mcpConfigPath, 'utf8')).mcpServers).sort();
  };
  // --strict-mcp-config would drop them, so they are passed in, even with personalSetup off
  assert.deepEqual(await run({ untrusted: true, personal: null }), ['gathercode', 'mine']);
  assert.deepEqual(await run({ untrusted: true, personal: { home, env: {} } }), ['gathercode', 'mine']);
  // a trusted project: Claude Code loads them itself
  assert.deepEqual(await run({ untrusted: false, personal: null }), ['gathercode']);
});
