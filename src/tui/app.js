// The GatherCode screen: header, team bar, focused member | board, team chat, input + overlays.
import fs from 'node:fs';
import { useState, useSyncExternalStore, useRef, useEffect } from 'react';
import { Box, useInput, usePaste, useStdin, useWindowSize, render } from 'ink';
import { html, Header, TeamBar, MemberPane, BoardPane, ChatPane, InputLine, ActivityLine, SuggestBox, teamLayout, chatHistory, INPUT_ROWS, PermissionOverlay, ApprovalOverlay, QuestionOverlay, TermsOverlay, InfoPane, FinalBanner, TeamView } from './components.js';
import { suggest } from './complete.js';
import { usageText } from './usage.js';
import { loadRoles } from '../roles.js';
import { TOOLS } from '../tools/index.js';
import { parseInput, runCommand } from './commands.js';
import { applyKey, insert, length, moveLine, inputRows } from './input.js';
import { paneOrder } from './colors.js';

// Mouse reports (SGR mode): ESC [ < button ; x ; y, then M (press) or m (release). Ink drops them before
// useInput, so they are read from the input stream itself.
const MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
const inside = (r, x, y) => r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

const HINT = 'Message the lead · @name one member · / commands · Tab next member · Ctrl+G zoom';
const DONE_HINT = 'What next? The same team goes on from this result · @name asks one member · /merge · /diff';
const suggestRoom = (height) => (height >= 34 ? 8 : height >= 24 ? 6 : 4); // suggestion rows shown at once

export function App({ store, engine, actions = {}, cmdCtx = {}, width: wOverride, height: hOverride }) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const win = useWindowSize();
  const width = Math.max(30, (wOverride ?? win?.columns ?? 100) - 1);
  const height = Math.max(16, hOverride ?? win?.rows ?? 30);
  const [input, setInput] = useState('');
  const inputRef = useRef('');
  const history = useRef({ list: [], i: -1 });
  const layout = useRef(null); // where the main area, the chat and each pane are (set on every render)
  const cursorRef = useRef(0);
  const [, setCursor] = useState(0);
  // cursor: where in v (the end when left out)
  const set = (v, cursor = length(v)) => {
    if (v !== inputRef.current) setSel(0);
    inputRef.current = v;
    cursorRef.current = cursor;
    setCursor(cursor);
    setInput(v);
  };
  const notice = (text, level = 'info') => store.dispatch({ type: 'ui/notice', text, level });
  const show = (text) => (String(text).includes('\n') ? store.dispatch({ type: 'ui/info', text }) : notice(text));
  const [sel, setSel] = useState(0);
  const roleNames = useRef(null);

  // what the suggestions can offer: members, roles, tools, accounts, tasks
  const sctx = {
    members: () => store.getState().order,
    memberTools: () => Object.fromEntries(Object.values(store.getState().members).map((m) => [m.name, m.tool])),
    tasks: () => store.getState().board.tasks.map((t) => t.id),
    tools: () => Object.keys(TOOLS),
    accounts: () => cmdCtx.accounts?.list?.() ?? [],
    roles: () => {
      if (!roleNames.current) {
        try {
          roleNames.current = [...loadRoles({ root: cmdCtx.root ?? process.cwd(), ...(cmdCtx.roleHome ? { home: cmdCtx.roleHome } : {}) }).keys()];
        } catch {
          roleNames.current = [];
        }
      }
      return roleNames.current;
    },
  };

  const submit = (text) => {
    const ov = store.getState().overlays;
    if (ov.approval) return engine?.approve(text.trim());
    if (ov.question) {
      if (!text.trim()) return;
      engine?.answer(ov.question.id, text.trim());
      return store.dispatch({ type: 'ui/closeOverlay', which: 'question' });
    }
    const p = parseInput(text, store.getState().order);
    if (p.kind === 'empty') return;
    if (text.trim()) history.current = { list: [...history.current.list, text].slice(-50), i: -1 };
    if (p.kind === 'error') return notice(p.text, 'warn');
    if (p.kind === 'command') {
      roleNames.current = null; // a /role command may have changed them
      // the same context object every time, so a team change is still there for the next command
      cmdCtx.engine = engine;
      const r = runCommand(p, cmdCtx);
      if (r.team) store.dispatch({ type: 'ui/team', members: r.team.members });
      if (r.notice) show(r.notice);
      r.later?.then((text) => text && show(text), (e) => notice(e.message, 'warn'));
      const a = r.action;
      if (!a) return;
      if (a.type === 'edit') return actions.edit ? actions.edit(a.file, a.after) : notice(`Edit ${a.file} in your editor.`);
      if (a.type === 'chat') {
        // opens on the newest messages; ↑ / PgUp / the wheel go back
        const text = chatHistory(store.getState().chat, Math.max(10, width - 4));
        const room = Math.max(1, (layout.current?.main.h ?? 10) - 3);
        return store.dispatch({ type: 'ui/info', text, top: Math.max(0, text.split('\n').length - room + 1) });
      }
      if (a.type === 'usage') return store.dispatch({ type: 'ui/info', text: usageText(store.getState(), cmdCtx.accounts?.list?.() ?? []) });
      if (a.type === 'view') store.dispatch({ type: 'ui/view', view: a.view });
      else if (a.type === 'quit') actions.quit?.();
      else if (a.type === 'attach') actions.attach?.(a.name);
      else if (a.type === 'login') actions.login?.(a.tool, a.name);
      else if (a.type === 'resume') actions.resume?.(a.id);
      else if (a.type === 'diff') {
        if (!engine?.diff) return notice('No task has started yet.', 'warn');
        engine.diff(a.target).then(
          (text) => store.dispatch({ type: 'ui/info', text }),
          (e) => notice(`Could not show the diff: ${e.message}`, 'warn'),
        );
      }
      return;
    }
    if (actions.startTask && store.getState().phase === 'idle' && !store.getState().task) return actions.startTask(p.text);
    if (!engine) return notice('No task has started yet.', 'warn');
    engine.userMessage(p.text, p.to === 'lead' ? null : p.to);
  };

  // the wheel scrolls what is under the mouse (the chat, a member's pane, long output); a click selects a pane
  const onMouse = (button, x, y, press) => {
    const L = layout.current;
    if (!L) return;
    const st = store.getState();
    if (button === 64 || button === 65) {
      const up = button === 64;
      if (inside(L.chat, x, y)) return store.dispatch({ type: 'ui/chatScroll', delta: up ? 1 : -1 });
      if (!inside(L.main, x, y)) return;
      if (st.overlays.info) return store.dispatch({ type: 'ui/scroll', delta: up ? 3 : -3 });
      const pane = L.panes.find((r) => inside(r, x, y));
      if (pane) store.dispatch({ type: 'ui/scroll', delta: up ? 3 : -3, member: pane.name });
      return;
    }
    if (button === 0 && press) {
      const pane = L.panes.find((r) => inside(r, x, y));
      if (pane && pane.name !== st.focus) store.dispatch({ type: 'ui/focus', name: pane.name });
    }
  };

  const mouseRef = useRef(onMouse);
  mouseRef.current = onMouse;

  useInput((ch, key) => {
    const st = store.getState();
    if (st.overlays.permission) {
      const id = st.overlays.permission.id;
      if (ch === 'y' || ch === 'Y') engine?.decidePermission(id, 'allow');
      else if (ch === 'a' || ch === 'A') engine?.decidePermission(id, 'allow_session');
      else if (ch === 'n' || ch === 'N' || key.escape) engine?.decidePermission(id, 'deny');
      return;
    }
    if (key.ctrl && ch === 'c') return actions.quit?.();
    // the team starts only once the notice is accepted (Enter); Esc quits without accepting it
    if (st.overlays.terms) {
      if (key.return) {
        store.dispatch({ type: 'ui/closeOverlay', which: 'terms' });
        actions.acceptTerms?.();
      } else if (key.escape) actions.quit?.();
      return;
    }
    if (st.overlays.info && (key.return || key.escape)) return store.dispatch({ type: 'ui/closeOverlay', which: 'info' });
    if (st.overlays.info && (key.upArrow || key.downArrow) && !inputRef.current) return store.dispatch({ type: 'ui/scroll', delta: key.upArrow ? 1 : -1 });
    if (key.escape) {
      if (st.overlays.approval) return store.dispatch({ type: 'ui/closeOverlay', which: 'approval' });
      if (st.overlays.question) return store.dispatch({ type: 'ui/closeOverlay', which: 'question' });
      if (st.view !== 'team') return store.dispatch({ type: 'ui/view', view: 'team' });
      return set('');
    }
    const offer = st.overlays.approval || st.overlays.question ? [] : suggest(inputRef.current, sctx).items;
    const pickable = offer.filter((x) => x.insert != null);
    const chosen = pickable[Math.min(sel, pickable.length - 1)];
    if (key.tab && !key.shift && chosen) return set(chosen.insert);
    if ((key.upArrow || key.downArrow) && pickable.length > 1 && history.current.i < 0) return setSel((i) => (i + (key.upArrow ? pickable.length - 1 : 1)) % pickable.length);
    if (key.return && chosen && isPartial(inputRef.current, chosen)) {
      // Enter on a half-typed word takes the suggestion; a command with nothing more to type runs at once
      if (/^\/\S+$/.test(chosen.insert)) {
        set('');
        return submit(chosen.insert);
      }
      return set(chosen.insert);
    }
    if (key.tab) return store.dispatch({ type: 'ui/focusNext', dir: key.shift ? -1 : 1 });
    if (key.ctrl && ch === 'g') return store.dispatch({ type: 'ui/view', view: 'focus' }); // team ↔ one member large
    if (key.shift && (key.pageUp || key.pageDown)) return store.dispatch({ type: 'ui/chatScroll', delta: key.pageUp ? 3 : -3 });
    if (key.pageUp) return store.dispatch({ type: 'ui/scroll', delta: 10 });
    if (key.pageDown) return store.dispatch({ type: 'ui/scroll', delta: -10 });
    if (key.end && !inputRef.current) return store.dispatch({ type: 'ui/scrollEnd' });
    if (key.upArrow || key.downArrow) {
      // in a text of several lines the arrows move in it; past its first or last line they leave it
      const m = moveLine(inputRef.current, cursorRef.current, key.upArrow ? -1 : 1);
      if (m) return set(m.value, m.cursor);
      const h = history.current;
      if (!h.list.length) return;
      const i = key.upArrow ? (h.i < 0 ? h.list.length - 1 : Math.max(0, h.i - 1)) : h.i < 0 ? -1 : h.i + 1;
      history.current = { ...h, i: i >= h.list.length ? -1 : i };
      return set(history.current.i < 0 ? '' : h.list[history.current.i]);
    }
    if (!inputRef.current && /^[1-9]$/.test(ch) && !st.overlays.approval && !st.overlays.question && st.order[Number(ch) - 1] && key.meta) {
      return store.dispatch({ type: 'ui/focus', name: st.order[Number(ch) - 1] });
    }
    // over a slow connection the last characters and Enter can arrive together
    if (/^[^\r\n]+\r$/.test(ch)) {
      const { value } = insert(inputRef.current, cursorRef.current, ch.slice(0, -1));
      set('');
      return submit(value);
    }
    const r = applyKey(inputRef.current, ch, key, cursorRef.current);
    if (r.submit !== undefined) {
      set('');
      return submit(r.submit);
    }
    if (r.value !== inputRef.current || r.cursor !== cursorRef.current) set(r.value, r.cursor);
  });

  // pasted text comes in one piece, line breaks included, so it is never sent halfway
  usePaste((text) => {
    const ovs = store.getState().overlays;
    if (ovs.permission || ovs.terms) return;
    const r = insert(inputRef.current, cursorRef.current, text);
    set(r.value, r.cursor);
  });

  // after useInput, so Ink is already reading the stream (a data listener then only sees what Ink reads)
  const { stdin } = useStdin();
  useEffect(() => {
    if (!stdin) return undefined;
    let rest = '';
    const onData = (d) => {
      const s = rest + String(d);
      rest = /\x1b\[<[\d;]*$/.exec(s)?.[0] ?? ''; // a report cut in two by the read
      for (const m of s.matchAll(MOUSE)) mouseRef.current(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1, m[4] === 'M');
    };
    stdin.on('data', onData);
    return () => stdin.off('data', onData);
  }, [stdin]);

  const narrow = width < 80;
  const ov = state.overlays;
  const overlay = ov.permission
    ? html`<${PermissionOverlay} req=${ov.permission} width=${width} />`
    : ov.terms
      ? html`<${TermsOverlay} text=${ov.terms.text} width=${width} />`
      : ov.question
      ? html`<${QuestionOverlay} q=${ov.question} width=${width} />`
      : ov.approval
        ? html`<${ApprovalOverlay} approval=${ov.approval} board=${state.board} width=${width} height=${Math.floor(height / 2)} />`
        : null;
  const offerAll = ov.approval || ov.question || ov.permission ? [] : suggest(input, sctx).items;
  const pickable = offerAll.filter((x) => x.insert != null);
  const selAll = pickable.length ? offerAll.indexOf(pickable[Math.min(sel, pickable.length - 1)]) : -1;
  // a window of the suggestions around the highlighted one, with a line saying how many more there are
  const room = suggestRoom(height);
  const start = offerAll.length > room ? Math.min(Math.max(0, selAll - room + 2), offerAll.length - room + 1) : 0;
  const offer = offerAll.length > room ? offerAll.slice(start, start + room - 1) : offerAll;
  const more = offerAll.length - offer.length;
  const selected = selAll - start;
  const suggestH = offer.length + (more ? 1 : 0);
  const barH = state.view === 'team' && !ov.info ? 0 : 1;
  // the team chat is where members talk to each other: more rows on a taller terminal
  const chatH = Math.max(2, (height >= 44 ? 10 : height >= 34 ? 8 : height >= 26 ? 6 : narrow ? 3 : 4) - suggestH);
  const overlayH = overlay ? (ov.terms && !ov.permission ? 9 : ov.approval && !ov.permission && !ov.question ? Math.min(Math.floor(height / 2), (ov.approval.plan?.tasks?.length ?? 0) + 4 + (ov.approval.gate ? 1 : 0) + (ov.approval.pr ? 1 : 0)) : 5) : 0;
  const finalH = state.final ? 4 : 0;
  const inputH = 1 + inputRows(input, cursorRef.current, width - 2, INPUT_ROWS).rows.length; // its top line, and a row per line typed
  const mainH = Math.max(5, height - 2 - barH - chatH - inputH - 1 - overlayH - finalH - suggestH); // header, slack, input, activity line
  const focus = state.members[state.focus];

  const colors = state.colors ?? {};
  const board = (w, h) => html`<${BoardPane} board=${state.board} members=${state.members} colors=${colors} lead=${state.lead} width=${w} height=${h} />`;
  const boardHeight = (h) => Math.max(4, Math.min(state.board.stages.length + state.board.tasks.length + 4, Math.floor(h / 3)));
  // where things are on screen (rows from the top), for the mouse
  const mainTop = 1 + barH;
  const panesAt = (x, y, w, h) => (state.view === 'team' ? teamLayout(paneOrder(state.order, state.members), state.focus, w, h).rects.map((r) => ({ ...r, x: r.x + x, y: r.y + y })) : focus ? [{ name: state.focus, x, y, w, h }] : []);
  let panes = [];
  let main;
  if (ov.info) main = html`<${InfoPane} text=${ov.info.text} top=${ov.info.top ?? 0} width=${width} height=${mainH} />`;
  else if (state.view === 'plan') main = board(width, mainH);
  else if (state.view === 'team') {
    // every AI in its own colored pane; the board on the right when there is room, else below
    if (width >= 90) {
      const boardW = Math.min(60, Math.max(34, Math.floor(width * 0.32)));
      panes = panesAt(0, mainTop, width - boardW, mainH);
      main = html`<${Box}><${TeamView} state=${state} width=${width - boardW} height=${mainH} />${board(boardW, mainH)}</${Box}>`;
    } else {
      const boardH = boardHeight(mainH);
      panes = panesAt(0, mainTop, width, mainH - boardH);
      main = html`<${Box} flexDirection="column"><${TeamView} state=${state} width=${width} height=${mainH - boardH} />${board(width, boardH)}</${Box}>`;
    }
  } else {
    const pane = (w, h) => html`<${MemberPane} member=${focus} width=${w} height=${h} isLead=${state.lead === state.focus} color=${colors[state.focus]} focused=${true} />`;
    if (narrow) {
      const boardH = Math.max(4, Math.min(state.board.stages.length + state.board.tasks.length + 4, Math.floor(mainH / 2)));
      panes = panesAt(0, mainTop, width, mainH - boardH);
      main = html`<${Box} flexDirection="column">${pane(width, mainH - boardH)}${board(width, boardH)}</${Box}>`;
    } else {
      const boardW = Math.min(64, Math.max(34, Math.floor(width * 0.38)));
      panes = panesAt(0, mainTop, width - boardW, mainH);
      main = html`<${Box}>${pane(width - boardW, mainH)}${board(boardW, mainH)}</${Box}>`;
    }
  }
  layout.current = { main: { x: 0, y: mainTop, w: width, h: mainH }, chat: { x: 0, y: mainTop + mainH + finalH, w: width, h: chatH }, panes };

  const hint = ov.approval ? 'Enter to approve · or type changes and press Enter' : ov.question ? 'Type your answer and press Enter' : state.phase === 'idle' && !state.task && actions.startTask ? 'Describe the task and press Enter' : state.phase === 'done' ? DONE_HINT : HINT;
  return html`<${Box} flexDirection="column" width=${width}>
    <${Header} state=${state} width=${width} />
    ${barH ? html`<${TeamBar} state=${state} width=${width} />` : null}
    ${main}
    ${state.final ? html`<${FinalBanner} final=${state.final} width=${width} />` : null}
    <${ChatPane} chat=${state.chat} colors=${colors} width=${width} height=${chatH} scroll=${state.chatScroll ?? 0} />
    ${overlay}
    <${SuggestBox} items=${offer} selected=${selected} more=${more} width=${width} />
    <${InputLine} value=${input} cursor=${cursorRef.current} hint=${hint} width=${width} />
    <${ActivityLine} state=${state} width=${width} />
  </${Box}>`;
}

// the word being typed is shorter than the suggestion (Enter should complete it, not send it)
function isPartial(value, chosen) {
  const v = String(value);
  if (v.endsWith(' ')) return false;
  const typed = v.split(' ').pop();
  const offered = chosen.insert.trimEnd().split(' ').pop();
  if (!typed || typed.toLowerCase() === offered.toLowerCase()) return false; // already complete: send it
  return offered.toLowerCase().startsWith(typed.toLowerCase());
}

// The UI takes the whole terminal, like vim or less: it draws on the terminal's alternate screen, so
// scrolling shows no earlier shell output, and the shell comes back as it was on exit. The mouse is
// reported (wheel to scroll, click to select a pane) unless mouse is false; while it is, the terminal's
// own text selection needs Shift (Option in iTerm2, Fn in Terminal.app).
export const MOUSE_ON = '\x1b[?1000h\x1b[?1006h';
export const MOUSE_OFF = '\x1b[?1000l\x1b[?1006l';

export function renderApp({ store, engine, actions, cmdCtx, stdout = process.stdout, stdin, mouse = true, fullscreen = true }) {
  const tty = !!stdout.isTTY;
  // interactive: the UI runs only on a terminal, so a CI variable set in your shell does not change how it draws.
  // incrementalRendering: only the lines that changed are sent (the spinner would resend the whole screen
  // eight times a second otherwise, which flickers and is slow over SSH)
  const ink = render(html`<${App} store=${store} engine=${engine} actions=${actions} cmdCtx=${cmdCtx} />`, { exitOnCtrlC: false, patchConsole: true, interactive: tty, incrementalRendering: true, alternateScreen: fullscreen && tty, stdout, ...(stdin ? { stdin } : {}) });
  if (!(mouse && tty)) return ink;
  stdout.write(MOUSE_ON);
  // a crash or process.exit must not leave the terminal reporting the mouse
  const off = () => {
    try {
      if (typeof stdout.fd === 'number') fs.writeSync(stdout.fd, MOUSE_OFF);
      else stdout.write(MOUSE_OFF);
    } catch {
      /* the terminal is gone */
    }
  };
  process.once('exit', off);
  const unmount = ink.unmount.bind(ink);
  ink.unmount = (...a) => {
    process.off('exit', off);
    off();
    return unmount(...a);
  };
  return ink;
}

