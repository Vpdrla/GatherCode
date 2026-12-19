// Tells you when the team needs you or is done, so a run can go on while you are away:
// a terminal bell, a desktop notification (macOS, Linux) and/or a webhook (Slack, Discord, ...).
// The webhook gets the notification text, the event kind, the session id and the task.
import { spawn } from 'node:child_process';

export const NOTIFY_DEFAULTS = Object.freeze({ bell: true, desktop: true, webhook: null, events: Object.freeze(['approval', 'question', 'permission', 'stuck', 'paused', 'done', 'error']) });

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// A hub event → { kind, text } for the events that need you, else null.
export function describeEvent(e) {
  switch (e.type) {
    case 'approval_needed':
      return { kind: 'approval', text: `The plan (${e.plan?.tasks?.length ?? 0} tasks) waits for your approval.` };
    case 'question':
      return { kind: 'question', text: e.unattended ? `${e.from} asked: ${clip(e.text, 200)} (nobody was there to answer; it decides itself)` : `${e.from} asks: ${clip(e.text, 200)}` };
    case 'permission_request':
      return { kind: 'permission', text: e.unattended ? `${e.member} wanted to use ${e.toolName}; denied, nobody was at the terminal` : `${e.member} wants to use ${e.toolName}` };
    case 'stall':
      return e.stage === 'user' ? { kind: 'stuck', text: `The team is stuck: ${clip(e.reason, 200)}` } : null;
    case 'paused':
      return { kind: 'paused', text: `Every member is out of usage; waiting until ${hhmm(e.resumeAt)}.` };
    case 'final': {
      const where = e.prUrl ?? e.branch ?? null;
      const left = e.unmerged?.length ? ` (not integrated: ${e.unmerged.map((u) => u.member).join(', ')})` : '';
      return { kind: 'done', text: `Done${where ? `: ${where}` : '.'}${left}` };
    }
    case 'error':
      return { kind: 'error', text: `Stopped with an error: ${clip(e.text, 200)}` };
    default:
      return null;
  }
}

const appleString = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// cfg: { bell, desktop, webhook, events }. deps are for tests.
export function createNotifier(cfg = NOTIFY_DEFAULTS, { platform = process.platform, spawnFn = spawn, fetchFn = globalThis.fetch, write = (s) => process.stderr.write(s), onError = () => {}, meta = {}, title = 'GatherCode' } = {}) {
  const events = new Set(cfg.events ?? NOTIFY_DEFAULTS.events);
  let webhookFailed = false;
  const desktop = (text) => {
    const cmd = platform === 'darwin' ? ['osascript', '-e', `display notification ${appleString(text)} with title ${appleString(title)}`] : platform === 'linux' ? ['notify-send', title, text] : null;
    if (!cmd) return; // Windows: the bell (and a webhook) only
    try {
      const child = spawnFn(cmd[0], cmd.slice(1), { stdio: 'ignore', detached: false, windowsHide: true });
      child.on?.('error', () => {}); // no notifier installed: fine
      child.unref?.();
    } catch {
      /* no desktop notifications here */
    }
  };
  return {
    async notify({ kind, text }) {
      if (!events.has(kind)) return;
      if (cfg.bell) write('\x07');
      if (cfg.desktop) desktop(text);
      if (cfg.webhook && fetchFn) {
        const message = `${title}: ${text}`;
        try {
          const r = await fetchFn(cfg.webhook, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: message, content: message, event: kind, ...meta }),
            signal: AbortSignal.timeout(10_000),
          });
          if (r && r.ok === false) throw new Error(`HTTP ${r.status}`);
        } catch (e) {
          if (!webhookFailed) onError(`The notification webhook did not work (${e.message}).`);
          webhookFailed = true;
        }
      }
    },
  };
}

// Notify for every hub event that needs you. → unsubscribe
export function attachNotifier(hub, notifier) {
  return hub.subscribe((e) => {
    const n = describeEvent(e);
    if (n) notifier.notify(n).catch(() => {});
  });
}
