// The team's gate: a command (e.g. "npm test") GatherCode runs in a member's folder when that
// member marks a task done. It is the user's own command from team.json, so it runs in a shell.
import { spawn } from 'node:child_process';
import { killTree } from './util/proc.js';

const TAIL_LINES = 60;
const TAIL_CHARS = 6000;

export function tailOf(text, lines = TAIL_LINES, chars = TAIL_CHARS) {
  const t = String(text ?? '').replace(/\r\n?/g, '\n').trimEnd();
  const cut = t.split('\n').slice(-lines).join('\n');
  return cut.length > chars ? `…${cut.slice(-chars)}` : cut;
}

// → { ok, code, tail, ms, timedOut }. onStart(child) lets the caller stop it.
// sandbox(spec) → { command, args, env, cleanup } runs it in the sandbox instead (no shell here then).
export function runGate(command, { cwd, env = process.env, timeoutMs = 10 * 60_000, onStart, sandbox = null } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let child;
    const keep = (d) => {
      out += d;
      if (out.length > TAIL_CHARS * 4) out = out.slice(-TAIL_CHARS * 2);
    };
    const boxed = sandbox ? sandbox({ command: 'sh', args: ['-c', command], cwd }) : null;
    try {
      child = boxed
        ? spawn(boxed.command, boxed.args, { cwd, env: boxed.env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(command, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, code: null, tail: e.message, ms: 0, timedOut: false });
    }
    onStart?.(child);
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (e) => keep(`\n${e.message}`));
    child.on('close', (code) => {
      clearTimeout(timer);
      boxed?.cleanup?.();
      const tail = tailOf(out) + (timedOut ? `\n(stopped after ${Math.round(timeoutMs / 60_000) || 1} min)` : '');
      resolve({ ok: code === 0 && !timedOut, code, tail, ms: Date.now() - started, timedOut });
    });
  });
}
