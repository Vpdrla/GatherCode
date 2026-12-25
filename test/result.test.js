// A run's result: bringing it into your branch (/merge, gathercode merge) and removing what old runs left
// behind (gathercode clean). Both work on your repository, so what they must not do matters most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeEngine, diag } from './team-helpers.js';
import { ROOT, sh, tmpDir } from './helpers.js';
import { mergeSession, cleanSessions } from '../src/workspace/result.js';
import { loadState } from '../src/team/state.js';
import { TeamEngine } from '../src/team/engine.js';

const TEAM = { planning: 'quick', approvePlan: false };
const run = async (opts = {}) => {
  const r = makeEngine({ team: TEAM, ...opts });
  await r.engine.start();
  assert.equal(r.engine.state.phase, 'done', diag(r.hub));
  return r;
};
const branches = (root) => sh(root, 'branch', '--list', 'gathercode/*', '--format=%(refname:short)').split('\n').filter(Boolean);
const worktrees = (root) => sh(root, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length - 1;
const commit = (root, file, text, msg = 'mine') => {
  fs.writeFileSync(path.join(root, file), text);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', msg);
};

test('/merge brings the result into the branch you are on', async () => {
  const { engine, hub, root } = await run();
  try {
    assert.ok(!fs.existsSync(path.join(root, 'cl-t1.md')));
    const r = await engine.mergeResult();
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /is now in main/);
    assert.match(fs.readFileSync(path.join(root, 'cl-t1.md'), 'utf8'), /Written by cl/);
    assert.match(sh(root, 'log', '-1', '--format=%s'), /^GatherCode: Add a login page/);
    assert.equal(sh(root, 'status', '--porcelain'), '');
    assert.equal(hub.of('merged').length, 1);
    assert.match((await engine.mergeResult()).text, /already in main/);
  } finally {
    await engine.close();
  }
});

test('/merge squash makes one commit of it', async () => {
  const { engine, root } = await run();
  try {
    const before = Number(sh(root, 'rev-list', '--count', 'HEAD'));
    const r = await engine.mergeResult({ squash: true });
    assert.equal(r.ok, true, r.text);
    assert.equal(Number(sh(root, 'rev-list', '--count', 'HEAD')), before + 1);
    assert.ok(fs.existsSync(path.join(root, 'cl-t1.md')));
    assert.match((await engine.mergeResult({ squash: true })).text, /already in main/);
  } finally {
    await engine.close();
  }
});

for (const squash of [false, true]) {
  test(`/merge${squash ? ' squash' : ''} with a conflict changes nothing and says where`, async () => {
    const { engine, root } = await run();
    try {
      commit(root, 'cl-t1.md', 'my own version\n');
      const head = sh(root, 'rev-parse', 'HEAD');
      const r = await engine.mergeResult({ squash });
      assert.equal(r.ok, false);
      assert.match(r.text, /cl-t1\.md/);
      assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
      assert.equal(sh(root, 'status', '--porcelain'), '', 'no half-done merge is left');
      // git on Windows (core.autocrlf) writes CRLF when it puts a file back; to git that is no change
      assert.equal(fs.readFileSync(path.join(root, 'cl-t1.md'), 'utf8').replace(/\r\n/g, '\n'), 'my own version\n');
    } finally {
      await engine.close();
    }
  });
}

test('/merge leaves uncommitted work alone', async () => {
  const { engine, root } = await run();
  try {
    fs.writeFileSync(path.join(root, 'README.md'), '# half done\n');
    let r = await engine.mergeResult();
    assert.equal(r.ok, false);
    assert.match(r.text, /uncommitted[\s\S]*README\.md/i);
    assert.equal(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), '# half done\n');
    sh(root, 'checkout', '-q', '--', 'README.md');
    // a new file of yours that the result also has: git refuses, nothing is overwritten
    fs.writeFileSync(path.join(root, 'cl-t1.md'), 'my notes\n');
    r = await engine.mergeResult();
    assert.equal(r.ok, false);
    assert.match(r.text, /cl-t1\.md/);
    assert.equal(fs.readFileSync(path.join(root, 'cl-t1.md'), 'utf8'), 'my notes\n');
  } finally {
    await engine.close();
  }
});

test('/merge before there is a result, and without git, says so', async () => {
  const a = makeEngine({ team: { ...TEAM, approvePlan: true } });
  const b = await run({ root: tmpDir('gc-plain-') });
  try {
    await a.engine.start();
    assert.match((await a.engine.mergeResult()).text, /no result yet/i);
    assert.match((await b.engine.mergeResult()).text, /already in your folder/i);
    assert.match(await a.engine.diff('result'), /no result yet/i);
  } finally {
    await a.engine.close();
    await b.engine.close();
  }
});

test('/diff without a name shows what /merge would bring', async () => {
  const { engine } = await run();
  try {
    const d = await engine.diff('result');
    assert.match(d, /cl-t1\.md/);
    assert.match(d, /ag-t2\.md/);
  } finally {
    await engine.close();
  }
});

test('the team goes on after a merge, squashed or not', async () => {
  for (const squash of [false, true]) {
    const { engine, hub, root } = await run();
    try {
      await engine.mergeResult({ squash });
      engine.userMessage('more');
      while (hub.of('final').length < 2) await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(hub.of('warning').filter((w) => /conflict/i.test(w.text)), []);
      const r = await engine.mergeResult({ squash });
      assert.equal(r.ok, true, r.text);
      assert.match(fs.readFileSync(path.join(root, 'cl-t1.md'), 'utf8'), /Written by cl\.[\s\S]*Written by cl\./);
    } finally {
      await engine.close();
    }
  }
});

test('clean removes a session whose result is in your branch, and keeps the others with the reason', async () => {
  const one = await run();
  const { root } = one;
  await one.engine.close();
  const two = await run({ root, id: 's2' });
  await two.engine.close();
  const three = makeEngine({ root, id: 's3', team: { ...TEAM, approvePlan: true } }); // stopped halfway
  await three.engine.start();
  await three.engine.close();

  let r = await cleanSessions(root);
  assert.deepEqual(r.removed, []);
  assert.match(r.kept.find((k) => k.id === 's1').why, /not in main yet[\s\S]*gathercode merge s1/);
  assert.match(r.kept.find((k) => k.id === 's3').why, /not finished[\s\S]*--resume s3/);

  assert.equal((await mergeSession(root, 's1')).ok, true);
  const had = branches(root).length;
  assert.deepEqual((await cleanSessions(root, { dryRun: true })).removed.map((x) => x.id), ['s1']);
  assert.equal(branches(root).length, had, 'a dry run removes nothing');
  r = await cleanSessions(root);
  assert.deepEqual(r.removed.map((x) => x.id), ['s1']);
  assert.ok(!branches(root).some((b) => b.startsWith('gathercode/s1/')));
  assert.ok(!fs.existsSync(path.join(root, '.gathercode', 'worktrees', 's1')));
  assert.ok(branches(root).some((b) => b.startsWith('gathercode/s2/')), 'the one that is not merged is untouched');
  assert.ok(fs.existsSync(path.join(root, '.gathercode', 'sessions', 's1', 'REPORT.md')), 'the report stays');
  assert.ok(fs.existsSync(path.join(root, 'cl-t1.md')), 'and so does the merged work');

  // a cleaned session cannot go on, and says why
  const again = await TeamEngine.resume({ root, sessionId: 's1', accounts: one.accounts, hub: one.hub, tools: one.engine.toolCfgs });
  assert.equal(again.state.phase, 'error');
  assert.match(again.state.error, /cleaned/);
  await again.close();
});

test('clean: squashed counts as merged; work that is only on a session branch needs --force', async () => {
  const { engine, root } = await run({ compare: true });
  await engine.close();
  assert.equal((await mergeSession(root, 's1', { squash: true })).ok, true);
  let r = await cleanSessions(root);
  assert.deepEqual(r.removed, []);
  assert.match(r.kept[0].why, /only on[\s\S]*gathercode\/s1\/(cl|ag|cx)[\s\S]*--force/);
  r = await cleanSessions(root, { id: 's1', force: true });
  assert.deepEqual(r.removed.map((x) => x.id), ['s1']);
  assert.deepEqual(branches(root), []);
  assert.equal(worktrees(root), 0);
});

test('clean never touches a session that is open, uncommitted files, or branches that are not its own', async () => {
  const { engine, root } = await run();
  await engine.mergeResult();
  sh(root, 'branch', 'gathercode/notes');
  sh(root, 'branch', 'my-work');
  let r = await cleanSessions(root, { id: 's1', force: true });
  assert.deepEqual(r.removed, [], 'even with --force');
  assert.match(r.kept[0].why, /open/);
  await engine.close();
  const wt = path.join(root, '.gathercode', 'worktrees', 's1', 'cl');
  fs.writeFileSync(path.join(wt, 'unsaved.md'), 'x');
  r = await cleanSessions(root);
  assert.match(r.kept[0].why, /uncommitted[\s\S]*cl/);
  fs.rmSync(path.join(wt, 'unsaved.md'));
  r = await cleanSessions(root);
  assert.deepEqual(r.removed.map((x) => x.id), ['s1']);
  assert.deepEqual(sh(root, 'branch', '--format=%(refname:short)').split('\n').sort(), ['gathercode/notes', 'main', 'my-work']);
  assert.match((await cleanSessions(root, { id: 'nope' })).kept[0].why, /No such session/);
});

test('gathercode merge and gathercode clean on the command line', async () => {
  const { engine, root } = await run();
  await engine.close();
  const gc = (...args) => execFileSync(process.execPath, [path.join(ROOT, 'bin', 'gathercode.js'), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, GATHERCODE_HOME: tmpDir() } });
  assert.match(gc('clean'), /Kept s1[\s\S]*not in main yet/);
  assert.match(gc('merge', '--squash'), /is now in main/);
  assert.equal(loadState(root, 's1').merged.into, 'main');
  assert.match(gc('clean', '--dry-run'), /Would remove s1/);
  assert.match(gc('clean'), /Removed s1/);
  assert.match(gc('clean'), /Nothing to clean/);
  assert.match(gc('sessions'), /s1.*cleaned/);
});
