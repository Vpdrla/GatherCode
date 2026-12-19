// gathercode serve / attach / stop, as separate processes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, tmpDir, makeRepo } from './helpers.js';

const BIN = path.join(ROOT, 'bin', 'gathercode.js');
const env = (home) => ({ ...process.env, GATHERCODE_HOME: home, FAKE_DELAY: '5', GC_SERVE_LINGER_MS: '200' });
const gc = (args, { home, timeout = 60000 } = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: env(home), timeout });

async function waitFor(pred, ms = 20000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const serveJson = (repo, id) => path.join(repo, '.gathercode', 'sessions', id, 'serve.json');

test('serve -d runs the team in the background; attach --log follows it to the end', async () => {
  const home = tmpDir('gc-home-');
  const repo = makeRepo(path.join(tmpDir(), 'serve repo'));
  const r = gc(['--mock', '-w', repo, '--no-approve', 'serve', '-d', 'Build a notes app'], { home });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const id = /Running in the background: session (\S+)/.exec(r.stdout)?.[1];
  assert.ok(id, r.stdout);
  assert.match(r.stdout, /gathercode attach/);
  const log = gc(['-w', repo, 'attach', id, '--log'], { home });
  assert.equal(log.status, 0, log.stderr + log.stdout);
  assert.match(log.stdout, /Plan: \d+ tasks/);
  assert.match(log.stdout, /✓ Done: gathercode\//);
  await waitFor(() => !fs.existsSync(serveJson(repo, id)));
  assert.match(fs.readFileSync(path.join(repo, '.gathercode', 'sessions', id, 'serve.log'), 'utf8'), /Done/);
  assert.match(gc(['-w', repo, 'attach', id], { home }).stdout, /not running in the background/);
});

test('stop ends a background run that waits for approval', async () => {
  const home = tmpDir('gc-home-');
  const repo = makeRepo(path.join(tmpDir(), 'serve repo'));
  const r = gc(['--mock', '-w', repo, 'serve', '-d', 'Build a notes app'], { home });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const id = /session (\S+)/.exec(r.stdout)[1];
  assert.match(gc(['-w', repo, 'sessions'], { home }).stdout, new RegExp(`${id}.*running in the background`));
  // wait until the plan waits for approval
  await waitFor(() => /approval/.test(fs.readFileSync(path.join(repo, '.gathercode', 'sessions', id, 'serve.log'), 'utf8')), 30000);
  const s = gc(['-w', repo, 'stop', id], { home });
  assert.equal(s.status, 0, s.stderr + s.stdout);
  assert.match(s.stdout, /Stopped session/);
  await waitFor(() => !fs.existsSync(serveJson(repo, id)));
  assert.doesNotMatch(gc(['-w', repo, 'sessions'], { home }).stdout, /running in the background/);
});
