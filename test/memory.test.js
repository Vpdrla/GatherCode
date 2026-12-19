// Project memory: rules you write once, decisions the team records for later sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectRules, recentDecisions, recordDecision, decisionsFile } from '../src/team/memory.js';
import { rulesText } from '../src/team/prompts.js';
import { TOOLS as BRIDGE_TOOLS } from '../src/bridge/tools.js';
import { reduce, initialState } from '../src/tui/store.js';
import { makeEngine, diag } from './team-helpers.js';
import { tmpDir, makeRepo } from './helpers.js';

test('rules.md is read as it is; a missing one is empty', () => {
  const root = tmpDir();
  assert.equal(projectRules(root), '');
  fs.mkdirSync(path.join(root, '.gathercode'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gathercode', 'rules.md'), 'Use tabs.\nNever touch legacy/.\n');
  assert.equal(projectRules(root), 'Use tabs.\nNever touch legacy/.');
  fs.writeFileSync(path.join(root, '.gathercode', 'rules.md'), 'x'.repeat(30_000));
  assert.match(projectRules(root, 1000), /^x{1000}\n… \(rules\.md is longer; only the start is used\)$/);
});

test('decisions are appended one per line and the latest are read back', () => {
  const root = tmpDir();
  assert.equal(recentDecisions(root), '');
  recordDecision(root, { by: 'cl', text: 'Use SQLite for storage.', at: new Date(2026, 11, 13) });
  recordDecision(root, { by: 'cx', text: 'Tests live next to the code\nin *.test.js', at: new Date(2026, 11, 14) });
  const md = fs.readFileSync(decisionsFile(root), 'utf8');
  assert.match(md, /^# Decisions/);
  assert.match(md, /- 2026-12-13 · cl · Use SQLite for storage\.\n- 2026-12-14 · cx · Tests live next to the code in \*\.test\.js\n$/);
  assert.match(recentDecisions(root), /Use SQLite[\s\S]*Tests live next/);
  for (let i = 0; i < 400; i++) recordDecision(root, { by: 'cl', text: `decision number ${i}` });
  const recent = recentDecisions(root, 2000);
  assert.ok(recent.length <= 2100);
  assert.match(recent, /decision number 399$/);
  assert.doesNotMatch(recent, /Use SQLite/);
  assert.throws(() => recordDecision(root, { by: 'cl', text: '  ' }), /empty/);
});

test('the team rules carry the project rules and earlier decisions', () => {
  const text = rulesText({ projectRules: 'Use tabs.', decisions: '- 2026-12-13 · cl · Use SQLite.' });
  assert.match(text, /## Project rules \(\.gathercode\/rules\.md\)\nUse tabs\./);
  assert.match(text, /## Earlier decisions in this project[\s\S]*Use SQLite/);
  assert.match(text, /record_decision/);
  assert.doesNotMatch(rulesText({}), /Project rules|Earlier decisions/);
  assert.ok(BRIDGE_TOOLS.some((t) => t.name === 'record_decision'));
});

test('a recorded decision is kept for the next session and told to the team', async () => {
  const root = makeRepo(path.join(tmpDir(), 'memory repo'));
  fs.mkdirSync(path.join(root, '.gathercode'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gathercode', 'rules.md'), 'Write every message in a friendly tone.');
  const first = makeEngine({ root, id: 'm1', team: { approvePlan: false }, env: { FAKE_DECIDE: 'cx' } });
  try {
    const st = await first.engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(first.hub)}`);
    assert.match(first.engine.rules, /friendly tone/);
    assert.match(fs.readFileSync(decisionsFile(root), 'utf8'), /· cx · Use SQLite for storage\./);
    assert.ok(first.hub.of('decision').some((d) => d.member === 'cx'));
    assert.ok(first.engine.board.messages.some((m) => m.from === 'cx' && m.to === 'all' && /\[Decision\] Use SQLite/.test(m.text)));
  } finally {
    await first.engine.close();
  }
  const second = makeEngine({ root, id: 'm2', team: { approvePlan: false } });
  try {
    const st = await second.engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(second.hub)}`);
    assert.match(second.engine.rules, /Earlier decisions in this project[\s\S]*Use SQLite for storage/);
  } finally {
    await second.engine.close();
  }
});

test('the UI shows a recorded decision', () => {
  const st = initialState({ task: 'x', rawTeam: { members: [{ name: 'cx', tool: 'codex', accounts: ['a'] }] }, state: { phase: 'running' } });
  const s = reduce(st, { type: 'decision', member: 'cx', text: 'Use SQLite.' });
  assert.match(s.chat.at(-1).text, /Decision: Use SQLite\./);
});

test('the UI and the headless log tell which solution was kept', async () => {
  const { headlessLog } = await import('../src/headless.js');
  const { MemoryHub } = await import('./helpers.js');
  const st = initialState({ task: 'x', rawTeam: { members: [{ name: 'cl', tool: 'claude', accounts: ['a'] }] }, state: { phase: 'running' } });
  const s = reduce(st, { type: 'compared', member: 'cl', winner: 'ag', ranking: ['ag', 'cl'], why: 'Simplest.' });
  assert.match(s.chat.at(-1).text, /Kept ag's solution: Simplest\. \(ranking: ag > cl\)/);
  const hub = new MemoryHub();
  const lines = [];
  headlessLog(hub, (l) => lines.push(l));
  hub.emit({ type: 'compared', member: 'cl', winner: 'ag', why: 'Simplest.' });
  assert.match(lines.join('\n'), /cl kept ag's solution: Simplest\./);
});
