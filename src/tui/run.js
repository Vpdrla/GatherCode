// Runs the Ink app and handles the moments it must step aside: /attach (the member's real CLI,
// interactive, same account and conversation) and account login. Agents keep working meanwhile.
import { spawnCli } from '../util/proc.js';
import { renderApp } from './app.js';
import os from 'node:os';
import { getTool, envFor } from '../tools/index.js';
import { toolConfig } from '../team/setup.js';
import { sandboxAccount, wrapForSandbox } from '../sandbox.js';

export function runInteractive({ command, args = [], cwd, env = process.env }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(command, args, { cwd, env, interactive: true });
    } catch (e) {
      return resolve({ ok: false, error: e.message });
    }
    child.on('error', (e) => resolve({ ok: false, error: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, code }));
  });
}

// The editor for /role edit: $VISUAL or $EDITOR, else Notepad on Windows, else nano (vi if nano is missing).
export function editorCommand(env = process.env, platform = process.platform) {
  const set = (env.VISUAL || env.EDITOR || '').trim();
  if (set) {
    const [command, ...args] = set.split(/\s+/);
    return { command, args, fallback: null };
  }
  if (platform === 'win32') return { command: 'notepad', args: [], fallback: null };
  return { command: 'nano', args: [], fallback: { command: 'vi', args: [] } };
}

export async function editFile(file, { run = runInteractive, env = process.env, platform = process.platform } = {}) {
  const ed = editorCommand(env, platform);
  let used = ed;
  let r = await run({ command: ed.command, args: [...ed.args, file], env });
  if (!r.ok && r.error && ed.fallback) {
    used = ed.fallback;
    r = await run({ command: used.command, args: [...used.args, file], env });
  }
  return { ...r, editor: used.command };
}

// Opens the tool's own login flow inside the account's isolated folder.
// sandbox: config.json "sandbox" to sign in from inside the container (macOS keeps some logins in
// the Keychain, which a container cannot see; signing in there puts the login in the account folder).
export async function loginAccount({ tool: toolId, name, accounts, toolCfgs = {}, run = runInteractive, log = console.log, sandbox = null }) {
  const acct = accounts.get(toolId, name);
  if (!acct) throw new Error(`Unregistered account: ${toolId} ${name}`);
  const tool = getTool(toolId);
  const cfg = toolConfig(toolCfgs, toolId);
  const env = { ...process.env, ...envFor(tool, acct) };
  const { args, hint } = tool.login();
  log(`\n[GatherCode] Signing in ${tool.label} account "${name}" (${acct.system ? 'your own login' : 'folder'}: ${acct.dir})${sandbox ? `, inside the sandbox (${sandbox.image})` : ''}\n${hint}\n`);
  if (sandbox) {
    const a = sandboxAccount(tool, acct, { gcHome: accounts.home });
    const boxed = wrapForSandbox({ command: cfg.command, args: [...cfg.prefixArgs, ...args], cwd: a.home, env: a.env, top: a.home, home: a.home, mounts: a.mounts, name: `gc-login-${toolId}-${String(name).replace(/[^\w.-]+/g, '_')}`, cfg: sandbox, interactive: true });
    try {
      return await run({ command: boxed.command, args: boxed.args, cwd: a.home, env: boxed.env });
    } finally {
      boxed.cleanup?.();
    }
  }
  return run({ command: cfg.command, args: [...cfg.prefixArgs, ...args], cwd: acct.system ? os.homedir() : acct.dir, env });
}

// Terminal closed / killed: stop the agents and put injected files back before exiting.
export function installSignalHandlers(close, proc = process) {
  const codes = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
  let done = false;
  const handlers = Object.fromEntries(
    Object.entries(codes).map(([sig, code]) => [
      sig,
      async () => {
        if (done) return;
        done = true;
        try {
          await close();
        } catch {
          /* exiting anyway */
        } finally {
          proc.exit(code);
        }
      },
    ]),
  );
  for (const [sig, h] of Object.entries(handlers)) proc.on(sig, h);
  return () => {
    for (const [sig, h] of Object.entries(handlers)) proc.off(sig, h);
  };
}


export function runTui({ engine, store, cmdCtx = {}, onQuit, startTask, resume, stdout, stdin, mouse = true }) {
  let ink = null;
  let suspended = false;
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));
  const notice = (text, level = 'info') => store.dispatch({ type: 'ui/notice', text, level });
  const mount = () => {
    ink = renderApp({ store, engine: actions.engine(), actions, cmdCtx, stdout, stdin, mouse });
  };
  const suspend = async (fn) => {
    if (suspended) return;
    suspended = true;
    ink?.unmount();
    ink = null;
    try {
      await fn();
    } catch (e) {
      notice(e.message, 'error');
    } finally {
      suspended = false;
      mount();
    }
  };
  let current = engine;
  const actions = {
    engine: () => current,
    setEngine(e) {
      current = e;
      ink?.unmount();
      mount();
    },
    async quit() {
      notice('Shutting down…');
      try {
        await onQuit?.();
      } finally {
        ink?.unmount();
        ink = null;
        resolveDone();
      }
    },
    attach: (name) =>
      suspend(async () => {
        const eng = current;
        if (!eng?.members?.has(name)) throw new Error(`No such member: ${name}`);
        const spec = await eng.attachStart(name);
        try {
          console.log(`\n[GatherCode] Opening ${name}'s ${spec.label} (account ${spec.account ?? '?'}). Quit the CLI when you are done.\n`);
          await runInteractive({ command: spec.command, args: spec.args, cwd: spec.cwd, env: { ...process.env, ...spec.env } });
        } finally {
          await eng.attachEnd(name);
        }
      }),
    login: (tool, name) =>
      suspend(async () => {
        const r = await loginAccount({ tool, name, accounts: cmdCtx.accounts, toolCfgs: cmdCtx.tools ?? current?.toolCfgs });
        notice(r.ok ? `Closed the ${tool} ${name} sign-in.` : `Could not run the ${tool} ${name} sign-in: ${r.error ?? `exit ${r.code}`}`, r.ok ? 'info' : 'warn');
      }),
    edit: (file, after) =>
      suspend(async () => {
        console.log(`\n[GatherCode] Opening ${file}. Save and close the editor to come back.\n`);
        const r = await editFile(file);
        after?.();
        notice(r.error ? `Could not open an editor (${r.error}). Set EDITOR, or edit ${file} yourself.` : `Saved. Members with this role get it from their next turn.`, r.error ? 'warn' : 'info');
      }),
    startTask,
    resume,
  };
  mount();
  return { actions, done, unmount: () => ink?.unmount() };
}
