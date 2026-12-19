// --sandbox: members (and the gate) run in a container that sees only the project and the account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { wrapForSandbox, sandboxMounts, sandboxProblem, sandboxAccount, buildImage, sandboxHostName, bridgeUrlInSandbox, SANDBOX_DEFAULTS, PACKAGE_ROOT } from '../src/sandbox.js';
import { getTool } from '../src/tools/index.js';
import { probeCli } from '../src/probe.js';
import { validateTeam, TEAM_DEFAULTS } from '../src/team/config.js';
import { loadConfig } from '../src/config.js';
import { makeEngine, diag } from './team-helpers.js';
import { AccountStore } from '../src/accounts.js';
import { runDoctor } from '../src/doctor.js';
import { ROOT, tmpDir, sh, makeRepo } from './helpers.js';

const WIN = process.platform === 'win32';

test('a CLI run becomes a docker run with the same paths, and secrets stay out of the arguments', () => {
  const top = tmpDir('gc-top-');
  const acctDir = tmpDir('gc-acct-');
  const w = wrapForSandbox({
    command: process.execPath,
    args: ['cli.js', '--flag'],
    cwd: path.join(top, 'wt'),
    env: { CLAUDE_CONFIG_DIR: acctDir, GC_TOKEN: 's3cret', GC_MEMBER: 'cl' },
    top,
    accountDir: acctDir,
    name: 'gc-s1-cl-1',
    cfg: { ...SANDBOX_DEFAULTS, env: ['MY_KEY'] },
    platform: 'linux',
    uid: 1000,
    gid: 1000,
    hostEnv: { PATH: '/usr/bin', HOME: '/home/me', ANTHROPIC_API_KEY: 'sk-1', MY_KEY: 'k', SECRET_OTHER: 'nope' },
  });
  assert.equal(w.command, 'docker');
  const a = w.args;
  assert.deepEqual(a.slice(0, 6), ['run', '--rm', '-i', '--init', '--name', 'gc-s1-cl-1']);
  assert.deepEqual(a.slice(a.indexOf('--network'), a.indexOf('--network') + 2), ['--network', 'host']);
  assert.deepEqual(a.slice(a.indexOf('--user'), a.indexOf('--user') + 2), ['--user', '1000:1000']);
  assert.equal(a[a.indexOf('-w') + 1], path.join(top, 'wt'));
  assert.ok(a.includes(`${top}:${top}`), 'the project at the same path');
  assert.ok(a.includes(`${acctDir}:${acctDir}`), 'the account folder');
  assert.ok(a.includes(`${PACKAGE_ROOT}:${PACKAGE_ROOT}:ro`), 'GatherCode itself, read-only');
  const tail = a.slice(a.indexOf('--entrypoint'));
  assert.deepEqual(tail, ['--entrypoint', 'node', SANDBOX_DEFAULTS.image, 'cli.js', '--flag'], 'the CLI is the entrypoint (the image\'s own is not used), and the host node path becomes node');
  const named = a.filter((x, i) => a[i - 1] === '-e');
  for (const k of ['CLAUDE_CONFIG_DIR', 'GC_TOKEN', 'GC_MEMBER', 'ANTHROPIC_API_KEY', 'MY_KEY']) assert.ok(named.includes(k), k);
  assert.ok(named.includes(`HOME=${path.join(acctDir, '.sandbox-home')}`), 'a writable home inside the account folder');
  assert.ok(!named.includes('SECRET_OTHER'), 'only known or listed variables go in');
  assert.ok(!a.join(' ').includes('s3cret') && !a.join(' ').includes('sk-1'), 'values never in the arguments');
  assert.equal(w.env.GC_TOKEN, 's3cret');
  assert.equal(w.env.ANTHROPIC_API_KEY, 'sk-1');
  assert.equal(w.env.HOME, '/home/me', 'the docker CLI itself keeps your home (its own settings)');
  assert.equal(w.env.PATH, '/usr/bin', 'and your PATH');
  const mac = wrapForSandbox({ command: 'claude', args: [], cwd: top, env: {}, top, name: 'n', cfg: SANDBOX_DEFAULTS, platform: 'darwin', hostEnv: {} });
  assert.ok(!mac.args.includes('--network') && !mac.args.includes('--user'));
  const tty = wrapForSandbox({ command: 'claude', args: [], cwd: top, env: {}, top, name: 'n', cfg: SANDBOX_DEFAULTS, platform: 'linux', interactive: true, hostEnv: {} });
  assert.ok(tty.args.includes('-it'));
  assert.match(sandboxProblem('win32'), /WSL/);
  assert.equal(sandboxProblem('linux'), null);
});

test('containers reach the team at 127.0.0.1 on Linux, at host.docker.internal elsewhere, or where you say', () => {
  const url = 'http://127.0.0.1:4100';
  assert.equal(sandboxHostName(SANDBOX_DEFAULTS, 'linux'), null);
  assert.equal(sandboxHostName(SANDBOX_DEFAULTS, 'darwin'), 'host.docker.internal');
  assert.equal(sandboxHostName({ ...SANDBOX_DEFAULTS, host: 'host.containers.internal' }, 'darwin'), 'host.containers.internal');
  assert.equal(sandboxHostName({ ...SANDBOX_DEFAULTS, host: '127.0.0.1' }, 'darwin'), null);
  assert.equal(bridgeUrlInSandbox(url, null), url);
  assert.equal(bridgeUrlInSandbox(url, 'host.docker.internal'), 'http://host.docker.internal:4100');
});

test('a CLI that is not in the image counts as not installed', { skip: WIN && 'the sandbox is not available on Windows' }, async () => {
  const fake = tmpDir('gc-rt-');
  const rt = path.join(fake, 'docker');
  fs.writeFileSync(rt, `#!/bin/sh\necho 'docker: Error response from daemon: exec: "agy": executable file not found in $PATH' >&2\necho "Run 'docker run --help' for more information" >&2\nexit 127\n`, { mode: 0o755 });
  const wrap = (command, args) => wrapForSandbox({ command, args, cwd: fake, top: fake, name: 'gc-probe', cfg: { ...SANDBOX_DEFAULTS, runtime: rt }, hostEnv: { PATH: process.env.PATH } });
  const c = await probeCli('agy', [], { wrap });
  assert.equal(c.installed, false);
});

test('links in the account folder are mounted read-only where they point; paths are not repeated', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const top = tmpDir('gc-top-');
  const acct = tmpDir('gc-acct-');
  const plugins = tmpDir('gc-plugins-');
  if (!WIN) fs.symlinkSync(plugins, path.join(acct, 'plugins'), 'dir');
  const m = sandboxMounts({ top, mounts: [{ src: path.join(top, 'inside'), dst: path.join(top, 'inside') }], extra: [acct, `${plugins}:ro`] });
  assert.ok(m.some((x) => x.src === top && x.dst === top && !x.ro));
  assert.ok(!m.some((x) => x.src === path.join(top, 'inside')), 'inside the project already');
  assert.ok(m.some((x) => x.src === plugins && x.ro));
  if (!WIN) {
    const n = sandboxMounts({ top, mounts: [{ src: acct, dst: acct }] });
    assert.ok(n.some((x) => x.src === fs.realpathSync(plugins) && x.ro), 'the plugin folder the link points to');
  }
  assert.throws(() => sandboxMounts({ top: '/a:b' }), /cannot be mounted/);
});

test('accounts in the container: their own folder only, never your whole home', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const gcHome = '/home/me/.gathercode';
  const claude = sandboxAccount(getTool('claude'), { system: true, tool: 'claude', name: 'mine', dir: '/home/me/.claude' }, { gcHome });
  assert.deepEqual(claude.env, { CLAUDE_CONFIG_DIR: '/home/me/.claude' });
  assert.equal(claude.home, '/home/me/.gathercode/sandbox-home/claude-mine');
  assert.deepEqual(claude.mounts, [{ src: '/home/me/.claude', dst: '/home/me/.claude' }]);
  assert.deepEqual(sandboxAccount(getTool('codex'), { system: true, tool: 'codex', name: 'm', dir: '/home/me/.codex' }, { gcHome }).env, { CODEX_HOME: '/home/me/.codex' });
  const agy = sandboxAccount(getTool('agy'), { system: true, tool: 'agy', name: 'm', dir: '/home/me/.gemini' }, { gcHome });
  assert.deepEqual(agy.mounts, [{ src: '/home/me/.gemini', dst: '/home/me/.gathercode/sandbox-home/agy-m/.gemini' }], 'only ~/.gemini, under the sandbox home');
  const iso = sandboxAccount(getTool('agy'), { system: false, tool: 'agy', name: 'w', dir: '/acc' }, { gcHome });
  assert.equal(iso.home, '/acc/home');
  assert.equal(iso.env.GIT_CONFIG_GLOBAL, undefined, 'no host paths that are not mounted');
  assert.deepEqual(sandboxAccount(getTool('claude'), { system: false, dir: '/acc' }, { gcHome }), { env: { CLAUDE_CONFIG_DIR: '/acc' }, home: '/acc/.sandbox-home', mounts: [{ src: '/acc', dst: '/acc' }] });
});

test('sandbox is a team setting; the image and extra variables are yours', () => {
  assert.equal(TEAM_DEFAULTS.sandbox, false);
  const members = [{ name: 'a', tool: 'claude', accounts: ['x'] }];
  const accounts = { get: () => ({ tool: 'claude' }), list: () => [{ tool: 'claude', name: 'x' }] };
  assert.equal(validateTeam({ members, sandbox: true }, { accounts }).ok, true);
  assert.match(validateTeam({ members, sandbox: 'yes' }, { accounts }).errors.join(), /sandbox must be true or false/);
  assert.deepEqual(loadConfig({ home: tmpDir(), workspace: tmpDir() }).sandbox, SANDBOX_DEFAULTS);
});

// A docker CLI stand-in (runs the command here, with only the variables a container would get). Its
// "containers" are this machine, so they reach the team at 127.0.0.1 on every platform.
const LOCAL = '127.0.0.1';
function fakeDocker() {
  const dir = tmpDir('gc-docker-');
  const bin = path.join(dir, 'docker');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(bin, `#!/bin/sh\nFAKE_DOCKER_LOG="${log}" exec "${process.execPath}" "${path.join(ROOT, 'test', 'fixtures', 'fake-docker.mjs')}" "$@"\n`, { mode: 0o755 });
  return { bin, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}

test('with sandbox on, every member turn and the gate run through the container runtime', { skip: WIN && 'the sandbox is not available on Windows' }, async () => {
  const d = fakeDocker();
  const gate = `node -e "process.exit(0)"`;
  const { engine, hub, root } = makeEngine({ team: { approvePlan: false, sandbox: true, gate }, sandbox: { ...SANDBOX_DEFAULTS, runtime: d.bin, host: LOCAL } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const runs = d.calls().filter((c) => c.args[0] === 'run');
    for (const m of ['cl', 'ag', 'cx']) assert.ok(runs.some((c) => c.args.some((x) => x.startsWith(`gc-s1-${m}-`))), `${m} ran in the sandbox`);
    assert.ok(runs.some((c) => c.args.includes('sh') && c.args.includes(gate)), 'the gate ran in the sandbox');
    assert.ok(d.calls().some((c) => c.args[0] === 'image' && c.args[1] === 'inspect'), 'the image was checked first');
    assert.ok(runs.some((c) => c.args.includes('--help')), 'the CLIs were probed in the image, not on this machine');
    for (const c of runs) assert.ok(!c.args.join(' ').includes(engine.server?.token ?? 'no-token'), 'the bridge token is not in the arguments');
    const files = sh(root, 'ls-tree', '-r', '--name-only', hub.of('final')[0].branch);
    assert.ok(files.includes('cl-t1.md') && files.includes('cx-t3.md'), files);
  } finally {
    await engine.close();
  }
});

test('stopping the team removes the containers of turns that were still running', { skip: WIN && 'the sandbox is not available on Windows' }, async () => {
  const d = fakeDocker();
  const { engine, hub } = makeEngine({ team: { approvePlan: false, sandbox: true }, sandbox: { ...SANDBOX_DEFAULTS, runtime: d.bin, host: LOCAL }, env: { FAKE_HANG: 'cl:work,ag:work,cx:work' } });
  try {
    const run = engine.start();
    const t0 = Date.now();
    const busy = () => hub.events.filter((e) => e.type === 'text' && e.text === 'Thinking…').length >= 3;
    while (!busy() && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 50));
    assert.ok(busy(), `members at work${diag(hub)}`);
    await new Promise((r) => setTimeout(r, 500));
    const working = d.calls().filter((c) => c.args[0] === 'run').map((c) => c.args[c.args.indexOf('--name') + 1]);
    engine.stop();
    await run;
    const t1 = Date.now();
    const removed = () => d.calls().filter((c) => c.args[0] === 'rm').map((c) => c.args.at(-1));
    while (working.some((n) => !removed().includes(n)) && Date.now() - t1 < 10000) await new Promise((r) => setTimeout(r, 50));
    for (const n of working) assert.ok(removed().includes(n), `${n} removed (removed: ${removed().join(', ')})`);
  } finally {
    await engine.close();
  }
});

test('the image build gets your proxy settings by name and, on Linux, your network', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const d = fakeDocker();
  const env = { ...process.env, HTTPS_PROXY: 'http://user:secret@127.0.0.1:3128', no_proxy: 'localhost' };
  delete env.HTTP_PROXY;
  assert.equal(buildImage({ ...SANDBOX_DEFAULTS, runtime: d.bin }, { env, platform: 'linux', log: () => {} }), true);
  const build = d.calls().find((c) => c.args[0] === 'build');
  const flags = build.args.join(' ');
  assert.match(flags, /--build-arg HTTPS_PROXY\b/);
  assert.match(flags, /--build-arg no_proxy\b/);
  assert.doesNotMatch(flags, /secret|HTTP_PROXY /);
  assert.match(flags, /--network host/);
  assert.ok(build.args.includes('gathercode-sandbox'));
  buildImage({ ...SANDBOX_DEFAULTS, runtime: d.bin }, { env: {}, platform: 'darwin', log: () => {} });
  assert.doesNotMatch(d.calls().filter((c) => c.args[0] === 'build')[1].args.join(' '), /--network|--build-arg/);
});

test('a missing sandbox image stops the run before it starts, saying how to build it', { skip: WIN && 'the sandbox is not available on Windows' }, async () => {
  const d = fakeDocker();
  process.env.FAKE_DOCKER_NO_IMAGE = '1';
  const { engine } = makeEngine({ team: { approvePlan: false, sandbox: true }, sandbox: { ...SANDBOX_DEFAULTS, runtime: d.bin, host: LOCAL } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'error');
    assert.match(st.error, /gathercode sandbox build/);
  } finally {
    delete process.env.FAKE_DOCKER_NO_IMAGE;
    await engine.close();
  }
});

// The real thing, where a Docker daemon is available (CI on Linux, a developer machine).
const IMAGE = process.env.GC_TEST_SANDBOX_IMAGE || 'node:22-bookworm-slim';
const dockerReady = () => {
  if (WIN || process.platform === 'darwin') return false;
  if (spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 20000 }).status !== 0) return false;
  if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0) return true;
  return spawnSync('docker', ['pull', IMAGE], { stdio: 'ignore', timeout: 300000 }).status === 0;
};

test('members really run in Docker: they work in the project and talk to the team, nothing else is visible', { skip: !dockerReady() && 'no Docker daemon or image here' }, async () => {
  const secret = path.join(tmpDir('gc-secret-'), 'token.txt');
  fs.writeFileSync(secret, 'x');
  process.env.GC_TEST_SECRET = 'host-only';
  // The gate runs in a container too: it fails unless the outside world is out of reach.
  const gate = `test -f cl-t1.md -o -f ag-t2.md -o -f cx-t3.md && test ! -e "${secret}" && test -z "$GC_TEST_SECRET" && ! touch "${PACKAGE_ROOT}/gc-probe" 2>/dev/null`;
  const { engine, hub, root } = makeEngine({ team: { approvePlan: false, sandbox: true, crossReview: true, gate }, sandbox: { ...SANDBOX_DEFAULTS, image: IMAGE } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.ok(hub.of('review').length > 0, 'reviews went through the bridge from inside the containers');
    const files = sh(root, 'ls-tree', '-r', '--name-only', hub.of('final')[0].branch);
    for (const f of ['cl-t1.md', 'ag-t2.md', 'cx-t3.md']) assert.ok(files.includes(f), `${f} in ${files}`);
    const owner = fs.statSync(path.join(engine.ws.dirs.cl, 'cl-t1.md')).uid;
    assert.equal(owner, process.getuid(), 'files belong to you, not root');
    assert.ok(hub.of('gate').length >= 3 && hub.of('gate').every((g) => g.ok), JSON.stringify(hub.of('gate')));
  } finally {
    delete process.env.GC_TEST_SECRET;
    fs.rmSync(path.join(PACKAGE_ROOT, 'gc-probe'), { force: true });
    await engine.close();
  }
});

// The command line, as a separate process, with the docker stand-in set in your own config.
const BIN = path.join(ROOT, 'bin', 'gathercode.js');
function cli(args, { home, extraEnv = {} }) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', timeout: 120000, env: { ...process.env, GATHERCODE_HOME: home, FAKE_DELAY: '5', ...extraEnv } });
}
function homeWith(d) {
  const home = tmpDir('gc-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ sandbox: { runtime: d.bin, host: LOCAL } }));
  return home;
}

test('--sandbox runs the whole team in containers from the command line', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const d = fakeDocker();
  const repo = makeRepo(path.join(tmpDir(), 'sandbox repo'));
  const r = cli(['--mock', '--headless', '--sandbox', '-w', repo, 'Build a notes app'], { home: homeWith(d) });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Done/);
  const names = d.calls().filter((c) => c.args[0] === 'run').map((c) => c.args[c.args.indexOf('--name') + 1]);
  assert.ok(names.length >= 3 && names.every((n) => n.startsWith('gc-')), names.join());
});

test('serve --sandbox says at once when the image is missing, instead of failing in the background', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const d = fakeDocker();
  const repo = makeRepo(path.join(tmpDir(), 'sandbox repo'));
  const r = cli(['--mock', '--sandbox', '-w', repo, 'serve', '-d', 'Build a notes app'], { home: homeWith(d), extraEnv: { FAKE_DOCKER_NO_IMAGE: '1' } });
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stderr, /gathercode sandbox build/);
  assert.doesNotMatch(r.stdout, /Running in the background/);
});

test('gathercode sandbox check says whether the image is there and which CLIs it has', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const d = fakeDocker();
  const home = homeWith(d);
  const missing = cli(['sandbox', 'check'], { home, extraEnv: { FAKE_DOCKER_NO_IMAGE: '1' } });
  assert.equal(missing.status, 1, missing.stderr + missing.stdout);
  assert.match(missing.stdout, /gathercode sandbox build/);
  const ok = cli(['sandbox', 'check'], { home });
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.match(ok.stdout, /gathercode-sandbox is ready/);
  assert.ok(d.calls().some((c) => c.args[0] === 'run' && c.args.includes('gathercode-sandbox')));
});

test('account login --sandbox signs in from inside the container, into the account folder only', { skip: WIN && 'the sandbox is not available on Windows' }, () => {
  const d = fakeDocker();
  const home = homeWith(d);
  fs.writeFileSync(path.join(home, 'accounts.json'), JSON.stringify({ accounts: [{ tool: 'claude', name: 'work' }] }));
  const r = cli(['account', 'login', 'claude', 'work', '--sandbox'], { home });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const run = d.calls().find((c) => c.args[0] === 'run');
  assert.ok(run, r.stdout);
  const dir = path.join(home, 'accounts', 'claude-work');
  assert.ok(run.args.includes('-it'), 'interactive');
  assert.ok(run.args.includes(`${dir}:${dir}`), run.args.join(' '));
  assert.ok(run.args.includes('CLAUDE_CONFIG_DIR'), 'the login lands in the account folder');
});

test('doctor checks the sandbox when the team uses it', { skip: WIN && 'the sandbox is not available on Windows' }, async () => {
  const d = fakeDocker();
  const home = tmpDir('gc-home-');
  const accounts = new AccountStore({ home });
  accounts.add('claude', 'A');
  accounts.add('agy', 'B');
  const sandbox = { ...SANDBOX_DEFAULTS, runtime: d.bin, host: LOCAL };
  process.env.FAKE_DOCKER_NO_IMAGE = '1';
  try {
    const r = await runDoctor({ accounts, capabilities: new Map(), only: ['claude', 'agy'], workspace: tmpDir(), sandbox });
    const items = r.items.filter((i) => i.section === 'Sandbox');
    assert.equal(items[0].level, 'fail');
    assert.match(items[0].fix, /gathercode sandbox build/);
  } finally {
    delete process.env.FAKE_DOCKER_NO_IMAGE;
  }
  const bin = tmpDir('gc-bin-');
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  const r = await runDoctor({ accounts, capabilities: new Map(), only: ['claude', 'agy'], workspace: tmpDir(), sandbox, env: { PATH: `${bin}:${process.env.PATH}` } });
  const items = r.items.filter((i) => i.section === 'Sandbox');
  assert.ok(items.some((i) => i.level === 'ok' && /claude/i.test(i.label + i.detail)), JSON.stringify(items));
  assert.ok(items.some((i) => i.level === 'fail' && /agy|Antigravity/i.test(i.label + i.detail)), JSON.stringify(items));
  const host = r.items.find((i) => i.section === 'Tools' && i.label === 'Antigravity');
  assert.notEqual(host.level, 'fail', 'members use the image\'s CLIs, so one missing here is not a problem in itself');
});
