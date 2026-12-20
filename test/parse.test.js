import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClaudeParser } from '../src/tools/parse-claude.js';
import { createAgyParser } from '../src/tools/parse-agy.js';

const feed = (parser, objs) => objs.flatMap((o) => parser(o));

test('claude parser emits init from system event', () => {
  const ev = feed(createClaudeParser(), [{ type: 'system', subtype: 'init', session_id: 's1', model: 'opus', tools: ['Bash'] }]);
  assert.deepEqual(ev, [{ type: 'init', sessionId: 's1', model: 'opus', tools: ['Bash'] }]);
});

test('claude parser emits subagent lifecycle from Agent tool_use/tool_result', () => {
  const ev = feed(createClaudeParser(), [
    { type: 'assistant', message: { content: [
      { type: 'text', text: 'Splitting it in two' },
      { type: 'tool_use', id: 'tu1', name: 'Agent', input: { subagent_type: 'researcher', description: 'Research the API', prompt: '...' } },
      { type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'ls' } },
    ] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'tu2', content: 'a\nb', is_error: false },
      { type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'found' }] },
    ] } },
  ]);
  const types = ev.map((e) => e.type);
  assert.deepEqual(types, ['text', 'tool', 'subagent', 'tool', 'tool_result', 'tool_result', 'subagent']);
  assert.deepEqual(ev[2], { type: 'subagent', id: 'tu1', name: 'researcher', task: 'Research the API', status: 'running' });
  assert.equal(ev[4].output, 'a\nb');
  assert.equal(ev[5].output, 'found');
  assert.deepEqual(ev[6], { type: 'subagent', id: 'tu1', name: 'researcher', task: 'Research the API', status: 'done' });
});

test('claude parser marks failed subagent on error result', () => {
  const p = createClaudeParser();
  feed(p, [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Task', input: { description: 'd' } }] } }]);
  const ev = p({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'boom', is_error: true }] } });
  assert.equal(ev.at(-1).status, 'failed');
  assert.equal(ev.at(-1).name, 'general-purpose');
});

test('claude parser tags forwarded subagent text with sub', () => {
  const ev = createClaudeParser()({ type: 'assistant', parent_tool_use_id: 'tu1', message: { content: [{ type: 'text', text: 'inner' }, { type: 'thinking', thinking: 'hmm' }] } });
  assert.deepEqual(ev, [{ type: 'text', text: 'inner', sub: 'tu1' }, { type: 'thinking', text: 'hmm', sub: 'tu1' }]);
});

test('claude result carries cost and session id', () => {
  const ev = createClaudeParser()({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 's9', total_cost_usd: 0.12, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 } });
  assert.deepEqual(ev, [{ type: 'result', ok: true, text: 'done', sessionId: 's9', usage: { input: 150, output: 20, costUsd: 0.12 } }]);
  const bad = createClaudeParser()({ type: 'result', subtype: 'error_max_turns', is_error: true, session_id: 's9' });
  assert.equal(bad[0].ok, false);
});

test('claude parser ignores unknown and stream events', () => {
  assert.deepEqual(createClaudeParser()({ type: 'stream_event', event: {} }), []);
  assert.deepEqual(createClaudeParser()({ foo: 1 }), []);
});

test('agy parser streams text deltas', () => {
  const ev = feed(createAgyParser(), [
    { event: 'init', cwd: '/w', tools: ['run_command'], model: 'pro' },
    { event: 'step_update', conversation_id: 'c1', step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Hel' },
    { event: 'step_update', conversation_id: 'c1', step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'lo' },
    { event: 'step_update', conversation_id: 'c1', step_index: 1, state: 'DONE', step_type: 'agent_response' },
  ]);
  assert.deepEqual(ev, [
    { type: 'init', sessionId: null, model: 'pro', tools: ['run_command'] },
    { type: 'text', text: 'Hel', delta: true },
    { type: 'text', text: 'lo', delta: true },
  ]);
});

test('agy parser emits tool once per step and result on DONE', () => {
  const ev = feed(createAgyParser(), [
    { event: 'step_update', conversation_id: 'c1', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { cmd: 'ls' } } },
    { event: 'step_update', conversation_id: 'c1', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' },
    { event: 'step_update', conversation_id: 'c1', step_index: 2, state: 'DONE', step_type: 'tool', tool_info: { name: 'run_command', output: 'a\r\nb' } },
    { event: 'step_update', conversation_id: 'c1', step_index: 3, state: 'DONE', step_type: 'tool', tool_info: { name: 'edit_file', error: { type: 'x', message: 'denied' } } },
  ]);
  assert.deepEqual(ev.map((e) => e.type), ['tool', 'tool_result', 'tool', 'tool_result']);
  assert.deepEqual(ev[0], { type: 'tool', id: 'c1:2', name: 'run_command', input: { cmd: 'ls' } });
  assert.deepEqual(ev[1], { type: 'tool_result', id: 'c1:2', ok: true, output: 'a\r\nb' });
  assert.equal(ev[3].ok, false);
  assert.equal(ev[3].output, 'denied');
});

test('agy parser tracks subagents from subagent_info', () => {
  const sub = { subagents: [{ type_name: 'research', role: 'Gather sources', conversation_id: 'sub1' }, { type_name: 'gc-tester', role: 'Testing', conversation_id: 'sub2' }] };
  const ev = feed(createAgyParser(), [
    { event: 'step_update', conversation_id: 'c1', step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'invoke_subagent', subagent_info: sub },
    { event: 'step_update', conversation_id: 'c1', step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'invoke_subagent', subagent_info: sub },
    { event: 'step_update', conversation_id: 'c1', step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'invoke_subagent', subagent_info: sub, tool_info: { name: 'invoke_subagent', output: 'ok' } },
  ]);
  const subs = ev.filter((e) => e.type === 'subagent');
  assert.deepEqual(subs, [
    { type: 'subagent', id: 'sub1', name: 'research', task: 'Gather sources', status: 'running' },
    { type: 'subagent', id: 'sub2', name: 'gc-tester', task: 'Testing', status: 'running' },
    { type: 'subagent', id: 'sub1', name: 'research', task: 'Gather sources', status: 'done' },
    { type: 'subagent', id: 'sub2', name: 'gc-tester', task: 'Testing', status: 'done' },
  ]);
});

test('agy parser reads nested payload shape', () => {
  const ev = feed(createAgyParser(), [
    { event: 'step_update', payload: { conversation_id: 'c2', step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'hi' } },
    { event: 'result', payload: { conversation_id: 'c2', status: 'SUCCESS', response: 'end', usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 2 } } },
  ]);
  assert.deepEqual(ev, [
    { type: 'text', text: 'hi', delta: true },
    { type: 'result', ok: true, text: 'end', sessionId: 'c2', usage: { input: 12, output: 5, costUsd: 0 } },
  ]);
  const bad = createAgyParser()({ event: 'result', status: 'ERROR', error: 'quota', conversation_id: 'c3' });
  assert.equal(bad[0].ok, false);
  assert.equal(bad[0].text, 'quota');
});

// Real agy 1.6.1 output (stream-json in and out): each event's fields sit under its name,
// {"event":"result","result":{…}}. Captured from turns run through GatherCode's adapter.
const agyFixture = (name) => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('agy 1.6.1: a turn that calls a GatherCode MCP tool', () => {
  const ev = feed(createAgyParser(), agyFixture('agy-turn-mcp'));
  assert.deepEqual(ev[0], { type: 'init', sessionId: '07f068f1-fb63-485c-9841-96a8850bd634', model: '', tools: ev[0].tools });
  assert.ok(ev[0].tools.length > 0);
  assert.deepEqual(ev.filter((e) => e.type === 'text').map((e) => [e.text, !!e.delta]), [['Checking.', true], ['\n', true], ['All done here.\n', true]]);
  const tool = ev.find((e) => e.type === 'tool');
  assert.equal(tool.name, 'mcp__gathercode__whoami', 'call_mcp_tool is shown as the MCP tool it calls');
  assert.deepEqual(tool.input, {});
  const done = ev.find((e) => e.type === 'tool_result');
  assert.equal(done.ok, true);
  assert.match(done.output, /You are tester/);
  const r = ev.at(-1);
  assert.deepEqual([r.type, r.ok, r.text, r.sessionId], ['result', true, 'Checking.\nAll done here.\n', '07f068f1-fb63-485c-9841-96a8850bd634']);
  assert.deepEqual(r.usage, { input: 200, output: 40, costUsd: 0 });
});

test('agy 1.6.1: a tool step that ends in ERROR, and actions agy refused', () => {
  const ev = feed(createAgyParser(), agyFixture('agy-turn-denied'));
  const done = ev.find((e) => e.type === 'tool_result');
  assert.equal(done.ok, false);
  assert.match(done.output, /user denied permission for mcp\(gathercode\/whoami\)/);
  const denied = ev.find((e) => e.type === 'error');
  assert.match(denied.text, /Antigravity refused: mcp/);
  assert.equal(ev.at(-1).ok, true, 'the turn itself succeeded');
});

test('agy 1.6.1: a resumed conversation counts only this turn\'s tokens', () => {
  const ev = feed(createAgyParser(), agyFixture('agy-turn-resumed'));
  const r = ev.at(-1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.usage, { input: 100, output: 20, costUsd: 0 }, 'the result event sums the whole conversation (200/40)');
});

test('agy: a failed result carries the error text', () => {
  const [r] = createAgyParser()({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', usage: { input_tokens: 0, output_tokens: 0 }, finished_reason: 'error' } });
  assert.deepEqual([r.ok, r.text], [false, 'authentication failed or timed out']);
});

import { createCodexParser } from '../src/tools/parse-codex.js';
import { createOpencodeParser } from '../src/tools/parse-opencode.js';

test('codex parser: thread/item/turn events', () => {
  const ev = feed(createCodexParser(), [
    { type: 'thread.started', thread_id: 'th1' },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'npm test', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'npm test', aggregated_output: 'ok', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'reasoning', text: 'thinking' } },
    { type: 'item.completed', item: { id: 'i3', type: 'mcp_tool_call', server: 'gathercode', tool: 'task_update', arguments: { task_id: 't1' }, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: 'All done' } },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 7 } },
  ]);
  assert.deepEqual(ev.map((e) => e.type), ['init', 'tool', 'tool_result', 'thinking', 'tool', 'tool_result', 'text', 'result']);
  assert.deepEqual(ev[0], { type: 'init', sessionId: 'th1', model: '', tools: [] });
  assert.deepEqual(ev[1], { type: 'tool', id: 'i1', name: 'shell', input: { command: 'npm test' } });
  assert.deepEqual(ev[2], { type: 'tool_result', id: 'i1', ok: true, output: 'ok' });
  assert.equal(ev[4].name, 'mcp__gathercode__task_update');
  assert.deepEqual(ev[7], { type: 'result', ok: true, text: 'All done', sessionId: 'th1', usage: { input: 120, output: 7, costUsd: 0 } });
});

test('codex parser: turn.failed yields error result', () => {
  const ev = feed(createCodexParser(), [
    { type: 'thread.started', thread_id: 'th2' },
    { type: 'error', message: "You've hit your usage limit" },
    { type: 'turn.failed', error: { message: "You've hit your usage limit" } },
  ]);
  assert.deepEqual(ev.map((e) => e.type), ['init', 'error', 'error', 'result']);
  assert.equal(ev.at(-1).ok, false);
  assert.match(ev.at(-1).text, /usage limit/);
});

test('opencode parser: text/tool_use/step_finish/error', () => {
  const ev = feed(createOpencodeParser(), [
    { type: 'step_start', sessionID: 'ses_1', part: { type: 'step-start' } },
    { type: 'tool_use', sessionID: 'ses_1', part: { type: 'tool', tool: 'write', callID: 'c1', state: { status: 'completed', input: { filePath: 'a.txt' }, output: 'Wrote' } } },
    { type: 'tool_use', sessionID: 'ses_1', part: { type: 'tool', tool: 'task', callID: 'c2', state: { status: 'completed', input: { subagent_type: 'general', description: 'research' }, output: 'found' } } },
    { type: 'text', sessionID: 'ses_1', part: { type: 'text', text: 'end' } },
    { type: 'step_finish', sessionID: 'ses_1', part: { type: 'step-finish', tokens: { input: 9, output: 3, cache: { read: 1 } }, cost: 0.01 } },
    { type: 'error', sessionID: 'ses_1', error: { name: 'APIError', data: { message: 'rate limit' } } },
  ]);
  assert.deepEqual(ev.map((e) => e.type), ['init', 'tool', 'tool_result', 'tool', 'subagent', 'tool_result', 'subagent', 'text', 'usage', 'error']);
  assert.deepEqual(ev[0], { type: 'init', sessionId: 'ses_1', model: '', tools: [] });
  assert.deepEqual(ev[1], { type: 'tool', id: 'c1', name: 'write', input: { filePath: 'a.txt' } });
  assert.deepEqual(ev[4], { type: 'subagent', id: 'c2', name: 'general', task: 'research', status: 'running' });
  assert.deepEqual(ev[8], { type: 'usage', usage: { input: 10, output: 3, costUsd: 0.01 } });
  assert.deepEqual(ev[9], { type: 'error', text: 'rate limit' });
});
