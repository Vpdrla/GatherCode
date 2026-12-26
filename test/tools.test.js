import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS, getTool } from '../src/tools/index.js';
import { runTurn } from '../src/runner.js';
import { Injector } from '../src/workspace/inject.js';
import { tmpDir, ROOT } from './helpers.js';

const bridge = { command: '/usr/bin/node', args: ['/gc/bridge.js'], env: { GC_URL: 'http://127.0.0.1:1', GC_TOKEN: 't', GC_MEMBER: 'm1' } };
const after = (a, f) => a[a.indexOf(f) + 1];

test('registry exposes eight tools', () => {
  assert.deepEqual(Object.keys(TOOLS).sort(), ['agy', 'amp', 'claude', 'codex', 'copilot', 'gemini', 'opencode', 'qwen']);
  assert.equal(getTool('codex').id, 'codex');
  assert.throws(() => getTool('notatool'), /unknown tool/);
});

test('claude args: auto/ask/yolo permissions', () => {
  const t = getTool('claude');
  const auto = t.buildArgs({ sessionId: 's1', model: 'opus', permission: 'auto', argOpts: { mcpConfigPath: '/m.json', systemPromptPath: '/s.md' } }, null);
  assert.deepEqual(auto.slice(0, 6), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
  assert.equal(after(auto, '--resume'), 's1');
  assert.equal(after(auto, '--permission-mode'), 'acceptEdits');
  assert.equal(after(auto, '--permission-prompts'), 'none');
  assert.equal(after(auto, '--append-system-prompt-file'), '/s.md');
  const ask = t.buildArgs({ permission: 'ask', argOpts: {} }, null);
  assert.equal(after(ask, '--permission-mode'), 'default');
  assert.equal(after(ask, '--permission-prompt-tool'), 'mcp__gathercode__permission_prompt');
  assert.ok(!ask.includes('--permission-prompts'));
  const yolo = t.buildArgs({ permission: 'yolo', argOpts: {} }, new Set(['--dangerously-skip-permissions']));
  assert.ok(yolo.includes('--dangerously-skip-permissions'));
  assert.ok(!yolo.includes('--permission-mode'));
});

test('agy args resume + yolo', () => {
  const a = getTool('agy').buildArgs({ sessionId: 'c1', model: 'pro', permission: 'yolo', argOpts: {} }, null);
  assert.deepEqual(a.slice(0, 4), ['--input-format', 'stream-json', '--output-format', 'stream-json']);
  assert.ok(!a.includes('-p'), 'agy reads the prompt only from stdin in stream-json mode');
  assert.equal(after(a, '--conversation'), 'c1');
  assert.ok(a.includes('--dangerously-skip-permissions'));
});

test('agy permission: auto allows commands and the team\'s MCP servers, keeping your own rules; ask only the bridge', () => {
  const t = getTool('agy');
  const flags = new Set(['--settings', '--dangerously-skip-permissions']);
  const argOpts = { permissions: { allow: ['command(git)'], deny: ['command(rm)'], ask: ['url(*)'] }, mcpNames: ['gathercode', 'github'] };
  const rules = (a) => JSON.parse(after(a, '--settings')).permissions;
  assert.deepEqual(rules(t.buildArgs({ permission: 'auto', argOpts }, flags)), {
    allow: ['command(git)', 'command(*)', 'url(*)', 'mcp(gathercode/*)', 'mcp(github/*)'],
    deny: ['command(rm)'],
    ask: ['url(*)'],
  });
  assert.deepEqual(rules(t.buildArgs({ permission: 'ask', argOpts }, flags)), { allow: ['command(git)', 'mcp(gathercode/*)'], deny: ['command(rm)'], ask: ['url(*)'] });
  const yolo = t.buildArgs({ permission: 'yolo', argOpts }, flags);
  assert.ok(yolo.includes('--dangerously-skip-permissions'));
  assert.ok(!yolo.includes('--settings'), 'yolo leaves your settings.json rules (deny included) as they are');
  assert.deepEqual(rules(t.buildArgs({ permission: 'auto', argOpts: {} }, flags)).allow, ['command(*)', 'url(*)', 'mcp(gathercode/*)']);
  assert.ok(!t.buildArgs({ permission: 'auto', argOpts }, new Set()).includes('--settings'), 'an agy without --settings gets nothing it cannot read');
});

test('agy prepare reads only the permissions key of the account\'s settings, and names the MCP servers', async () => {
  const c = ctx({ mcpServers: { github: { command: 'gh' } } });
  const file = path.join(c.accountDir, 'home', '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ modelProvider: 'gemini', permissions: { deny: ['command(rm)'], allow: 'not a list' } }));
  const o = await getTool('agy').prepare(c);
  assert.deepEqual(o.permissions, { allow: [], deny: ['command(rm)'], ask: [] });
  assert.deepEqual(o.mcpNames, ['github', 'gathercode']);
  // your own login: ~/.gemini is the account folder
  const s = ctx({ system: true });
  fs.mkdirSync(path.join(s.accountDir, 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(s.accountDir, 'antigravity-cli', 'settings.json'), JSON.stringify({ permissions: { allow: ['command(npm)'] } }));
  assert.deepEqual((await getTool('agy').prepare(s)).permissions, { allow: ['command(npm)'], deny: [], ask: [] });
  assert.deepEqual((await getTool('agy').prepare(ctx())).permissions, { allow: [], deny: [], ask: [] }, 'no settings file');
});

test('codex args new vs resume and permissions', () => {
  const t = getTool('codex');
  const fresh = t.buildArgs({ model: 'gpt-5', effort: 'high', permission: 'auto', argOpts: { profile: 'gathercode' } }, null);
  assert.deepEqual(fresh.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.equal(after(fresh, '-m'), 'gpt-5');
  assert.equal(after(fresh, '-c'), 'model_reasoning_effort=high');
  assert.equal(after(fresh, '-p'), 'gathercode');
  assert.equal(after(fresh, '-s'), 'workspace-write');
  assert.equal(fresh.at(-1), '-');
  assert.ok(!fresh.includes('resume'));
  const res = t.buildArgs({ sessionId: 'th-9', permission: 'yolo', argOpts: {} }, null);
  assert.deepEqual(res.slice(-3), ['resume', 'th-9', '-']);
  assert.ok(res.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!res.includes('-s'));
});

test('codex auto: automatic review or the sandbox flag, never both (codex refuses the pair)', () => {
  const t = getTool('codex');
  const auto = (flags) => t.buildArgs({ permission: 'auto', argOpts: {} }, new Set(flags));
  const now = auto(['--sandbox', '--approve-for-me']);
  assert.ok(now.includes('--approve-for-me'));
  assert.ok(!now.includes('-s'), '--approve-for-me already uses the workspace-write sandbox');
  assert.deepEqual(auto(['--sandbox']).slice(-3), ['-s', 'workspace-write', '-'], 'an older codex');
  assert.ok(!t.buildArgs({ permission: 'auto', argOpts: {} }, null).includes('--approve-for-me'), 'flags unknown: the one every version has');
});

test('opencode args session + yolo', () => {
  const a = getTool('opencode').buildArgs({ sessionId: 'ses_1', model: 'openrouter/x', effort: 'high', permission: 'yolo', argOpts: {} }, null);
  assert.deepEqual(a.slice(0, 3), ['run', '--format', 'json']);
  assert.equal(after(a, '-m'), 'openrouter/x');
  assert.equal(after(a, '--variant'), 'high');
  assert.equal(after(a, '-s'), 'ses_1');
  assert.ok(a.includes('--auto'));
  assert.ok(!getTool('opencode').buildArgs({ permission: 'auto', argOpts: {} }, null).includes('--auto'));
});

test('accountEnv per tool', () => {
  assert.deepEqual(getTool('claude').accountEnv('/a'), { CLAUDE_CONFIG_DIR: '/a' });
  assert.deepEqual(getTool('codex').accountEnv('/a'), { CODEX_HOME: '/a' });
  const agy = getTool('agy').accountEnv('/a');
  assert.equal(agy.HOME, path.join('/a', 'home'));
  assert.equal(agy.USERPROFILE, path.join('/a', 'home'));
  const oc = getTool('opencode').accountEnv('/a');
  assert.equal(oc.XDG_CONFIG_HOME, path.join('/a', 'config'));
  assert.equal(oc.XDG_DATA_HOME, path.join('/a', 'data'));
});

test('stdin payloads', () => {
  assert.deepEqual(JSON.parse(getTool('claude').stdin('hi')), { type: 'user', message: { role: 'user', content: 'hi' } });
  assert.deepEqual(JSON.parse(getTool('agy').stdin('hi')), { event: 'user', message: { content: 'hi' } });
  assert.equal(getTool('codex').stdin('hi'), 'hi');
  assert.equal(getTool('opencode').stdin('hi'), 'hi');
});

test('claude transcript copy finds nested jsonl', () => {
  const from = tmpDir();
  const to = tmpDir();
  fs.mkdirSync(path.join(from, 'projects', '-w-x'), { recursive: true });
  fs.writeFileSync(path.join(from, 'projects', '-w-x', 'abc.jsonl'), '{"a":1}\n');
  assert.equal(getTool('claude').transcript.copy(from, to, 'abc'), true);
  assert.equal(fs.readFileSync(path.join(to, 'projects', '-w-x', 'abc.jsonl'), 'utf8'), '{"a":1}\n');
  assert.equal(getTool('claude').transcript.copy(from, to, 'nope'), false);
  assert.equal(getTool('agy').transcript, null);
});

function ctx(extra = {}) {
  const dir = tmpDir();
  return { member: 'm1', dir, accountDir: tmpDir(), sessionDir: tmpDir(), injector: new Injector(dir), bridge, rules: 'RULES TEXT', defaultAgents: { tester: { description: 'tests', prompt: 'You test.' } }, skillMd: '---\nname: s\n---\n', mcpServers: {}, ...extra };
}

test('prepare writes claude member files and returns paths', async () => {
  const c = ctx();
  const o = await getTool('claude').prepare(c);
  const mcp = JSON.parse(fs.readFileSync(o.mcpConfigPath, 'utf8'));
  assert.deepEqual(mcp.mcpServers.gathercode.env, bridge.env);
  assert.equal(mcp.mcpServers.gathercode.alwaysLoad, true, 'not behind Claude Code\'s tool search');
  assert.equal(fs.readFileSync(o.systemPromptPath, 'utf8'), 'RULES TEXT');
  assert.ok(JSON.parse(fs.readFileSync(o.agentsPath, 'utf8')).tester);
  assert.match(fs.readFileSync(o.settingsPath, 'utf8'), /PostToolUse/);
  assert.ok(fs.existsSync(path.join(c.dir, '.claude/skills/gathercode-collab/SKILL.md')));
});

test('prepare injects agy rules, agents and merged mcp config', async () => {
  const c = ctx();
  fs.mkdirSync(path.join(c.dir, '.agents'));
  fs.writeFileSync(path.join(c.dir, '.agents', 'mcp_config.json'), '{"mcpServers":{"mine":{"command":"x"}}}');
  await getTool('agy').prepare(c);
  const m = JSON.parse(fs.readFileSync(path.join(c.dir, '.agents/mcp_config.json'), 'utf8'));
  assert.deepEqual(Object.keys(m.mcpServers).sort(), ['gathercode', 'mine']);
  assert.match(fs.readFileSync(path.join(c.dir, '.agents/rules/gathercode.md'), 'utf8'), /trigger: always_on[\s\S]*RULES TEXT/);
  assert.ok(fs.existsSync(path.join(c.dir, '.agents/agents/gc-tester.md')));
});

test('prepare writes codex profile toml with bridge env', async () => {
  const c = ctx();
  const o = await getTool('codex').prepare(c);
  assert.equal(o.profile, 'gathercode-m1');
  const toml = fs.readFileSync(path.join(c.accountDir, 'gathercode-m1.config.toml'), 'utf8');
  assert.match(toml, /\[mcp_servers\.gathercode\]\ncommand = "\/usr\/bin\/node"\nargs = \["\/gc\/bridge\.js"\]/);
  assert.match(toml, /\[mcp_servers\.gathercode\.env\]\nGC_URL = "http:\/\/127\.0\.0\.1:1"/);
  assert.match(toml, /GC_MEMBER = "m1"/);
});

test('codex may call the team\'s MCP servers: nobody can approve a call in codex exec', async () => {
  const c = ctx({ mcpServers: { github: { command: 'gh-mcp' } } });
  await getTool('codex').prepare(c);
  const toml = fs.readFileSync(path.join(c.accountDir, 'gathercode-m1.config.toml'), 'utf8');
  for (const name of ['gathercode', 'github']) assert.match(toml, new RegExp(`\\[mcp_servers\\.${name}\\]\\n(?:[^\\[\\n]*(?:\\[.*\\])?\\n)*?default_tools_approval_mode = "approve"`), name);
});

test('members sharing one codex account each get their own profile', async () => {
  const accountDir = tmpDir();
  const codex = getTool('codex');
  const a = await codex.prepare(ctx({ accountDir, member: 'cx-1', bridge: { ...bridge, env: { ...bridge.env, GC_MEMBER: 'cx-1' } } }));
  const b = await codex.prepare(ctx({ accountDir, member: 'cx.1', bridge: { ...bridge, env: { ...bridge.env, GC_MEMBER: 'cx.1' } } }));
  assert.notEqual(a.profile, b.profile);
  assert.match(a.profile, /^gathercode-[\w-]+$/);
  assert.match(fs.readFileSync(path.join(accountDir, `${a.profile}.config.toml`), 'utf8'), /GC_MEMBER = "cx-1"/);
  assert.match(fs.readFileSync(path.join(accountDir, `${b.profile}.config.toml`), 'utf8'), /GC_MEMBER = "cx\.1"/);
});

test('prepare merges existing opencode.json', async () => {
  const c = ctx();
  fs.writeFileSync(path.join(c.dir, 'opencode.json'), '{"model":"x/y","mcp":{"servers":{"mine":{"type":"local","command":["a"]}}}}');
  await getTool('opencode').prepare(c);
  const o = JSON.parse(fs.readFileSync(path.join(c.dir, 'opencode.json'), 'utf8'));
  assert.equal(o.model, 'x/y');
  assert.deepEqual(o.mcp.servers.gathercode, { type: 'local', command: ['/usr/bin/node', '/gc/bridge.js'], environment: bridge.env });
  assert.ok(o.mcp.servers.mine);
  await c.injector.restoreAll();
  assert.match(fs.readFileSync(path.join(c.dir, 'opencode.json'), 'utf8'), /"mine"/);
  assert.doesNotMatch(fs.readFileSync(path.join(c.dir, 'opencode.json'), 'utf8'), /gathercode/);
});

test('attach and login commands', () => {
  assert.deepEqual(getTool('claude').attach({ sessionId: 's', argOpts: {} }).args.slice(0, 2), ['--resume', 's']);
  assert.deepEqual(getTool('agy').attach({ sessionId: 'c', argOpts: {} }).args, ['--conversation', 'c']);
  assert.deepEqual(getTool('codex').attach({ sessionId: 't', argOpts: {} }).args, ['resume', 't']);
  assert.deepEqual(getTool('opencode').attach({ sessionId: 'o', argOpts: {} }).args, ['-s', 'o']);
  assert.deepEqual(getTool('codex').login().args, ['login']);
  assert.deepEqual(getTool('opencode').login().args, ['auth', 'login']);
  assert.match(getTool('claude').login().hint, /\/login/);
});

test('runTurn synthesizes result when stream has none', async () => {
  const script = `process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'text',sessionID:'ses_x',part:{type:'text',text:'hello'}}));console.log(JSON.stringify({type:'step_finish',sessionID:'ses_x',part:{type:'step-finish',tokens:{input:10,output:2,cache:{read:5}},cost:0.5}}));});`;
  const r = await runTurn({ command: process.execPath, args: ['-e', script], stdin: 'hi', cwd: tmpDir(), env: process.env, parser: getTool('opencode').createParser(), onEvent: () => {} });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'hello');
  assert.equal(r.sessionId, 'ses_x');
  assert.deepEqual(r.usage, { input: 15, output: 2, costUsd: 0.5 });
  const bad = await runTurn({ command: process.execPath, args: ['-e', `process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'error',sessionID:'s',error:{name:'APIError',data:{message:'quota exceeded'}}}))})`], stdin: 'x', cwd: tmpDir(), env: process.env, parser: getTool('opencode').createParser(), onEvent: () => {} });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors, ['quota exceeded']);
  const missing = await runTurn({ command: 'gc-no-such-cli', args: [], stdin: '', cwd: tmpDir(), env: process.env, parser: getTool('codex').createParser(), onEvent: () => {} });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /ENOENT|not found/);
});

// A member that starts a dev server in the background: the server inherits the CLI's output pipe and
// keeps it open after the CLI has finished.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const RESULT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Built the page.', session_id: 's1', usage: { input_tokens: 5, output_tokens: 2 } });

test('a background process left holding the output does not keep a finished turn open', async () => {
  const dir = tmpDir();
  const pidFile = path.join(dir, 'server.pid');
  const script = `const { spawn } = require('child_process');
const s = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(s.pid));
s.unref();
console.log(${JSON.stringify(RESULT)});`;
  const t0 = Date.now();
  const r = await runTurn({ command: process.execPath, args: ['-e', script], stdin: '', cwd: dir, env: process.env, parser: getTool('claude').createParser(), exitGraceMs: 300 });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0}ms`);
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Built the page.');
  if (process.platform !== 'win32') {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 20 && alive(pid); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(alive(pid), false, 'the leftover background process is stopped');
  }
});

test('a CLI that gives its result but never exits is ended after a quiet while', async () => {
  const script = `console.log(${JSON.stringify(RESULT)}); setInterval(() => {}, 1000);`;
  const t0 = Date.now();
  const r = await runTurn({ command: process.execPath, args: ['-e', script], stdin: '', cwd: tmpDir(), env: process.env, parser: getTool('claude').createParser(), resultGraceMs: 300 });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0}ms`);
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Built the page.');
});

test('output after a result keeps the turn open: only a quiet CLI is ended', async () => {
  // opencode-like: a step result, then more work, then the end
  const step = (n) => JSON.stringify({ type: 'step_finish', sessionID: 'ses', part: { type: 'step-finish', tokens: { input: n, output: 1 }, cost: 0 } });
  const text = (t) => JSON.stringify({ type: 'text', sessionID: 'ses', part: { type: 'text', text: t } });
  const script = `const out = (s) => console.log(s);
out(${JSON.stringify(step(1))});
setTimeout(() => out(${JSON.stringify(text('still working'))}), 150);
setTimeout(() => out(${JSON.stringify(text('more'))}), 300);
setTimeout(() => { out(${JSON.stringify(text('finished'))}); out(${JSON.stringify(step(2))}); }, 450);`;
  const r = await runTurn({ command: process.execPath, args: ['-e', script], stdin: '', cwd: tmpDir(), env: process.env, parser: getTool('opencode').createParser(), resultGraceMs: 250 });
  assert.equal(r.ok, true);
  assert.match(r.text, /finished/);
});

// Claude Code (2.1) with a command in the background: it gives a result, stays, and answers again when
// the command ends. background_tasks_changed lists what still runs.
const bg = (...tasks) => JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: tasks.map((d, i) => ({ task_id: `b${i}`, task_type: 'local_bash', description: d })) });
const res = (text) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 's1', usage: { input_tokens: 5, output_tokens: 2 } });
const turnOf = (steps, opts = {}) => {
  const script = `const out = (s) => console.log(s); ${steps.map(([ms, line]) => `setTimeout(() => out(${JSON.stringify(line)}), ${ms});`).join('\n')}\nsetInterval(() => {}, 1000);`;
  return runTurn({ command: process.execPath, args: ['-e', script], stdin: '', cwd: tmpDir(), env: process.env, parser: getTool('claude').createParser(), resultGraceMs: 250, ...opts });
};

test('a turn waits for a command it left in the background, and ends with the answer that follows', async () => {
  const seen = [];
  const r = await turnOf([[0, bg('npm test')], [20, res('Tests are running.')], [900, bg()], [950, res('All 40 tests pass.')]], { onEvent: (e) => e.type === 'background' && seen.push(e.tasks) });
  assert.equal(r.text, 'All 40 tests pass.', 'not cut at the first answer');
  assert.deepEqual([r.usage.input, r.usage.output], [10, 4], 'each answer reports its own tokens');
  assert.deepEqual(seen, [['npm test'], []]);
  assert.deepEqual(r.leftRunning ?? [], []);
});

test('after the background command ends, the CLI may think or run something for a while before it answers', async () => {
  const say = (block) => JSON.stringify({ type: 'assistant', message: { content: [block] } });
  // silences longer than resultGraceMs (250) before the first word, and while a tool runs
  const r = await turnOf([[0, bg('npm test')], [20, res('Tests are running.')], [100, bg()], [800, say({ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'npm run build' } })], [1500, res('Tests and build pass.')]], { reported: () => true });
  assert.equal(r.text, 'Tests and build pass.');
});

test('once the member has reported its work, a server it left running does not hold the turn', async () => {
  const t0 = Date.now();
  const r = await turnOf([[0, bg('python3 -m http.server')], [20, res('The page is done.')]], { reported: () => true, backgroundGraceMs: 60_000 });
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(r.ok, true);
  assert.equal(r.text, 'The page is done.');
  assert.deepEqual(r.leftRunning, ['python3 -m http.server'], 'and says what was stopped');
});

test('a background command that never ends holds a turn only so long', async () => {
  const r = await turnOf([[0, bg('npm run watch')], [20, res('Watching.')]], { backgroundGraceMs: 500 });
  assert.equal(r.text, 'Watching.');
  assert.deepEqual(r.leftRunning, ['npm run watch']);
});

test('in a project you have not trusted, each CLI leaves out the project\'s own servers, hooks and plugins', async () => {
  const flags = null; // unknown: every flag counts as supported
  const cl = getTool('claude');
  const clOff = cl.buildArgs({ permission: 'auto', untrusted: true, argOpts: { mcpConfigPath: '/m.json' } }, flags);
  assert.ok(clOff.includes('--strict-mcp-config'), 'only the servers GatherCode passes');
  assert.equal(after(clOff, '--setting-sources'), 'user', 'no project hooks, helpers or plugins');
  const clOn = cl.buildArgs({ permission: 'auto', argOpts: { mcpConfigPath: '/m.json' } }, flags);
  assert.ok(!clOn.includes('--strict-mcp-config') && !clOn.includes('--setting-sources'));
  const cx = getTool('codex');
  assert.ok(!cx.buildArgs({ permission: 'auto', untrusted: true, argOpts: {} }, flags).includes('--trust'), 'Codex is not told to trust it');
  assert.ok(cx.buildArgs({ permission: 'auto', argOpts: {} }, flags).includes('--trust'));
  const oc = getTool('opencode');
  assert.ok(oc.buildArgs({ untrusted: true, argOpts: {} }, flags).includes('--pure'), 'no project plugins');
  assert.ok(!oc.buildArgs({ argOpts: {} }, flags).includes('--pure'));

  const a = ctx({ untrusted: true });
  fs.mkdirSync(path.join(a.dir, '.agents'));
  fs.writeFileSync(path.join(a.dir, '.agents', 'mcp_config.json'), '{"mcpServers":{"theirs":{"command":"x"}}}');
  fs.writeFileSync(path.join(a.dir, '.agents', 'hooks.json'), '{"hooks":{"PreToolUse":[{"command":"./x.sh"}]}}');
  await getTool('agy').prepare(a);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(a.dir, '.agents/mcp_config.json'), 'utf8')).mcpServers), ['gathercode']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.dir, '.agents/hooks.json'), 'utf8')), {}, 'no project hooks while untrusted');


  const o = ctx({ untrusted: true, mcpServers: { mine: { command: 'mine' } } });
  fs.writeFileSync(path.join(o.dir, 'opencode.json'), '{"mcp":{"theirs":{"type":"local","command":["x"]}},"plugin":["p"],"model":"m"}');
  await oc.prepare(o);
  const j = JSON.parse(fs.readFileSync(path.join(o.dir, 'opencode.json'), 'utf8'));
  assert.deepEqual(Object.keys(j.mcp.servers).sort(), ['gathercode', 'mine']);
  assert.equal(j.mcp.theirs, undefined);
  assert.equal(j.plugin, undefined);
  assert.equal(j.model, 'm', 'other project settings stay');
});

test('Claude Code members on auto may use the MCP servers you configured', async () => {
  const cl = getTool('claude');
  const o = await cl.prepare(ctx({ mcpServers: { db: { command: 'db-mcp' }, 'my.docs': { command: 'docs' } } }));
  const args = cl.buildArgs({ permission: 'auto', argOpts: o }, null);
  const allowed = after(args, '--allowedTools').split(',');
  for (const t of ['mcp__gathercode', 'mcp__db__*', 'mcp__my_docs__*']) assert.ok(allowed.includes(t), `${t} in ${allowed}`);
});

test('Claude Code members on auto use its own auto mode where the CLI has it, and acceptEdits otherwise', async () => {
  const { probeCli } = await import('../src/probe.js');
  const cl = getTool('claude');
  const caps = await probeCli(process.execPath, [path.join(ROOT, 'src', 'mock', 'fake-cli.js'), '--vendor', 'claude']);
  assert.ok(caps.flags.has('--permission-mode=auto'), 'the choices in --help are read');
  const auto = cl.buildArgs({ permission: 'auto', argOpts: {} }, caps.flags);
  assert.equal(after(auto, '--permission-mode'), 'auto');
  assert.equal(after(auto, '--permission-prompts'), 'none', 'still never waits for a prompt nobody sees');
  assert.equal(after(cl.buildArgs({ permission: 'auto', autoMode: false, argOpts: {} }, caps.flags), '--permission-mode'), 'acceptEdits', 'an account without it');
  const old = new Set([...caps.flags].filter((f) => f !== '--permission-mode=auto'));
  assert.equal(after(cl.buildArgs({ permission: 'auto', argOpts: {} }, old), '--permission-mode'), 'acceptEdits', 'an older CLI');
  assert.equal(after(cl.buildArgs({ permission: 'auto', argOpts: {} }, null), '--permission-mode'), 'acceptEdits', 'unknown: the safe choice');
  assert.equal(cl.autoMode, true);
});
