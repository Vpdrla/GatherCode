// Presentational pieces of the terminal UI (Ink + htm, no build step).
import React from 'react';
import htm from 'htm';
import { Box, Text } from 'ink';
import { paneOrder, toolLabel } from './colors.js';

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
const LABELS = { kickoff: 'getting started', plan_draft: 'drafting the plan', plan_review: 'reviewing the plan', plan_revise: 'revising the plan', approve_revise: 'revising the plan', work: 'working on tasks', review: 'reviewing', messages: 'reading messages', conflict: 'fixing a merge conflict', summary: 'writing the summary', compare: 'comparing solutions' };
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
  for (const l of lines) {
    if (COMPACT_SKIP.has(l.kind) || (hide && l.kind === 'error' && String(l.text).trim() === hide)) continue;
    if (l.kind === 'text' && /^```(?:json|JSON)?\n[\s\S]*```$/.test(String(l.text).trim())) continue; // answers meant for GatherCode
    const prev = out[out.length - 1];
    if (prev && prev.kind === l.kind && prev.text === l.text) out[out.length - 1] = { ...prev, times: (prev.times ?? 1) + 1 };
    else out.push(l);
  }
  return out;
}

export function displayRows(lines, max, scroll = 0, { compact = false, hide = '' } = {}) {
  const rows = [];
  if (compact) lines = compactLines(lines, String(hide).trim());
  for (let i = lines.length - 1; i >= 0 && rows.length < max + scroll; i--) {
    const l = lines[i];
    const parts = (lineText(l) + (l.times ? ` (×${l.times})` : '')).split('\n');
    for (let j = parts.length - 1; j >= 0 && rows.length < max + scroll; j--) rows.unshift({ key: `${i}.${j}`, text: parts[j], style: LINE_STYLE[l.kind] ?? {} });
  }
  return scroll ? rows.slice(0, max) : rows.slice(-max);
}

export function paneStyle(member, color, focused) {
  return { borderColor: member?.status === 'failed' ? 'red' : color ?? 'gray', borderStyle: focused ? 'double' : 'round' };
}

// Text cut into lines of at most `w` characters (at spaces where it can), no more than `max` lines.
export function wrapText(text, w, max) {
  const out = [];
  let rest = String(text ?? '').replace(/\s+/g, ' ').trim();
  while (rest && out.length < max) {
    if (rest.length <= w) {
      out.push(rest);
      rest = '';
      break;
    }
    const cut = rest.lastIndexOf(' ', w) > w / 2 ? rest.lastIndexOf(' ', w) : w;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest && out.length) out[out.length - 1] = `${out[out.length - 1].slice(0, Math.max(0, w - 1))}…`;
  return out;
}

export function MemberPane({ member, height, width, isLead, color, focused = false, compact = false }) {
  if (!member) return html`<${Box} width=${width} height=${height}><${Text} dimColor>(no team members)</${Text}></${Box}>`;
  const st = STATUS[member.status] ?? STATUS.idle;
  const failed = member.status === 'failed' ? wrapText(member.failedReason || 'failed', Math.max(10, width - 4), compact ? 3 : 4) : [];
  const rows = displayRows(member.lines, Math.max(1, height - 3 - failed.length), member.scroll, { compact, hide: member.failedReason });
  const u = member.usage ?? {};
  const tasks = member.currentTasks?.join(',');
  const doing = member.status === 'running' && member.currentLabel ? (member.currentLabel === 'work' && tasks ? `working on ${tasks}` : labelText(member.currentLabel)) : '';
  const head = `${member.name}${isLead ? ' ★' : ''}`;
  const status = ` ${st.icon} ${doing || st.label}${member.status === 'exhausted' && member.resetAt ? ` until ${hhmm(member.resetAt)}` : ''}`;
  const tail = `  ${toolLabel(member.tool)}${member.model ? `/${member.model}` : ''} @${member.account ?? '-'}${u.input ? ` · ${Math.round((u.input + u.output) / 1000)}k tok` : ''}${member.scroll ? ` · ↑${member.scroll}` : ''}`;
  return html`<${Box} flexDirection="column" width=${width} height=${height} paddingX=${1} ...${paneStyle(member, color, focused)}>
    <${Text} wrap="truncate-end"><${Text} bold color=${color}>${head}</${Text}><${Text} color=${st.color}>${status}</${Text}><${Text} dimColor>${tail}</${Text}></${Text}>
    ${failed.map((t, i) => html`<${Text} key=${`f${i}`} color="red" wrap="truncate-end">${t}</${Text}>`)}
    ${rows.map((r) => html`<${Text} key=${r.key} wrap="truncate-end" ...${r.style}>${r.text || ' '}</${Text}>`)}
  </${Box}>`;
}

export function BoardPane({ board, height, width, members, colors }) {
  const rows = [];
  const byStage = [...board.stages.map((s) => ({ name: s.name, tasks: board.tasks.filter((t) => t.stage === s.id) })), { name: 'Other', tasks: board.tasks.filter((t) => !board.stages.some((s) => s.id === t.stage)) }].filter((g) => g.tasks.length);
  for (const g of byStage) {
    rows.push({ key: `s-${g.name}`, text: g.name, bold: true });
    for (const t of g.tasks) {
      const [icon, color] = TASK[t.status] ?? TASK.pending;
      const owner = members?.[t.owner];
      const away = owner && (owner.status === 'exhausted' || owner.status === 'failed') ? '!' : '';
      rows.push({ key: t.id, parts: [{ text: ` ${icon} ${t.id} ${t.title} `, color }, { text: `(${t.owner}${away})`, color: colors?.[t.owner] }, { text: t.depends_on?.length ? ` ← ${t.depends_on.join(',')}` : '', dim: true }] });
    }
  }
  const pending = board.proposals.filter((p) => p.status === 'pending');
  if (pending.length) rows.push({ key: 'props', text: `⚑ ${pending.length} pending proposal${pending.length === 1 ? '' : 's'}`, color: 'yellow' });
  if (board.dissent?.length) rows.push({ key: 'dissent', text: `Dissent: ${board.dissent.map((d) => d.member).join(', ')}`, color: 'yellow' });
  const max = Math.max(1, height - 3);
  const shown = rows.length > max ? [...rows.slice(0, max - 1), { key: 'more', text: `… ${rows.length - max + 1} more (/plan)`, dim: true }] : rows;
  return html`<${Box} flexDirection="column" width=${width} height=${height} borderStyle="round" borderColor="gray" paddingX=${1}>
    <${Text} bold>Board${board.tasks.length ? '' : ' (no plan yet)'}</${Text}>
    ${shown.map((r) =>
      r.parts
        ? html`<${Text} key=${r.key} wrap="truncate-end">${r.parts.map((p, i) => html`<${Text} key=${i} color=${p.color} dimColor=${!!p.dim}>${p.text}</${Text}>`)}</${Text}>`
        : html`<${Text} key=${r.key} wrap="truncate-end" bold=${!!r.bold} color=${r.color} dimColor=${!!r.dim}>${r.text}</${Text}>`,
    )}
  </${Box}>`;
}

const CHAT_STYLE = { notice: 'yellow', message: 'white', user: 'green', plan: 'cyan', proposal: 'yellow', question: 'magenta', kickoff: 'gray', progress: 'gray' };

// One chat item as colored pieces: who said it is drawn in that member's color.
export function chatSegments(c, colors = {}) {
  const who = (n) => ({ text: n === 'user' ? 'you' : n === 'lead' ? 'lead' : n === 'all' ? 'all' : n ?? '', color: n === 'user' ? 'green' : colors[n], bold: true });
  const body = (t, color) => ({ text: String(t ?? '').replace(/\s*\n\s*/g, ' ⏎ '), color });
  if (c.kind === 'notice') return [body(`${c.level === 'error' ? '✗' : c.level === 'warn' ? '⚠' : '·'} ${c.text}`, c.level === 'error' ? 'red' : c.level === 'warn' ? 'yellow' : 'gray')];
  if (c.kind === 'message') return [who(c.from), { text: ' → ' }, who(c.to), { text: ': ' }, body(c.text)];
  if (c.kind === 'user') return [who('user'), { text: ' → ' }, who(c.to === 'lead' ? 'lead' : c.to), { text: ': ' }, body(c.text, 'green')];
  if (c.kind === 'question') return [{ text: '? ', color: 'magenta' }, who(c.from), { text: ' asks: ', color: 'magenta' }, body(c.text, 'magenta')];
  return [who(c.from), { text: ': ' }, body(c.text, CHAT_STYLE[c.kind])];
}

export const chatLine = (c) => chatSegments(c).map((s) => s.text).join('');

export function ChatPane({ chat, height, width, colors }) {
  const items = chat.slice(-Math.max(1, height));
  return html`<${Box} flexDirection="column" width=${width} height=${height}>
    ${items.map((c, i) => html`<${Text} key=${`${c.ts}-${i}`} wrap="truncate-end">${chatSegments(c, colors).map((s, j) => html`<${Text} key=${j} color=${s.color} bold=${!!s.bold}>${s.text}</${Text}>`)}</${Text}>`)}
  </${Box}>`;
}

export function InputLine({ value, hint, width }) {
  return html`<${Box} width=${width} borderStyle="single" borderColor="gray" borderLeft=${false} borderRight=${false} borderBottom=${false}>
    <${Text} color="green">› </${Text}>
    <${Text} wrap="truncate-start">${value}</${Text}>
    <${Text} inverse> </${Text}>
    ${value ? null : html`<${Text} dimColor wrap="truncate-end">  ${hint}</${Text}>`}
  </${Box}>`;
}

// What can come next while typing / or @: Tab (or Enter) takes the highlighted one.
export function SuggestBox({ items, selected = 0, width }) {
  if (!items?.length) return null;
  const w = Math.min(Math.max(...items.map((x) => x.label.length)) + 2, Math.floor(width * 0.6));
  return html`<${Box} flexDirection="column" width=${width}>
    ${items.map((x, i) => {
      const on = i === selected && x.insert != null;
      return html`<${Text} key=${i} wrap="truncate-end"><${Text} color=${on ? 'cyan' : x.insert == null ? 'gray' : undefined} bold=${on}>${on ? '› ' : '  '}${x.label.padEnd(w)}</${Text}><${Text} dimColor>${x.hint ?? ''}</${Text}></${Text}>`;
    })}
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
    <${Text} bold color="green">Done</${Text}>
    <${Text} wrap="truncate-end">${final.branch ? `Result branch: ${final.branch}` : `Folder: ${final.dir}`}${final.reportPath ? ` · Report: ${final.reportPath}` : ''}</${Text}>
  </${Box}>`;
}

const MIN_PANE_W = 30;
const MIN_PANE_H = 5;

// Every member in its own colored pane, ordered by tool (Claude, Antigravity, Codex, OpenCode).
export function TeamView({ state, width, height }) {
  const names = paneOrder(state.order, state.members);
  if (!names.length) return html`<${MemberPane} member=${null} width=${width} height=${height} />`;
  const cols = Math.max(1, Math.min(names.length, Math.floor(width / MIN_PANE_W)));
  const maxRows = Math.max(1, Math.floor(height / MIN_PANE_H));
  let visible = names;
  if (Math.ceil(names.length / cols) > maxRows) {
    // not enough room: show the rows around the selected member
    const per = cols * (maxRows - (maxRows > 1 ? 1 : 0)) || cols;
    const row = Math.floor(Math.max(0, names.indexOf(state.focus)) / cols);
    const start = Math.min(row * cols, Math.max(0, Math.ceil((names.length - per) / cols) * cols));
    visible = names.slice(start, start + per);
  }
  const hidden = names.length - visible.length;
  const rows = Math.ceil(visible.length / cols);
  const paneH = Math.max(MIN_PANE_H, Math.floor((height - (hidden ? 1 : 0)) / rows));
  const widths = Array.from({ length: cols }, (_, i) => Math.floor(width / cols) + (i < width % cols ? 1 : 0));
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
