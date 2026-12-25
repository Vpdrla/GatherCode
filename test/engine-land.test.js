// Landing the work: no conflict markers in commits, /diff, and pull requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEngine, diag } from './team-helpers.js';
import { sh, tmpDir } from './helpers.js';
import { parseInput, runCommand } from '../src/tui/commands.js';
import { validateTeam } from '../src/team/config.js';

const run = (opts = {}) => makeEngine({ ...opts, team: { approvePlan: false, lead: 'cl', ...(opts.team ?? {}) } });
const MARK = /^<{7} |^>{7} /m;
const show = (root, rev) => {
  try {
    return sh(root, 'show', rev);
  } catch {
    return null;
  }
};

async function waitFor(pred, ms = 30000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('integration leaves out a branch whose conflicts were not resolved, instead of committing markers', async () => {
  const { engine, hub, root } = run({ env: { FAKE_SHARED: '1', FAKE_NO_FINAL_TASK: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const fin = hub.of('final')[0];
    assert.deepEqual(fin.unmerged.map((u) => u.member).sort(), ['ag', 'cx']);
    assert.deepEqual(fin.unmerged[0].files, ['shared.md']);
    const shared = show(root, `${fin.branch}:shared.md`);
    assert.ok(shared && !MARK.test(shared), `no markers on the integration branch: ${shared}`);
    assert.match(fin.report, /## Not integrated[\s\S]*git merge gathercode\/s1\/ag/);
    assert.ok(hub.of('warning').some((w) => /not integrated/i.test(w.text)));
  } finally {
    await engine.close();
  }
});

test('a resolved integration conflict is committed', async () => {
  const { engine, hub, root } = run({ env: { FAKE_SHARED: '1', FAKE_NO_FINAL_TASK: '1', FAKE_RESOLVE: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const fin = hub.of('final')[0];
    assert.deepEqual(fin.unmerged, []);
    assert.ok(!MARK.test(show(root, `${fin.branch}:shared.md`)));
    for (const f of ['cl-t1.md', 'ag-t2.md', 'cx-t3.md']) assert.ok(show(root, `${fin.branch}:${f}`) !== null, f);
  } finally {
    await engine.close();
  }
});

test('conflict markers a member leaves behind are never committed', async () => {
  const { engine, hub, root } = run({ env: { FAKE_SHARED: '1', FAKE_KEEP_MARKERS: 'cl' } });
  const started = engine.start();
  try {
    await waitFor(() => hub.of('warning').some((w) => /conflict markers/.test(w.text)));
    const t4 = engine.board.tasks.at(-1);
    assert.notEqual(t4.status, 'done');
    const log = sh(root, 'log', '-p', engine.ws.branches.cl);
    assert.ok(!MARK.test(log), 'no markers in cl\'s commits');
  } finally {
    engine.stop();
    await started;
    await engine.close();
  }
});

test('diff shows what a member or a task\'s owner changed', async () => {
  const { engine, hub } = run();
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.match(await engine.diff('cx'), /cx-t3\.md/);
    assert.match(await engine.diff('t2'), /ag-t2\.md/);
    assert.match(await engine.diff('nobody'), /No member or task named nobody/);
  } finally {
    await engine.close();
  }
  assert.deepEqual(runCommand(parseInput('/diff t1', []), {}).action, { type: 'diff', target: 't1' });
  assert.deepEqual(runCommand(parseInput('/diff', []), {}).action, { type: 'diff', target: 'result' });
});

test('pr is checked in team.json', () => {
  const members = [{ name: 'a', tool: 'claude', accounts: ['x'] }];
  const accounts = { get: () => ({ tool: 'claude' }), list: () => [{ tool: 'claude', name: 'x' }] };
  for (const pr of [false, true, 'draft']) assert.equal(validateTeam({ members, pr }, { accounts }).ok, true, String(pr));
  assert.match(validateTeam({ members, pr: 'yes' }, { accounts }).errors.join(), /pr must be true, false or "draft"/);
});

// A stand-in for the gh CLI: records its arguments and the body, prints a PR URL.
function fakeGh() {
  const dir = tmpDir('gc-gh-');
  const script = path.join(dir, 'gh.mjs');
  const log = path.join(dir, 'calls.json');
  fs.writeFileSync(
    script,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const i = args.indexOf('--body-file');
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, body: i >= 0 ? fs.readFileSync(args[i + 1], 'utf8') : null, cwd: process.cwd() }));
console.log('https://github.com/acme/app/pull/7');
`,
  );
  return { cfg: { command: process.execPath, prefixArgs: [script] }, calls: () => JSON.parse(fs.readFileSync(log, 'utf8')) };
}

test('pr: true pushes the integration branch and opens a pull request with gh', async () => {
  const origin = tmpDir('gc-origin-');
  sh(origin, 'init', '-q', '--bare');
  const gh = fakeGh();
  const { engine, hub, root } = run({ team: { pr: 'draft', crossReview: true }, gh: gh.cfg });
  sh(root, 'remote', 'add', 'origin', origin);
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const fin = hub.of('final')[0];
    assert.equal(fin.prUrl, 'https://github.com/acme/app/pull/7');
    assert.ok(sh(origin, 'rev-parse', '--verify', fin.branch).trim(), 'integration branch pushed');
    const c = gh.calls();
    assert.deepEqual(c.args.slice(0, 2), ['pr', 'create']);
    for (const [flag, value] of [['--head', fin.branch], ['--base', 'main']]) assert.equal(c.args[c.args.indexOf(flag) + 1], value, flag);
    assert.ok(c.args.includes('--draft'));
    assert.match(c.args[c.args.indexOf('--title') + 1], /Add a login page/);
    assert.match(c.body, /t1 .*\(cl\)/);
    assert.match(c.body, /## Checks/);
    assert.ok(hub.of('pr').some((e) => e.url === fin.prUrl));
  } finally {
    await engine.close();
  }
});

test('without a remote, pr: true explains instead of failing the run', async () => {
  const gh = fakeGh();
  const { engine, hub } = run({ team: { pr: true }, gh: gh.cfg });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.equal(hub.of('final')[0].prUrl ?? null, null);
    assert.ok(hub.of('warning').some((w) => /no git remote "origin"/.test(w.text)), diag(hub));
  } finally {
    await engine.close();
  }
});
