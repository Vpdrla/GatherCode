import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { discoverSkills, snapshotSkills, skillsIndex, formatSkills } from '../src/skills.js';
import { Injector } from '../src/workspace/inject.js';
import { makePrepareTurn } from '../src/team/setup.js';
import { getTool } from '../src/tools/index.js';
import { rulesText } from '../src/team/prompts.js';
import { tmpDir } from './helpers.js';

function skill(dir, name, description = `${name} helper`, extra = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\nDo the ${name} thing.\n`);
  for (const [f, c] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
}

// A home folder with skills in every tool's place, plus Claude Code plugins.
function fakeHome() {
  const home = tmpDir('gc-userhome-');
  skill(path.join(home, '.claude/skills/alpha'), 'alpha', 'from claude');
  skill(path.join(home, '.agents/skills/beta'), 'beta', 'from agents', { 'scripts/run.sh': 'echo hi' });
  skill(path.join(home, '.gemini/config/skills/gem'), 'gem');
  skill(path.join(home, '.config/opencode/skills/alpha'), 'alpha', 'from opencode (shadowed)');
  skill(path.join(home, '.config/opencode/skills/oc'), 'oc');
  skill(path.join(home, '.claude/skills/.system/hidden'), 'hidden');
  fs.mkdirSync(path.join(home, '.claude/skills/not-a-skill'), { recursive: true });
  const plugins = path.join(home, '.claude/plugins');
  const on = path.join(plugins, 'cache/mkt/plug/1.0.0');
  const off = path.join(plugins, 'cache/mkt/off/1.0.0');
  skill(path.join(on, 'skills/gamma'), 'gamma', 'from an enabled plugin');
  skill(path.join(off, 'skills/disabled'), 'disabled');
  skill(path.join(plugins, 'marketplaces/mkt/plugins/never/skills/uninstalled'), 'uninstalled');
  fs.writeFileSync(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'plug@mkt': [{ scope: 'user', installPath: on }], 'off@mkt': [{ scope: 'user', installPath: off }] } }));
  fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'plug@mkt': true, 'off@mkt': false }, env: { SECRET: 'x' } }));
  return home;
}

test('discoverSkills gathers skills from every tool, enabled Claude plugins and the project', () => {
  const home = fakeHome();
  const root = tmpDir();
  skill(path.join(root, '.gathercode/skills/alpha'), 'alpha', 'project override');
  skill(path.join(root, '.claude/skills/proj'), 'proj');
  const found = discoverSkills({ root, home, env: {} });
  const byName = Object.fromEntries(found.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(byName).sort(), ['alpha', 'beta', 'gamma', 'gem', 'oc', 'proj']);
  assert.equal(byName.alpha.description, 'project override');
  assert.equal(byName.alpha.source, 'project');
  assert.equal(byName.beta.source, 'agents');
  assert.equal(byName.gamma.source, 'claude-plugin');
  assert.equal(byName.gem.source, 'antigravity');
  assert.equal(byName.oc.source, 'opencode');
});

test('without an install record, installed plugin copies are scanned but marketplace sources are not', () => {
  const home = tmpDir('gc-userhome-');
  skill(path.join(home, '.claude/plugins/synced/org/tools/skills/synced-skill'), 'synced-skill');
  skill(path.join(home, '.claude/plugins/marketplaces/mkt/plugins/x/skills/catalog-only'), 'catalog-only');
  const names = discoverSkills({ root: tmpDir(), home, env: {} }).map((s) => s.name);
  assert.deepEqual(names, ['synced-skill']);
});

test('skills can be turned off and extra folders added', () => {
  const home = fakeHome();
  const extra = tmpDir();
  skill(path.join(extra, 'team-skill'), 'team-skill');
  const names = discoverSkills({ root: tmpDir(), home, env: {}, extraDirs: [extra], sources: { claudePlugins: false } }).map((s) => s.name);
  assert.ok(names.includes('team-skill'));
  assert.ok(!names.includes('gamma'));
});

test('snapshotSkills copies skills into the session so agents never edit the originals', () => {
  const home = fakeHome();
  const found = discoverSkills({ root: tmpDir(), home, env: {} });
  const dest = path.join(tmpDir(), 'skills');
  const warnings = [];
  const snaps = snapshotSkills(found, dest, { maxBytes: 10_000, warn: (w) => warnings.push(w) });
  const beta = snaps.find((s) => s.name === 'beta');
  assert.equal(fs.readFileSync(path.join(beta.path, 'scripts/run.sh'), 'utf8'), 'echo hi');
  fs.writeFileSync(path.join(beta.path, 'SKILL.md'), 'changed');
  assert.match(fs.readFileSync(path.join(beta.dir, 'SKILL.md'), 'utf8'), /beta thing/);
  skill(path.join(home, '.claude/skills/huge'), 'huge', 'too big', { 'blob.bin': 'x'.repeat(20_000) });
  const again = snapshotSkills(discoverSkills({ root: tmpDir(), home, env: {} }), dest, { maxBytes: 10_000, warn: (w) => warnings.push(w) });
  assert.ok(!again.some((s) => s.name === 'huge'));
  assert.match(warnings.join('\n'), /huge.*too large/);
});

test('Injector.link adds a folder link that restoreAll removes without touching the target', async () => {
  const dir = tmpDir();
  const target = tmpDir();
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'x');
  const inj = new Injector(dir);
  assert.equal(await inj.link('.claude/skills/x', target), true);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/x/SKILL.md'), 'utf8'), 'x');
  await inj.restoreAll();
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/x')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false);
  assert.equal(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'), 'x');
  await inj.reapply();
  assert.ok(fs.existsSync(path.join(dir, '.claude/skills/x/SKILL.md')));
  fs.mkdirSync(path.join(dir, '.agents/skills/mine'), { recursive: true });
  assert.equal(await inj.link('.agents/skills/mine', target), false, "the project's own folder is left alone");
  assert.equal(fs.existsSync(path.join(dir, '.agents/skills/mine/SKILL.md')), false);
});

test('each tool gets the shared skills in its own project skill folder', async () => {
  const home = fakeHome();
  const snaps = snapshotSkills(discoverSkills({ root: tmpDir(), home, env: {} }), path.join(tmpDir(), 'skills'));
  for (const [tool, folder] of [['claude', '.claude/skills'], ['agy', '.agents/skills'], ['codex', '.agents/skills'], ['opencode', '.opencode/skills']]) {
    const dir = tmpDir();
    const ws = { dirs: { m: dir }, injectors: { m: new Injector(dir) } };
    const prepare = makePrepareTurn({ ws, sessionDir: tmpDir(), server: { url: 'http://127.0.0.1:1', token: 't' }, rules: 'R', skills: snaps });
    const acctDir = tmpDir();
    await prepare({ name: 'm', tool: getTool(tool) }, { dir: acctDir });
    for (const name of ['alpha', 'beta', 'gamma']) assert.ok(fs.existsSync(path.join(dir, folder, name, 'SKILL.md')), `${tool}: ${folder}/${name}`);
    await ws.injectors.m.restoreAll();
    assert.equal(fs.existsSync(path.join(dir, folder, 'alpha')), false);
  }
});

test('the team rules list the shared skills', () => {
  const index = skillsIndex([{ name: 'alpha', description: 'does alpha' }, { name: 'beta', description: '' }]);
  assert.match(index, /- alpha: does alpha/);
  assert.match(rulesText({ skills: [{ name: 'alpha', description: 'does alpha' }] }), /Shared skills[\s\S]*- alpha: does alpha/);
  assert.doesNotMatch(rulesText({ skills: [] }), /Shared skills/);
});

test('formatSkills lists skills by where they come from', () => {
  const text = formatSkills([{ name: 'alpha', description: 'a', source: 'claude' }, { name: 'gamma', description: '', source: 'claude-plugin' }, { name: 'p', description: 'x', source: 'project' }]);
  assert.match(text, /This project[\s\S]*p — x/);
  assert.match(text, /Claude Code skills[\s\S]*alpha — a/);
  assert.match(text, /Claude Code plugins[\s\S]*gamma/);
  assert.match(text, /3 skills, shared with every member/);
  assert.match(formatSkills([]), /No skills found/);
});
