// The UI side of `gathercode attach`: a hub fed by the server's events and an engine stand-in whose
// actions run in the serving process. The terminal UI works on these as on a local engine.
import net from 'node:net';
import { normalizeMember } from '../team/config.js';

const MAX_LINE = 64 * 1024 * 1024; // a welcome carries the whole history

class ClientHub {
  constructor(history = []) {
    this.history = [...history];
    this.subscribers = new Set();
  }
  emit(e) {
    this.history.push(e);
    for (const fn of this.subscribers) {
      try {
        fn(e);
      } catch {
        /* a broken subscriber must not break the session */
      }
    }
    return e;
  }
  subscribe(fn) {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
  close() {}
}

// The engine as the UI sees it: data from the snapshot (kept current by events), actions sent to the server.
class RemoteEngine {
  constructor(snapshot, call) {
    this.remote = true;
    this.call = call;
    this.apply(snapshot);
  }
  apply(s) {
    this.id = s.id;
    this.task = s.task;
    this.rawTeam = s.rawTeam;
    this.team = s.rawTeam;
    this.root = s.root;
    this.state = { ...s.state };
    const specs = new Map((s.rawTeam?.members ?? []).map((m) => [m.name, normalizeMember(m)]));
    this.members = new Map(s.members.map((n) => [n, { name: n, spec: specs.get(n), remote: true }]));
  }
  onEvent(e) {
    if (e.type === 'engine_phase') this.state.phase = e.phase;
    else if (e.type === 'lead') this.state.lead = e.member;
    else if (e.type === 'error') this.state.error = e.text;
    else if (e.type === 'task_set') this.task = e.task;
  }
  approve(feedback = '') {
    return this.call('approve', [feedback]);
  }
  answer(id, text) {
    return this.call('answer', [id, text]);
  }
  decidePermission(id, decision) {
    return this.call('decidePermission', [id, decision]);
  }
  userMessage(text, to = null) {
    return this.call('userMessage', [text, to]);
  }
  stop(member = null) {
    return this.call('stop', [member]);
  }
  setLead(name) {
    return this.call('setLead', [name]);
  }
  switchAccount(member, account) {
    return this.call('switchAccount', [member, account]);
  }
  resumeMember(name) {
    return this.call('resumeMember', [name]);
  }
  mergeResult(opts = {}) {
    return this.call('mergeResult', [opts]);
  }
  applyTeam(team) {
    return this.call('applyTeam', [team]);
  }
  reloadRoles() {
    return this.call('reloadRoles', []);
  }

  refreshTrust() {
    return this.call('refreshTrust', []);
  }
  unpause() {
    return this.call('unpause', []);
  }
  diff(target) {
    return this.call('diff', [target]);
  }
  attachStart(name) {
    return this.call('attachStart', [name]);
  }
  attachEnd(name) {
    return this.call('attachEnd', [name]);
  }
  resume() {
    return this.call('resume', []);
  }
  // the UI leaves; the team keeps going in the serving process
  async close() {}
}

// info: { port, token } from serve.json. → { engine, hub, call, close(), closed }
export function connectSession({ port, token, host = '127.0.0.1' }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host);
    sock.setEncoding('utf8');
    let buf = '';
    let seq = 0;
    let session = null;
    const pending = new Map();
    let onClosed;
    const closed = new Promise((r) => (onClosed = r));
    const call = (method, args = []) =>
      new Promise((res, rej) => {
        if (sock.destroyed) return rej(new Error('The session is no longer connected.'));
        const id = ++seq;
        pending.set(id, { res, rej });
        sock.write(`${JSON.stringify({ type: 'call', id, method, args })}\n`);
      });
    sock.on('connect', () => sock.write(`${JSON.stringify({ type: 'hello', token })}\n`));
    sock.on('error', (e) => {
      if (!session) reject(new Error(`Could not connect to the session: ${e.message}`));
    });
    sock.on('close', () => {
      for (const p of pending.values()) p.rej(new Error('The session closed the connection.'));
      pending.clear();
      if (!session) reject(new Error('The session refused the connection (wrong or old token?).'));
      onClosed();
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
          continue;
        }
        if (msg.type === 'welcome' && !session) {
          const hub = new ClientHub(msg.history);
          const engine = new RemoteEngine(msg.snapshot, call);
          for (const e of msg.history) engine.onEvent(e);
          engine.state = { ...engine.state, ...msg.snapshot.state };
          session = { engine, hub, call, closed, close: () => sock.end() };
          resolve(session);
        } else if (msg.type === 'event' && session) {
          session.engine.onEvent(msg.event);
          session.hub.emit(msg.event);
        } else if (msg.type === 'snapshot' && session) {
          session.engine.apply(msg.snapshot);
        } else if (msg.type === 'result') {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (p) msg.ok ? p.res(msg.value) : p.rej(new Error(msg.error));
        }
      }
    });
  });
}
