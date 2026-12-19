// GitHub Copilot CLI `--output-format json` (JSONL session events) → normalized events. Whole
// assistant messages are used (assistant.message), not the streamed pieces.
import { clip } from './common.js';

const resultText = (r) => (typeof r === 'string' ? r : r?.content ?? r?.detailedContent ?? (r == null ? '' : JSON.stringify(r)));

export function createCopilotParser() {
  let sessionId = null;
  const subagents = new Map();
  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const d = obj.data ?? {};
    switch (obj.type) {
      case 'session.start':
        sessionId = d.sessionId ?? null;
        return [{ type: 'init', sessionId, model: d.selectedModel ?? '', tools: [] }];
      case 'assistant.message': {
        const out = [];
        if (d.content) out.push({ type: 'text', text: String(d.content) });
        if (d.outputTokens) out.push({ type: 'usage', usage: { input: 0, output: d.outputTokens, costUsd: 0 } });
        return out;
      }
      case 'assistant.reasoning':
        return d.content ? [{ type: 'thinking', text: String(d.content) }] : [];
      case 'tool.execution_start': {
        const out = [{ type: 'tool', id: d.toolCallId, name: d.mcpServerName ? `mcp__${d.mcpServerName}__${d.mcpToolName ?? d.toolName}` : d.toolName ?? 'tool', input: d.arguments ?? {} }];
        if (d.toolName === 'task' || d.toolName === 'agent') {
          const info = { name: d.arguments?.agent_type || d.arguments?.name || 'subagent', task: d.arguments?.description || '' };
          subagents.set(d.toolCallId, info);
          out.push({ type: 'subagent', id: d.toolCallId, ...info, status: 'running' });
        }
        return out;
      }
      case 'tool.execution_complete': {
        const ok = d.success !== false;
        const out = [{ type: 'tool_result', id: d.toolCallId, ok, output: clip(ok ? resultText(d.result) : d.error?.message ?? resultText(d.result)) }];
        const info = subagents.get(d.toolCallId);
        if (info) {
          subagents.delete(d.toolCallId);
          out.push({ type: 'subagent', id: d.toolCallId, ...info, status: ok ? 'done' : 'failed' });
        }
        return out;
      }
      case 'session.error':
        return [{ type: 'error', text: String(d.message ?? 'error') }];
      case 'result':
        return [{ type: 'result', ok: obj.exitCode === 0, text: '', sessionId: obj.sessionId ?? sessionId, usage: { input: 0, output: 0, costUsd: 0 } }];
      default:
        return [];
    }
  };
}
