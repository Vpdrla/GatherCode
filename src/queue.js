// A queue of tasks for one folder, run one after another without the terminal UI (for example
// overnight). Each task gets its own session; a summary is written when the queue is done.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { headlessLog } from './headless.js';

const FINISHED = new Set(['done', 'stopped', 'error']);
export const queueFile = (ws) => path.join(ws, '.gathercode', 'queue.json');
export const summaryFile = (ws) => path.join(ws, '.gathercode', 'queue-summary.md');

export function loadQueue(ws) {
  try {
    const q = JSON.parse(fs.readFileSync(queueFile(ws), 'utf8'));
    return { items: Array.isArray(q.items) ? q.items : [] };
  } catch {
    return { items: [] };
  }
}

function saveQueue(ws, q) {
  fs.mkdirSync(path.dirname(queueFile(ws)), { recursive: true });
  const tmp = `${queueFile(ws)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(q, null, 2));
  fs.renameSync(tmp, queueFile(ws));
}

function update(ws, id, patch) {
  const q = loadQueue(ws);
  const item = q.items.find((i) => i.id === id);
  if (item) Object.assign(item, patch);
  saveQueue(ws, q);
  return item;
}

export function addToQueue(ws, task) {
  const t = String(task ?? '').trim();
  if (!t) throw new Error('The task is empty.');
  const q = loadQueue(ws);
  const item = { id: crypto.randomBytes(3).toString('hex'), task: t, status: 'queued', addedAt: Date.now() };
  q.items.push(item);
  saveQueue(ws, q);
  return item;
}

export function removeFromQueue(ws, id) {
  const q = loadQueue(ws);
  const n = q.items.length;
  q.items = q.items.filter((i) => i.id !== id || i.status === 'running');
  if (q.items.length === n) return false;
  saveQueue(ws, q);
  return true;
}

export function clearFinished(ws) {
  const q = loadQueue(ws);
  const n = q.items.length;
  q.items = q.items.filter((i) => !FINISHED.has(i.status));
  saveQueue(ws, q);
  return n - q.items.length;
}

export function formatQueue(items) {
  if (!items.length) return 'The queue is empty. Add a task with: gathercode queue add "describe the task"';
  return items
    .map((i, n) => `${n + 1}. [${i.status}] ${i.task}  (${i.id}${i.session ? ` · session ${i.session}` : ''}${i.prUrl ? ` · ${i.prUrl}` : i.branch ? ` · ${i.branch}` : ''}${i.error ? ` · ${i.error}` : ''})`)
    .join('\n');
}

function summaryMarkdown(items, startedAt) {
  const count = (s) => items.filter((i) => i.status === s).length;
  const rows = items.map((i) => {
    const where = i.prUrl ?? i.branch ?? '—';
    const next = i.status === 'stopped' ? `resume: \`gathercode --resume ${i.session}\`` : i.status === 'error' ? i.error ?? '' : i.reportPath ? `report: ${i.reportPath}` : '';
    return `| ${i.task.replace(/\|/g, '\\|')} | ${i.status} | ${where} | ${next.replace(/\|/g, '\\|')} |`;
  });
  return `# GatherCode queue\n\nStarted ${new Date(startedAt).toLocaleString()}, finished ${new Date().toLocaleString()}: ${count('done')} done, ${count('stopped')} stopped, ${count('error')} failed.\n\n| Task | Result | Branch or pull request | Next |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n`;
}

// Run every queued task, oldest first. makeRun(item) → { engine, hub } for a new session.
// → { ran, file, items }
export async function runQueue({ workspace, makeRun, log = console.log, notifier = null }) {
  const startedAt = Date.now();
  const todo = loadQueue(workspace).items.filter((i) => i.status === 'queued');
  if (!todo.length) {
    log('Nothing queued. Add a task with: gathercode queue add "describe the task"');
    return { ran: 0, file: null, items: [] };
  }
  const done = [];
  for (const [n, item] of todo.entries()) {
    log(`\n[${n + 1}/${todo.length}] ${item.task}`);
    let engine = null;
    let off = () => {};
    try {
      const run = await makeRun(item);
      engine = run.engine;
      update(workspace, item.id, { status: 'running', session: engine.id, startedAt: Date.now() });
      off = headlessLog(run.hub, log);
      const st = await engine.start();
      const fin = [...(run.hub.history ?? [])].reverse().find((e) => e.type === 'final');
      const status = st.phase === 'done' ? 'done' : st.phase === 'error' ? 'error' : 'stopped';
      done.push(update(workspace, item.id, { status, finishedAt: Date.now(), branch: fin?.branch ?? null, prUrl: fin?.prUrl ?? null, reportPath: fin?.reportPath ?? null, error: st.error ?? null }));
    } catch (e) {
      done.push(update(workspace, item.id, { status: 'error', finishedAt: Date.now(), error: e.message }));
      log(`✗ ${e.message}`);
    } finally {
      off();
      await engine?.close().catch(() => {});
    }
  }
  const items = done.filter(Boolean);
  const file = summaryFile(workspace);
  fs.writeFileSync(file, summaryMarkdown(items, startedAt));
  const count = (s) => items.filter((i) => i.status === s).length;
  const text = `Queue finished: ${count('done')} done, ${count('stopped')} stopped, ${count('error')} failed. Summary: ${file}`;
  log(`\n${text}`);
  await notifier?.notify({ kind: 'done', text }).catch?.(() => {});
  return { ran: items.length, file, items };
}
