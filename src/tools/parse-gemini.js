// Gemini CLI `-p --output-format stream-json` → normalized events. Assistant text comes in pieces
// (delta); a piece that follows a tool call starts a new message.
import { clip } from './common.js';

export function createGeminiParser() {
  let inMessage = false;
  const subagents = new Map(); // tool_id -> {name, task}
  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    switch (obj.type) {
      case 'init':
        return [{ type: 'init', sessionId: obj.session_id ?? null, model: obj.model ?? '', tools: [] }];
      case 'message': {
        if (obj.role !== 'assistant' || !obj.content) return [];
        const e = { type: 'text', text: String(obj.content), ...(inMessage ? { delta: true } : {}) };
        inMessage = true;
        return [e];
      }
      case 'tool_use': {
        inMessage = false;
        const out = [{ type: 'tool', id: obj.tool_id, name: obj.tool_name ?? 'tool', input: obj.parameters ?? {} }];
        if (obj.tool_name === 'invoke_agent') {
          const p = obj.parameters ?? {};
          const info = { name: p.agent_name || p.name || p.agent || 'subagent', task: p.task || p.description || p.prompt || '' };
          subagents.set(obj.tool_id, info);
          out.push({ type: 'subagent', id: obj.tool_id, ...info, task: clip(info.task, 200), status: 'running' });
        }
        return out;
      }
      case 'tool_result': {
        inMessage = false;
        const ok = obj.status === 'success';
        const out = [{ type: 'tool_result', id: obj.tool_id, ok, output: clip(ok ? obj.output ?? '' : obj.error?.message ?? obj.output ?? '') }];
        const info = subagents.get(obj.tool_id);
        if (info) {
          subagents.delete(obj.tool_id);
          out.push({ type: 'subagent', id: obj.tool_id, ...info, task: clip(info.task, 200), status: ok ? 'done' : 'failed' });
        }
        return out;
      }
      case 'error':
        return obj.severity === 'error' ? [{ type: 'error', text: String(obj.message ?? 'error') }] : [];
      case 'result': {
        const st = obj.stats ?? {};
        const ok = obj.status === 'success';
        // no final text: the runner keeps what was said; a failure carries its message
        return [{ type: 'result', ok, text: ok ? '' : obj.error?.message ?? 'error', sessionId: null, usage: { input: st.input_tokens ?? 0, output: st.output_tokens ?? 0, costUsd: 0 } }];
      }
      default:
        return [];
    }
  };
}
