import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine } from './team-helpers.js';
import { createStore } from '../src/tui/store.js';
import { usageText, count } from '../src/tui/usage.js';
import { runCommand, parseInput } from '../src/tui/commands.js';
import { TeamEngine } from '../src/team/engine.js';
import { MemoryHub } from './helpers.js';

test('/usage adds up tokens and cost by member and by account, over an account switch', async () => {
  const { engine, hub, accounts, root } = makeEngine({
    members: [
      { name: 'cl', tool: 'claude', accounts: ['work', 'home'], roles: 'auto' },
      { name: 'cx', tool: 'codex', accounts: ['C'], roles: 'auto' },
    ],
    team: { planning: 'quick', approvePlan: false },
    env: { FAKE_LIMIT_ACCOUNT: 'work', FAKE_LIMIT_PHASE: 'work' },
  });
  const store = createStore(hub, { engine });
  assert.match(usageText(store.getState()), /Nothing used yet/);
  await engine.start();
  const s = store.getState();
  const text = usageText(s, accounts.list());
  const line = (re) => text.split('\n').find((l) => re.test(l));
  const u = s.members.cl;
  assert.ok(u.turns >= 3);
  assert.match(line(/^cl \(Claude Code\)/), new RegExp(`\\s${u.turns}\\s+${count(u.usage.input)}\\s+${count(u.usage.output)}\\s+\\$0\\.`));
  assert.match(line(/^cx \(Codex\)/), /–$/, 'Codex reports no cost');
  assert.match(line(/^Total/), new RegExp(count(u.usage.input + s.members.cx.usage.input)));
  assert.match(line(/Claude Code @work/), /out of usage until \d\d:\d\d/);
  assert.ok(line(/Claude Code @home/));
  const sum = Object.values(u.byAccount).reduce((n, a) => n + a.input, 0);
  assert.equal(sum, u.usage.input, 'the accounts add up to the member');
  await engine.close();

  // the numbers go on after a resume, in a new process with an empty history
  const hub2 = new MemoryHub();
  const store2 = createStore(hub2, { engine });
  const again = await TeamEngine.resume({ root, sessionId: engine.id, accounts, hub: hub2, tools: engine.toolCfgs });
  assert.deepEqual(store2.getState().members.cl.usage, u.usage);
  assert.equal(store2.getState().members.cl.turns, u.turns);
  await again.close();
});

test('/usage is a command of the UI', () => {
  assert.deepEqual(runCommand(parseInput('/usage'), {}).action, { type: 'usage' });
});
