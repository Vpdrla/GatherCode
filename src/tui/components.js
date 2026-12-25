// Presentational pieces of the terminal UI (Ink + htm, no build step).
import React from 'react';
import htm from 'htm';
import { Box, Text, useBoxMetrics, useCursor, useStdout } from 'ink';
import { paneOrder, toolLabel } from './colors.js';
import { inputRows } from './input.js';
import { cells, fitCells, wrapCells, wrapSegments } from './text.js';

export const html = htm.bind(React.createElement);

const hhmm = (t) => (t ? new Date(t).toTimeString().slice(0, 5) : '?');
export const STATUS = {
  running: { icon: '◐', color: 'yellow', label: 'working' },
  idle: { icon: '○', color: 'gray', label: 'idle' },
  exhausted: { icon: '⏸', color: 'magenta', label: 'out of usage' },
  failed: { icon: '✗', color: 'red', label: 'failed' },
  attached: { icon: '⇄', color: 'cyan', label: 'attached' },
  paused: { icon: '‖', color: 'blue', label: 'paused' },
};
export const TASK = { done: ['✓', 'green'], in_progress: ['◐', 'yellow'], review: ['◑', 'cyan'], pending: ['○', 'gray'], failed: ['✗', 'red'], blocked: ['⊘', 'red'] };
const PHASE = { idle: 'ready', setup: 'setting up', kickoff: 'kickoff', planning: 'planning', awaiting_approval: 'awaiting approval', running: 'running', paused: 'waiting for usage', finishing: 'finishing', done: 'done', error: 'error', stopped: 'stopped' };

export function Header({ state, width }) {
  const tasks = state.board.tasks;
  const done = tasks.filter((t) => t.status === 'done').length;
  const stage = currentStage(state.board);
  const parts = [
    `${PHASE[state.phase] ?? state.phase}${stage ? ` · ${stage}` : ''}`,
    tasks.length ? `${done}/${tasks.length} tasks done` : null,
    state.pausedUntil ? `resumes ${hhmm(state.pausedUntil)}` : null,
    state.task || '(no task yet)',
  ].filter(Boolean);
  return html`<${Box} width=${width}>
    <${Box} flexShrink=${0}><${Text} bold color="cyan">GatherCode </${Text}></${Box}>
    <${Box} flexGrow=${1} flexShrink=${1}><${Text} wrap="truncate-end">${parts.join(' · ')}</${Text}></${Box}>
  </${Box}>`;
}

function currentStage(board) {
  const open = board.tasks.find((t) => t.status === 'in_progress') ?? board.tasks.find((t) => t.status === 'pending');
  return open ? board.stages.find((s) => s.id === open.stage)?.name ?? '' : '';
}

// What a member is doing, in words (the engine's turn labels are internal).
const LABELS = { kickoff: 'getting started', plan_draft: 'drafting the plan', plan_review: 'reviewing the plan', plan_revise: 'revising the plan', approve_revise: 'revising the plan', work: 'working on tasks', review: 'reviewing', messages: 'reading messages', conflict: 'fixing a merge conflict', summary: 'writing the summary', compare: 'comparing solutions', direct: 'answering you' };
const DUTIES = { proposals: 'proposals', orphans: 'assigning tasks', finish: 'checking if done', stall: 'unblocking' };
export function labelText(label = '') {
  const l = String(label);
  if (l.startsWith('lead:')) return l.slice(5).split('+').map((d) => DUTIES[d] ?? d).filter(Boolean).join(', ') || 'leading';
  return LABELS[l] ?? l;
}

export function memberBadge(m, { lead, focus }) {
  const st = STATUS[m.status] ?? STATUS.idle;
  const extra = m.status === 'exhausted' && m.resetAt ? ` until ${hhmm(m.resetAt)}` : '';
  const head = `${focus ? '▸' : ''}${m.name}${lead ? '★' : ''}`;
  const status = ` ${st.icon}${m.status === 'idle' ? '' : st.label}${extra}`;
  return { st, head, status, tail: '', text: head + status };
}

// Members grouped by tool; the tool name and every member are drawn in that member's color.
export function TeamBar({ state, width }) {
  const names = paneOrder(state.order, state.members);
  return html`<${Box} width=${width} height=${1} overflow="hidden" columnGap=${2}>
    ${names.map((n) => {
      const b = memberBadge(state.members[n], { lead: state.lead === n, focus: state.focus === n });
      return html`<${Text} key=${n} wrap="truncate-end"><${Text} color=${state.colors?.[n]} bold>${b.head}</${Text}><${Text} color=${b.st.color}>${b.status}</${Text}></${Text}>`;
    })}
  </${Box}>`;
}

const LINE_STYLE = {
  text: {},
  thinking: { dimColor: true, italic: true },
  tool: { color: 'cyan' },
  tool_result: { dimColor: true },
  subagent: { color: 'magenta' },
  turn: { color: 'blue', dimColor: true },
  error: { color: 'red' },
  notice: { color: 'yellow' },
};

// mcp__gathercode__wait_for_task → wait_for_task; mcp__github__get_issue → github·get_issue
export const shortTool = (t) => String(t ?? '').replace(/^mcp__gathercode__/, '').replace(/^mcp__(.+?)__/, '$1·');

function lineText(l) {
  const ind = l.sub ? '  │ ' : '';
  if (l.kind === 'tool') return `${ind}⏺ ${shortTool(l.text)}`;
  if (l.kind === 'tool_result') return `${ind}  ⎿ ${l.ok === false ? '✗ ' : ''}${l.text}`;
  if (l.kind === 'subagent') return `${ind}⎇ Agent(${l.text}) ${l.status === 'running' ? '…' : l.status === 'done' ? '✓' : '✗'}`;
  if (l.kind === 'turn') return `── ${labelText(l.text)} ──`;
  if (l.kind === 'thinking') return `${ind}✻ ${l.text}`;
  return `${ind}${collapseJson(l.text)}`;
}

// Structured answers (plans, votes) are for GatherCode, not for reading: show them as one line.
const collapseJson = (t) => String(t).replace(/```(?:json|JSON)?\n([\s\S]*?)```/g, (_, body) => `⟨JSON, ${body.split('\n').filter(Boolean).length} lines⟩`);

// Flatten member lines into display rows (text lines may contain newlines).
// compact (the small panes): only what was said, tools used and errors; thinking, tool output and
// turn markers are left out (zoom with Ctrl+G for all of it), and a line repeated in a row shows once (×n).
const COMPACT_SKIP = new Set(['thinking', 'tool_result', 'turn']);
function compactLines(lines, hide) {
  const out = [];
  for (let l of lines) {
    if (COMPACT_SKIP.has(l.kind) || (hide && l.kind === 'error' && String(l.text).trim() === hide)) continue;
    if (l.kind === 'text' && /^```(?:json|JSON)?\n[\s\S]*```$/.test(String(l.text).trim())) continue; // answers meant for GatherCode
    if (l.kind === 'text' && /```/.test(l.text)) {
      const rest = String(l.text).replace(/```(?:json|JSON)?\n?[\s\S]*?(```|$)/g, '').trim();
      if (!rest) continue;
      l = { ...l, text: rest };
    }
    const prev = out[out.length - 1];
    if (prev && prev.kind === l.kind && prev.text === l.text) out[out.length - 1] = { ...prev, times: (prev.times ?? 1) + 1 };
    else out.push(l);
  }
  return out;
}

// Member lines as display rows of at most `width` cells (newest last). compact: see compactLines; a
// tool line takes at most two rows there, what the member says as many as it needs.
export function displayRows(lines, max, scroll = 0, { compact = false, hide = '', width = 0 } = {}) {
  const rows = [];
  if (compact) lines = compactLines(lines, String(hide).trim());
  for (let i = lines.length - 1; i >= 0 && rows.length < max + scroll; i--) {
    const l = lines[i];
    const parts = (lineText(l).replace(/\n+$/, '') + (l.times ? ` (×${l.times})` : '')).split('\n');
    const tool = l.kind === 'tool' || l.kind === 'tool_result' || l.kind === 'subagent';
    const wrapped = width > 0 ? parts.flatMap((p) => (p ? wrapCells(p, width, { maxRows: compact && tool ? 2 : Infinity, indent: tool ? '    ' : l.sub ? '  │ ' : '' }) : [''])) : parts;
    for (let j = wrapped.length - 1; j >= 0 && rows.length < max + scroll; j--) rows.unshift({ key: `${i}.${j}`, text: wrapped[j], style: LINE_STYLE[l.kind] ?? {} });
  }
  return scroll ? rows.slice(0, max) : rows.slice(-max);
}

export function paneStyle(member, color, focused) {
  return { borderColor: member?.status === 'failed' ? 'red' : color ?? 'gray', borderStyle: focused ? 'double' : 'round' };
}

// Text cut into lines of at most `w` cells (at spaces where it can), no more than `max` lines.
export function wrapText(text, w, max) {
  return wrapCells(String(text ?? '').replace(/\s+/g, ' ').trim(), w, { maxRows: max });
}

// A pane's top line in `width` cells: name and ★ always, then what it is doing, then (dimmed) the tool
// and account while they fit.
export function paneHeader({ name, isLead, statusText, tail, width }) {
  const head = `${name}${isLead ? ' ★' : ''}`;
  const room = Math.max(0, width - cells(head));
  const status = fitCells(` ${statusText}`, room);
  const rest = room - cells(status);
  // tail: one string, or a list from fullest to shortest; the first that fits is shown
  const forms = (Array.isArray(tail) ? tail : [tail]).filter(Boolean).map((t) => `  ${t}`);
  const t = forms.find((f) => cells(f) <= rest) ?? '';
  return { head: fitCells(head, width), status, tail: t };
}

export function MemberPane({ member, height, width, isLead, color, focused = false, compact = false }) {
  if (!member) return html`<${Box} width=${width} height=${height}><${Text} dimColor>(no team members)</${Text}></${Box}>`;
  const st = STATUS[member.status] ?? STATUS.idle;
  const inner = Math.max(4, width - 4); // borders and padding
  const failed = member.status === 'failed' ? wrapText(member.failedReason || 'failed', inner, compact ? 4 : 6) : [];
  const rows = displayRows(member.lines, Math.max(1, height - 3 - failed.length), member.scroll, { compact, hide: member.failedReason, width: inner });
  const u = member.usage ?? {};
  const tasks = member.currentTasks?.join(',');
  const doing = member.status === 'running' && member.currentLabel ? (member.currentLabel === 'work' && tasks ? `working on ${tasks}` : labelText(member.currentLabel)) : '';
  const statusText = `${st.icon} ${doing || st.label}${member.status === 'exhausted' && member.resetAt ? ` until ${hhmm(member.resetAt)}` : ''}`;
  const tok = u.input ? ` · ${Math.round((u.input + u.output) / 1000)}k tok` : '';
  const up = member.scroll ? ` · ↑${member.scroll}` : '';
  const acct = `@${member.account ?? '-'}`;
  // roles only when one member is shown large; the small panes stay short (the board lists them before a plan)
  const roles = !compact && Array.isArray(member.roles) && member.roles.length ? `${member.roles.join(', ')} · ` : '';
  const full = `${toolLabel(member.tool)}${member.model ? `/${member.model}` : ''} ${acct}${tok}${up}`;
  const tail = [`${roles}${full}`, full, `${roles}${toolLabel(member.tool)} ${acct}${up}`, `${toolLabel(member.tool)} ${acct}${up}`, `${acct}${up}`, up.trim()];
  const h = paneHeader({ name: member.name, isLead, statusText, tail, width: inner });
  return html`<${Box} flexDirection="column" width=${width} height=${height} paddingX=${1} ...${paneStyle(member, color, focused)}>
    <${Text} wrap="truncate-end"><${Text} bold color=${color}>${h.head}</${Text}><${Text} color=${st.color}>${h.status}</${Text}><${Text} dimColor>${h.tail}</${Text}></${Text}>
    ${failed.map((t, i) => html`<${Text} key=${`f${i}`} color="red" wrap="truncate-end">${t}</${Text}>`)}
    ${rows.map((r) => html`<${Text} key=${r.key} wrap="truncate-end" ...${r.style}>${r.text || ' '}</${Text}>`)}
  </${Box}>`;
}

export function BoardPane({ board, height, width, members, colors, lead = null }) {
  const inner = Math.max(4, width - 4);
  const rows = [];
  // before there is a plan, the board shows who is on the team and what each one does
  if (!board.tasks.length && members) {
    rows.push({ key: 'team', parts: [{ text: 'Team', bold: true }] });
    for (const m of Object.values(members)) {
      const roles = Array.isArray(m.roles) && m.roles.length ? m.roles.join(', ') : 'auto (the lead decides)';
      const segs = [{ text: `${m.name}${m.name === lead ? ' ★' : ''}`, color: colors?.[m.name], bold: true }, { text: ` ${toolLabel(m.tool)}: `, dim: true }, { text: roles }];
      wrapSegments(segs, inner, { maxRows: 2, indent: '  ' }).forEach((parts, i) => rows.push({ key: `m-${m.name}.${i}`, parts }));
    }
    rows.push({ key: 'how', parts: [{ text: fitCells('/role give <member> <roles> to change', inner), dim: true }] });
  }
  const byStage = [...board.stages.map((s) => ({ name: s.name, tasks: board.tasks.filter((t) => t.stage === s.id) })), { name: 'Other', tasks: board.tasks.filter((t) => !board.stages.some((s) => s.id === t.stage)) }].filter((g) => g.tasks.length);
  for (const g of byStage) {
    rows.push({ key: `s-${g.name}`, parts: [{ text: fitCells(g.name, inner), bold: true }] });
    for (const t of g.tasks) {
      const [icon, color] = TASK[t.status] ?? TASK.pending;
      const owner = members?.[t.owner];
      const away = owner && (owner.status === 'exhausted' || owner.status === 'failed') ? '!' : '';
      // a task's title wraps under itself; the owner and what it waits for follow
      const segs = [{ text: `${icon} ${t.id} `, color }, { text: `${t.title} `, color }, { text: `(${t.owner}${away})`, color: colors?.[t.owner] }, { text: t.depends_on?.length ? ` ← ${t.depends_on.join(',')}` : '', dim: true }];
      wrapSegments(segs, inner, { maxRows: 3, indent: '    ' }).forEach((parts, i) => rows.push({ key: `${t.id}.${i}`, parts }));
    }
  }
  const pending = board.proposals.filter((p) => p.status === 'pending');
  if (pending.length) rows.push({ key: 'props', parts: [{ text: `⚑ ${pending.length} pending proposal${pending.length === 1 ? '' : 's'}`, color: 'yellow' }] });
  if (board.dissent?.length) wrapSegments([{ text: `Dissent: ${board.dissent.map((d) => d.member).join(', ')}`, color: 'yellow' }], inner).forEach((parts, i) => rows.push({ key: `dissent${i}`, parts }));
  const max = Math.max(1, height - 3);
  const shown = rows.length > max ? [...rows.slice(0, max - 1), { key: 'more', parts: [{ text: `… ${rows.length - max + 1} more rows (/plan)`, dim: true }] }] : rows;
  const done = board.tasks.filter((t) => t.status === 'done').length;
  return html`<${Box} flexDirection="column" width=${width} height=${height} borderStyle="round" borderColor="gray" paddingX=${1}>
    <${Text} bold wrap="truncate-end">${board.tasks.length ? `Board · ${done}/${board.tasks.length} done` : 'Board (no plan yet)'}</${Text}>
    ${shown.map((r) => html`<${Text} key=${r.key} wrap="truncate-end">${r.parts.map((p, i) => html`<${Text} key=${i} color=${p.color} bold=${!!p.bold} dimColor=${!!p.dim}>${p.text}</${Text}>`)}</${Text}>`)}
  </${Box}>`;
}

const CHAT_STYLE = { notice: 'yellow', message: 'white', user: 'green', plan: 'cyan', proposal: 'yellow', question: 'magenta', kickoff: 'white', progress: 'gray' };

// One chat item as colored pieces: who said it is drawn in that member's color.
export function chatSegments(c, colors = {}) {
  const who = (n) => ({ text: n === 'user' ? 'you' : n ?? '', color: n === 'user' ? 'green' : colors[n], bold: true });
  const body = (t, color) => ({ text: String(t ?? '').replace(/\s*\n\s*/g, ' ⏎ '), color });
  if (c.kind === 'notice') return [body(`${c.level === 'error' ? '✗' : c.level === 'warn' ? '⚠' : '·'} ${c.text}`, c.level === 'error' ? 'red' : c.level === 'warn' ? 'yellow' : 'gray')];
  if (c.kind === 'message') return [who(c.from), { text: ' → ' }, who(c.to), { text: ': ' }, body(c.text)];
  if (c.kind === 'user') return [who('user'), { text: ' → ' }, who(c.to === 'lead' ? 'lead' : c.to), { text: ': ' }, body(c.text, 'green')];
  if (c.kind === 'question') return [{ text: '? ', color: 'magenta' }, who(c.from), { text: ' asks: ', color: 'magenta' }, body(c.text, 'magenta')];
  // the planning talk reads as a conversation: who → whom
  const color = c.verdict === 'object' ? 'yellow' : c.verdict === 'agree' ? 'white' : CHAT_STYLE[c.kind];
  if (c.to) return [who(c.from), { text: ' → ' }, who(c.to), { text: ': ' }, body(c.text, color)];
  return [who(c.from), { text: ': ' }, body(c.text, color)];
}

export const chatLine = (c) => chatSegments(c).map((s) => s.text).join('');

// The whole chat as text for /chat: every item in full, wrapped to `width`, line breaks kept.
export function chatHistory(chat, width) {
  if (!chat.length) return 'No messages yet.';
  return chat.flatMap((c) => chatLine(c).split(' ⏎ ').flatMap((part, i) => wrapCells(i ? `   ${part}` : part, width, { indent: '   ' }))).join('\n');
}

// The team chat: each item wraps (up to three rows), newest at the bottom.
// scroll: items hidden below (the wheel over the chat, Shift+PgUp/PgDn); /chat shows all of it.
export function ChatPane({ chat, height, width, colors, scroll = 0 }) {
  const rows = [];
  const below = Math.min(scroll, Math.max(0, chat.length - 1));
  const room = below ? height - 1 : height;
  for (let i = chat.length - 1 - below; i >= 0 && rows.length < room; i--) {
    const c = chat[i];
    const wrapped = wrapSegments(chatSegments(c, colors), Math.max(10, width - 1), { maxRows: 3, indent: '   ' });
    for (let j = wrapped.length - 1; j >= 0 && rows.length < room; j--) rows.unshift({ key: `${c.ts}-${i}-${j}`, parts: wrapped[j] });
  }
  if (below) rows.push({ key: 'below', parts: [{ text: fitCells(`↓ ${below} newer message${below === 1 ? '' : 's'} · scroll down or Shift+PgDn · /chat shows everything`, width - 1), color: 'cyan' }] });
  return html`<${Box} flexDirection="column" width=${width} height=${height}>
    ${rows.map((r) => html`<${Text} key=${r.key} wrap="truncate-end">${r.parts.map((s, j) => html`<${Text} key=${j} color=${s.color} bold=${!!s.bold}>${s.text}</${Text}>`)}</${Text}>`)}
  </${Box}>`;
}

// The bottom line: a spinner that keeps turning while anyone is working, who is working on what and
// for how long, and who has shown nothing for a while (a member can be busy, or stuck).
export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const QUIET_MS = 120_000;
const clipTo = (s, w) => fitCells(String(s ?? '').replace(/\s+/g, ' '), w);
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const IDLE_LINE = { awaiting_approval: ['Waiting for you to approve the plan (Enter)', 'yellow'], paused: ['Waiting for usage to come back', 'magenta'], done: ['Done: type the next request, or @name to ask one member', 'green'], error: ['Stopped with an error', 'red'], stopped: ['Stopped', 'gray'] };

export function activityLine(state, now, frame, width) {
  const busy = Object.values(state.members ?? {}).filter((m) => m.status === 'running').sort((a, b) => (a.turnStartedAt ?? now) - (b.turnStartedAt ?? now));
  if (!busy.length) {
    const [text, color] = IDLE_LINE[state.phase] ?? (['running', 'finishing', 'planning', 'kickoff'].includes(state.phase) ? ['Waiting for the next step', 'gray'] : []);
    return text ? [{ text: fitCells(`○ ${text}`, width), color }] : [];
  }
  const colors = state.colors ?? {};
  const spin = { text: SPINNER[frame % SPINNER.length], color: 'cyan' };
  const doing = (m) => (m.waiting ? `waiting for ${clipTo(m.background[0], 40)}` : m.currentLabel === 'work' && m.currentTasks?.length ? `working on ${m.currentTasks.join(',')}` : labelText(m.currentLabel) || 'working');
  const quiet = (m) => (!m.waiting && m.lastOutputAt && now - m.lastOutputAt >= QUIET_MS ? now - m.lastOutputAt : 0);
  // fullest form that fits: what each one is doing, then only names and times, then a count
  const forms = [
    (m) => [{ text: m.name, color: colors[m.name], bold: true }, { text: ` ${doing(m)} ${elapsed(now - (m.turnStartedAt ?? now))}` }, ...(quiet(m) ? [{ text: `, no output for ${elapsed(quiet(m))}`, color: 'yellow' }] : [])],
    (m) => [{ text: m.name, color: colors[m.name], bold: true }, { text: ` ${elapsed(now - (m.turnStartedAt ?? now))}` }, ...(quiet(m) ? [{ text: ' (quiet)', color: 'yellow' }] : [])],
  ];
  for (const form of forms) {
    const segs = [spin, { text: ' ' }, ...busy.flatMap((m, i) => [...(i ? [{ text: '  ·  ' }] : []), ...form(m)])];
    if (cells(segs.map((x) => x.text).join('')) <= width) return segs;
  }
  const first = busy[0];
  return [spin, { text: fitCells(` ${busy.length} working · ${first.name} ${elapsed(now - (first.turnStartedAt ?? now))}`, width - 1) }];
}

// Only this line redraws on the spinner's clock, and only while someone is working.
export function ActivityLine({ state, width }) {
  const [, setTick] = React.useState(0);
  const busy = Object.values(state.members ?? {}).some((m) => m.status === 'running');
  React.useEffect(() => {
    if (!busy) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 120);
    return () => clearInterval(id);
  }, [busy]);
  const now = Date.now();
  const segs = activityLine(state, now, Math.floor(now / 120), width);
  return html`<${Box} width=${width} height=${1}><${Text} wrap="truncate-end">${segs.map((x, i) => html`<${Text} key=${i} color=${x.color} bold=${!!x.bold}>${x.text}</${Text}>`)}</${Text}></${Box}>`;
}

// What you type, in up to INPUT_ROWS rows. On a terminal its own cursor is put where you type: input
// methods (Korean, Japanese, Chinese) show the character being composed at that place.
export const INPUT_ROWS = 6;
export function InputLine({ value, cursor = Array.from(value).length, hint, width }) {
  const r = inputRows(value, cursor, width - 2, INPUT_ROWS);
  const { stdout } = useStdout();
  const real = !!stdout?.isTTY;
  const ref = React.useRef(null);
  const box = useBoxMetrics(ref);
  const { setCursorPosition } = useCursor();
  setCursorPosition(real && box.hasMeasured ? { x: 2 + r.x, y: box.top + 1 + r.row } : undefined);
  // the character under the cursor, drawn reversed where there is no terminal cursor
  const split = (text) => {
    let used = 0;
    const c = Array.from(text);
    let n = 0;
    while (n < c.length && used < r.x) used += cells(c[n++]);
    return [c.slice(0, n).join(''), c[n] ?? ' ', c.slice(n + 1).join('')];
  };
  const mark = (i) => (i === 0 && r.above ? '↑ ' : i === r.rows.length - 1 && r.below ? '↓ ' : i === 0 ? '› ' : '  ');
  return html`<${Box} ref=${ref} width=${width} flexDirection="column" borderStyle="single" borderColor="gray" borderLeft=${false} borderRight=${false} borderBottom=${false}>
    ${r.rows.map((text, i) => {
      const [before, under, after] = i === r.row && !real ? split(text) : [text, '', ''];
      return html`<${Text} key=${i} wrap="truncate-end"><${Text} color="green">${mark(i)}</${Text}>${before}${under ? html`<${Text} inverse>${under}</${Text}>` : value ? '' : ' '}${after}${value ? null : html`<${Text} dimColor>  ${hint}</${Text}>`}</${Text}>`;
    })}
  </${Box}>`;
}

// What can come next while typing / or @: Tab (or Enter) takes the highlighted one.
export function SuggestBox({ items, selected = 0, more = 0, width }) {
  if (!items?.length) return null;
  const w = Math.min(Math.max(...items.map((x) => cells(x.label))) + 2, Math.floor(width * 0.6));
  return html`<${Box} flexDirection="column" width=${width}>
    ${items.map((x, i) => {
      const on = i === selected && x.insert != null;
      const label = fitCells(x.label, w - 1);
      return html`<${Text} key=${i} wrap="truncate-end"><${Text} color=${on ? 'cyan' : x.insert == null ? 'gray' : undefined} bold=${on}>${on ? '› ' : '  '}${label}${' '.repeat(Math.max(1, w - cells(label)))}</${Text}><${Text} dimColor>${x.hint ?? ''}</${Text}></${Text}>`;
    })}
    ${more ? html`<${Text} dimColor>  … ${more} more: keep typing, or ↑↓</${Text}>` : null}
  </${Box}>`;
}

export function PermissionOverlay({ req, width }) {
  const detail = req.input?.command ?? req.input?.file_path ?? JSON.stringify(req.input ?? {});
  return html`<${Box} flexDirection="column" width=${width} borderStyle="double" borderColor="yellow" paddingX=${1}>
    <${Text} bold color="yellow">Permission request · ${req.member}</${Text}>
    <${Text} wrap="truncate-end">${req.toolName}: ${String(detail).slice(0, 400)}</${Text}>
    <${Text}><${Text} color="green">y</${Text}> allow   <${Text} color="cyan">a</${Text}> allow for this session   <${Text} color="red">n</${Text}> deny (Esc = deny)</${Text}>
  </${Box}>`;
}

export function ApprovalOverlay({ approval, board, width, height }) {
  const tasks = approval.plan?.tasks ?? board.tasks;
  const extra = (approval.gate ? 1 : 0) + (approval.pr ? 1 : 0);
  const max = Math.max(1, height - 4 - extra);
  return html`<${Box} flexDirection="column" width=${width} borderStyle="double" borderColor="cyan" paddingX=${1}>
    <${Text} bold color="cyan">Approve the plan · ${tasks.length} task${tasks.length === 1 ? '' : 's'}</${Text}>
    ${tasks.slice(0, max).map((t) => html`<${Text} key=${t.id} wrap="truncate-end"> ${t.id} ${t.title} (${t.owner})${t.review_by ? ` · review ${t.review_by}` : ''}${t.depends_on?.length ? ` ← ${t.depends_on.join(',')}` : ''}</${Text}>`)}
    ${tasks.length > max ? html`<${Text} dimColor>… ${tasks.length - max} more (/plan)</${Text}>` : null}
    ${approval.gate ? html`<${Text} color="yellow" wrap="truncate-end">Gate: ${approval.gate} runs in each member's folder when a task is marked done</${Text}>` : null}
    ${approval.pr ? html`<${Text} color="yellow" wrap="truncate-end">At the end: push to origin and open a${approval.pr === 'draft' ? ' draft' : ''} pull request</${Text}>` : null}
    <${Text}><${Text} color="green">Enter</${Text}> approve · type and press Enter = request changes · Esc close (approve later with /approve)</${Text}>
  </${Box}>`;
}

export function QuestionOverlay({ q, width }) {
  return html`<${Box} flexDirection="column" width=${width} borderStyle="double" borderColor="magenta" paddingX=${1}>
    <${Text} bold color="magenta">Question from ${q.from}</${Text}>
    <${Text} wrap="wrap">${q.text}</${Text}>
    <${Text} dimColor>Type your answer and press Enter · Esc later</${Text}>
  </${Box}>`;
}

// Multi-line command output (/help, /team list, ...) shown in place of the panes until Enter or Esc.
export function InfoPane({ text, width, height, top = 0 }) {
  const all = String(text).split('\n');
  const room = Math.max(1, height - 3);
  const start = Math.max(0, Math.min(top, all.length - room + 1));
  const lines = all.slice(start);
  const shown = lines.length > room ? [...lines.slice(0, room - 1), `… ${lines.length - room + 1} more lines (↓ or PgDn)`] : lines;
  return html`<${Box} flexDirection="column" width=${width} height=${height} borderStyle="round" borderColor="cyan" paddingX=${1}>
    ${shown.map((l, i) => html`<${Text} key=${i} wrap="truncate-end">${l || ' '}</${Text}>`)}
    <${Box} flexGrow=${1} />
    <${Text} dimColor>Enter or Esc to close</${Text}>
  </${Box}>`;
}

export function TermsOverlay({ text, width }) {
  return html`<${Box} flexDirection="column" width=${width} borderStyle="double" borderColor="red" paddingX=${1}>
    <${Text} bold color="red">Please read before first use</${Text}>
    <${Text} wrap="wrap">${text}</${Text}>
    <${Text}><${Text} color="green">Enter</${Text}> accept and start (won't show again) · <${Text} color="red">Esc</${Text}> quit</${Text}>
  </${Box}>`;
}

export function FinalBanner({ final, width }) {
  return html`<${Box} width=${width} borderStyle="round" borderColor="green" paddingX=${1} flexDirection="column">
    <${Text} wrap="truncate-end"><${Text} bold color="green">Done</${Text}>${final.merged ? ` · it is in ${final.merged} · type the next request` : final.branch ? ' · /merge brings it into your branch · /diff shows it · type the next request' : ' · type the next request'}</${Text}>
    <${Text} wrap="truncate-end">${final.branch ? `Result branch: ${final.branch}` : `Folder: ${final.dir}`}${final.reportPath ? ` · Report: ${final.reportPath.replace(/^.*?(\.gathercode[\\/])/, '$1')}` : ''}</${Text}>
  </${Box}>`;
}

const MIN_PANE_W = 30;
const MIN_PANE_H = 5;
const GOOD_PANE_H = 9; // enough rows to follow a member

// How many columns of panes: as few as keep every pane at least GOOD_PANE_H rows tall (wide panes cut
// less), never narrower than MIN_PANE_W, and no half-empty last row when another count avoids it.
export function gridColumns(n, width, height) {
  const most = Math.max(1, Math.min(n, Math.floor(width / MIN_PANE_W)));
  let pick = most;
  for (let c = 1; c <= most; c++) {
    if (Math.floor(height / Math.ceil(n / c)) >= GOOD_PANE_H) {
      pick = c;
      break;
    }
  }
  // 3 members in 2 columns leaves a hole: use 3 columns if they are still wide enough (or 1 if tall enough)
  if (n % pick && pick < most && Math.floor(width / (pick + 1)) >= 44 && n % (pick + 1) === 0) pick += 1;
  return pick;
}

// Every member in its own colored pane, ordered by tool (Claude, Antigravity, Codex, OpenCode).
// Where each member's pane goes in the team view: { visible, hidden, cols, paneH, widths, rects }, rects
// as { name, x, y, w, h } from the view's top-left (also used to find the pane under the mouse).
export function teamLayout(names, focus, width, height) {
  const cols = gridColumns(names.length, width, height);
  const maxRows = Math.max(1, Math.floor(height / MIN_PANE_H));
  let visible = names;
  if (Math.ceil(names.length / cols) > maxRows) {
    // not enough room: show the rows around the selected member
    const per = cols * (maxRows - (maxRows > 1 ? 1 : 0)) || cols;
    const row = Math.floor(Math.max(0, names.indexOf(focus)) / cols);
    const start = Math.min(row * cols, Math.max(0, Math.ceil((names.length - per) / cols) * cols));
    visible = names.slice(start, start + per);
  }
  const hidden = names.length - visible.length;
  const rows = Math.ceil(visible.length / cols);
  const paneH = Math.max(MIN_PANE_H, Math.floor((height - (hidden ? 1 : 0)) / rows));
  const widths = Array.from({ length: cols }, (_, i) => Math.floor(width / cols) + (i < width % cols ? 1 : 0));
  const rects = visible.map((name, k) => {
    const c = k % cols;
    return { name, x: widths.slice(0, c).reduce((a, b) => a + b, 0), y: Math.floor(k / cols) * paneH, w: widths[c], h: paneH };
  });
  return { visible, hidden, cols, paneH, widths, rects };
}

export function TeamView({ state, width, height }) {
  const names = paneOrder(state.order, state.members);
  if (!names.length) return html`<${MemberPane} member=${null} width=${width} height=${height} />`;
  const { visible, hidden, cols, paneH, widths } = teamLayout(names, state.focus, width, height);
  const chunks = [];
  for (let i = 0; i < visible.length; i += cols) chunks.push(visible.slice(i, i + cols));
  return html`<${Box} flexDirection="column" width=${width}>
    ${chunks.map(
      (chunk, r) => html`<${Box} key=${r}>
        ${chunk.map((n, i) => html`<${MemberPane} key=${n} member=${state.members[n]} width=${widths[i]} height=${paneH} isLead=${state.lead === n} color=${state.colors?.[n]} focused=${state.focus === n} compact=${true} />`)}
      </${Box}>`,
    )}
    ${hidden ? html`<${Text} dimColor wrap="truncate-end">… ${hidden} more member${hidden === 1 ? '' : 's'}: select with Tab (Ctrl+G zooms one)</${Text}>` : null}
  </${Box}>`;
}
