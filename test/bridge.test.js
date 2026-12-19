import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { Board } from '../src/board.js';
import { normalizePlan } from '../src/plan.js';
import { TOOLS } from '../src/bridge/tools.js';
import { createBridgeHandlers } from '../src/bridge/handlers.js';
import { startBridgeServer } from '../src/bridge/server.js';
import { ROOT, MemoryHub, tmpDir } from './helpers.js';

const MCP = path.join(ROOT, 'src', 'bridge', 'mcp-server.js');
const HOOK = path.join(ROOT, 'src', 'bridge', 'mail-hook.js');
const NAMES = ['a', 'b', 'c'];

function ctx(extra = {}) {
  const board = new Board({ members: NAMES });
  board.setLead('a');
  board.setPlan(normalizePlan({ tasks: [
    { id: 't1', title: 'Core logic', owner: 'a' },
    { id: 't2', title: 'UI', owner: 'b' },
    { id: 't3', title: 'Tests', owner: 'c' },
  ] }, NAMES));
  const members = new Map(NAMES.map((n) => [n, { dir: tmpDir(), injector: { paths: () => [] }, tool: n === 'b' ? 'agy' : 'claude' }]));
  fs.writeFileSync(path.join(members.get('b').dir, 'ui.txt'), 'b ui');
  const defined = [];
  const asked = [];
  const hub = new MemoryHub();
  const handle = createBridgeHandlers({
    board,
    hub,
    members,
    workspaces: { mode: 'shared' },
    defineAgentFile: async (target, def) => defined.push({ target, ...def }),
    requestPermission: async (member, toolName, input) => (asked.push({ member, toolName, input }), extra.permission ?? 'allow'),
    askTimeoutMs: extra.askTimeoutMs,
  });
  return { board, members, handle, defined, hub, asked, getContext: () => ({ handle, board, members }) };
}

function rpcClient(env) {
  const child = spawn(process.execPath, [MCP], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiters = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) {
        const msg = JSON.parse(line);
        waiters.get(msg.id)?.(msg);
      }
    }
  });
  let id = 0;
  return {
    call(method, params) {
      const myId = ++id;
      return new Promise((resolve) => {
        waiters.set(myId, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
      });
    },
    close: () => child.kill(),
  };
}

test('mcp server lists v2 tools', async () => {
  const c = rpcClient({ GC_URL: 'http://127.0.0.1:9', GC_TOKEN: 'x', GC_MEMBER: 'a' });
  try {
    const init = await c.call('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'gathercode');
    assert.equal(init.result.serverInfo.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
    const list = await c.call('tools/list', {});
    const names = list.result.tools.map((t) => t.name);
    assert.deepEqual(names, TOOLS.map((t) => t.name));
    for (const n of ['board_view', 'task_update', 'send_message', 'read_messages', 'propose_change', 'decide_change', 'edit_plan', 'request_review', 'wait_for_task', 'member_changes', 'read_member_file', 'define_agent', 'report_progress', 'ask_user', 'permission_prompt']) assert.ok(names.includes(n), n);
    assert.ok(list.result.tools.every((t) => t.inputSchema?.type === 'object'));
    assert.equal((await c.call('nope/method', {})).error.code, -32601);
  } finally {
    c.close();
  }
});

test('the bridge answers to the name sandboxed members use for this computer, and to no other', async () => {
  const { getContext } = ctx();
  const srv = await startBridgeServer({ getContext, extraHosts: ['host.docker.internal'] });
  const port = new URL(srv.url).port;
  const status = (host) => new Promise((resolve, reject) => {
    const req = http.request(`${srv.url}/bridge/call`, { method: 'POST', headers: { 'x-gc-token': srv.token, host } }, (res) => (res.resume(), resolve(res.statusCode)));
    req.on('error', reject);
    req.end(JSON.stringify({ member: 'a', tool: 'board_view' }));
  });
  try {
    assert.equal(await status(`host.docker.internal:${port}`), 200);
    assert.equal(await status(`host.docker.internal.evil.example:${port}`), 403);
    assert.equal(await status('host.docker.internal:1'), 403);
  } finally {
    await srv.close();
  }
});

test('bridge server rejects missing token and forwards member calls', async () => {
  const { board, getContext } = ctx();
  const srv = await startBridgeServer({ getContext });
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const noTok = await fetch(`${srv.url}/bridge/call`, { method: 'POST', body: JSON.stringify({ member: 'a', tool: 'board_view' }) });
    assert.equal(noTok.status, 401);
    const badHost = await new Promise((resolve, reject) => {
      const req = http.request(`${srv.url}/bridge/call`, { method: 'POST', headers: { 'x-gc-token': srv.token, host: 'evil.example' } }, (res) => (res.resume(), resolve(res.statusCode)));
      req.on('error', reject);
      req.end(JSON.stringify({ member: 'a', tool: 'board_view' }));
    });
    assert.equal(badHost, 403);
    const stranger = await fetch(`${srv.url}/bridge/call`, { method: 'POST', headers: { 'x-gc-token': srv.token }, body: JSON.stringify({ member: 'zed', tool: 'board_view' }) });
    assert.equal(stranger.status, 400);
    const c = rpcClient({ GC_URL: srv.url, GC_TOKEN: srv.token, GC_MEMBER: 'b' });
    try {
      const r = await c.call('tools/call', { name: 'board_view', arguments: {} });
      assert.equal(r.result.isError, false);
      assert.match(r.result.content[0].text, /You are b/);
      assert.match(r.result.content[0].text, /Core logic/);
      await c.call('tools/call', { name: 'task_update', arguments: { task_id: 't2', status: 'done', summary: 'done' } });
      assert.equal(board.getTask('t2').status, 'done');
    } finally {
      c.close();
    }
  } finally {
    await srv.close();
  }
});

test('edit_plan by non-lead is error', async () => {
  const { handle, board } = ctx();
  const r = await handle('b', 'edit_plan', { add_tasks: [{ title: 'sneaky', owner: 'b' }] });
  assert.equal(r.isError, true);
  assert.match(r.text, /lead only/);
  assert.equal(board.tasks.length, 3);
  const ok = await handle('a', 'edit_plan', { add_tasks: [{ title: 'extra', owner: 'c' }] });
  assert.equal(ok.isError, false);
  assert.match(ok.text, /t4/);
  assert.equal(board.getTask('t4').owner, 'c');
  const bad = await handle('a', 'edit_plan', { add_tasks: [{ title: 'x', owner: 'nobody' }] });
  assert.equal(bad.isError, true);
});

test('propose then decide flows through board', async () => {
  const { handle, board } = ctx();
  const p = await handle('c', 'propose_change', { kind: 'add_task', description: 'Add load tests', payload: { title: 'Load tests', owner: 'c' } });
  assert.match(p.text, /p1/);
  assert.equal(board.pendingProposals().length, 1);
  const notLead = await handle('b', 'decide_change', { proposal_id: 'p1', decision: 'accept' });
  assert.equal(notLead.isError, true);
  const d = await handle('a', 'decide_change', { proposal_id: 'p1', decision: 'accept', note: 'Sounds good' });
  assert.equal(d.isError, false);
  assert.equal(board.proposals[0].status, 'accepted');
  assert.match(board.unread('c').at(-1).text, /p1 accepted/);
  const again = await handle('a', 'decide_change', { proposal_id: 'p1', decision: 'reject' });
  assert.equal(again.isError, true);
});

test('send_message to all reaches every other member', async () => {
  const { handle, board } = ctx();
  await handle('a', 'send_message', { to: 'all', text: 'Note: the API lives under /v1' });
  assert.equal(board.unread('b')[0].text, 'Note: the API lives under /v1');
  assert.equal(board.unread('c')[0].text, 'Note: the API lives under /v1');
  assert.equal(board.unread('a').length, 0);
  await handle('b', 'send_message', { to: 'lead', text: 'I am stuck' });
  assert.equal(board.unread('a')[0].text, 'I am stuck');
  await handle('b', 'send_message', { to: 'user', text: 'Please check' });
  assert.equal(board.unread('user')[0].text, 'Please check');
  assert.equal((await handle('b', 'send_message', { to: 'zed', text: 'hi' })).isError, true);
  assert.equal((await handle('b', 'send_message', { to: 'c', text: '' })).isError, true);
  assert.equal((await handle('b', 'send_message', { to: 'b', text: 'me' })).isError, true);
});

test('handlers append unread notice except for read_messages and permission_prompt', async () => {
  const { handle, board } = ctx();
  board.addMessage({ from: 'b', to: 'a', text: 'What color is the header?' });
  assert.match((await handle('a', 'board_view', {})).text, /1 unread message/);
  const perm = await handle('a', 'permission_prompt', { tool_name: 'Bash', input: { command: 'ls' } });
  assert.doesNotThrow(() => JSON.parse(perm.text));
  assert.match((await handle('a', 'read_messages', {})).text, /\[from b\] What color is the header\?/);
  assert.doesNotMatch((await handle('a', 'board_view', {})).text, /unread message/);
});

test('task_update by non-owner is error; unknown tool is error', async () => {
  const { handle, board } = ctx();
  assert.equal((await handle('b', 'task_update', { task_id: 't1', status: 'done' })).isError, true);
  assert.equal(board.getTask('t1').status, 'pending');
  assert.equal((await handle('b', 'rm_rf', {})).isError, true);
});

test('request_review sends a review message', async () => {
  const { handle, board } = ctx();
  const r = await handle('b', 'request_review', { to: 'c', task_id: 't2', note: 'Please look at the UI' });
  assert.equal(r.isError, false);
  assert.match(board.unread('c')[0].text, /Review request t2/);
  assert.equal((await handle('b', 'request_review', { to: 'c', task_id: 'tx' })).isError, true);
});

test('ask_user waits for answer', async () => {
  const { handle, board } = ctx({ askTimeoutMs: 5000 });
  setTimeout(() => board.answer(board.openQuestions()[0].id, 'Use SQLite'), 100);
  const r = await handle('b', 'ask_user', { question: 'Which DB?' });
  assert.match(r.text, /Use SQLite/);
  assert.equal(board.openQuestions().length, 0);
  const late = ctx({ askTimeoutMs: 100 });
  const p = await late.handle('c', 'ask_user', { question: 'Which color?' });
  assert.equal(p.isError, false);
  assert.match(p.text, /pending/i);
  assert.equal(late.board.openQuestions().length, 1);
});

test('permission_prompt allow returns updatedInput JSON', async () => {
  const { handle, asked } = ctx({ permission: 'allow' });
  const r = await handle('a', 'permission_prompt', { tool_name: 'Bash', input: { command: 'rm x' } });
  assert.deepEqual(JSON.parse(r.text), { behavior: 'allow', updatedInput: { command: 'rm x' } });
  assert.deepEqual(asked[0], { member: 'a', toolName: 'Bash', input: { command: 'rm x' } });
});

test('permission_prompt allow_session remembers the tool for that member', async () => {
  const { handle, asked } = ctx({ permission: 'allow_session' });
  await handle('a', 'permission_prompt', { tool_name: 'Edit', input: { file_path: 'x' } });
  const r = await handle('a', 'permission_prompt', { tool_name: 'Edit', input: { file_path: 'y' } });
  assert.equal(JSON.parse(r.text).behavior, 'allow');
  assert.equal(asked.length, 1);
  await handle('c', 'permission_prompt', { tool_name: 'Edit', input: {} });
  assert.equal(asked.length, 2);
});

test('permission_prompt deny returns message', async () => {
  const { handle } = ctx({ permission: 'deny' });
  const r = await handle('a', 'permission_prompt', { tool_name: 'Bash', input: { command: 'rm -rf /' } });
  const o = JSON.parse(r.text);
  assert.equal(o.behavior, 'deny');
  assert.ok(o.message.length > 0);
});

test('read_member_file blocks traversal', async () => {
  const { handle } = ctx();
  assert.equal((await handle('a', 'read_member_file', { member: 'b', path: 'ui.txt' })).text.startsWith('b ui'), true);
  assert.equal((await handle('a', 'read_member_file', { member: 'b', path: '../../etc/passwd' })).isError, true);
  assert.equal((await handle('a', 'read_member_file', { member: 'b', path: '/etc/passwd' })).isError, true);
  assert.equal((await handle('a', 'read_member_file', { member: 'zed', path: 'ui.txt' })).isError, true);
});

test('member_changes in shared mode explains; unknown member errors', async () => {
  const { handle } = ctx();
  assert.match((await handle('a', 'member_changes', { member: 'b' })).text, /same folder/);
  assert.equal((await handle('a', 'member_changes', { member: 'zed' })).isError, true);
});

test('wait_for_task resolves when task completes', async () => {
  const { handle, board } = ctx();
  setTimeout(() => board.updateTask('b', 't2', { status: 'done', summary: 'UI done' }), 100);
  const t0 = Date.now();
  const r = await handle('a', 'wait_for_task', { task_id: 't2', timeout_s: 5 });
  assert.ok(Date.now() - t0 < 3000);
  assert.match(r.text, /done/);
  assert.match(r.text, /UI done/);
  assert.match((await handle('a', 'wait_for_task', { task_id: 't1', timeout_s: 0.2 })).text, /still pending|timeout/i);
});

test('define_agent targets self or a named member', async () => {
  const { handle, defined, board, hub } = ctx();
  const r = await handle('a', 'define_agent', { for: 'b', name: 'CSS Expert!', description: 'CSS expert', prompt: 'You fix CSS.' });
  assert.equal(r.isError, false);
  assert.match(r.text, /invoke_subagent/);
  assert.deepEqual(defined[0], { target: 'b', name: 'css-expert', description: 'CSS expert', prompt: 'You fix CSS.', by: 'a' });
  assert.equal(board.agents[0].for, 'b');
  assert.equal(hub.of('agent_defined', 'b').length, 1);
  const self = await handle('c', 'define_agent', { for: 'self', name: 'tester', description: 't', prompt: 'p' });
  assert.match(self.text, /subagent_type="tester"/);
  assert.equal(defined[1].target, 'c');
  assert.equal((await handle('a', 'define_agent', { for: 'self', name: '!!!', description: 'x', prompt: 'y' })).isError, true);
  assert.equal((await handle('a', 'define_agent', { for: 'zed', name: 'x', description: 'x', prompt: 'y' })).isError, true);
});

test('report_progress emits a progress event', async () => {
  const { handle, hub } = ctx();
  await handle('c', 'report_progress', { text: 'Tests 50% written' });
  assert.equal(hub.of('progress', 'c')[0].text, 'Tests 50% written');
});

test('mail hook prints additionalContext for GC_MEMBER', async () => {
  const { board, getContext } = ctx();
  board.addMessage({ from: 'user', to: 'c', text: 'Please add tests too' });
  const srv = await startBridgeServer({ getContext });
  try {
    const run = () => new Promise((resolve) => {
      const child = spawn(process.execPath, [HOOK], { env: { ...process.env, GC_URL: srv.url, GC_TOKEN: srv.token, GC_MEMBER: 'c' } });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', (code) => resolve({ code, out }));
      child.stdin.end('{"hook_event_name":"PostToolUse"}');
    });
    const first = await run();
    assert.equal(first.code, 0);
    assert.match(JSON.parse(first.out).hookSpecificOutput.additionalContext, /Please add tests too/);
    assert.equal((await run()).out.trim(), '');
  } finally {
    await srv.close();
  }
});
