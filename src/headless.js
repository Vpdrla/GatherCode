// A run without the terminal UI (gathercode --headless, gathercode queue run): the plan is approved
// as agreed, nobody answers questions, and what happens is printed as plain lines.
const clip = (s, n = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Print the run's milestones (not the members' chatter). → unsubscribe
export function headlessLog(hub, log = console.log, { replay = false } = {}) {
  const seen = new Map(); // task id -> last printed status
  const print = (e) => {
    const line = (() => {
      switch (e.type) {
        case 'engine_phase':
          return ['planning', 'running', 'finishing', 'stopped'].includes(e.phase) ? `· ${e.phase}` : null;
        case 'lead':
          return `· Lead: ${e.member}`;
        case 'plan_final':
          return `· Plan: ${e.plan?.tasks?.length ?? 0} tasks`;
        case 'task': {
          const t = e.task;
          if (seen.get(t.id) === t.status || !['review', 'done', 'blocked', 'failed'].includes(t.status)) return null;
          seen.set(t.id, t.status);
          return `· ${t.id} ${t.status} (${t.owner})${t.summary && t.status !== 'review' ? `: ${clip(t.summary)}` : ''}`;
        }
        case 'gate':
          return `· ${e.command} ${e.ok ? 'passed' : 'failed'} for ${(e.tasks ?? []).join(', ')}${e.ok ? '' : ` (${e.member})`}`;
        case 'review':
          return `· ${e.member} ${e.verdict === 'approve' ? 'approved' : 'asked for changes on'} ${e.task}`;
        case 'question':
          return `? ${e.from} asks: ${clip(e.text)}`;
        case 'stall':
          return `! stuck: ${clip(e.reason)}`;
        case 'paused':
          return `! everyone is out of usage until ${new Date(e.resumeAt).toLocaleTimeString()}`;
        case 'warning':
          return `! ${clip(e.text, 300)}`;
        case 'error':
          return `✗ ${clip(e.text, 300)}`;
        case 'compared':
          return `· ${e.member} kept ${e.winner}'s solution${e.why ? `: ${clip(e.why)}` : ''}`;
        case 'account_switched':
          return `· ${e.member} switched account: ${e.from} → ${e.to}`;
        case 'pr':
          return `· Pull request: ${e.url}`;
        case 'final':
          return `✓ Done${e.branch ? `: ${e.branch}` : ''}${e.reportPath ? ` · report: ${e.reportPath}` : ''}`;
        default:
          return null;
      }
    })();
    if (line) log(line);
  };
  if (replay) for (const e of hub.history ?? []) print(e);
  return hub.subscribe(print);
}
