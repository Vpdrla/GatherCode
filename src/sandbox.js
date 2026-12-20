// --sandbox: every member's CLI (and the gate) runs in a container that sees only the project, the
// member's account folder, GatherCode's own scripts (read-only) and what you add. Folders keep their
// paths inside the container, so worktrees, session files and links work unchanged.
// Linux: host network (the team bridge listens on 127.0.0.1) and your uid, so files stay yours.
// macOS (Docker Desktop): the bridge is reached through host.docker.internal. Windows: use WSL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// host: the name containers reach this computer by (null: 127.0.0.1 on Linux, host.docker.internal elsewhere)
export const SANDBOX_DEFAULTS = Object.freeze({ image: 'gathercode-sandbox', runtime: 'docker', base: 'node:22-bookworm-slim', host: null, env: Object.freeze([]), mounts: Object.freeze([]) });

// Passed into the container when set: API keys, proxies, locale. Add your own with sandbox.env.
export const PASS_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENROUTER_API_KEY', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'LANG', 'LC_ALL', 'TERM', 'COLORTERM'];
// What the container runtime's own CLI needs from your environment.
const RUNTIME_ENV = ['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'XDG_RUNTIME_DIR', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'CONTAINER_HOST', 'SystemRoot'];

export const DOCKERFILE = (base) => `FROM ${base}
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code @openai/codex opencode-ai @google/gemini-cli @qwen-code/qwen-code @github/copilot @sourcegraph/amp && npm cache clean --force
`;

export function sandboxProblem(platform = process.platform) {
  if (platform === 'win32') return 'The sandbox runs members in Linux containers with your folders at the same paths, which Windows paths cannot have. Run GatherCode inside WSL to use it.';
  return null;
}

// Where the CLI in the container finds the account, which writable home it gets, what to mount.
export function sandboxAccount(tool, acct, { gcHome }) {
  const dir = acct.dir;
  if (!acct.system) {
    const env = { ...tool.accountEnv(dir) };
    delete env.GIT_CONFIG_GLOBAL; // a host path the container does not have
    delete env.USERPROFILE;
    const home = env.HOME ?? path.join(dir, '.sandbox-home');
    delete env.HOME;
    return { env, home, mounts: [{ src: dir, dst: dir }] };
  }
  const home = path.join(gcHome, 'sandbox-home', `${tool.id}-${String(acct.name).replace(/[^\w.-]+/g, '_')}`);
  if (tool.id === 'claude') return { env: { CLAUDE_CONFIG_DIR: dir }, home, mounts: [{ src: dir, dst: dir }] };
  if (tool.id === 'codex') return { env: { CODEX_HOME: dir }, home, mounts: [{ src: dir, dst: dir }] };
  if (tool.id === 'opencode' || tool.id === 'amp') return { env: { XDG_DATA_HOME: path.dirname(dir) }, home, mounts: [{ src: dir, dst: dir }] };
  if (tool.id === 'qwen') return { env: { QWEN_HOME: dir }, home, mounts: [{ src: dir, dst: dir }] };
  if (tool.id === 'copilot') return { env: { COPILOT_HOME: dir }, home, mounts: [{ src: dir, dst: dir }] };
  // Antigravity and Gemini CLI read ~/.gemini: mount only that, under the sandbox home
  return { env: {}, home, mounts: [{ src: dir, dst: path.join(home, path.basename(dir)) }] };
}

// Links (to your plugins, agents, ...) inside a folder that point outside it.
export function linkTargets(dir, { depth = 4, limit = 5000 } = {}) {
  const out = new Set();
  let seen = 0;
  const root = (() => {
    try {
      return fs.realpathSync(dir);
    } catch {
      return null;
    }
  })();
  if (!root) return [];
  const walk = (d, n) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > limit) return;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) {
        try {
          const t = fs.realpathSync(p);
          if (t !== root && !t.startsWith(root + path.sep)) out.add(t);
        } catch {
          /* dangling link */
        }
      } else if (e.isDirectory() && n < depth) walk(p, n + 1);
    }
  };
  walk(dir, 1);
  return [...out];
}

// → [{ src, dst, ro }] without repeats: a folder already inside a writable mount is left out.
export function sandboxMounts({ top, mounts = [], home = null, extra = [] }) {
  const list = [{ src: top, dst: top, ro: false }, ...mounts.map((m) => ({ ro: false, ...m })), { src: PACKAGE_ROOT, dst: PACKAGE_ROOT, ro: true }];
  if (home) list.push({ src: home, dst: home, ro: false });
  for (const m of mounts) for (const t of linkTargets(m.src)) list.push({ src: t, dst: t, ro: true });
  for (const x of extra) {
    const ro = String(x).endsWith(':ro');
    const p = path.resolve(ro ? String(x).slice(0, -3) : String(x));
    list.push({ src: p, dst: p, ro });
  }
  const inside = (p, k) => p === k || p.startsWith(k + path.sep);
  const kept = [];
  for (const m of list.map((x) => ({ ...x, src: path.resolve(x.src), dst: path.resolve(x.dst) })).sort((a, b) => a.dst.length - b.dst.length)) {
    for (const p of [m.src, m.dst]) if (p.includes(':') && process.platform !== 'win32') throw new Error(`${p} cannot be mounted in the sandbox (its path contains ":").`);
    if (kept.some((k) => k.src === k.dst && m.src === m.dst && inside(m.dst, k.dst) && (!k.ro || m.ro))) continue;
    kept.push(m);
  }
  return kept;
}

const pick = (env, keys) => Object.fromEntries(keys.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));

// A command → the container runtime command that runs it in the sandbox. Variable values go to the
// runtime's environment (-e NAME), never into its arguments; only HOME (a path) is given inline.
export function wrapForSandbox({ command, args = [], cwd, env = {}, top, accountDir = null, home = null, mounts = null, name, cfg = SANDBOX_DEFAULTS, platform = process.platform, interactive = false, uid = process.getuid?.(), gid = process.getgid?.(), hostEnv = process.env }) {
  const theHome = home ?? (accountDir ? path.join(accountDir, '.sandbox-home') : path.join(top, '.gathercode', 'sandbox-home'));
  try {
    fs.mkdirSync(theHome, { recursive: true });
  } catch {
    /* the runtime creates it */
  }
  const all = sandboxMounts({ top, mounts: mounts ?? (accountDir ? [{ src: accountDir, dst: accountDir }] : []), home: theHome, extra: cfg.mounts ?? [] });
  const inner = { ...pick(hostEnv, [...PASS_ENV, ...(cfg.env ?? [])]), ...env };
  delete inner.HOME;
  const run = command === process.execPath ? 'node' : path.isAbsolute(command) ? path.basename(command) : command;
  const a = ['run', '--rm', interactive ? '-it' : '-i', '--init', '--name', name];
  if (platform === 'linux') {
    a.push('--network', 'host');
    if (uid != null && gid != null) a.push('--user', `${uid}:${gid}`);
  }
  a.push('-w', cwd);
  for (const m of all) a.push('-v', `${m.src}:${m.dst}${m.ro ? ':ro' : ''}`);
  a.push('-e', `HOME=${theHome}`);
  for (const k of Object.keys(inner)) a.push('-e', k);
  // the CLI is the entrypoint: an image's own (node's runs `node agy` when agy is missing) stays out of it
  a.push('--entrypoint', run, cfg.image ?? SANDBOX_DEFAULTS.image, ...args);
  return { command: cfg.runtime ?? 'docker', args: a, env: { ...pick(hostEnv, RUNTIME_ENV), ...inner }, cleanup: () => removeContainer(cfg.runtime ?? 'docker', name, hostEnv) };
}

// A turn that was killed may leave its container: remove it (quietly; usually gone already with --rm).
export function removeContainer(runtime, name, hostEnv = process.env) {
  try {
    const c = spawn(runtime, ['rm', '-f', name], { stdio: 'ignore', env: pick(hostEnv, RUNTIME_ENV), windowsHide: true });
    c.on('error', () => {});
    c.unref();
  } catch {
    /* nothing to clean */
  }
}

// The bridge URL as the container reaches it.
// The name containers reach the team bridge by; null when that is 127.0.0.1 (Linux: host network).
export function sandboxHostName(cfg = SANDBOX_DEFAULTS, platform = process.platform) {
  const host = cfg.host ?? (platform === 'linux' ? null : 'host.docker.internal');
  return host === '127.0.0.1' || host === 'localhost' ? null : host;
}

export function bridgeUrlInSandbox(url, hostName) {
  return hostName ? url.replace('127.0.0.1', hostName) : url;
}

// → null when the runtime and image are there, else what to do.
export function sandboxReady(cfg = SANDBOX_DEFAULTS, { env = process.env } = {}) {
  const problem = sandboxProblem();
  if (problem) return problem;
  const rt = cfg.runtime ?? 'docker';
  const r = spawnSync(rt, ['image', 'inspect', cfg.image ?? SANDBOX_DEFAULTS.image], { stdio: 'ignore', env, timeout: 30_000 });
  if (r.error) return `The sandbox needs ${rt}, which was not found (${r.error.code ?? r.error.message}). Install Docker, or set sandbox.runtime in config.json.`;
  if (r.status !== 0) return `The sandbox image ${cfg.image} is not there yet. Build it with: gathercode sandbox build (or set sandbox.image to an image of your own).`;
  return null;
}

const PROXY_ENV = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'];

// gathercode sandbox build. Proxy settings go in by name (their values stay out of the arguments and
// the image); on Linux the build uses your network, as the members do, so a proxy on 127.0.0.1 works.
export function buildImage(cfg = SANDBOX_DEFAULTS, { log = console.log, env = process.env, platform = process.platform } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gathercode-sandbox-'));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), DOCKERFILE(cfg.base ?? SANDBOX_DEFAULTS.base));
  log(`Building ${cfg.image} from ${cfg.base} (git, Claude Code, Codex, OpenCode, Gemini CLI, Qwen Code, Copilot CLI, Amp)…`);
  const args = ['build', ...(platform === 'linux' ? ['--network', 'host'] : []), ...PROXY_ENV.filter((k) => env[k]).flatMap((k) => ['--build-arg', k]), '-t', cfg.image, dir];
  const r = spawnSync(cfg.runtime ?? 'docker', args, { stdio: 'inherit', env });
  fs.rmSync(dir, { recursive: true, force: true });
  return r.status === 0;
}

// Which tool CLIs the image has. → { ok, have: [], error? }
export function imageTools(cfg = SANDBOX_DEFAULTS, tools = ['claude', 'codex', 'opencode', 'agy'], { env = process.env } = {}) {
  const script = [...tools.map((t) => `command -v ${t} >/dev/null 2>&1 && echo ${t}`), 'true'].join('; ');
  const r = spawnSync(cfg.runtime ?? 'docker', ['run', '--rm', '--entrypoint', 'sh', cfg.image, '-c', script], { encoding: 'utf8', env, timeout: 120_000 });
  if (r.error || r.status !== 0) return { ok: false, have: [], error: (r.stderr || r.error?.message || '').trim() };
  return { ok: true, have: r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) };
}

// gathercode doctor / sandbox check: is the image there, with a CLI for each tool you use?
// → [{ level, label, detail, fix? }]
export function sandboxChecks(cfg = SANDBOX_DEFAULTS, tools = [], { env = process.env, labels = {} } = {}) {
  const problem = sandboxReady(cfg, { env });
  if (problem) return [{ level: 'fail', label: 'Image', detail: `${cfg.image} is not usable`, fix: problem }];
  const r = imageTools(cfg, tools, { env });
  if (!r.ok) return [{ level: 'fail', label: 'Image', detail: `${cfg.image} did not start${r.error ? `: ${r.error.split('\n').pop()}` : ''}`, fix: `Check that ${cfg.runtime} can run containers (${cfg.runtime} info), then: gathercode sandbox build` }];
  const items = [{ level: 'ok', label: 'Image', detail: cfg.image }];
  for (const t of tools) {
    const label = labels[t] ?? t;
    if (r.have.includes(t)) items.push({ level: 'ok', label, detail: `in ${cfg.image}` });
    else items.push({ level: 'fail', label, detail: `not in ${cfg.image}`, fix: t === 'agy' ? 'The default image has no Antigravity CLI. Use an image of your own with agy in it (sandbox.image in ~/.gathercode/config.json), or leave agy members out of sandboxed runs.' : `Rebuild the image (gathercode sandbox build), or add ${t} to your own image.` });
  }
  return items;
}
