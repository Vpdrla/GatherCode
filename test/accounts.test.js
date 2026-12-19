import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { detectLimit, detectTurnLimit, parseResetAt } from '../src/limits.js';
import { AccountStore } from '../src/accounts.js';
import { tmpDir } from './helpers.js';

const at = (h, m = 0) => {
  const d = new Date(2026, 11, 12, h, m, 0, 0);
  return d.getTime();
};

test('detectLimit matches session/weekly/429/quota', () => {
  for (const t of ["You've hit your session limit · resets 3pm", "You've hit your weekly limit", 'Request rejected (429)', 'RESOURCE_EXHAUSTED: quota exceeded', 'Claude AI usage limit reached|1797090000', 'Rate limit reached for requests']) {
    assert.equal(detectLimit({ text: t }).limited, true, t);
  }
  const r = detectLimit({ errors: ['x', "You've hit your session limit · resets 3pm"], stderr: '' }, at(10));
  assert.equal(r.limited, true);
  assert.equal(r.resetAt, at(15));
});

test('detectLimit ignores ordinary failures', () => {
  for (const t of ['simulated failure', 'Network error, please try again', 'command not found: claude (ENOENT)', 'syntax error near line 4']) {
    assert.equal(detectLimit({ text: t }).limited, false, t);
  }
});

test('parseResetAt 3pm today/tomorrow', () => {
  assert.equal(parseResetAt('resets 3pm', at(10)), at(15));
  assert.equal(parseResetAt('resets 3:30pm', at(10)), at(15, 30));
  assert.equal(parseResetAt('resets at 15:00', at(10)), at(15));
  assert.equal(parseResetAt('resets 9am (Asia/Seoul)', at(10)), at(9) + 24 * 3600e3);
  assert.equal(parseResetAt('try again at 12am', at(10)), at(0) + 24 * 3600e3);
});

test('parseResetAt relative minutes', () => {
  assert.equal(parseResetAt('try again in 30 minutes', at(10)), at(10, 30));
  assert.equal(parseResetAt('Please try again in 2 hours', at(10)), at(12));
  assert.equal(parseResetAt('nothing here', at(10)), null);
});

test('parseResetAt unix suffix and ISO', () => {
  assert.equal(parseResetAt('Claude AI usage limit reached|1797090000', at(10)), 1797090000 * 1000);
  assert.equal(parseResetAt('resets at 2026-12-13T01:00:00Z', at(10)), Date.parse('2026-12-13T01:00:00Z'));
});

test('store add/list/remove persists', () => {
  const home = tmpDir();
  const s = new AccountStore({ home });
  const a = s.add('claude', 'work');
  assert.equal(a.id, 'claude:work');
  assert.ok(fs.existsSync(a.dir));
  assert.equal(path.basename(a.dir), 'claude-work');
  assert.throws(() => s.add('claude', 'work'), /already/);
  assert.throws(() => s.add('notatool', 'x'), /unknown tool/);
  s.add('agy', 'personal');
  const again = new AccountStore({ home });
  assert.deepEqual(again.list().map((x) => x.id), ['claude:work', 'agy:personal']);
  assert.deepEqual(again.list('agy').map((x) => x.name), ['personal']);
  again.remove('claude', 'work');
  assert.deepEqual(new AccountStore({ home }).list().map((x) => x.id), ['agy:personal']);
  assert.ok(fs.existsSync(a.dir), 'login folder is kept');
});

test('limited account unavailable until reset', () => {
  const s = new AccountStore({ home: tmpDir() });
  const a = s.add('codex', 'personal');
  assert.equal(s.isAvailable(a, at(10)), true);
  s.markLimited(a, at(15));
  assert.equal(s.isAvailable(s.get('codex', 'personal'), at(14)), false);
  assert.equal(s.isAvailable(s.get('codex', 'personal'), at(15)), true);
  const b = s.add('codex', 'backup');
  s.markLimited(b, at(12));
  assert.equal(s.earliestReset([a, b]), at(12));
  s.markOk(b);
  assert.equal(s.get('codex', 'backup').limitedUntil, null);
});

test('an account can be shared by up to its share of members at once', () => {
  const s = new AccountStore({ home: tmpDir() });
  const a = s.add('claude', 'x');
  assert.equal(s.shareOf(a), 3, 'claude accounts take 3 members by default');
  for (const m of ['m1', 'm1', 'm2', 'm3']) assert.equal(s.claim(a, m), true, m);
  assert.equal(s.claim(a, 'm4'), false);
  assert.deepEqual(s.holders(a), ['m1', 'm2', 'm3']);
  assert.equal(s.holder(a), 'm1');
  assert.equal(s.canUse(a, 'm2'), true);
  assert.equal(s.canUse(a, 'm4'), false);
  s.release(a, 'm4');
  s.release(a, 'm2');
  assert.equal(s.claim(a, 'm4'), true);
  const g = s.add('agy', 'y');
  assert.equal(s.shareOf(g), 1, 'agy keeps one member per account');
  assert.equal(s.claim(g, 'm1'), true);
  assert.equal(s.claim(g, 'm2'), false);
});

test('share is set per account and persists', () => {
  const home = tmpDir();
  const s = new AccountStore({ home });
  const a = s.add('codex', 'x');
  s.setShare('codex', 'x', 1);
  assert.equal(s.claim(a, 'm1'), true);
  assert.equal(s.claim(a, 'm2'), false);
  const again = new AccountStore({ home });
  assert.equal(again.shareOf(again.get('codex', 'x')), 1);
  assert.throws(() => s.setShare('codex', 'x', 0), /share/);
});

test('detectTurnLimit reads why the turn failed, not what the member wrote', () => {
  const wrote = 'I added a rate limit: over quota the API answers 429 Too Many Requests.';
  // the CLI crashed after the member wrote about rate limits: not out of usage
  assert.equal(detectTurnLimit({ ok: false, text: wrote, error: 'exited with code 1', errors: [], stderr: '' }).limited, false);
  // timed out or stopped: never out of usage
  assert.equal(detectTurnLimit({ ok: false, text: wrote, error: 'timeout', errors: [], stderr: 'HTTP 429' }).limited, false);
  assert.equal(detectTurnLimit({ ok: false, text: wrote, error: 'stopped (user)', errors: [], stderr: '' }).limited, false);
  // the failure itself says so: out of usage
  assert.equal(detectTurnLimit({ ok: false, text: wrote, error: "You've hit your session limit · resets 3pm", errors: [], stderr: '' }).limited, true);
  assert.equal(detectTurnLimit({ ok: false, text: '', error: 'exited with code 1', errors: ['RESOURCE_EXHAUSTED: quota exceeded'], stderr: '' }).limited, true);
  assert.equal(detectTurnLimit({ ok: false, text: '', error: 'exited with code 1', errors: [], stderr: 'Error: 429 Too Many Requests' }).limited, true);
  assert.equal(detectTurnLimit({ ok: true, text: wrote }).limited, false);
});
