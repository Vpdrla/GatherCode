// Keeps going without you: notifications, unattended runs, the queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describeEvent, createNotifier, attachNotifier, NOTIFY_DEFAULTS } from '../src/notify.js';
import { headlessLog } from '../src/headless.js';
import { loadQueue, addToQueue, removeFromQueue, clearFinished, runQueue, formatQueue } from '../src/queue.js';
import { loadConfig } from '../src/config.js';
import { makeEngine, diag } from './team-helpers.js';
import { MemoryHub, tmpDir, makeRepo } from './helpers.js';

// ---- notifications -----------------------------------------------------------------------------
test('events that need you become notifications', () => {
  assert.deepEqual(describeEvent({ type: 'question', from: 'cl', text: 'Which database?' }), { kind: 'question', text: 'cl asks: Which database?' });
  assert.deepEqual(describeEvent({ type: 'permission_request', member: 'cx', toolName: 'Bash' }), { kind: 'permission', text: 'cx wants to use Bash' });
  assert.match(describeEvent({ type: 'permission_request', member: 'cx', toolName: 'Bash', unattended: true }).text, /cx wanted to use Bash; denied, nobody was at the terminal/);
  assert.match(describeEvent({ type: 'question', from: 'cl', text: 'DB?', unattended: true }).text, /cl asked: DB\? \(nobody was there to answer; it decides itself\)/);
  assert.equal(describeEvent({ type: 'stall', stage: 'lead', reason: 'x' }), null);
  assert.match(describeEvent({ type: 'stall', stage: 'user', reason: 't2 is blocked' }).text, /stuck: t2 is blocked/);
  assert.equal(describeEvent({ type: 'paused', resumeAt: Date.now() + 3600_000 }).kind, 'paused');
  assert.match(describeEvent({ type: 'final', branch: 'gathercode/s1/integration', prUrl: 'https://x/pull/1' }).text, /Done.*https:\/\/x\/pull\/1/);
  assert.match(describeEvent({ type: 'final', branch: 'b', unmerged: [{ member: 'ag' }] }).text, /not integrated: ag/);
  assert.deepEqual(describeEvent({ type: 'error', text: 'boom' }), { kind: 'error', text: 'Stopped with an error: boom' });
  assert.equal(describeEvent({ type: 'text', text: 'hello' }), null);
  assert.deepEqual(describeEvent({ type: 'approval_needed', plan: { tasks: [{}, {}] } }), { kind: 'approval', text: 'The plan (2 tasks) waits for your approval.' });
  assert.deepEqual(NOTIFY_DEFAULTS, { bell: true, desktop: true, webhook: null, events: ['approval', 'question', 'permission', 'stuck', 'paused', 'done', 'error'] });
  assert.deepEqual(loadConfig({ home: tmpDir(), workspace: tmpDir() }).notify, NOTIFY_DEFAULTS);
});

function fakes() {
  const spawned = [];
  const posted = [];
  let rang = 0;
  return {
    spawned,
    posted,
    rang: () => rang,
    deps: {
      spawnFn: (cmd, args) => (spawned.push([cmd, ...args]), { on() {}, unref() {} }),
      fetchFn: async (url, init) => (posted.push({ url, ...init, body: JSON.parse(init.body) }), { ok: true }),
      write: (s) => s === '\x07' && rang++,
    },
  };
}

test('a notification rings, shows on the desktop and goes to the webhook', async () => {
  const f = fakes();
  const n = createNotifier({ ...NOTIFY_DEFAULTS, webhook: 'https://hooks.example/abc' }, { ...f.deps, platform: 'darwin', meta: { session: 's1', task: 'Add login' } });
  await n.notify({ kind: 'question', text: 'cl asks: "SQL" or \\NoSQL?' });
  assert.equal(f.rang(), 1);
  assert.equal(f.spawned[0][0], 'osascript');
  assert.equal(f.spawned[0][2], 'display notification "cl asks: \\"SQL\\" or \\\\NoSQL?" with title "GatherCode"');
  assert.equal(f.posted[0].url, 'https://hooks.example/abc');
  assert.equal(f.posted[0].method, 'POST');
  assert.deepEqual(f.posted[0].body, { text: 'GatherCode: cl asks: "SQL" or \\NoSQL?', content: 'GatherCode: cl asks: "SQL" or \\NoSQL?', event: 'question', session: 's1', task: 'Add login' });
  const linux = fakes();
  await createNotifier(NOTIFY_DEFAULTS, { ...linux.deps, platform: 'linux' }).notify({ kind: 'done', text: 'Done' });
  assert.deepEqual(linux.spawned[0], ['notify-send', 'GatherCode', 'Done']);
  const win = fakes();
  await createNotifier(NOTIFY_DEFAULTS, { ...win.deps, platform: 'win32' }).notify({ kind: 'done', text: 'Done' });
  assert.equal(win.spawned.length, 0);
  assert.equal(win.rang(), 1);
});

test('only the chosen events notify, and each channel can be off', async () => {
  const f = fakes();
  const n = createNotifier({ bell: false, desktop: false, webhook: 'https://h', events: ['done'] }, { ...f.deps, platform: 'linux' });
  await n.notify({ kind: 'question', text: 'x' });
  await n.notify({ kind: 'done', text: 'y' });
  assert.equal(f.rang(), 0);
  assert.equal(f.spawned.length, 0);
  assert.deepEqual(f.posted.map((p) => p.body.event), ['done']);
});

test('a broken webhook never breaks the run', async () => {
  const errors = [];
  const n = createNotifier({ ...NOTIFY_DEFAULTS, desktop: false, bell: false, webhook: 'https://h' }, { fetchFn: async () => { throw new Error('offline'); }, onError: (e) => errors.push(e) });
  await n.notify({ kind: 'done', text: 'x' });
  await n.notify({ kind: 'done', text: 'y' });
  assert.equal(errors.length, 1, 'said once');
  assert.match(errors[0], /offline/);
});

test('attachNotifier follows the event hub', async () => {
  const hub = new MemoryHub();
  const got = [];
  const off = attachNotifier(hub, { notify: async (n) => got.push(n) });
  hub.emit({ type: 'question', from: 'cl', text: 'Which DB?' });
  hub.emit({ type: 'text', text: 'chatter' });
  off();
  hub.emit({ type: 'question', from: 'cl', text: 'again?' });
  assert.deepEqual(got.map((g) => g.text), ['cl asks: Which DB?']);
});

// ---- unattended runs ----------------------------------------------------------------------------
test('unattended: questions get an answer at once, permission requests are denied, a stuck run stops', async () => {
  const { engine, hub } = makeEngine({ team: { approvePlan: false, lead: 'cl' }, unattended: true, env: { FAKE_ASK: 'ag', FAKE_PERM: 'cx', FAKE_BLOCK: 'ag' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'stopped', diag(hub));
    assert.ok(hub.events.some((e) => e.type === 'text' && e.member === 'ag' && /answer: No one is available/.test(e.text)), `ag got an answer${diag(hub)}`);
    assert.ok(hub.events.some((e) => e.type === 'text' && e.member === 'cx' && /permission: .*deny/.test(e.text)), `cx was denied${diag(hub)}`);
    assert.ok(hub.of('stall').some((s) => s.stage === 'user'));
    assert.ok(hub.of('warning').some((w) => /--resume/.test(w.text)));
  } finally {
    await engine.close();
  }
});

test('the headless log prints the run as plain lines', () => {
  const hub = new MemoryHub();
  const lines = [];
  const off = headlessLog(hub, (l) => lines.push(l));
  hub.emit({ type: 'engine_phase', phase: 'running' });
  hub.emit({ type: 'lead', member: 'cl', reason: 'auto' });
  hub.emit({ type: 'plan_final', plan: { tasks: [{ id: 't1' }, { id: 't2' }] } });
  hub.emit({ type: 'task', task: { id: 't1', title: 'API', owner: 'cl', status: 'done', summary: 'Wrote api.js' } });
  hub.emit({ type: 'task', task: { id: 't1', title: 'API', owner: 'cl', status: 'done', summary: 'Wrote api.js' } });
  hub.emit({ type: 'gate', member: 'cl', tasks: ['t2'], ok: false, command: 'npm test', code: 1 });
  hub.emit({ type: 'warning', text: 'careful' });
  hub.emit({ type: 'account_switched', member: 'cl', from: 'work', to: 'personal', reason: 'limit' });
  hub.emit({ type: 'text', member: 'cl', text: 'thinking out loud' });
  hub.emit({ type: 'final', branch: 'gathercode/s1/integration', reportPath: '/r/REPORT.md' });
  off();
  const out = lines.join('\n');
  assert.match(out, /running/);
  assert.match(out, /Lead: cl/);
  assert.match(out, /Plan: 2 tasks/);
  assert.equal(out.match(/t1 done \(cl\): Wrote api\.js/g).length, 1, 'a status is printed once');
  assert.match(out, /npm test failed for t2/);
  assert.match(out, /! careful/);
  assert.match(out, /cl switched account: work → personal/);
  assert.doesNotMatch(out, /thinking out loud/);
  assert.match(out, /Done: gathercode\/s1\/integration · report: \/r\/REPORT\.md/);
});

// ---- the queue ----------------------------------------------------------------------------------
test('queue add, list, remove and clear', () => {
  const ws = tmpDir();
  const a = addToQueue(ws, 'Add a login page');
  const b = addToQueue(ws, 'Write the docs');
  assert.deepEqual(loadQueue(ws).items.map((i) => [i.id, i.status, i.task]), [[a.id, 'queued', 'Add a login page'], [b.id, 'queued', 'Write the docs']]);
  assert.throws(() => addToQueue(ws, '  '), /empty/);
  assert.match(formatQueue(loadQueue(ws).items), /1\. \[queued\] Add a login page/);
  assert.equal(removeFromQueue(ws, a.id), true);
  assert.equal(removeFromQueue(ws, 'nope'), false);
  const q = loadQueue(ws);
  q.items[0].status = 'done';
  fs.writeFileSync(path.join(ws, '.gathercode', 'queue.json'), JSON.stringify(q));
  assert.equal(clearFinished(ws), 1);
  assert.deepEqual(loadQueue(ws).items, []);
  assert.match(formatQueue([]), /The queue is empty/);
});

test('queue run works through every task, one session each, and writes a summary', async () => {
  const root = makeRepo(path.join(tmpDir(), 'queue repo'));
  addToQueue(root, 'Add a login page');
  addToQueue(root, 'Write the docs');
  const notes = [];
  const lines = [];
  let n = 0;
  const summary = await runQueue({
    workspace: root,
    makeRun: (item) => makeEngine({ root, id: `q${++n}`, task: item.task, team: { approvePlan: false }, unattended: true }),
    log: (l) => lines.push(l),
    notifier: { notify: async (x) => notes.push(x) },
  });
  const items = loadQueue(root).items;
  assert.deepEqual(items.map((i) => i.status), ['done', 'done']);
  assert.deepEqual(items.map((i) => i.session), ['q1', 'q2']);
  assert.equal(items[1].branch, 'gathercode/q2/integration');
  assert.ok(fs.existsSync(summary.file));
  const md = fs.readFileSync(summary.file, 'utf8');
  assert.match(md, /Add a login page[\s\S]*gathercode\/q1\/integration/);
  assert.match(md, /2 done/);
  assert.ok(notes.some((x) => x.kind === 'done' && /Queue finished: 2 done/.test(x.text)));
  assert.ok(lines.some((l) => /\[1\/2\] Add a login page/.test(l)));
  // nothing left to do: says so
  const again = await runQueue({ workspace: root, makeRun: () => assert.fail('nothing to run'), log: (l) => lines.push(l) });
  assert.equal(again.ran, 0);
});
