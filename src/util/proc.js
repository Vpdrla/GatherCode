import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';

// Resolve a bare command against PATH/PATHEXT on Windows so .cmd shims can be detected.
function resolveWin(command, env) {
  if (path.isAbsolute(command) || command.includes('\\') || command.includes('/')) return command;
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = (env.PATH || env.Path || '').split(';').filter(Boolean);
  const hasExt = path.extname(command) !== '';
  for (const dir of dirs) {
    for (const ext of hasExt ? [''] : exts) {
      const p = path.join(dir, command + ext.toLowerCase());
      if (fs.existsSync(p)) return p;
      const P = path.join(dir, command + ext);
      if (fs.existsSync(P)) return P;
    }
  }
  return command;
}

function quoteCmdArg(a) {
  if (a === '') return '""';
  if (!/[\s"&|<>^()%!,;=]/.test(a)) return a;
  return `"${a.replace(/"/g, '""')}"`;
}

// How to start a CLI on this platform, without a shell: on Windows a bare name is resolved on
// PATH/PATHEXT, and a .cmd/.bat shim runs through cmd.exe with every argument quoted.
// interactive: the CLI takes over the terminal (stdio inherited, same process group).
export function planSpawn(command, args, { cwd, env = process.env, platform = process.platform, interactive = false } = {}) {
  const options = { cwd, env, stdio: interactive ? 'inherit' : ['pipe', 'pipe', 'pipe'], windowsHide: !interactive };
  if (platform === 'win32') {
    const resolved = resolveWin(command, env);
    if (/\.(cmd|bat)$/i.test(resolved)) {
      const line = [resolved, ...args].map(quoteCmdArg).join(' ');
      return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { ...options, windowsVerbatimArguments: true } };
    }
    return { file: resolved, args, options };
  }
  // Own process group so the whole tree (CLI + its subagents/tools) can be killed.
  return { file: command, args, options: interactive ? options : { ...options, detached: true } };
}

export function spawnCli(command, args, opts = {}) {
  const p = planSpawn(command, args, opts);
  return spawn(p.file, p.args, p.options);
}

// What a finished CLI left running (a dev server it started in the background, say): its process group
// on macOS/Linux, which outlives the CLI itself; on Windows the tree, while the CLI is still there.
export function killLeftovers(child) {
  if (!child?.pid) return;
  if (IS_WIN) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    } catch {
      /* nothing to stop */
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    /* the group is gone already */
  }
}

export function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (IS_WIN) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      child.kill();
    }
    return;
  }
  const sig = (s) => {
    try {
      process.kill(-child.pid, s);
    } catch {
      try {
        child.kill(s);
      } catch {
        /* already gone */
      }
    }
  };
  sig('SIGTERM');
  const t = setTimeout(() => {
    if (child.exitCode === null) sig('SIGKILL');
  }, 2000);
  t.unref();
}
