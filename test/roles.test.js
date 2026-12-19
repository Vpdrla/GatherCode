// Roles you define: a description and instructions, shared by every member who has the role.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadRoles, BUILTIN_ROLES, roleFile, writeRole, removeRole } from '../src/roles.js';
import { rolesLine, kickoffPrompt, planDraftPrompt, workPrompt, reviewPrompt } from '../src/team/prompts.js';
import { tmpDir, ROOT, makeRepo } from './helpers.js';

const md = (description, body) => `---\ndescription: ${description}\n---\n\n${body}\n`;
function setup() {
  const root = tmpDir('gc-proj-');
  const home = tmpDir('gc-home-');
  fs.mkdirSync(path.join(root, '.gathercode', 'roles'), { recursive: true });
  fs.mkdirSync(path.join(home, 'roles'), { recursive: true });
  fs.writeFileSync(path.join(home, 'roles', 'qa.md'), md('Breaks things on purpose', 'Try empty input, huge input and unicode.'));
  fs.writeFileSync(path.join(home, 'roles', 'Testing.md'), md('My kind of testing', 'Property-based tests first.'));
  fs.writeFileSync(path.join(root, '.gathercode', 'roles', 'qa.md'), md('This project\'s QA', 'Run ./scripts/smoke.sh after every change.'));
  return { root, home };
}

test('roles come built in, from you and from the project; the nearest one wins', () => {
  const { root, home } = setup();
  const roles = loadRoles({ root, home });
  for (const r of Object.keys(BUILTIN_ROLES)) assert.ok(roles.has(r), r);
  assert.equal(roles.get('qa').description, 'This project\'s QA', 'the project\'s over yours');
  assert.equal(roles.get('qa').source, 'project');
  assert.match(roles.get('qa').instructions, /smoke\.sh/);
  assert.equal(roles.get('testing').description, 'My kind of testing', 'yours over the built-in, whatever the case of the file name');
  assert.equal(roles.get('testing').source, 'you');
  assert.equal(roles.get('review').source, 'built-in');
});

test('a member gets the description and instructions of its roles; auto members see what they can pick', () => {
  const { root, home } = setup();
  const roles = loadRoles({ root, home });
  const me = { name: 'cx', tool: 'codex', roles: ['qa', 'made-up'] };
  const line = rolesLine(me, roles);
  assert.match(line, /qa: This project's QA/);
  assert.match(line, /smoke\.sh/);
  assert.match(line, /made-up/, 'a role without a definition still counts by name');
  const auto = rolesLine({ name: 'a', roles: 'auto' }, roles);
  assert.match(auto, /qa: This project's QA/);
  assert.doesNotMatch(auto, /smoke\.sh/, 'only descriptions to choose from');
  const specs = [me, { name: 'cl', tool: 'claude', roles: ['design'] }];
  const board = { tasks: [], getTask: () => null };
  assert.match(kickoffPrompt({ task: 'x', me, team: ['cx', 'cl'], specs, roles }), /smoke\.sh/);
  const draft = planDraftPrompt({ task: 'x', me: specs[1], team: ['cx', 'cl'], specs, kickoffs: {}, roles });
  assert.match(draft, /qa: This project's QA/, 'the lead sees what each role means');
  const task = { id: 't1', title: 'T', description: 'd', owner: 'cx', depends_on: [] };
  assert.match(workPrompt({ me, team: ['cx'], lead: 'cl', tasks: [task], board, roles }), /smoke\.sh/);
  assert.match(reviewPrompt({ me, team: ['cx'], lead: 'cl', tasks: [task], board, roles }), /smoke\.sh/);
});

test('writing and removing a role file; bad names and huge files are refused', () => {
  const { root, home } = setup();
  const file = writeRole({ root, home, name: 'perf', description: 'Makes it fast', instructions: 'Measure before and after.' });
  assert.equal(file, roleFile({ root, home, name: 'perf' }));
  assert.equal(loadRoles({ root, home }).get('perf').instructions, 'Measure before and after.');
  assert.throws(() => writeRole({ root, home, name: 'perf', description: 'again' }), /already exists/);
  assert.throws(() => writeRole({ root, home, name: '../evil', description: 'x' }), /letters, digits/);
  assert.equal(removeRole({ root, home, name: 'perf' }), true);
  assert.equal(loadRoles({ root, home }).has('perf'), false);
  fs.writeFileSync(path.join(root, '.gathercode', 'roles', 'big.md'), md('Big', 'x'.repeat(20000)));
  assert.ok(loadRoles({ root, home }).get('big').instructions.length <= 8000, 'long instructions are cut');
});

test('gathercode role list / add / show / remove', () => {
  const home = tmpDir('gc-home-');
  const repo = makeRepo(path.join(tmpDir(), 'role repo'));
  const gc = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'gathercode.js'), '-w', repo, 'role', ...args], { encoding: 'utf8', env: { ...process.env, GATHERCODE_HOME: home } });
  const add = gc('add', 'perf', 'Makes it fast');
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /\.gathercode[\\/]roles[\\/]perf\.md/);
  const mine = gc('add', 'mentor', 'Explains choices', '--global');
  assert.match(mine.stdout, new RegExp(`roles[\\\\/]mentor\\.md`));
  assert.ok(fs.existsSync(path.join(home, 'roles', 'mentor.md')));
  const list = gc('list').stdout;
  assert.match(list, /perf .*Makes it fast .*this project/);
  assert.match(list, /mentor .*Explains choices .*yours/);
  assert.match(list, /review .*built-in/);
  assert.match(gc('show', 'perf').stdout, /Makes it fast/);
  assert.equal(gc('remove', 'perf').status, 0);
  assert.doesNotMatch(gc('list').stdout, /perf/);
  assert.notEqual(gc('remove', 'review').status, 0, 'a built-in cannot be removed (replace it with your own file)');
});

test('/role in the UI: list, show, add (the team picks it up at once) and remove', async () => {
  const { parseInput, runCommand } = await import('../src/tui/commands.js');
  const { root, home } = setup();
  let reloaded = 0;
  const ctx = { root, roleHome: home, engine: { reloadRoles: () => reloaded++ } };
  const run = (t) => runCommand(parseInput(t, []), ctx).notice;
  assert.match(run('/role add perf Makes it fast'), /perf\.md/);
  assert.equal(reloaded, 1);
  assert.equal(loadRoles({ root, home }).get('perf').description, 'Makes it fast');
  assert.match(run('/role list'), /perf: Makes it fast \(this project\)/);
  assert.match(run('/role list'), /review: .*\(built-in\)/);
  assert.match(run('/role show qa'), /smoke\.sh/);
  assert.match(run('/role remove perf'), /Removed/);
  assert.equal(reloaded, 2);
  assert.match(run('/role add'), /Usage/);
});

test('the engine reads the roles at start and again when asked', async () => {
  const { makeEngine } = await import('./team-helpers.js');
  const root = makeRepo(path.join(tmpDir(), 'roles repo'));
  writeRole({ root, name: 'qa', description: 'Breaks things', instructions: 'Use fuzzing.', home: tmpDir() });
  const { engine } = makeEngine({ root, team: { approvePlan: true, planning: 'quick' } });
  const started = engine.start();
  try {
    const t0 = Date.now();
    while (!engine.roles && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 20));
    assert.equal(engine.roles.get('qa').instructions, 'Use fuzzing.');
    writeRole({ root, name: 'perf', description: 'Fast', home: tmpDir() });
    engine.reloadRoles();
    assert.ok(engine.roles.has('perf'));
  } finally {
    engine.stop();
    await started;
    await engine.close();
  }
});

test('doctor names roles in team.json that nobody has defined', async () => {
  const { runDoctor } = await import('../src/doctor.js');
  const { AccountStore } = await import('../src/accounts.js');
  const home = tmpDir('gc-home-');
  const root = makeRepo(path.join(tmpDir(), 'doc repo'));
  fs.mkdirSync(path.join(root, '.gathercode'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gathercode', 'team.json'), JSON.stringify({ members: [{ name: 'a', tool: 'claude', accounts: ['x'], roles: ['review', 'wizardry'] }] }));
  const r = await runDoctor({ accounts: new AccountStore({ home }), capabilities: new Map(), only: ['claude'], workspace: root, trustHome: home, roleHome: home });
  const item = r.items.find((i) => i.label === 'Roles');
  assert.equal(item?.level, 'info');
  assert.match(item.detail, /wizardry/);
  assert.doesNotMatch(item.detail, /review/);
  assert.match(item.fix, /gathercode role add wizardry/);
});
