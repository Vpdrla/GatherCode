// Local stand-ins for the model APIs the CLIs talk to, so the real CLIs run without an account.
// Each one makes the CLI call one tool, then answers with text. call: 'mcp' (GatherCode's whoami),
// 'shell' (runs `command`), 'background' (Claude Code: runs `command` in the background), 'none'.
import http from 'node:http';

export const DONE = 'All done here.';
const TOKENS = { in: 100, out: 20 };

const SHELL = /^(bash|shell|shell_command|exec_command|run_shell_command|run_command)$/i;
// the arguments each CLI's shell tool takes
const shellArgs = (name, command) => ({ exec_command: { cmd: command }, run_command: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: 'run it' }, run_shell_command: { command, description: 'run it', is_background: false } })[name] ?? { command, description: 'run it' };

// Which tool to call, of those offered ({ name, namespace? }). → { name, namespace, args } or null
function pick(tools, { call, command }) {
  if (call === 'none') return null;
  if (call === 'mcp') {
    const t = tools.find((x) => /whoami/.test(x.name));
    if (t) return { ...t, args: {} };
    // agy calls every MCP tool through one tool
    return tools.some((x) => x.name === 'call_mcp_tool') ? { name: 'call_mcp_tool', args: { ServerName: 'gathercode', ToolName: 'whoami', Arguments: {} } } : null;
  }
  const t = tools.find((x) => SHELL.test(x.name));
  return t ? { ...t, args: { ...shellArgs(t.name, command), ...(call === 'background' ? { run_in_background: true } : {}) } } : null;
}

const sse = (res) => (event, data) => res.write(`${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);

// OpenAI chat completions: opencode, qwen, copilot
function chat(j, res, opts) {
  const tools = (j.tools ?? []).map((t) => ({ name: t.function?.name ?? t.name }));
  const t = (j.messages ?? []).some((m) => m.role === 'tool') ? null : pick(tools, opts);
  const usage = { prompt_tokens: TOKENS.in, completion_tokens: TOKENS.out, total_tokens: TOKENS.in + TOKENS.out };
  const calls = t && [{ index: 0, id: 'call_1', type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } }];
  const base = { id: 'c1', created: 1, model: 'fake-model' };
  if (!j.stream) return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: t ? 'Checking.' : DONE, ...(t ? { tool_calls: calls } : {}) }, finish_reason: t ? 'tool_calls' : 'stop' }], usage }));
  const send = sse(res);
  const chunk = (delta, finish_reason = null, extra = {}) => send('', { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...extra });
  chunk({ role: 'assistant', content: t ? 'Checking.' : DONE });
  if (t) chunk({ tool_calls: calls });
  chunk({}, t ? 'tool_calls' : 'stop', { usage });
  send('', '[DONE]');
  res.end();
}

// OpenAI Responses: codex
function responses(j, res, opts) {
  const tools = (j.tools ?? []).flatMap((t) => (t.type === 'namespace' ? (t.tools ?? []).map((x) => ({ name: x.name, namespace: t.name })) : [{ name: t.name ?? t.type }]));
  const t = (j.input ?? []).some((i) => /_output$/.test(i.type)) ? null : pick(tools, opts);
  const item = t ? { type: 'function_call', id: 'fc1', call_id: 'c1', name: t.name, ...(t.namespace ? { namespace: t.namespace } : {}), arguments: JSON.stringify(t.args) } : { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: DONE }] };
  const send = sse(res);
  const ev = (type, d) => send(type, { type, ...d });
  ev('response.created', { response: { id: 'r1' } });
  ev('response.output_item.added', { output_index: 0, item });
  ev('response.output_item.done', { output_index: 0, item });
  ev('response.completed', { response: { id: 'r1', status: 'completed', output: [item], usage: { input_tokens: TOKENS.in, input_tokens_details: { cached_tokens: 0 }, output_tokens: TOKENS.out, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: TOKENS.in + TOKENS.out } } });
  res.end();
}

// Gemini: gemini, agy
function gemini(j, res, opts, url) {
  if (url.includes(':countTokens')) return res.end(JSON.stringify({ totalTokens: 10 }));
  const tools = (j.tools ?? []).flatMap((t) => (t.functionDeclarations ?? []).map((f) => ({ name: f.name })));
  const answered = (j.contents ?? []).some((c) => (c.parts ?? []).some((p) => p.functionResponse));
  const side = j.generationConfig?.responseMimeType === 'application/json'; // a routing question, not the turn
  const t = answered || side ? null : pick(tools, opts);
  const parts = t ? [{ text: 'Checking.' }, { functionCall: { name: t.name, args: t.args } }] : [{ text: side ? '{"reasoning":"x","model_choice":"flash"}' : DONE }];
  const body = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: TOKENS.in, candidatesTokenCount: TOKENS.out, totalTokenCount: TOKENS.in + TOKENS.out }, modelVersion: 'fake' };
  if (url.includes(':streamGenerateContent')) res.end(`data: ${JSON.stringify(body)}\r\n\r\n`);
  else res.end(JSON.stringify(body));
}

// Anthropic Messages: claude
function messages(j, res, opts, url) {
  if (url.includes('count_tokens')) return res.end(JSON.stringify({ input_tokens: 10 }));
  const tools = (j.tools ?? []).map((t) => ({ name: t.name }));
  const all = JSON.stringify(j.messages ?? []);
  const t = all.includes('toolu_gc') ? null : pick(tools, opts);
  const text = t ? 'Checking.' : opts.call === 'background' && !/<task-notification>/.test(JSON.stringify(j.messages?.at(-1) ?? '')) ? 'It is running.' : DONE;
  const base = { id: `m${Date.now()}`, type: 'message', role: 'assistant', model: j.model };
  const usage = { input_tokens: TOKENS.in, output_tokens: TOKENS.out };
  if (!j.stream) return res.end(JSON.stringify({ ...base, content: [{ type: 'text', text: DONE }], stop_reason: 'end_turn', usage }));
  const send = sse(res);
  const ev = (type, d) => send(type, { type, ...d });
  ev('message_start', { message: { ...base, content: [], stop_reason: null, usage } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
  ev('content_block_stop', { index: 0 });
  if (t) {
    ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_gc1', name: t.name, input: {} } });
    ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.args) } });
    ev('content_block_stop', { index: 1 });
  }
  ev('message_delta', { delta: { stop_reason: t ? 'tool_use' : 'end_turn' }, usage: { output_tokens: TOKENS.out } });
  ev('message_stop', {});
  res.end();
}

const API = { chat, responses, gemini, messages };
const PATHS = { chat: /\/chat\/completions/, responses: /\/responses/, gemini: /:(streamGenerateContent|generateContent|countTokens)/, messages: /\/messages/ };

// → { url, asked: names of the tools the CLI offered, close() }
export async function startModel(api, opts) {
  const asked = new Set();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let j = {};
      try {
        j = JSON.parse(body || '{}');
      } catch {
        /* not JSON: nothing to answer with */
      }
      if (!PATHS[api].test(req.url)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }], models: [] }));
      }
      for (const t of JSON.stringify(j.tools ?? []).matchAll(/"name":"([^"]+)"/g)) asked.add(t[1]);
      const streams = j.stream || req.url.includes(':streamGenerateContent');
      res.writeHead(200, { 'content-type': streams ? 'text/event-stream' : 'application/json' });
      API[api](j, res, opts, req.url);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}
