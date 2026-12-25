// Event-sourced UI state. `reduce` is pure: hub events and local UI actions ("ui/...") → new state.
import { normalizeMember } from '../team/config.js';
import { assignColors, paneOrder } from './colors.js';

export const MAX_LINES = 2000;
const MAX_CHAT = 500;
const MAX_NOTICES = 200;
const clip = (s, n = 400) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const hhmm = (t) => (t ? new Date(t).toTimeString().slice(0, 5) : '?');

function newMember(spec) {
  return {
    name: spec.name,
    tool: spec.tool,
    model: spec.model ?? '',
    roles: spec.roles ?? 'auto',
    accounts: spec.accounts ?? [],
    account: spec.accounts?.[0] ?? null,
    status: 'idle',
    lines: [],
    subagents: {},
    usage: { input: 0, output: 0, costUsd: 0 },
    turns: 0,
    byAccount: {}, // account name → the usage of it
    currentLabel: '',
    currentTasks: [],
    resetAt: null,
    failedReason: '',
    progress: '',
    scroll: 0,
    turnStartedAt: null, // when the current turn began
    lastOutputAt: null, // when the member last showed anything (text, thinking, a tool)
    background: [], // commands it runs in the background
    waiting: false, // it has answered and only waits for those
  };
}

const OUTPUT = new Set(['text', 'thinking', 'tool', 'tool_result', 'subagent']);

export function initialState(engine) {
  const specs = (engine?.team?.members ?? engine?.rawTeam?.members ?? []).map(normalizeMember);
  const members = Object.fromEntries(specs.map((s) => [s.name, newMember(s)]));
  const order = specs.map((s) => s.name);
  return {
    task: engine?.task ?? '',
    phase: engine?.state?.phase ?? 'idle',
    lead: engine?.state?.lead ?? null,
    error: null,
    members,
    order,
    board: { stages: [], tasks: [], proposals: [], dissent: [], final: false, version: 0 },
    chat: [],
    chatScroll: 0, // chat items hidden below the view (0: the newest is shown)
    overlays: { permission: null, approval: null, question: null, terms: null, info: null },
    queues: { permission: [], question: [] },
    colors: assignColors(specs),
    focus: paneOrder(order, members)[0] ?? null,
    view: 'team',
    notices: [],
    final: null,
    pausedUntil: null,
  };
}

// ---- helpers (all return new objects) ------------------------------------------------------------
function withMember(state, name, fn) {
  if (!name) return state;
  const known = !!state.members[name];
  const cur = state.members[name] ?? newMember({ name, tool: '?' });
  const order = known ? state.order : [...state.order, name];
  const members = { ...state.members, [name]: fn(cur) };
  const colors = known ? state.colors : assignColors(order.map((n) => members[n]));
  return { ...state, order, members, colors, focus: state.focus ?? name };
}

function pushLine(m, line) {
  const lines = m.lines.length >= MAX_LINES ? m.lines.slice(m.lines.length - MAX_LINES + 1) : m.lines.slice();
  lines.push({ ts: Date.now(), ...line });
  return { ...m, lines };
}

function chat(state, item) {
  const list = state.chat.length >= MAX_CHAT ? state.chat.slice(1) : state.chat.slice();
  list.push({ ts: Date.now(), ...item });
  // scrolled back to read: the view stays where it is while new items arrive below
  const chatScroll = state.chatScroll ? Math.min(list.length - 1, state.chatScroll + 1) : 0;
  return { ...state, chat: list, chatScroll };
}

function notice(state, text, level = 'info') {
  const list = state.notices.length >= MAX_NOTICES ? state.notices.slice(1) : state.notices.slice();
  list.push({ ts: Date.now(), text, level });
  return chat({ ...state, notices: list }, { kind: 'notice', level, text });
}

function toolSummary(name, input = {}) {
  const pick = input.command ?? input.cmd ?? input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? input.description ?? input.task_id ?? input.CommandLine ?? input.AbsolutePath;
  const v = pick ?? (Object.keys(input).length ? JSON.stringify(input) : '');
  return `${name}${v ? ` ${clip(String(v).replace(/\s+/g, ' '), 160)}` : ''}`;
}

function setBoardPlan(state, plan, extra = {}) {
  if (!plan) return state;
  return { ...state, board: { ...state.board, stages: plan.stages ?? [], tasks: plan.tasks ?? [], ...extra } };
}

function openOverlay(state, which, item) {
  if (!state.overlays[which]) return { ...state, overlays: { ...state.overlays, [which]: item } };
  return { ...state, queues: { ...state.queues, [which]: [...state.queues[which], item] } };
}

function closeOverlay(state, which, id) {
  const cur = state.overlays[which];
  if (cur && id && cur.id !== id) return { ...state, queues: { ...state.queues, [which]: state.queues[which].filter((x) => x.id !== id) } };
  const [next = null, ...rest] = state.queues[which] ?? [];
  return { ...state, overlays: { ...state.overlays, [which]: next }, queues: { ...state.queues, [which]: rest } };
}

// ---- reducer -----------------------------------------------------------------------------------
export function reduce(state, e) {
  const who = e.member;
  if (who && OUTPUT.has(e.type) && state.members[who]) state = withMember(state, who, (m) => ({ ...m, lastOutputAt: e.ts ?? Date.now(), waiting: false }));
  switch (e.type) {
    // UI actions
    case 'ui/team':
    case 'team_changed': {
      // a team change from this UI or another one: members on screen take their new roles, model and accounts
      const members = { ...state.members };
      for (const s of e.members ?? []) {
        const cur = members[s.name];
        if (cur && cur.tool === s.tool) members[s.name] = { ...cur, roles: s.roles ?? 'auto', model: s.model ?? '', accounts: s.accounts ?? cur.accounts };
      }
      return { ...state, members };
    }
    case 'ui/focus':
      return state.members[e.name] ? { ...state, focus: e.name, view: state.view === 'plan' ? 'team' : state.view } : state;
    case 'ui/focusNext': {
      // Tab moves through the panes in the order they are drawn (grouped by tool)
      const panes = paneOrder(state.order, state.members);
      if (!panes.length) return state;
      const i = panes.indexOf(state.focus);
      const n = panes.length;
      return { ...state, focus: panes[(((i + (e.dir ?? 1)) % n) + n) % n] };
    }
    case 'ui/view':
      // views: team (every member in its own pane, default) · focus (one member large) · plan (board)
      return { ...state, view: state.view === e.view && e.view !== 'team' ? 'team' : e.view };
    case 'ui/notice':
      return notice(state, e.text, e.level ?? 'info');
    case 'ui/info':
      return { ...state, overlays: { ...state.overlays, info: { text: e.text, top: e.top ?? 0 } } };
    case 'ui/terms':
      return { ...state, overlays: { ...state.overlays, terms: { text: e.text } } };
    case 'ui/closeOverlay':
      return closeOverlay(state, e.which);
    case 'ui/scroll':
      // long command output (/help, /doctor) scrolls while it is open; otherwise the selected member's lines
      if (state.overlays.info) return { ...state, overlays: { ...state.overlays, info: { ...state.overlays.info, top: Math.max(0, Math.min(String(state.overlays.info.text).split('\n').length - 1, (state.overlays.info.top ?? 0) - e.delta)) } } };
      return withMember(state, e.member && state.members[e.member] ? e.member : state.focus, (m) => ({ ...m, scroll: Math.max(0, Math.min(m.lines.length, m.scroll + e.delta)) }));
    case 'ui/chatScroll':
      // delta > 0: back to older items; 'end': the newest again
      return { ...state, chatScroll: e.delta === 'end' ? 0 : Math.max(0, Math.min(Math.max(0, state.chat.length - 1), (state.chatScroll ?? 0) + e.delta)) };
    case 'ui/scrollEnd':
      return withMember(state, state.focus, (m) => ({ ...m, scroll: 0 }));

    // engine
    case 'task_set':
      // the next request of a session starts on an empty board
      return e.round > 1 ? { ...state, task: e.task, final: null, board: { ...state.board, stages: [], tasks: [], proposals: [], dissent: [], final: false } } : { ...state, task: e.task };
    case 'note':
      return notice(state, e.text);
    case 'result_changed':
      return notice(state, `${who}'s changes are in the result (${e.branch}).`);
    case 'merged':
      return { ...state, final: state.final ? { ...state.final, merged: e.into } : null };
    case 'member_usage':
      return withMember(state, who, (m) => ({ ...m, usage: e.total, turns: e.turns, byAccount: e.accounts }));
    case 'member_back':
      return withMember(state, who, (m) => ({ ...m, status: 'idle', failedReason: '' }));
    case 'engine_phase': {
      let s = { ...state, phase: e.phase };
      if (e.phase !== 'awaiting_approval') s = { ...s, overlays: { ...s.overlays, approval: null } };
      if (e.phase === 'running') s = { ...s, pausedUntil: null };
      return s;
    }
    case 'lead':
      return notice({ ...state, lead: e.member }, e.reason === 'votes' || e.reason === 'fixed' || !state.lead ? `Lead: ${e.member}` : `The lead is now ${e.member}${e.reason === 'exhausted' ? ' (the previous lead ran out of usage)' : e.reason === 'failed' ? ' (the previous lead failed)' : ''}.`);
    case 'warning':
      return notice(state, e.text, 'warn');
    case 'error':
      return notice({ ...state, error: e.text }, e.text, 'error');
    case 'kickoff': {
      const d = e.data ?? {};
      const said = [d.understanding, d.approach && `Approach: ${d.approach}`].filter(Boolean).join(' ');
      return chat(state, { kind: 'kickoff', from: who, to: 'team', text: clip(said, 2000) });
    }
    case 'plan': {
      // the planning talk: the lead's draft and revisions to the team, each teammate's answer to the lead
      const s = e.plan ? setBoardPlan(state, e.plan) : state;
      const n = e.plan?.tasks?.length;
      if (e.verdict === 'agree' || e.verdict === 'object') {
        return chat(s, { kind: 'plan', from: e.by, to: e.to ?? state.lead ?? 'lead', text: `${e.verdict === 'object' ? 'objects' : 'agrees'}${e.comments ? `: ${clip(e.comments, 2000)}` : ''}`, verdict: e.verdict });
      }
      const what = e.verdict === 'draft' ? 'Plan draft' : e.round === 'user' ? 'Revised plan (your changes)' : `Revised plan (round ${e.round})`;
      const facts = [e.size && `${e.size} job`, n && `${n} task${n === 1 ? '' : 's'}`].filter(Boolean).join(', ');
      return chat(s, { kind: 'plan', from: e.by, to: 'team', text: `${what}${facts ? ` · ${facts}` : ''}${e.comments ? `: ${clip(e.comments, 2000)}` : ''}`, verdict: e.verdict });
    }
    case 'plan_final':
      return setBoardPlan(state, e.plan, { dissent: e.dissent ?? [], final: true });
    case 'plan_edit':
      return chat(setBoardPlan(state, e.plan, { version: e.version }), { kind: 'plan', from: e.by, text: `Updated the board (v${e.version})` });
    case 'task': {
      const tasks = state.board.tasks.some((t) => t.id === e.task.id) ? state.board.tasks.map((t) => (t.id === e.task.id ? e.task : t)) : [...state.board.tasks, e.task];
      return { ...state, board: { ...state.board, tasks } };
    }
    case 'approval_needed':
      return { ...state, overlays: { ...state.overlays, approval: { plan: e.plan, gate: e.gate ?? null, pr: e.pr ?? false } } };
    case 'permission_request':
      return openOverlay(state, 'permission', { id: e.id, member: who, toolName: e.toolName, input: e.input });
    case 'permission_decided':
      return closeOverlay(state, 'permission', e.id);
    case 'question':
      return chat(openOverlay(state, 'question', { id: e.id, from: e.from, text: e.text }), { kind: 'question', from: e.from, text: e.text });
    case 'question_answered':
      return closeOverlay(state, 'question', e.id);
    case 'message':
      // what you typed is already in the chat (user_message); its copy on the board is not shown again
      if (e.from === 'user') return state;
      return chat(state, { kind: 'message', from: e.from, to: e.to, text: clip(e.text, 2000) });
    case 'user_message':
      return chat(state, { kind: 'user', from: 'user', to: e.to ?? 'lead', text: e.text });
    case 'proposal': {
      const p = e.proposal;
      const proposals = state.board.proposals.some((x) => x.id === p.id) ? state.board.proposals.map((x) => (x.id === p.id ? p : x)) : [...state.board.proposals, p];
      const s = { ...state, board: { ...state.board, proposals } };
      return p.status === 'pending' ? chat(s, { kind: 'proposal', from: p.by, text: `Proposal ${p.id}: ${clip(p.description, 200)}` }) : chat(s, { kind: 'proposal', from: p.decidedBy, text: `${p.id} ${p.status === 'accepted' ? 'accepted' : 'rejected'}${p.note ? `: ${p.note}` : ''}` });
    }
    case 'progress':
      return chat(withMember(state, who, (m) => ({ ...m, progress: e.text })), { kind: 'progress', from: who, text: e.text });
    case 'agent_defined':
      return chat(state, { kind: 'notice', level: 'info', text: `${e.by} created subagent "${e.name}" for ${who}.` });
    case 'merge':
      return e.ok ? state : notice(state, `${e.member === 'integration' ? 'Integration' : e.member}: conflict merging ${e.from}'s work (${(e.conflicts ?? []).join(', ') || 'unknown reason'})`, 'warn');
    case 'stall':
      return notice(state, `Work is stuck → ${e.stage === 'lead' ? 'asking the lead to sort it out' : 'asking you'}: ${clip(e.reason, 300)}`, 'warn');
    case 'wake_capped':
      return notice(state, `${who}: only messages keep going back and forth, so messages no longer wake them.`, 'warn');
    case 'lead_decision':
      return chat(state, { kind: 'plan', from: who, text: e.decision === 'finish' ? `Decided to finish${e.reason ? `: ${e.reason}` : ''}` : `Continuing: ${e.reason}` });
    case 'paused':
      return notice({ ...state, pausedUntil: e.resumeAt }, `Every member is out of usage; pausing until ${hhmm(e.resumeAt)}.`, 'warn');
    case 'resumed':
      return notice({ ...state, pausedUntil: null }, 'Usage is back; resuming.');
    case 'final':
      return notice({ ...state, final: { report: e.report, branch: e.branch, dir: e.dir, mode: e.mode, reportPath: e.reportPath, prUrl: e.prUrl ?? null } }, `${e.branch ? `Done: the result is on branch ${e.branch}.` : 'Done.'}${e.prUrl ? ` Pull request: ${e.prUrl}` : ''}${e.unmerged?.length ? ` Not integrated: ${e.unmerged.map((u) => u.member).join(', ')} (see the report).` : ''}`);
    case 'session_resumed':
      return notice(state, `Resuming session ${e.id}.`);
    case 'gate': {
      const ids = (e.tasks ?? []).join(', ');
      return e.ok ? notice(state, `${e.command} passed for ${ids} (${who}).`) : notice(state, `${e.command} failed for ${ids} (${who}): back to ${who}${e.code != null ? ` (exit ${e.code})` : ''}.`, 'warn');
    }
    case 'compared':
      return chat(state, { kind: 'plan', from: who, text: `Kept ${e.winner}'s solution${e.why ? `: ${clip(e.why, 300)}` : ''}${e.ranking?.length ? ` (ranking: ${e.ranking.join(' > ')})` : ''}` });
    case 'decision':
      return chat(state, { kind: 'plan', from: who, text: `Decision: ${clip(e.text, 300)}` });
    case 'review':
      return chat(state, { kind: 'plan', from: who, text: e.verdict === 'approve' ? `Approved ${e.task}${e.notes ? `: ${clip(e.notes, 200)}` : ''}` : `Asked ${e.owner} for changes on ${e.task}: ${clip(e.notes ?? '', 300)}` });
    case 'skills': {
      const names = (e.skills ?? []).map((k) => k.name);
      return notice(state, `Shared skills (${names.length}): ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', … see gathercode skills' : ''}`);
    }
    case 'member_paused':
      return withMember(state, who, (m) => ({ ...m, status: 'paused' }));

    // member lifecycle
    case 'turn_start':
      return withMember(state, who, (m) => pushLine({ ...m, status: 'running', currentLabel: e.label ?? '', account: e.account ?? m.account, turnStartedAt: e.ts ?? Date.now(), lastOutputAt: e.ts ?? Date.now(), background: [], waiting: false }, { kind: 'turn', text: e.label ?? '' }));
    case 'turn_end':
      return withMember(state, who, (m) => {
        const next = { ...m, status: m.status === 'running' ? 'idle' : m.status, currentLabel: '', usage: e.total ?? m.usage, turns: e.turns ?? m.turns, byAccount: e.accounts ?? m.byAccount, account: e.account ?? m.account, turnStartedAt: null, background: [], waiting: false };
        return !e.ok && e.error ? pushLine(next, { kind: 'error', text: clip(e.error, 400) }) : next;
      });
    case 'work_tasks':
      return withMember(state, who, (m) => ({ ...m, currentTasks: e.tasks ?? [] }));
    case 'account_limited':
      return notice(withMember(state, who, (m) => pushLine(m, { kind: 'notice', text: `Account ${e.account} is out of usage (resumes ${hhmm(e.resetAt)})` })), `${who}: account ${e.account} is out of usage (resumes ${hhmm(e.resetAt)})`, 'warn');
    case 'account_switched': {
      const how = { transcript: 'conversation carried over', summary: 'handed off with a summary', none: 'new conversation' }[e.carried] ?? '';
      return notice(withMember(state, who, (m) => ({ ...m, account: e.to, status: m.status === 'exhausted' ? 'idle' : m.status })), `${who}: switched account ${e.from ?? '-'} → ${e.to} (${how})`);
    }
    case 'member_exhausted':
      return notice(withMember(state, who, (m) => ({ ...m, status: 'exhausted', resetAt: e.resetAt ?? null })), `${who}: every account is out of usage${e.resetAt ? ` (resumes ${hhmm(e.resetAt)})` : ''}`, 'warn');
    case 'member_failed':
      return withMember(state, who, (m) => ({ ...m, status: 'failed', failedReason: e.reason ?? '' }));
    case 'attached':
      return withMember(state, who, (m) => ({ ...m, status: 'attached', account: e.account ?? m.account }));
    case 'detached':
      return withMember(state, who, (m) => ({ ...m, status: m.status === 'attached' ? 'idle' : m.status }));

    // streamed output
    case 'text':
      return withMember(state, who, (m) => {
        const last = m.lines.at(-1);
        // text marked delta (agy, Gemini CLI) streams in small pieces: grow the last line instead of adding one per piece
        if (e.delta && last?.kind === 'text' && last.sub === e.sub) {
          const lines = m.lines.slice(0, -1);
          lines.push({ ...last, text: last.text + e.text });
          return { ...m, lines };
        }
        return pushLine(m, { kind: 'text', text: e.text, sub: e.sub });
      });
    case 'thinking':
      return withMember(state, who, (m) => pushLine(m, { kind: 'thinking', text: clip(e.text, 600), sub: e.sub }));
    case 'tool':
      return withMember(state, who, (m) => pushLine(m, { kind: 'tool', text: toolSummary(e.name, e.input), sub: e.sub }));
    case 'tool_result':
      return withMember(state, who, (m) => pushLine(m, { kind: 'tool_result', text: clip(String(e.output ?? '').split('\n')[0], 200), ok: e.ok !== false, sub: e.sub }));
    case 'subagent':
      return withMember(state, who, (m) => pushLine({ ...m, subagents: { ...m.subagents, [e.id]: { name: e.name, task: e.task, status: e.status } } }, { kind: 'subagent', text: `${e.name}${e.task ? ` · ${clip(e.task, 100)}` : ''}`, status: e.status }));
    case 'background':
      return withMember(state, who, (m) => ({ ...m, background: e.tasks ?? [], waiting: m.waiting && !!e.tasks?.length }));
    case 'result':
      return withMember(state, who, (m) => ({ ...m, waiting: m.background.length > 0 }));
    case 'background_stopped':
      return withMember(state, who, (m) => pushLine(m, { kind: 'notice', text: `Its turn is over, so what it left running was stopped: ${(e.tasks ?? []).join(', ')}` }));
    case 'stderr':
      return state;
    default:
      return state;
  }
}

export function createStore(hub, { engine } = {}) {
  let state = initialState(engine);
  for (const e of hub?.history ?? []) state = reduce(state, e);
  const subs = new Set();
  const notify = () => {
    for (const fn of subs) fn(state);
  };
  hub?.subscribe((e) => {
    state = reduce(state, e);
    notify();
  });
  return {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    dispatch(action) {
      state = reduce(state, action);
      notify();
    },
  };
}
