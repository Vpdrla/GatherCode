import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractJson } from '../src/util/json-extract.js';
import { createLineSplitter } from '../src/util/ndjson.js';

test('extractJson picks last valid fenced block', () => {
  const text = 'first\n```json\n{"a":1}\n```\nthen\n```json\n{"b":2}\n```\nand broken\n```json\n{oops\n```';
  assert.deepEqual(extractJson(text), { b: 2 });
});

test('extractJson falls back to bare object amid prose', () => {
  const text = 'Here is the analysis: {"verdict":"agree","note":"a {nested} brace"} end.';
  assert.deepEqual(extractJson(text), { verdict: 'agree', note: 'a {nested} brace' });
});

test('extractJson returns null for no json', () => {
  assert.equal(extractJson('just plain text'), null);
  assert.equal(extractJson(''), null);
  assert.equal(extractJson(undefined), null);
});

test('splitter joins chunks split mid-line and strips CRLF', () => {
  const lines = [];
  const s = createLineSplitter((l) => lines.push(l));
  s.push(Buffer.from('{"a":'));
  s.push('1}\r\n\r\n{"b"');
  s.push(':2}\n{"c":3}');
  s.end();
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test('splitter keeps multibyte characters split across chunks', () => {
  const lines = [];
  const s = createLineSplitter((l) => lines.push(l));
  const buf = Buffer.from('{"t":"漢字ü"}\n');
  s.push(buf.subarray(0, 8));
  s.push(buf.subarray(8));
  s.end();
  assert.deepEqual(lines, ['{"t":"漢字ü"}']);
});

test('planSpawn on Windows resolves a .cmd shim on PATH and quotes paths with spaces for cmd.exe', async () => {
  const { planSpawn } = await import('../src/util/proc.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc tools ü '));
  const shim = path.join(dir, 'mycli.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');
  const env = { PATH: dir, PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\cmd.exe' };
  const p = planSpawn('mycli', ['a b', 'plain'], { env, platform: 'win32' });
  assert.equal(p.file, 'C:\\Windows\\cmd.exe');
  assert.deepEqual(p.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(p.args[3], `""${shim}" "a b" plain"`);
  assert.equal(p.options.windowsVerbatimArguments, true);
  assert.equal(p.options.shell, undefined);
  const exe = planSpawn('C:\\Program Files\\x\\tool.exe', ['a b'], { env, platform: 'win32' });
  assert.deepEqual([exe.file, exe.args], ['C:\\Program Files\\x\\tool.exe', ['a b']]);
  const posix = planSpawn('claude', ['-p'], { env: {}, platform: 'linux' });
  assert.deepEqual([posix.file, posix.args, posix.options.detached], ['claude', ['-p'], true]);
  assert.equal(planSpawn('claude', [], { env: {}, platform: 'linux', interactive: true }).options.detached, undefined, 'an interactive CLI keeps the terminal');
});

test('runInteractive runs a CLI whose path has spaces and passes arguments intact', async () => {
  const { runInteractive } = await import('../src/tui/run.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc cli ü '));
  const out = path.join(dir, 'out.json');
  const js = path.join(dir, 'echo args.cjs');
  fs.writeFileSync(js, "require('fs').writeFileSync(process.env.GC_TEST_OUT, JSON.stringify(process.argv.slice(2)))");
  let command;
  if (process.platform === 'win32') {
    command = path.join(dir, 'my cli.cmd');
    fs.writeFileSync(command, `@"${process.execPath}" "${js}" %*\r\n`);
  } else {
    command = path.join(dir, 'my cli');
    fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    fs.chmodSync(command, 0o755);
  }
  const r = await runInteractive({ command, args: ['a b', 'plain'], env: { ...process.env, GC_TEST_OUT: out } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), ['a b', 'plain']);
});
