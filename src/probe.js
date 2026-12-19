import { spawnCli } from './util/proc.js';

function runCli(command, args, timeoutMs, opts = {}) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child;
    try {
      child = spawnCli(command, args, opts);
    } catch (e) {
      return resolve({ ok: false, out: String(e) });
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ ok: out.length > 0, out });
    }, timeoutMs);
    child.stdin.end();
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => finish({ ok: false, out: String(e) }));
    child.on('close', (code) => finish({ ok: code === 0 || out.length > 0, out, code }));
  });
}

// Detect whether a CLI is installed and which flags its --help lists.
// wrap(command, args) → { command, args, env, cleanup }: probe somewhere else (the sandbox image).
export async function probeCli(command, prefixArgs = [], { helpArgs = ['--help'], timeoutMs = 10000, wrap = null } = {}) {
  const run = async (cmd, args, ms) => {
    const w = wrap?.(cmd, args);
    try {
      return await runCli(w ? w.command : cmd, w ? w.args : args, w ? Math.max(ms, 60_000) : ms, w ? { env: w.env } : {});
    } finally {
      w?.cleanup?.();
    }
  };
  const help = await run(command, [...prefixArgs, ...helpArgs], timeoutMs);
  // 126/127: the shell (or the container runtime) could not find or start it
  if (!help.ok || help.code === 127 || help.code === 126 || /ENOENT|not recognized|not found/i.test(help.out) && !/--/.test(help.out)) {
    return { installed: false, version: '', flags: null };
  }
  const flags = new Set(help.out.match(/--[a-zA-Z][\w-]*/g) ?? []);
  // a flag's choices, as "--flag=choice" (e.g. --permission-mode=auto), when --help lists them
  for (const m of help.out.matchAll(/(--[a-zA-Z][\w-]*)\b(?:(?!\s--?[a-zA-Z])[^(]){0,400}?\(choices:\s*([^)]*)\)/g)) {
    for (const c of m[2].matchAll(/"([^"]+)"/g)) flags.add(`${m[1]}=${c[1]}`);
  }
  const ver = await run(command, [...prefixArgs, '--version'], timeoutMs);
  const lines = ver.out.split(/\r?\n/).filter((l) => l.trim());
  const version = (lines.find((l) => /\d+\.\d+/.test(l) && !/warning/i.test(l)) ?? lines[0] ?? '').trim().slice(0, 120);
  return { installed: true, version, flags: flags.size ? flags : null };
}
