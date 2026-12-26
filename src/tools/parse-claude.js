// Claude Code `-p --output-format stream-json --verbose` → normalized events. Qwen Code and Amp write
// the same stream (Amp's subagent tool is Task too).
import { clip } from './common.js';

const SUBAGENT_TOOLS = new Set(['Agent', 'Task', 'agent', 'task']);

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('');
  return content == null ? '' : JSON.stringify(content);
}

export function createClaudeParser() {
  const subagents = new Map(); // tool_use_id -> {name, task}

  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const sub = obj.parent_tool_use_id || undefined;
    const tag = (e) => (sub ? { ...e, sub } : e);

    switch (obj.type) {
      case 'system':
        if (obj.subtype === 'init') {
          return [{ type: 'init', sessionId: obj.session_id ?? null, model: obj.model ?? '', tools: obj.tools ?? [] }];
        }
        // commands and subagents running in the background: Claude Code stays after its result while there
        // are any, and answers again when one ends
        if (obj.subtype === 'background_tasks_changed') {
          return [{ type: 'background', tasks: (obj.tasks ?? []).map((t) => clip(t?.description || t?.task_type || 'a background command', 120)) }];
        }
        return [];

      case 'assistant': {
        const out = [];
        for (const block of obj.message?.content ?? []) {
          if (block.type === 'text' && block.text) out.push(tag({ type: 'text', text: block.text }));
          else if (block.type === 'thinking' && block.thinking) out.push(tag({ type: 'thinking', text: block.thinking }));
          else if (block.type === 'tool_use') {
            out.push(tag({ type: 'tool', id: block.id, name: block.name, input: block.input ?? {} }));
            if (SUBAGENT_TOOLS.has(block.name)) {
              const info = {
                name: block.input?.subagent_type || 'general-purpose',
                task: block.input?.description || '',
              };
              subagents.set(block.id, info);
              out.push({ type: 'subagent', id: block.id, ...info, status: 'running' });
            }
          }
        }
        return out;
      }

      case 'user': {
        const out = [];
        const content = obj.message?.content;
        if (!Array.isArray(content)) return out;
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          const ok = !block.is_error;
          out.push(tag({ type: 'tool_result', id: block.tool_use_id, ok, output: clip(resultText(block.content)) }));
          const info = subagents.get(block.tool_use_id);
          if (info) {
            subagents.delete(block.tool_use_id);
            out.push({ type: 'subagent', id: block.tool_use_id, ...info, status: ok ? 'done' : 'failed' });
          }
        }
        return out;
      }

      case 'result': {
        const u = obj.usage ?? {};
        return [{
          type: 'result',
          ok: !obj.is_error && obj.subtype === 'success',
          // Qwen Code and Amp use this format too; their failures carry `error` (an object or a string)
          text: obj.result ?? (typeof obj.error === 'string' ? obj.error : obj.error?.message) ?? '',
          sessionId: obj.session_id ?? null,
          usage: {
            input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
            output: u.output_tokens ?? 0,
            costUsd: obj.total_cost_usd ?? 0,
          },
        }];
      }

      default:
        return [];
    }
  };
}
