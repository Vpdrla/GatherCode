import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Injector } from '../src/workspace/inject.js';
import { commitAll, mergeBranch, diffAgainst, git } from '../src/workspace/git.js';
import { prepareMemberWorkspaces, createIntegration } from '../src/workspace/setup.js';
import { tmpDir, makeRepo, sh } from './helpers.js';

test('injector restores tracked file and removes new file', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, '.agents'));
  fs.writeFileSync(path.join(dir, '.agents', 'mcp_config.json'), '{"mcpServers":{"mine":{}}}');
  const inj = new Injector(dir);
  await inj.put('.agents/mcp_config.json', (orig) => {
    const o = JSON.parse(orig);
    o.mcpServers.gathercode = { command: 'node' };
    return JSON.stringify(o);
  });
  await inj.put('.agents/rules/gathercode.md', 'RULE');
  await inj.put('.agents/mcp_config.json', (orig) => JSON.stringify({ ...JSON.parse(orig), again: true }));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.agents/mcp_config.json'), 'utf8')), { mcpServers: { mine: {} }, again: true });
  await inj.restoreAll();
  assert.equal(fs.readFileSync(path.join(dir, '.agents/mcp_config.json'), 'utf8'), '{"mcpServers":{"mine":{}}}');
  assert.equal(fs.existsSync(path.join(dir, '.agents/rules/gathercode.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.agents/rules')), false);
  await inj.reapply();
  assert.equal(fs.readFileSync(path.join(dir, '.agents/rules/gathercode.md'), 'utf8'), 'RULE');
  assert.deepEqual(inj.paths(), ['.agents/mcp_config.json', '.agents/rules/gathercode.md']);
});

test('commitAll never commits injected files', async () => {
  const dir = makeRepo();
  const inj = new Injector(dir);
  await inj.put('.claude/skills/x/SKILL.md', 'skill');
  await inj.put('README.md', () => '# injected\n');
  fs.writeFileSync(path.join(dir, 'work.txt'), 'real work');
  assert.equal(await commitAll(dir, 'gc: work', inj), true);
  const files = sh(dir, 'show', '--name-only', '--pretty=format:', 'HEAD').split('\n').filter(Boolean);
  assert.deepEqual(files, ['work.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), '# injected\n');
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/x/SKILL.md')), true);
  assert.equal(await commitAll(dir, 'gc: nothing', inj), false);
});

test('prepareMemberWorkspaces creates a worktree per member on its own branch', async () => {
  const root = makeRepo(path.join(tmpDir(), 'Arbeitsbereich ü dir'));
  fs.writeFileSync(path.join(root, 'dirty.txt'), 'x');
  const names = ['claude-a', 'gem-1', 'zoë'];
  const ws = await prepareMemberWorkspaces({ root, sessionId: 's1', names });
  assert.equal(ws.mode, 'git');
  for (const name of names) {
    assert.ok(fs.existsSync(path.join(ws.dirs[name], 'README.md')));
    assert.equal(sh(ws.dirs[name], 'rev-parse', '--abbrev-ref', 'HEAD'), `gathercode/s1/${name}`);
    assert.equal(ws.branches[name], `gathercode/s1/${name}`);
  }
  assert.equal(new Set(Object.values(ws.dirs)).size, 3);
  assert.notEqual(ws.injectors['claude-a'], ws.injectors['gem-1']);
  assert.ok(ws.warnings.some((w) => /Uncommitted/.test(w)));
  const exclude = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\.gathercode\/$/m);
  assert.equal(sh(root, 'status', '--porcelain'), '?? dirty.txt');
  const integ = await createIntegration(ws);
  assert.equal(sh(integ.dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'gathercode/s1/integration');
});

test('member worktrees are right when the workspace is reached through a symlink or another spelling of its path', async () => {
  // macOS temp folders live behind /var -> /private/var; Windows may hand out 8.3 short names.
  const repo = makeRepo(path.join(tmpDir(), 'real repo'));
  fs.mkdirSync(path.join(repo, 'sub'));
  fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'a');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'sub');
  const link = path.join(tmpDir(), 'via link');
  fs.symlinkSync(repo, link, 'dir');
  for (const [root, rel] of [[link, ''], [path.join(link, 'sub'), 'sub']]) {
    const ws = await prepareMemberWorkspaces({ root, sessionId: `l${rel || 'top'}`, names: ['m1'] });
    // .native also expands Windows 8.3 short names (RUNNER~1), so both sides compare in one spelling
    const real = (p) => fs.realpathSync.native(p);
    const wt = path.join(real(repo), '.gathercode', 'worktrees', ws.sessionId, 'm1');
    assert.equal(real(ws.dirs.m1), real(path.join(wt, rel)), `member folder for ${root}`);
    assert.equal(ws.rel.split(path.sep).join('/'), rel);
  }
});

test('empty repo falls back to shared mode', async () => {
  const root = tmpDir();
  sh(root, 'init', '-q');
  const ws = await prepareMemberWorkspaces({ root, sessionId: 's2', names: ['a', 'b'] });
  assert.equal(ws.mode, 'shared');
  assert.equal(ws.dirs.a, root);
  assert.equal(ws.dirs.b, root);
  assert.equal(ws.injectors.a, ws.injectors.b);
  assert.ok(ws.warnings.length > 0);
  const plain = await prepareMemberWorkspaces({ root: tmpDir(), sessionId: 's3', names: ['a'] });
  assert.equal(plain.mode, 'shared');
});

test('mergeBranch reports conflicting paths', async () => {
  const root = makeRepo();
  sh(root, 'checkout', '-q', '-b', 'a');
  fs.writeFileSync(path.join(root, 'README.md'), 'A\n');
  sh(root, 'commit', '-qam', 'a');
  sh(root, 'checkout', '-q', 'main');
  sh(root, 'checkout', '-q', '-b', 'b');
  fs.writeFileSync(path.join(root, 'README.md'), 'B\n');
  sh(root, 'commit', '-qam', 'b');
  sh(root, 'checkout', '-q', 'main');
  assert.deepEqual(await mergeBranch(root, 'a'), { ok: true, conflicts: [] });
  const r = await mergeBranch(root, 'b');
  assert.equal(r.ok, false);
  assert.deepEqual(r.conflicts, ['README.md']);
});

test('diffAgainst lists committed and untracked changes, excluding given paths', async () => {
  const root = makeRepo();
  const base = (await git(['rev-parse', 'HEAD'], root)).stdout.trim();
  fs.writeFileSync(path.join(root, 'README.md'), '# changed\n');
  fs.writeFileSync(path.join(root, 'new.txt'), 'n');
  fs.mkdirSync(path.join(root, '.agents'));
  fs.writeFileSync(path.join(root, '.agents', 'x.md'), 'inj');
  const d = await diffAgainst(root, base, { exclude: ['.agents/x.md'] });
  assert.match(d, /README\.md/);
  assert.match(d, /new\.txt/);
  assert.match(d, /# changed/);
  assert.doesNotMatch(d, /\.agents\/x\.md/);
  const short = await diffAgainst(root, base, { maxChars: 50 });
  assert.ok(short.length < 120);
});
