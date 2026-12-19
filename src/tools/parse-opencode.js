// OpenCode `run --format json` → normalized events. There is no final result event;
// the runner synthesizes one from text, usage and errors when the process exits.
import { clip } from './common.js';

export function createOpencodeParser() {
  let sessionId = null;
  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const out = [];
    if (!sessionId && obj.sessionID) {
      sessionId = obj.sessionID;
      out.push({ type: 'init', sessionId, model: '', tools: [] });
    }
    const part = obj.part ?? {};
    switch (obj.type) {
      case 'text':
        if (part.text) out.push({ type: 'text', text: part.text });
        break;
      case 'reasoning':
        if (part.text) out.push({ type: 'thinking', text: part.text });
        break;
      case 'tool_use': {
        const st = part.state ?? {};
        const id = part.callID ?? part.id;
        out.push({ type: 'tool', id, name: part.tool ?? 'tool', input: st.input ?? {} });
        const isTask = part.tool === 'task';
        if (isTask) out.push({ type: 'subagent', id, name: st.input?.subagent_type || 'general', task: st.input?.description || '', status: 'running' });
        if (st.status === 'completed' || st.status === 'error') {
          const ok = st.status === 'completed';
          out.push({ type: 'tool_result', id, ok, output: clip(st.output ?? st.error ?? '') });
          if (isTask) out.push({ type: 'subagent', id, name: st.input?.subagent_type || 'general', task: st.input?.description || '', status: ok ? 'done' : 'failed' });
        }
        break;
      }
      case 'step_finish': {
        const t = part.tokens ?? {};
        out.push({ type: 'usage', usage: { input: (t.input ?? 0) + (t.cache?.read ?? 0), output: t.output ?? 0, costUsd: part.cost ?? 0 } });
        break;
      }
      case 'error': {
        const e = obj.error ?? {};
        out.push({ type: 'error', text: e.data?.message ?? e.message ?? e.name ?? 'error' });
        break;
      }
      default:
    }
    return out;
  };
}
