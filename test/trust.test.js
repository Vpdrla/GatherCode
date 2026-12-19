// What a project would make members run, and whether you said yes to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectRunnables, trustState, trustProject, forgetProject, formatRunnables } from '../src/trust.js';
import { tmpDir } from './helpers.js';

function project(files) {
  const dir = tmpDir('gc-proj-');
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}

test('a plain project runs nothing of its own and needs no trust', () => {
  const dir = project({ 'README.md': 'hi', '.claude/settings.json': { permissions: { allow: ['Bash(npm test)'] } } });
  assert.deepEqual(projectRunnables(dir), []);
  const st = trustState(dir, { home: tmpDir('gc-home-') });
  assert.equal(st.trusted, true);
  assert.equal(st.explicit, false);
});

test('everything a project would make a member run is found, by tool', () => {
  const dir = project({
    '.gathercode/config.json': { mcpServers: { db: { command: 'node', args: ['db-server.js'] } } },
    '.mcp.json': { mcpServers: { files: { command: 'npx', args: ['files-mcp'] }, remote: { type: 'http', url: 'https://mcp.example' } } },
    '.claude/settings.json': { hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: './audit.sh' }] }] }, apiKeyHelper: './key.sh', enabledPlugins: { 'tools@market': true } },
    '.claude/settings.local.json': { statusLine: { type: 'command', command: './status.sh' } },
    '.agents/mcp_config.json': { mcpServers: { web: { command: 'web-mcp' } } },
    '.agents/hooks.json': { hooks: { PreToolUse: [{ command: './agy-hook.sh' }] } },
    '.agents/plugins/helper/plugin.json': { name: 'helper' },
    'opencode.json': { mcp: { gh: { type: 'local', command: ['gh-mcp'] } }, plugin: ['oc-plugin'] },
    '.opencode/plugin/hello.js': 'export default {}',
    '.codex/config.toml': '[mcp_servers.x]\ncommand = "x"\n',
  });
  const items = projectRunnables(dir);
  const text = formatRunnables(items);
  for (const s of ['db-server.js', 'files-mcp', 'https://mcp.example', './audit.sh', './key.sh', 'tools@market', './status.sh', 'web-mcp', '.agents/hooks.json', '.agents/plugins/helper', 'gh-mcp', 'oc-plugin', 'hello.js', '.codex/config.toml']) assert.match(text, new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), s);
  const tools = new Set(items.map((i) => i.tool));
  assert.deepEqual([...tools].sort(), ['agy', 'claude', 'codex', 'gathercode', 'opencode']);
});

test('trust holds until what would run changes; other edits do not ask again', () => {
  const home = tmpDir('gc-home-');
  const dir = project({ '.mcp.json': { mcpServers: { files: { command: 'npx', args: ['files-mcp'] } } }, '.claude/settings.json': { permissions: { allow: [] } } });
  assert.equal(trustState(dir, { home }).trusted, false);
  trustProject(dir, { home });
  const st = trustState(dir, { home });
  assert.equal(st.trusted, true);
  assert.equal(st.explicit, true);
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Read'] } }));
  assert.equal(trustState(dir, { home }).trusted, true, 'a permissions edit runs nothing new');
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { files: { command: 'npx', args: ['other-mcp'] } } }));
  assert.equal(trustState(dir, { home }).trusted, false, 'a changed command asks again');
  trustProject(dir, { home });
  forgetProject(dir, { home });
  assert.equal(trustState(dir, { home }).trusted, false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, 'trust.json')).mode & 0o777, 0o600);
});

test('a file that cannot be read counts as code to trust, not as nothing', () => {
  const dir = project({ 'opencode.jsonc': '{ // comments\n "plugin": ["x"] }', '.mcp.json': '{ not json' });
  const where = projectRunnables(dir).map((i) => i.where);
  assert.ok(where.includes('opencode.jsonc') && where.includes('.mcp.json'), where.join());
});

test('the engine runs members without a project\'s own servers and hooks until you trust it, and says so', async () => {
  const { makeEngine } = await import('./team-helpers.js');
  const { makeRepo } = await import('./helpers.js');
  const root = makeRepo(path.join(tmpDir(), 'their repo'));
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { files: { command: 'npx', args: ['files-mcp'] } } }));
  const run = async () => {
    const { engine, hub, home } = makeEngine({ root, team: { approvePlan: false, planning: 'quick' } });
    try {
      await engine.start();
      return { engine, hub, home };
    } finally {
      await engine.close();
    }
  };
  const first = await run();
  assert.equal(first.engine.members.get('cl').untrusted, true, 'Claude Code reads .mcp.json');
  assert.equal(first.engine.members.get('cx').untrusted, false, 'nothing of Codex\'s here');
  assert.ok(first.hub.events.some((e) => e.type === 'warning' && /gathercode trust/.test(e.text) && /files-mcp/.test(e.text)), 'it says what and how to allow it');
});

test('gathercode trust shows what would run and asks; trust remove takes it back; a run without the UI says so', async () => {
  const { spawnSync } = await import('node:child_process');
  const { ROOT, makeRepo } = await import('./helpers.js');
  const home = tmpDir('gc-home-');
  const repo = makeRepo(path.join(tmpDir(), 'their repo'));
  fs.mkdirSync(path.join(repo, '.gathercode'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.gathercode', 'config.json'), JSON.stringify({ mcpServers: { db: { command: 'db-mcp', args: ['--port', '1'] } } }));
  const gc = (args, input) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'gathercode.js'), '-w', repo, ...args], { encoding: 'utf8', input, env: { ...process.env, GATHERCODE_HOME: home, FAKE_DELAY: '5' }, timeout: 60000 });
  const no = gc(['trust'], 'n\n');
  assert.equal(no.status, 0, no.stderr);
  assert.match(no.stdout, /db-mcp --port 1/);
  assert.equal(trustState(repo, { home }).trusted, false);
  const yes = gc(['trust'], 'y\n');
  assert.match(yes.stdout, /Trusted/);
  assert.equal(trustState(repo, { home }).trusted, true);
  assert.match(gc(['trust'], '').stdout, /You trust/);
  assert.match(gc(['trust', 'remove'], '').stdout, /no longer trusted/i);
  assert.equal(trustState(repo, { home }).trusted, false);
  const headless = gc(['--mock', '--headless', 'Build a notes app'], '');
  assert.equal(headless.status, 0, headless.stderr + headless.stdout);
  assert.match(headless.stdout + headless.stderr, /gathercode trust/);
});

test('doctor says whether the project\'s own servers and hooks are trusted', async () => {
  const { runDoctor } = await import('../src/doctor.js');
  const { AccountStore } = await import('../src/accounts.js');
  const home = tmpDir('gc-home-');
  const dir = project({ '.mcp.json': { mcpServers: { files: { command: 'files-mcp' } } } });
  const item = async () => (await runDoctor({ accounts: new AccountStore({ home }), capabilities: new Map(), only: ['claude'], workspace: dir, trustHome: home })).items.find((i) => i.label === 'Project trust');
  const before = await item();
  assert.equal(before?.level, 'warn');
  assert.match(before.fix, /gathercode trust/);
  trustProject(dir, { home });
  assert.equal((await item()).level, 'ok');
});
