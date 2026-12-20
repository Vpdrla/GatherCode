import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getTool } from '../src/tools/index.js';
import { runTurn } from '../src/runner.js';
import { extractJson } from '../src/util/json-extract.js';
import { FAKE_CLI, tmpDir } from './helpers.js';

async function fakeTurn(vendor, prompt, { account = 'acct1', sessionId = null, env = {} } = {}) {
  const tool = getTool(vendor);
  const accountDir = path.join(tmpDir(), `${vendor}-${account}`);
  fs.mkdirSync(accountDir, { recursive: true });
  const args = [FAKE_CLI, '--vendor', vendor, ...tool.buildArgs({ sessionId, permission: 'auto', argOpts: {} }, null)];
  const r = await runTurn({ command: process.execPath, args, stdin: tool.stdin(prompt), cwd: tmpDir(), env: { ...process.env, ...tool.accountEnv(accountDir), GC_MEMBER: 'm1', ...env }, parser: tool.createParser() });
  return { r, accountDir };
}

const KICKOFF = '[[GC:PHASE=kickoff]] [[GC:MEMBER=m1]] [[GC:TEAM=m2,m1]] Task: notes app';

for (const vendor of ['claude', 'agy', 'codex', 'opencode', 'gemini', 'qwen', 'copilot', 'amp']) {
  test(`fake ${vendor} kickoff parses to ok result with JSON`, async () => {
    const { r } = await fakeTurn(vendor, KICKOFF);
    assert.equal(r.ok, true, r.error);
    assert.ok(r.sessionId);
    const j = extractJson(r.text);
    assert.equal(j.lead_vote, 'm2');
    assert.ok(Array.isArray(j.preferred_roles));
  });

  test(`fake ${vendor} limit account yields failed turn with limit text`, async () => {
    const { r } = await fakeTurn(vendor, KICKOFF, { account: 'work', env: { FAKE_LIMIT_ACCOUNT: 'work' } });
    assert.equal(r.ok, false);
    assert.match([r.error, ...r.errors, r.text].join(' '), /hit your session limit/);
  });
}

test('fake claude writes transcript and refuses unknown resume', async () => {
  const { r, accountDir } = await fakeTurn('claude', KICKOFF);
  assert.ok(fs.existsSync(path.join(accountDir, 'projects', 'fake', `${r.sessionId}.jsonl`)));
  const other = await fakeTurn('claude', '[[GC:PHASE=followup]] hi', { sessionId: r.sessionId });
  assert.equal(other.r.ok, false);
  assert.match(other.r.error, /No conversation found/);
});

test('fake plan_draft assigns one task per team member plus a review task', async () => {
  const { r } = await fakeTurn('codex', '[[GC:PHASE=plan_draft]] [[GC:MEMBER=m1]] [[GC:LEAD=m1]] [[GC:TEAM=m1,m2,m3]]');
  const j = extractJson(r.text);
  const owners = j.plan.tasks.map((t) => t.owner);
  assert.deepEqual(owners, ['m1', 'm2', 'm3', 'm1']);
  assert.deepEqual(j.plan.tasks.at(-1).depends_on, ['t1', 't2', 't3']);
});
