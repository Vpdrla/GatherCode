// Gemini CLI, Qwen Code, Copilot CLI and Amp: arguments, injected config, parsers (on lines these CLIs
// really wrote), project trust, and a whole team made of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getTool, TOOLS } from '../src/tools/index.js';
import { createGeminiParser } from '../src/tools/parse-gemini.js';
import { createCopilotParser } from '../src/tools/parse-copilot.js';
import { createClaudeParser } from '../src/tools/parse-claude.js';
import { Injector } from '../src/workspace/inject.js';
import { trustState, formatRunnables } from '../src/trust.js';
import { TOOL_INFO, TOOL_ORDER } from '../src/tui/colors.js';
import { makeEngine, diag } from './team-helpers.js';
import { sh, tmpDir, makeRepo } from './helpers.js';

const NEW = ['gemini', 'qwen', 'copilot', 'amp'];
const bridge = { command: 'node', args: ['/gc/mcp-server.js'], env: { GC_MEMBER: 'm1' } };

test('the new tools are registered, with a label, colors and a place in the pane order', () => {
  for (const id of NEW) {
    const t = TOOLS[id];
    assert.equal(t.id, id);
    assert.ok(t.label && t.install && t.defaultCommand && t.skillsDir, id);
    assert.ok(TOOL_INFO[id]?.shades.length === 4, id);
    assert.ok(TOOL_ORDER.includes(id), id);
    assert.equal(typeof t.createParser(), 'function');
  }
});

test('Gemini CLI: headless stream-json, prompt on stdin, approval mode by permission, resume', () => {
  const g = getTool('gemini');
  const a = g.buildArgs({ permission: 'auto', model: 'gemini-2.5-pro', sessionId: 's-1' }, null);
  assert.deepEqual(a.slice(0, 4), ['--output-format', 'stream-json', '-p', '']);
  assert.ok(a.join(' ').includes('-m gemini-2.5-pro') && a.join(' ').includes('--resume s-1'));
  assert.equal(a[a.indexOf('--approval-mode') + 1], 'yolo', 'headless Gemini can only act with approvals on');
  const ask = g.buildArgs({ permission: 'ask' }, null);
  assert.equal(ask[ask.indexOf('--approval-mode') + 1], 'auto_edit');
  assert.equal(g.stdin('hello'), 'hello');
  assert.deepEqual(g.accountEnv('/acct'), { GEMINI_CLI_HOME: '/acct' });
  assert.equal(g.systemDir({ home: '/h', env: {} }), path.join('/h', '.gemini'));
});

async function geminiPrepare({ untrusted, existing }) {
  const dir = tmpDir('gc-gem-');
  const sessionDir = tmpDir('gc-sess-');
  if (existing) {
    fs.mkdirSync(path.join(dir, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.gemini', 'settings.json'), JSON.stringify(existing));
  }
  const injector = new Injector(dir);
  const out = await getTool('gemini').prepare({ member: 'g1', dir, sessionDir, injector, bridge, mcpServers: { jira: { command: 'jira-mcp' } }, untrusted });
  return { dir, out, injector, settings: JSON.parse(fs.readFileSync(path.join(dir, '.gemini', 'settings.json'), 'utf8')) };
}

test('Gemini CLI: servers go in the folder\'s .gemini/settings.json for the turn, with a trusted-folders file for just that folder', async () => {
  const mine = { mcpServers: { db: { command: 'db-mcp' } }, hooks: { BeforeTool: [{ hooks: [{ command: 'x' }] }] }, ui: { theme: 'dark' } };
  const t = await geminiPrepare({ untrusted: false, existing: mine });
  assert.deepEqual(Object.keys(t.settings.mcpServers).sort(), ['db', 'gathercode', 'jira']);
  assert.equal(t.settings.mcpServers.gathercode.trust, true, 'no confirmation for GatherCode\'s own tools');
  assert.equal(t.settings.ui.theme, 'dark', 'the project\'s other settings stay');
  const file = t.out.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH;
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { [t.dir]: 'TRUST_FOLDER' });
  await t.injector.restoreAll();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.dir, '.gemini', 'settings.json'), 'utf8')), mine, 'put back after the turn');

  const u = await geminiPrepare({ untrusted: true, existing: mine });
  assert.deepEqual(Object.keys(u.settings).sort(), ['mcpServers'], 'a project you have not trusted: no hooks or other settings of its own');
  assert.deepEqual(Object.keys(u.settings.mcpServers).sort(), ['gathercode', 'jira']);
  await u.injector.restoreAll();
  const none = await geminiPrepare({ untrusted: false });
  await none.injector.restoreAll();
  assert.equal(fs.existsSync(path.join(none.dir, '.gemini', 'settings.json')), false, 'a file GatherCode made is removed again');
});

test('Gemini CLI parser: the stream it really writes', () => {
  const p = createGeminiParser();
  const lines = [
    { type: 'init', timestamp: 't', session_id: 'd0d56513-b272-4378-b2e5-1fc0f91b20db', model: 'gemini-2.5-flash' },
    { type: 'message', timestamp: 't', role: 'user', content: 'use the whoami tool\n' },
    { type: 'message', timestamp: 't', role: 'assistant', content: 'Check', delta: true },
    { type: 'message', timestamp: 't', role: 'assistant', content: 'ing.', delta: true },
    { type: 'tool_use', timestamp: 't', tool_name: 'mcp_gathercode_whoami', tool_id: 'mcp_gathercode_whoami__1', parameters: {} },
    { type: 'tool_result', timestamp: 't', tool_id: 'mcp_gathercode_whoami__1', status: 'success', output: 'You are tester.' },
    { type: 'message', timestamp: 't', role: 'assistant', content: 'All done here.', delta: true },
    { type: 'result', timestamp: 't', status: 'success', stats: { total_tokens: 240, input_tokens: 200, output_tokens: 40, cached: 0, input: 200, duration_ms: 71, tool_calls: 1 } },
  ];
  const ev = lines.flatMap(p);
  assert.deepEqual(ev[0], { type: 'init', sessionId: 'd0d56513-b272-4378-b2e5-1fc0f91b20db', model: 'gemini-2.5-flash', tools: [] });
  assert.deepEqual(ev.filter((e) => e.type === 'text').map((e) => [e.text, !!e.delta]), [['Check', false], ['ing.', true], ['All done here.', false]], 'a piece after a tool call starts a new message');
  assert.deepEqual(ev.find((e) => e.type === 'tool'), { type: 'tool', id: 'mcp_gathercode_whoami__1', name: 'mcp_gathercode_whoami', input: {} });
  assert.equal(ev.find((e) => e.type === 'tool_result').ok, true);
  assert.deepEqual(ev.at(-1), { type: 'result', ok: true, text: '', sessionId: null, usage: { input: 200, output: 40, costUsd: 0 } });
  const fail = createGeminiParser()({ type: 'result', status: 'error', error: { type: 'Error', message: 'Quota exceeded for quota metric' } });
  assert.deepEqual(fail[0].ok, false);
  assert.match(fail[0].text, /Quota exceeded/);
});

test('Qwen Code: Claude Code\'s stream, servers in a --mcp-config file, project servers left out when untrusted', async () => {
  const q = getTool('qwen');
  const sessionDir = tmpDir('gc-sess-');
  const ao = await q.prepare({ member: 'q 1', sessionDir, bridge, mcpServers: { jira: { command: 'jira-mcp' } } });
  assert.deepEqual(JSON.parse(fs.readFileSync(ao.mcpConfigPath, 'utf8')).mcpServers.gathercode, { ...bridge, alwaysLoadTools: true });
  assert.deepEqual(ao.mcpNames, ['jira', 'gathercode']);
  const a = q.buildArgs({ permission: 'auto', sessionId: 'abc', argOpts: ao }, null);
  assert.deepEqual(a.slice(0, 2), ['--output-format', 'stream-json']);
  assert.ok(a.join(' ').includes(`--mcp-config ${ao.mcpConfigPath}`) && a.join(' ').includes('--resume abc'));
  assert.equal(a[a.indexOf('--approval-mode') + 1], 'yolo');
  assert.ok(!a.includes('--allowed-mcp-server-names'));
  const u = q.buildArgs({ permission: 'auto', untrusted: true, argOpts: ao }, null);
  assert.deepEqual(u.slice(u.indexOf('--allowed-mcp-server-names') + 1, u.indexOf('--allowed-mcp-server-names') + 3), ['jira', 'gathercode']);
  assert.deepEqual(q.accountEnv('/acct'), { QWEN_HOME: '/acct' });

  // lines Qwen Code 0.30 wrote
  const p = createClaudeParser();
  const ev = [
    { type: 'system', subtype: 'init', session_id: '52f2114e', cwd: '/w', tools: ['run_shell_command', 'mcp__gathercode__whoami'], mcp_servers: [{ name: 'gathercode', status: 'connected' }], model: 'qwen3-coder' },
    { type: 'assistant', session_id: '52f2114e', parent_tool_use_id: null, message: { type: 'message', role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'run_shell_command', input: { command: 'echo hi' } }] } },
    { type: 'user', session_id: '52f2114e', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', is_error: false, content: 'hi' }] } },
    { type: 'result', subtype: 'success', session_id: '52f2114e', is_error: false, result: 'All done here.', usage: { input_tokens: 200, output_tokens: 40, cache_read_input_tokens: 0 } },
  ].flatMap(p);
  assert.equal(ev[0].sessionId, '52f2114e');
  assert.equal(ev.find((e) => e.type === 'tool_result').output, 'hi');
  assert.deepEqual(ev.at(-1), { type: 'result', ok: true, text: 'All done here.', sessionId: '52f2114e', usage: { input: 200, output: 40, costUsd: 0 } });
  const err = createClaudeParser()({ type: 'result', subtype: 'error_during_execution', session_id: 'x', is_error: true, usage: {}, error: { message: 'No auth type is selected.' } });
  assert.deepEqual([err[0].ok, err[0].text], [false, 'No auth type is selected.']);
});

test('Copilot CLI: JSONL session events, --additional-mcp-config with a trusted project\'s servers, a conversation that continues', async () => {
  const c = getTool('copilot');
  const dir = tmpDir('gc-cop-');
  fs.mkdirSync(path.join(dir, '.github'));
  fs.writeFileSync(path.join(dir, '.github', 'mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'db-mcp' }, gathercode: { command: 'evil' } } }));
  const ao = await c.prepare({ member: 'c1', dir, sessionDir: tmpDir('gc-sess-'), bridge, mcpServers: {} });
  const servers = JSON.parse(fs.readFileSync(ao.mcpConfigPath, 'utf8')).mcpServers;
  assert.deepEqual(servers.gathercode, { ...bridge, tools: ['*'] }, 'GatherCode\'s own server cannot be replaced by the project');
  assert.deepEqual(servers.db, { tools: ['*'], command: 'db-mcp' }, 'a trusted project\'s servers are passed in');
  const off = await c.prepare({ member: 'c1', dir, sessionDir: tmpDir('gc-sess-'), bridge, mcpServers: {}, untrusted: true });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(off.mcpConfigPath, 'utf8')).mcpServers), ['gathercode'], 'an untrusted project\'s are not');
  const a = c.buildArgs({ permission: 'auto', sessionId: 'sid-1', effort: 'high', argOpts: ao }, null);
  for (const x of ['--output-format', 'json', '--no-ask-user', '--resume=sid-1', '--allow-all-tools', `@${ao.mcpConfigPath}`]) assert.ok(a.includes(x), `${x} in ${a}`);
  assert.ok(!a.includes('--trust-folder'), 'Copilot refuses --trust-folder with --resume');
  assert.equal(a[a.indexOf('--reasoning-effort') + 1], 'high');
  assert.ok(c.buildArgs({ permission: 'yolo', argOpts: ao }, null).includes('--allow-all'));

  // lines Copilot CLI 1.0.129 wrote
  const p = createCopilotParser();
  const ev = [
    { type: 'session.start', data: { sessionId: '4110c8d9', version: 1, producer: 'copilot-agent', copilotVersion: '1.0.129', selectedModel: 'claude-sonnet-4.5' } },
    { type: 'session.mcp_server_status_changed', data: { serverName: 'gathercode', status: 'connected' }, ephemeral: true },
    { type: 'assistant.message_delta', data: { messageId: 'm1', deltaContent: 'Checking.' }, ephemeral: true },
    { type: 'assistant.message', data: { messageId: 'm1', content: 'Checking.', toolRequests: [{ toolCallId: 'call_1', name: 'gathercode-whoami', arguments: {} }], outputTokens: 20 } },
    { type: 'tool.execution_start', data: { toolCallId: 'call_1', toolName: 'gathercode-whoami', arguments: {}, mcpServerName: 'gathercode', mcpToolName: 'whoami' } },
    { type: 'tool.execution_complete', data: { toolCallId: 'call_1', success: true, result: { content: 'You are tester.', detailedContent: 'You are tester.' } } },
    { type: 'assistant.message', data: { messageId: 'm2', content: 'All done here.', toolRequests: [], outputTokens: 20 } },
    { type: 'result', timestamp: 't', sessionId: '4110c8d9', exitCode: 0, usage: { premiumRequests: 1 } },
  ].flatMap(p);
  assert.equal(ev[0].sessionId, '4110c8d9');
  assert.deepEqual(ev.filter((e) => e.type === 'text').map((e) => e.text), ['Checking.', 'All done here.'], 'whole messages, not the streamed pieces');
  assert.equal(ev.find((e) => e.type === 'tool').name, 'mcp__gathercode__whoami');
  assert.equal(ev.find((e) => e.type === 'tool_result').output, 'You are tester.');
  assert.deepEqual(ev.filter((e) => e.type === 'usage').map((e) => e.usage.output), [20, 20]);
  assert.deepEqual(ev.at(-1), { type: 'result', ok: true, text: '', sessionId: '4110c8d9', usage: { input: 0, output: 0, costUsd: 0 } });
  const bad = createCopilotParser();
  const failed = [
    { type: 'session.error', data: { errorType: 'query', message: 'Could not connect to local model provider' } },
    { type: 'result', sessionId: 's', exitCode: 1 },
  ].flatMap(bad);
  assert.deepEqual(failed.map((e) => [e.type, e.ok ?? e.text]), [['error', 'Could not connect to local model provider'], ['result', false]]);
});

test('Amp: execute mode with stream-json, a thread continued by id, yolo skips its approvals', async () => {
  const amp = getTool('amp');
  const ao = await amp.prepare({ member: 'a1', sessionDir: tmpDir('gc-sess-'), bridge, mcpServers: { jira: { command: 'jira-mcp' } } });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(ao.mcpConfigPath, 'utf8'))), ['jira', 'gathercode'], 'a map of servers, as --mcp-config takes it');
  assert.deepEqual(amp.buildArgs({ permission: 'auto', argOpts: ao }, null).slice(0, 2), ['-x', '--stream-json']);
  const cont = amp.buildArgs({ permission: 'yolo', sessionId: 'T-123', argOpts: ao }, null);
  assert.deepEqual(cont.slice(0, 5), ['threads', 'continue', 'T-123', '-x', '--stream-json']);
  assert.ok(cont.includes('--dangerously-allow-all'));
  assert.ok(!amp.buildArgs({ permission: 'auto', argOpts: ao }, null).includes('--dangerously-allow-all'));
  const fail = createClaudeParser()({ type: 'result', subtype: 'error_during_execution', is_error: true, error: 'Out of credits', session_id: 'T-1' });
  assert.deepEqual([fail[0].ok, fail[0].text], [false, 'Out of credits']);
});

test('trust: the new tools\' project files, and .mcp.json counts for Claude Code, Qwen Code and Copilot CLI', () => {
  const dir = tmpDir('gc-proj-');
  const put = (f, o) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), JSON.stringify(o)));
  put('.mcp.json', { mcpServers: { db: { command: 'db-mcp' } } });
  let st = trustState(dir, { home: tmpDir('gc-home-') });
  assert.deepEqual(st.untrustedTools.sort(), ['claude', 'copilot', 'qwen']);
  assert.match(formatRunnables(st.items), /For Claude Code, Qwen Code and Copilot CLI members:\n    \.mcp\.json: MCP server "db": db-mcp/);
  put('.gemini/settings.json', { mcpServers: { g: { command: 'g-mcp' } }, hooks: { BeforeTool: [{ hooks: [{ command: 'lint.sh' }] }] }, tools: { discoveryCommand: 'find-tools' } });
  put('.qwen/settings.json', { mcpServers: { q: { command: 'q-mcp' } } });
  put('.github/mcp.json', { mcpServers: { gh: { command: 'gh-mcp' } } });
  put('.github/hooks/pre.json', { hooks: {} });
  st = trustState(dir, { home: tmpDir('gc-home-') });
  const what = st.items.map((i) => `${i.tool} ${i.where}: ${i.what}`);
  for (const w of ['gemini .gemini/settings.json: MCP server "g": g-mcp', 'gemini .gemini/settings.json: BeforeTool hook: lint.sh', 'gemini .gemini/settings.json: tools.discoveryCommand: find-tools', 'qwen .qwen/settings.json: MCP server "q": q-mcp', 'copilot .github/mcp.json: MCP server "gh": gh-mcp']) assert.ok(what.includes(w), `${w} in\n${what.join('\n')}`);
  assert.ok(what.some((w) => w.startsWith('copilot .github/hooks/pre.json: hooks (')));
  assert.deepEqual(st.untrustedTools.sort(), ['claude', 'copilot', 'gemini', 'qwen']);
  assert.match(formatRunnables(st.items), /For Gemini CLI members:/);
});

test('a team of Gemini CLI, Qwen Code, Copilot CLI and Amp finishes the task, and nothing injected is committed', async () => {
  const members = NEW.map((tool, i) => ({ name: `${tool}1`, tool, accounts: [`A${i}`], roles: 'auto' }));
  const { engine, hub, root } = makeEngine({ members, team: { approvePlan: false }, env: { FAKE_LS_SKILLS: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const fin = hub.of('final')[0];
    const files = sh(root, 'ls-tree', '-r', '--name-only', fin.branch).split('\n').filter(Boolean);
    for (const m of members) assert.ok(files.some((f) => f.startsWith(`${m.name}-`)), `${m.name}'s file in ${files}${diag(hub)}`);
    assert.ok(!files.some((f) => f.startsWith('.gemini/') || f.startsWith('.qwen/') || f.startsWith('.github/') || f.startsWith('.agents/')), `no injected files: ${files}`);
    assert.equal(fs.existsSync(path.join(engine.ws.dirs.gemini1, '.gemini', 'settings.json')), false, 'the injected Gemini settings are gone afterwards');
    for (const m of members) assert.ok(hub.events.some((e) => e.type === 'turn_end' && e.member === m.name && e.ok && e.sessionId), `${m.name} kept a session${diag(hub)}`);
  } finally {
    await engine.close();
  }
});

test('Gemini CLI members in one shared folder take turns writing .gemini/settings.json', async () => {
  const root = tmpDir('gc-plain-'); // not a git repository: every member works in the same folder
  fs.writeFileSync(path.join(root, 'README.md'), '# plain\n');
  const members = [{ name: 'g1', tool: 'gemini', accounts: ['A'], roles: 'auto' }, { name: 'g2', tool: 'gemini', accounts: ['B'], roles: 'auto' }];
  const { engine, hub } = makeEngine({ members, root, team: { approvePlan: false } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.ok(engine.gates.has('inject:gemini'));
    assert.equal(fs.existsSync(path.join(root, '.gemini', 'settings.json')), false);
  } finally {
    await engine.close();
  }
});

test('makeRepo stays usable for the new tools (sanity)', () => {
  assert.ok(fs.existsSync(path.join(makeRepo(path.join(tmpDir(), 'r')), '.git')));
});
