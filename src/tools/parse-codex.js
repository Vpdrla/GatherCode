// Codex `exec --json` → normalized events.
import { clip } from './common.js';

const TOOL_ITEMS = new Set(['command_execution', 'mcp_tool_call', 'file_change', 'web_search']);

function toolOf(item) {
  switch (item.type) {
    case 'command_execution':
      return { name: 'shell', input: { command: item.command } };
    case 'mcp_tool_call':
      return { name: `mcp__${item.server}__${item.tool}`, input: item.arguments ?? {} };
    case 'file_change':
      return { name: 'edit', input: { changes: (item.changes ?? []).map((c) => c.path ?? c).slice(0, 20) } };
    default:
      return { name: 'web_search', input: { query: item.query ?? '' } };
  }
}

export function createCodexParser() {
  let sessionId = null;
  let lastMessage = '';
  const started = new Set();

  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const item = obj.item ?? {};
    switch (obj.type) {
      case 'thread.started':
        sessionId = obj.thread_id ?? null;
        return [{ type: 'init', sessionId, model: '', tools: [] }];
      case 'item.started':
        if (!TOOL_ITEMS.has(item.type)) return [];
        started.add(item.id);
        return [{ type: 'tool', id: item.id, ...toolOf(item) }];
      case 'item.completed': {
        if (item.type === 'agent_message') {
          lastMessage = item.text ?? '';
          return [{ type: 'text', text: lastMessage }];
        }
        if (item.type === 'reasoning') return item.text ? [{ type: 'thinking', text: item.text }] : [];
        if (item.type === 'error') return [{ type: 'error', text: item.message ?? 'error' }];
        if (!TOOL_ITEMS.has(item.type)) return [];
        const out = started.has(item.id) ? [] : [{ type: 'tool', id: item.id, ...toolOf(item) }];
        const failed = item.status === 'failed' || !!item.error;
        const output = item.aggregated_output ?? item.result?.content?.map?.((c) => c.text ?? '').join('') ?? item.error?.message ?? '';
        out.push({ type: 'tool_result', id: item.id, ok: !failed, output: clip(output) });
        return out;
      }
      case 'turn.completed': {
        const u = obj.usage ?? {};
        return [{ type: 'result', ok: true, text: lastMessage, sessionId, usage: { input: (u.input_tokens ?? 0) + (u.cached_input_tokens ?? 0), output: u.output_tokens ?? 0, costUsd: 0 } }];
      }
      case 'turn.failed': {
        const msg = obj.error?.message ?? 'turn failed';
        return [{ type: 'error', text: msg }, { type: 'result', ok: false, text: msg, sessionId, usage: { input: 0, output: 0, costUsd: 0 } }];
      }
      case 'error':
        return [{ type: 'error', text: obj.message ?? 'error' }];
      default:
        return [];
    }
  };
}
