// Orchestrator-side implementation of the bridge tools for a team of N members.
import fs from 'node:fs/promises';
import path from 'node:path';
import { planToText } from '../plan.js';
import { diffAgainst } from '../workspace/git.js';

const MAX_FILE = 100_000;
const SUBAGENT_HOW = {
  claude: (n) => `Agent tool with subagent_type="${n}"`,
  agy: (n) => `invoke_subagent with TypeName="${n}"`,
  codex: (n) => `its instructions are added to that member's next prompt as the "${n}" helper`,
  opencode: (n) => `its instructions are added to that member's next prompt as the "${n}" helper`,
};
const helperHow = (n) => `its instructions are added to that member's next prompt as the "${n}" helper`;

export function sanitizeAgentName(name) {
  const s = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return /^[a-z0-9][a-z0-9-]*$/.test(s) ? s : null;
}

export function createBridgeHandlers(ctx) {
  const { board, hub, members, workspaces: ws = { mode: 'shared' }, defineAgentFile, requestPermission } = ctx;
  // checks.needsCheck(task) → text saying which checks are due (null: none); checks.verdict(me, task, verdict, notes)
  const checks = ctx.checks ?? null;
  const askTimeoutMs = ctx.askTimeoutMs ?? 300_000;
  const sessionAllow = new Map(); // member -> Set(toolName)
  const ok = (text) => ({ text, isError: false });
  const err = (text) => ({ text, isError: true });
  const isLead = (m) => board.lead === m;
  const leadOnly = (m, name) => (isLead(m) ? null : err(`${name} is for the lead only (lead: ${board.lead ?? 'not chosen yet'}). Use propose_change to suggest it.`));
  const member = (name) => (members.has(String(name)) ? members.get(String(name)) : null);

  const until = (pred, timeoutMs) =>
    new Promise((resolve) => {
      if (pred()) return resolve(true);
      const off = board.on(() => pred() && finish(true));
      const timer = setTimeout(() => finish(false), timeoutMs);
      function finish(v) {
        off();
        clearTimeout(timer);
        resolve(v);
      }
    });

  const tools = {
    async board_view(me) {
      const mine = board.tasks.filter((t) => t.owner === me).map((t) => t.id);
      const props = board.pendingProposals().map((p) => `- ${p.id} by ${p.by} (${p.kind}): ${p.description}`);
      return ok(
        [
          `You are ${me}. Lead: ${board.lead ?? '(not chosen)'}${isLead(me) ? ' (you)' : ''}. Team: ${board.members.join(', ')}.`,
          `Your tasks: ${mine.join(', ') || '(none)'}. Plan version ${board.planVersion}.`,
          '',
          planToText(board),
          props.length ? `\nPending proposals:\n${props.join('\n')}` : '',
        ].join('\n'),
      );
    },

    async task_update(me, a) {
      const id = String(a.task_id ?? '');
      let status = a.status === 'review' ? 'done' : a.status; // review is GatherCode's to set
      const t = board.getTask(id);
      const due = status === 'done' && t && t.owner === me && t.status !== 'done' ? checks?.needsCheck(t) : null;
      if (due) status = 'review';
      if (t?.status === 'done' && status === 'done' && t.owner === me) return ok(`Task ${id} is already done.`);
      const wasInReview = t?.status === 'review';
      const r = board.updateTask(me, id, { status, summary: a.summary });
      if (!r.ok) return err(r.error);
      if (wasInReview && r.task.status !== 'review') checks?.reopened?.(r.task); // its checks start over
      return ok(due ? `Task ${id} is in review: ${due}. It counts as done once that passes; you will hear back if not.` : `Task ${id} is now ${r.task.status}.`);
    },

    async record_decision(me, a) {
      const text = String(a.text ?? '').trim();
      if (!text) return err('text is empty');
      if (!ctx.recordDecision) return err('decisions are not kept in this session');
      const saved = ctx.recordDecision(me, text);
      board.addMessage({ from: me, to: 'all', text: `[Decision] ${saved}` });
      return ok('Recorded. Your teammates were told, and later sessions will read it.');
    },

    async review_verdict(me, a) {
      const id = String(a.task_id ?? '');
      const t = board.getTask(id);
      if (!t) return err(`unknown task ${id}`);
      if (t.status !== 'review') return err(`Task ${id} is not waiting for review (it is ${t.status}).`);
      if (t.review_by !== me) return err(`Task ${id} is reviewed by ${t.review_by ?? 'nobody'}, not you.`);
      if (!['approve', 'changes'].includes(a.verdict)) return err('verdict must be approve or changes');
      const notes = String(a.notes ?? '').trim();
      if (a.verdict === 'changes' && !notes) return err('Say what to change in notes (file:line and what to do).');
      const r = checks?.verdict(me, t, a.verdict, notes) ?? { ok: false, error: 'reviews are not enabled' };
      if (!r.ok) return err(r.error);
      return ok(a.verdict === 'approve' ? `Approved ${id}.` : `Sent ${id} back to ${t.owner} with your notes.`);
    },

    async send_message(me, a) {
      const text = String(a.text ?? '').trim();
      const to = String(a.to ?? '').trim();
      if (!text) return err('text is empty');
      if (to === me) return err('cannot send a message to yourself');
      if (!['all', 'user', 'lead'].includes(to) && !members.has(to)) return err(`unknown recipient "${to}". Use a member name (${[...members.keys()].join(', ')}), "lead", "all" or "user".`);
      board.addMessage({ from: me, to, text });
      return ok(`Message delivered to ${to}.`);
    },

    async read_messages(me) {
      const list = board.unread(me, { consume: true });
      if (!list.length) return ok('(no unread messages)');
      return ok(list.map((m) => `[from ${m.from}${m.to === 'all' ? ' to all' : ''}] ${m.text}`).join('\n'));
    },

    async propose_change(me, a) {
      const description = String(a.description ?? '').trim();
      if (!description) return err('description is required');
      const p = board.propose({ by: me, kind: String(a.kind ?? 'other'), description, payload: a.payload ?? null });
      return ok(`Proposal ${p.id} sent to the lead (${board.lead ?? 'not chosen yet'}). You will get a message when it is decided.`);
    },

    async decide_change(me, a) {
      const denied = leadOnly(me, 'decide_change');
      if (denied) return denied;
      if (!['accept', 'reject'].includes(a.decision)) return err('decision must be accept or reject');
      const r = board.decide(String(a.proposal_id ?? ''), { by: me, accept: a.decision === 'accept', note: a.note });
      if (!r.ok) return err(r.error);
      return ok(`Proposal ${r.proposal.id} ${r.proposal.status}.${r.proposal.status === 'accepted' ? ' Call edit_plan to apply it.' : ''}`);
    },

    async edit_plan(me, a) {
      const denied = leadOnly(me, 'edit_plan');
      if (denied) return denied;
      const r = board.editPlan(me, a);
      if (!r.ok) return err(`edit rejected: ${r.error}`);
      return ok(`Plan updated to version ${board.planVersion}.${r.added.length ? ` Added: ${r.added.join(', ')}.` : ''}`);
    },

    async request_review(me, a) {
      const to = String(a.to ?? '');
      if (!members.has(to) || to === me) return err(`unknown reviewer "${to}"`);
      if (!board.getTask(String(a.task_id ?? ''))) return err(`unknown task ${a.task_id}`);
      board.requestReview({ from: me, to, task_id: String(a.task_id), note: a.note });
      return ok(`Review of ${a.task_id} requested from ${to}.`);
    },

    async wait_for_task(me, a) {
      const id = String(a.task_id ?? '');
      if (!board.getTask(id)) return err(`unknown task ${id}`);
      const timeoutMs = Math.min(Math.max(Number(a.timeout_s) || 30, 0), 55) * 1000;
      const settled = () => ['done', 'failed'].includes(board.getTask(id)?.status);
      await until(settled, timeoutMs);
      const t = board.getTask(id);
      if (!t) return ok(`Task ${id} was removed from the plan.`);
      if (!settled()) return ok(`Task ${id} is still ${t.status} (timeout). Call wait_for_task again or continue other work.`);
      return ok(`Task ${id} is ${t.status}. Summary: ${t.summary || '(none)'}`);
    },

    async member_changes(me, a) {
      const m = member(a.member);
      if (!m) return err(`unknown member "${a.member}"`);
      if (ws.mode !== 'git') return ok('Shared-folder mode: every member works in the same folder, so read the files directly.');
      return ok((await diffAgainst(m.dir, ws.base, { exclude: m.injector?.paths() ?? [] })) || '(no changes yet)');
    },

    async read_member_file(me, a) {
      const m = member(a.member);
      if (!m) return err(`unknown member "${a.member}"`);
      const base = path.resolve(m.dir);
      const rel = String(a.path ?? '');
      if (!rel || path.isAbsolute(rel)) return err("path must be relative to the member's workspace");
      const abs = path.resolve(base, rel);
      if (abs !== base && !abs.startsWith(base + path.sep)) return err("path escapes the member's workspace");
      try {
        const real = await fs.realpath(abs);
        const realBase = await fs.realpath(base);
        if (real !== realBase && !real.startsWith(realBase + path.sep)) return err("path escapes the member's workspace");
        const buf = await fs.readFile(real);
        const text = buf.subarray(0, MAX_FILE).toString('utf8');
        return ok(buf.length > MAX_FILE ? `${text}\n… (truncated at ${MAX_FILE} bytes)` : text);
      } catch (e) {
        return err(`cannot read ${rel}: ${e.code ?? e.message}`);
      }
    },

    async define_agent(me, a) {
      const name = sanitizeAgentName(a.name);
      if (!name) return err('invalid name: use lowercase letters, digits and dashes');
      const description = String(a.description ?? '').trim();
      const prompt = String(a.prompt ?? '').trim();
      if (!description || !prompt) return err('description and prompt are required');
      const target = !a.for || a.for === 'self' ? me : String(a.for);
      const m = member(target);
      if (!m) return err(`unknown member "${a.for}"`);
      await defineAgentFile(target, { name, description, prompt, by: me });
      board.defineAgent({ by: me, for: target, name, description });
      hub?.emit({ member: target, type: 'agent_defined', by: me, name, description });
      const how = (SUBAGENT_HOW[m.tool] ?? helperHow)(name);
      return ok(`Defined subagent "${name}" for ${target}. Available from ${target}'s next turn (${how}).`);
    },

    async report_progress(me, a) {
      hub?.emit({ member: me, type: 'progress', text: String(a.text ?? '').slice(0, 500) });
      return ok('shown');
    },

    async ask_user(me, a) {
      const text = String(a.question ?? '').trim();
      if (!text) return err('question is empty');
      if (ctx.unattended) {
        hub?.emit({ type: 'question', id: null, from: me, text, unattended: true });
        return ok('No one is available to answer (this run is unattended). Decide yourself, and say what you decided and why in your task summary.');
      }
      const q = board.ask({ from: me, text });
      const answered = await until(() => board.questions.find((x) => x.id === q.id)?.status === 'answered', askTimeoutMs);
      if (!answered) return ok(`Question ${q.id} is pending: the user has not answered yet. The answer will arrive as a message; continue with other work.`);
      const note = board.messages.find((m) => m.to === me && m.from === 'user' && m.text.startsWith(`[Answer to question ${q.id}]`));
      if (note) board.markRead(me, note.id); // the answer is in this result; don't repeat it as mail
      return ok(`User answered ${q.id}: ${q.answer}`);
    },

    async permission_prompt(me, a) {
      const toolName = String(a.tool_name ?? '');
      const input = a.input && typeof a.input === 'object' ? a.input : {};
      const allowJson = JSON.stringify({ behavior: 'allow', updatedInput: input });
      if (sessionAllow.get(me)?.has(toolName)) return ok(allowJson);
      const decision = requestPermission ? await requestPermission(me, toolName, input) : 'deny';
      if (decision === 'allow_session') {
        if (!sessionAllow.has(me)) sessionAllow.set(me, new Set());
        sessionAllow.get(me).add(toolName);
      }
      if (decision === 'allow' || decision === 'allow_session') return ok(allowJson);
      return ok(JSON.stringify({ behavior: 'deny', message: `The user denied ${toolName}. Choose another approach or ask the user.` }));
    },
  };

  const NO_NOTICE = new Set(['read_messages', 'permission_prompt']);
  return async function handle(me, tool, args = {}) {
    const fn = Object.hasOwn(tools, tool) ? tools[tool] : null;
    if (!fn) return err(`unknown tool ${tool}`);
    let r;
    try {
      r = await fn(me, args ?? {});
    } catch (e) {
      r = err(`${tool} failed: ${e.message}`);
    }
    if (!NO_NOTICE.has(tool)) {
      const n = board.unread(me).length;
      if (n > 0) r = { ...r, text: `${r.text}\n\n[GatherCode] You have ${n} unread message${n > 1 ? 's' : ''}. Call read_messages.` };
    }
    return r;
  };
}
