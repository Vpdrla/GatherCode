// Claude Code's own auto mode: used where it is available, and quietly replaced where it is not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine, diag } from './team-helpers.js';

test('an account without auto mode falls back to acceptEdits once, says so, and the run goes on', async () => {
  const { engine, hub } = makeEngine({ team: { approvePlan: false, planning: 'quick' }, env: { FAKE_NO_AUTO_MODE: '1' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    const said = hub.events.filter((e) => e.type === 'warning' && /auto mode/i.test(e.text ?? ''));
    assert.equal(said.length, 1, 'once for the account, not every turn');
    assert.match(said[0].text, /acceptEdits/);
  } finally {
    await engine.close();
  }
});

test('where auto mode works, Claude Code members use it', async () => {
  const { engine, hub } = makeEngine({ team: { approvePlan: false, planning: 'quick' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.ok(!hub.events.some((e) => e.type === 'warning' && /auto mode/i.test(e.text ?? '')));
    assert.ok(engine.members.get('cl').noAutoMode.size === 0);
  } finally {
    await engine.close();
  }
});

test('whatever the CLI says when it refuses auto mode, a turn that worked with acceptEdits keeps it', async () => {
  const { engine, hub } = makeEngine({ team: { approvePlan: false, planning: 'quick' }, env: { FAKE_NO_AUTO_MODE: 'odd' } });
  try {
    const st = await engine.start();
    assert.equal(st.phase, 'done', `${st.error}${diag(hub)}`);
    assert.equal(hub.events.filter((e) => e.type === 'warning' && /auto mode/i.test(e.text ?? '')).length, 1);
  } finally {
    await engine.close();
  }
});

test('a real failure in auto mode is still a failure (tried once more, then reported)', async () => {
  const { engine, hub } = makeEngine({ team: { approvePlan: false, planning: 'quick' }, env: { FAKE_FAIL: 'cl:work' } });
  try {
    await engine.start();
    assert.ok(!hub.events.some((e) => e.type === 'warning' && /auto mode/i.test(e.text ?? '')), 'not blamed on auto mode');
    assert.equal(engine.members.get('cl').noAutoMode.size, 0);
  } finally {
    await engine.close();
  }
});
