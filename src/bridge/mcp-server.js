#!/usr/bin/env node
// stdio MCP server ("gathercode") that every team member's CLI loads. It forwards tool calls
// to the GatherCode orchestrator over localhost HTTP. Env: GC_URL, GC_TOKEN, GC_MEMBER.
import fs from 'node:fs';
import { TOOLS } from './tools.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

const { GC_URL, GC_TOKEN, GC_MEMBER } = process.env;
const write = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

async function callTool(name, args) {
  try {
    const r = await fetch(`${GC_URL}/bridge/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gc-token': GC_TOKEN ?? '' },
      body: JSON.stringify({ member: GC_MEMBER, tool: name, args: args ?? {} }),
    });
    const body = await r.json().catch(() => ({ text: `HTTP ${r.status}`, isError: true }));
    return { content: [{ type: 'text', text: String(body.text ?? '') }], isError: !!body.isError || !r.ok };
  } catch (e) {
    return { content: [{ type: 'text', text: `GatherCode server unreachable: ${e.message}` }], isError: true };
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notification
  switch (method) {
    case 'initialize':
      return write({
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'gathercode', version: VERSION },
          instructions: 'GatherCode team bridge: shared plan board, proposals to the lead, messaging with teammates and the user.',
        },
      });
    case 'ping':
      return write({ id, result: {} });
    case 'tools/list':
      return write({ id, result: { tools: TOOLS } });
    case 'tools/call':
      return write({ id, result: await callTool(params?.name, params?.arguments) });
    default:
      return write({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      write({ id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    handle(msg).catch((e) => write({ id: msg.id ?? null, error: { code: -32603, message: e.message } }));
  }
});
process.stdin.on('end', () => process.exit(0));
