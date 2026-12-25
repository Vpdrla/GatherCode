// `gathercode serve`: the team runs in this process; UIs connect, leave and come back.
// Transport: newline-delimited JSON over TCP on 127.0.0.1, guarded by a random token that only the
// owner can read (serve.json, mode 0600, in the session folder). The first line a client sends must
// be {type:"hello", token}. Clients may call only the engine actions listed in METHODS.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const MAX_LINE = 1024 * 1024;
const HISTORY = 50_000; // events sent to a client that connects (the newest)
const HELLO_MS = 5000;
const REST = new Set(['done', 'error', 'stopped']);
// engine actions a client may call; the ones that run for long are answered right away
export const METHODS = new Set(['approve', 'answer', 'decidePermission', 'userMessage', 'stop', 'setLead', 'switchAccount', 'resumeMember', 'unpause', 'diff', 'attachStart', 'attachEnd', 'resume', 'reloadRoles', 'refreshTrust', 'applyTeam', 'mergeResult']);
const FIRE_AND_FORGET = new Set(['approve']);

export const serveFile = (dir) => path.join(dir, 'serve.json');

export function readServeInfo(dir) {
  try {
    return JSON.parse(fs.readFileSync(serveFile(dir), 'utf8'));
  } catch {
    return null;
  }
}

export function snapshotOf(engine) {
  return {
    id: engine.id,
    task: engine.task,
    rawTeam: engine.team ?? engine.rawTeam,
    state: { ...engine.state },
    members: [...(engine.members?.keys?.() ?? [])],
    root: engine.root,
  };
}

const sameToken = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Plain data only: what an engine call returns may hold class instances or cycles.
const plain = (v) => {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return null;
  }
};

// onResume(engine) → a new engine (same hub) for a stopped session; onIdle() when the run is at rest and
// no client has been attached for lingerMs.
export async function startServeServer({ engine, hub, dir, onResume = null, onIdle = null, lingerMs = 5000 }) {
  let current = engine;
  const token = crypto.randomBytes(32).toString('hex');
  const clients = new Set();
  let idleTimer = null;

  const send = (sock, msg) => {
    if (!sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`);
  };
  const broadcast = (msg) => {
    for (const c of clients) send(c, msg);
  };
  const checkIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (!onIdle || clients.size || !REST.has(current.state?.phase)) return;
    idleTimer = setTimeout(() => {
      if (!clients.size && REST.has(current.state?.phase)) onIdle();
    }, lingerMs);
  };
  const off = hub.subscribe((e) => {
    broadcast({ type: 'event', event: e });
    if (e.type === 'engine_phase') checkIdle();
  });

  async function call(method, args) {
    const allowed = METHODS.has(method) && (method === 'resume' ? !!onResume : typeof current[method] === 'function');
    if (!allowed) throw new Error(`${method} is not allowed`);
    if (method === 'resume') {
      if (!REST.has(current.state?.phase) && current.state?.phase !== 'paused') return { ok: false, error: 'The session is still running.' };
      if (current.state?.phase === 'paused') return (current.unpause(), { ok: true });
      current = await onResume(current);
      broadcast({ type: 'snapshot', snapshot: snapshotOf(current) });
      return { ok: true };
    }
    const r = current[method](...(Array.isArray(args) ? args : []));
    if (FIRE_AND_FORGET.has(method)) {
      Promise.resolve(r).catch(() => {});
      return null;
    }
    return plain(await r);
  }

  const server = net.createServer((sock) => {
    let buf = '';
    let hello = false;
    const timer = setTimeout(() => sock.destroy(), HELLO_MS);
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    sock.on('close', () => {
      clearTimeout(timer);
      clients.delete(sock);
      checkIdle();
    });
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINE) return sock.destroy();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return sock.destroy();
        }
        if (!hello) {
          if (msg?.type !== 'hello' || !sameToken(msg.token, token)) return sock.destroy();
          hello = true;
          clearTimeout(timer);
          clients.add(sock);
          clearTimeout(idleTimer);
          send(sock, { type: 'welcome', snapshot: snapshotOf(current), history: (hub.history ?? []).slice(-HISTORY) });
          continue;
        }
        if (msg?.type === 'call') {
          call(String(msg.method), msg.args).then(
            (value) => send(sock, { type: 'result', id: msg.id, ok: true, value }),
            (e) => send(sock, { type: 'result', id: msg.id, ok: false, error: e.message }),
          );
        }
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  fs.mkdirSync(dir, { recursive: true });
  const file = serveFile(dir);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port, token, id: engine.id, task: engine.task, startedAt: Date.now() }), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  checkIdle();

  return {
    port,
    dir,
    engine: () => current,
    clients: () => clients.size,
    async close() {
      clearTimeout(idleTimer);
      off();
      fs.rmSync(file, { force: true });
      for (const c of clients) c.destroy();
      await new Promise((r) => server.close(() => r()));
    },
  };
}
