import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FAKE_CLI = path.join(ROOT, 'src', 'mock', 'fake-cli.js');

export function fakeToolCfg(vendor, extra = {}) {
  return { command: process.execPath, prefixArgs: [FAKE_CLI, '--vendor', vendor], extraArgs: [], ...extra };
}

export class MemoryHub {
  constructor() {
    this.events = [];
    this.history = this.events;
    this.subs = new Set();
  }
  emit(e) {
    const ev = { seq: this.events.length + 1, ts: Date.now(), ...e };
    this.events.push(ev);
    for (const fn of this.subs) fn(ev);
    return ev;
  }
  subscribe(fn) {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  of(type, member) {
    return this.events.filter((e) => e.type === type && (!member || e.member === member || e.agent === member));
  }
}

export function tmpDir(name = 'gc-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), name));
}

export function sh(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
}

export function makeRepo(dir = tmpDir('gc-repo-')) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
