// Antigravity CLI `agy --output-format stream-json` → normalized events.
// Each line is { event: 'init'|'step_update'|'result', <event>: {…fields} } (agy 1.6: the fields sit under
// the event's name; older builds put them under payload/data or at the top level, still read here).
import { clip } from './common.js';

const RUNNING = new Set(['ACTIVE', 'RUNNING', 'PENDING', 'WAITING']);

// call_mcp_tool { ServerName, ToolName, Arguments } is how agy calls any MCP tool: show it as that tool
function toolOf(info, p) {
  const name = info.name || p.tool_name || 'tool';
  const a = info.parameters ?? {};
  if (name === 'call_mcp_tool' && a.ServerName && a.ToolName) return { name: `mcp__${a.ServerName}__${a.ToolName}`, input: a.Arguments ?? {} };
  return { name, input: a };
}

const tokens = (u = {}) => ({ input: (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0), output: u.output_tokens ?? 0, costUsd: 0 });

export function createAgyParser() {
  const toolsSeen = new Set(); // step keys whose tool start was emitted
  const toolsDone = new Set();
  const subagents = new Map(); // sub conversation id -> {name, task, stepKey, done}
  const stepUsage = new Map(); // step key -> usage of that step (this run's steps only)

  return function parse(obj) {
    if (!obj || typeof obj !== 'object') return [];
    const kind = obj.event ?? obj.type;
    const nested = kind && obj[kind] && typeof obj[kind] === 'object' ? obj[kind] : null;
    const p = { ...(nested ? obj : {}), ...(nested ?? obj.payload ?? obj.data ?? obj) };

    if (kind === 'init') {
      return [{ type: 'init', sessionId: p.conversation_id ?? obj.conversation_id ?? null, model: p.model ?? '', tools: p.tools ?? [] }];
    }

    if (kind === 'result') {
      const err = typeof p.error === 'string' ? p.error : p.error?.message;
      // a resumed conversation's result counts every turn so far: use this run's steps when there are any
      const steps = [...stepUsage.values()];
      const usage = steps.length ? steps.reduce((s, u) => ({ input: s.input + u.input, output: s.output + u.output, costUsd: 0 }), { input: 0, output: 0, costUsd: 0 }) : tokens(p.usage);
      const out = [];
      // what agy refused to do (no one could approve it in a headless run)
      const denied = (p.denied_actions ?? []).map((d) => [d.action, d.display_name].filter(Boolean).join(' / ')).filter(Boolean);
      if (denied.length) out.push({ type: 'error', text: `Antigravity refused: ${[...new Set(denied)].join(', ')} (not allowed by its permission rules; see permission in team.json)` });
      out.push({ type: 'result', ok: p.status === 'SUCCESS', text: p.response || err || '', sessionId: p.conversation_id ?? null, usage });
      return out;
    }

    if (kind !== 'step_update') return [];

    const out = [];
    const key = `${p.conversation_id ?? ''}:${p.step_index ?? ''}`;
    const done = !!p.state && !RUNNING.has(p.state);
    if (p.usage) stepUsage.set(key, tokens(p.usage));

    // text arrives in pieces (ACTIVE deltas, then the rest when the step is DONE)
    if (p.text_delta) out.push({ type: 'text', text: p.text_delta, delta: true });

    if (p.step_type === 'tool') {
      const info = p.tool_info ?? {};
      const { name, input } = toolOf(info, p);
      if (!toolsSeen.has(key)) {
        toolsSeen.add(key);
        out.push({ type: 'tool', id: key, name, input });
      }
      if (done && !toolsDone.has(key)) {
        toolsDone.add(key);
        const err = info.error;
        const failed = !!err || p.state === 'ERROR';
        out.push({ type: 'tool_result', id: key, ok: !failed, output: clip(err ? err.message ?? err : info.output ?? '') });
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
