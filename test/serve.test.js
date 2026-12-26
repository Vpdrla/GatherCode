// serve/attach: the team runs in one process, the UI connects to it (and can leave and come back).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { startServeServer, readServeInfo } from '../src/serve/server.js';
import { connectSession } from '../src/serve/client.js';
import { createStore } from '../src/tui/store.js';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import { html } from '../src/tui/components.js';
import { App } from '../src/tui/app.js';
import { makeEngine, diag } from './team-helpers.js';

async function waitFor(pred, ms = 20000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function served(opts = {}) {
  const run = makeEngine({ team: { lead: 'cl', ...(opts.team ?? {}) }, ...opts });
  const server = await startServeServer({ engine: run.engine, hub: run.hub, dir: run.engine.sessionDir ?? path.join(run.root, '.gathercode', 'sessions', run.engine.id) });
  return { ...run, server };
}

test('a client sees the run, approves the plan and watches it finish; leaving does not stop it', async () => {
  const { engine, hub, server } = await served();
  const started = engine.start();
  let a = null;
  let b = null;
  try {
    const info = readServeInfo(server.dir);
    assert.equal(info.port, server.port);
    assert.equal(info.pid, process.pid);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(server.dir, 'serve.json')).mode & 0o777, 0o600);
    a = await connectSession(info);
    assert.equal(a.engine.id, engine.id);
    assert.equal(a.engine.task, 'Add a login page');
    const store = createStore(a.hub, { engine: a.engine });
    await waitFor(() => store.getState().overlays.approval);
    assert.equal(a.engine.state.phase, 'awaiting_approval');
    // leave and come back: the run waits for approval meanwhile
    a.close();
    await a.closed;
    b = await connectSession(info);
    const store2 = createStore(b.hub, { engine: b.engine });
    assert.ok(store2.getState().overlays.approval, 'the new client rebuilt the state from the history');
    await b.engine.approve('');
    await waitFor(() => b.hub.history.some((e) => e.type === 'final'));
    assert.equal(b.engine.state.phase, 'done');
    assert.match(await b.engine.diff('cl'), /cl-t1\.md/);
    assert.equal(await b.engine.setLead('nobody'), false);
  } finally {
    b?.close();
    await started;
    await server.close();
    await engine.close();
  }
  assert.equal(fs.existsSync(path.join(server.dir, 'serve.json')), false, 'serve.json removed');
  void hub;
});

test('a wrong token gets nothing, and only engine actions may be called', async () => {
  const { engine, server } = await served();
  try {
    const info = readServeInfo(server.dir);
    await assert.rejects(connectSession({ ...info, token: 'x'.repeat(64) }), /refused/);
    // a raw connection that never says hello is dropped
    const raw = net.connect(info.port, '127.0.0.1');
    const ended = new Promise((r) => raw.on('close', r));
    raw.write('{"type":"call","id":1,"method":"approve"}\n');
    await ended;
    const c = await connectSession(info);
    await assert.rejects(c.call('close', []), /not allowed/);
    await assert.rejects(c.call('constructor', []), /not allowed/);
    c.close();
  } finally {
    await server.close();
    await engine.close();
  }
});

test('attach from a client: the engine prepares the member, the client runs the CLI', async () => {
  const { engine, server } = await served({ team: { approvePlan: true } });
  const started = engine.start();
  const c = await connectSession(readServeInfo(server.dir));
  try {
    await waitFor(() => c.engine.state.phase === 'awaiting_approval');
    const spec = await c.engine.attachStart('cx');
    assert.ok(spec.command && Array.isArray(spec.args));
    assert.equal(spec.env.GC_MEMBER, 'cx');
    assert.ok(spec.env.CODEX_HOME, 'account env for the member');
    assert.equal(spec.cwd, engine.ws.dirs.cx);
    await waitFor(() => c.hub.history.some((e) => e.type === 'attached' && e.member === 'cx'));
    await assert.rejects(c.engine.attachStart('cx'), /already attached/, 'a second window cannot attach the same member');
    assert.ok((await c.engine.reloadRoles()).includes('review'), '/role reaches a background run');
    await c.engine.attachEnd('cx');
    await waitFor(() => c.hub.history.some((e) => e.type === 'detached' && e.member === 'cx'));
    assert.notEqual(engine.members.get('cx').status, 'attached', 'the member is free again');
  } finally {
    engine.stop();
    c.close();
    await started;
    await server.close();
    await engine.close();
  }
});

test('the server says when it has nobody attached and the run is over', async () => {
  const run = makeEngine({ team: { approvePlan: false } });
  let idle = 0;
  const server = await startServeServer({ engine: run.engine, hub: run.hub, dir: path.join(run.root, '.gathercode', 'serve-test'), onIdle: () => idle++, lingerMs: 50 });
  try {
    const c = await connectSession(readServeInfo(server.dir));
    const st = await run.engine.start();
    assert.equal(st.phase, 'done', diag(run.hub));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(idle, 0, 'a client is still attached');
    c.close();
    await waitFor(() => idle === 1, 3000);
  } finally {
    await server.close();
    await run.engine.close();
  }
});

test('the terminal UI works on an attached session: Enter approves the plan in the serving process', async () => {
  const { engine, server } = await served();
  const started = engine.start();
  const c = await connectSession(readServeInfo(server.dir));
  const store = createStore(c.hub, { engine: c.engine });
  const ui = render(html`<${App} store=${store} engine=${c.engine} width=${100} height=${32} />`);
  try {
    await waitFor(() => /Approve the plan/.test(stripAnsi(ui.lastFrame() ?? '')));
    ui.stdin.write('\r');
    await waitFor(() => engine.state.phase === 'done');
    await waitFor(() => /Done: the result is on branch/.test(stripAnsi(ui.lastFrame() ?? '')));
  } finally {
    ui.unmount();
    c.close();
    await started;
    await server.close();
    await engine.close();
  }
});

test('/role give and /team set on an attached session change the team that is running, for every UI', async () => {
  const { runCommand, parseInput } = await import('../src/tui/commands.js');
  const { AccountStore } = await import('../src/accounts.js');
  const { engine, server, home, root } = await served({ team: { planning: 'quick' } });
  const started = engine.start();
  const a = await connectSession(readServeInfo(server.dir));
  const b = await connectSession(readServeInfo(server.dir));
  try {
    await waitFor(() => engine.state.phase === 'awaiting_approval');
    const other = createStore(b.hub, { engine: b.engine });
    // the attached UI is another process: its own view of the accounts, one added there just now
    const accounts = new AccountStore({ home });
    accounts.add('codex', 'spare');
    const ctx = { engine: a.engine, accounts, team: structuredClone(a.engine.team), root, saveTeam: () => {} };
    const said = await runCommand(parseInput('/role give cx security'), ctx).later;
    assert.match(said, /cx: roles security[\s\S]*next turn/);
    assert.deepEqual(engine.members.get('cx').spec.roles, ['security']);
    await runCommand(parseInput('/team set cx accounts=C,spare'), ctx).later;
    assert.deepEqual(engine.members.get('cx').spec.accounts, ['C', 'spare']);
    await waitFor(() => String(other.getState().members.cx.roles) === 'security');
    // a team that cannot run is refused, and the UI says so
    await assert.rejects(a.engine.applyTeam({ members: [{ name: 'x', tool: 'claude', accounts: ['no-such'] }] }), /unregistered/);
    assert.deepEqual(engine.members.get('cx').spec.roles, ['security']);
  } finally {
    a.close();
    b.close();
    await engine.close();
    await started;
    await server.close();
  }
});
