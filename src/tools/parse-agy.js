// Antigravity CLI `agy -p --output-format stream-json` → normalized events.
// Event envelope: { event: 'init'|'step_update'|'result', ...payload } (payload may be nested).
import { clip } from './common.js';

export function createAgyParser() {
  const toolsSeen = new Set(); // step keys whose tool start was emitted
  const toolsDone = new Set();
  const subagents = new Map(); // sub conversation id -> {name, task, stepKey, done}

  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const p = obj.payload ?? obj.data ?? obj;
    const kind = obj.event ?? obj.type;

    if (kind === 'init') {
      return [{ type: 'init', sessionId: p.conversation_id ?? null, model: p.model ?? '', tools: p.tools ?? [] }];
    }

    if (kind === 'result') {
      const u = p.usage ?? {};
      const err = typeof p.error === 'string' ? p.error : p.error?.message;
      return [{
        type: 'result',
        ok: p.status === 'SUCCESS',
        text: p.response || err || '',
        sessionId: p.conversation_id ?? null,
        usage: { input: (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0), output: u.output_tokens ?? 0, costUsd: 0 },
      }];
    }

    if (kind !== 'step_update') return [];

    const out = [];
    const key = `${p.conversation_id ?? ''}:${p.step_index ?? ''}`;
    const done = p.state === 'DONE';

    if (p.text_delta) out.push({ type: 'text', text: p.text_delta });

    if (p.step_type === 'tool') {
      const info = p.tool_info ?? {};
      const name = info.name || p.tool_name || 'tool';
      if (!toolsSeen.has(key)) {
        toolsSeen.add(key);
        out.push({ type: 'tool', id: key, name, input: info.parameters ?? {} });
      }
      if (done && !toolsDone.has(key)) {
        toolsDone.add(key);
        const err = info.error;
        out.push({ type: 'tool_result', id: key, ok: !err, output: clip(err ? err.message ?? err : info.output ?? '') });
      }
    }

    for (const s of p.subagent_info?.subagents ?? []) {
      const id = s.conversation_id || `${key}:${s.type_name}`;
      let rec = subagents.get(id);
      if (!rec) {
        rec = { name: s.type_name || 'subagent', task: s.role || '', stepKey: key, done: false };
        subagents.set(id, rec);
        out.push({ type: 'subagent', id, name: rec.name, task: rec.task, status: 'running' });
      }
    }
    if (done) {
      for (const [id, rec] of subagents) {
        if (rec.stepKey === key && !rec.done) {
          rec.done = true;
          out.push({ type: 'subagent', id, name: rec.name, task: rec.task, status: 'done' });
        }
      }
    }
    return out;
  };
}
