import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function git(args, cwd, { env } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env: env ? { ...process.env, ...env } : process.env, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

// Use the user's identity when configured; otherwise commit as GatherCode so commits never fail.
const identityCache = new Map();
export async function identity(cwd) {
  if (!identityCache.has(cwd)) {
    const r = await git(['config', 'user.email'], cwd);
    identityCache.set(cwd, r.stdout.trim() ? [] : ['-c', 'user.name=GatherCode', '-c', 'user.email=gathercode@localhost']);
  }
  return identityCache.get(cwd);
}

export async function isRepoWithCommits(dir) {
  const r = await git(['rev-parse', '--verify', 'HEAD'], dir);
  return r.code === 0;
}

export async function isRepo(dir) {
  const r = await git(['rev-parse', '--is-inside-work-tree'], dir);
  return r.code === 0 && r.stdout.trim() === 'true';
}

export async function commitAll(dir, message, injector = null) {
  if (injector) await injector.restoreAll();
  try {
    await git(['add', '-A'], dir);
    const st = await git(['status', '--porcelain'], dir);
    if (!st.stdout.trim()) return false;
    const r = await git([...(await identity(dir)), 'commit', '-q', '--no-verify', '-m', message], dir);
    return r.code === 0;
  } finally {
    if (injector) await injector.reapply();
  }
}

export async function diffAgainst(dir, base, { maxChars = 15000, exclude = [] } = {}) {
  const ex = exclude.map((p) => `:(exclude)${p}`);
  const spec = ['--', '.', ...ex];
  const stat = await git(['diff', '--stat', base, ...spec], dir);
  const untracked = await git(['ls-files', '--others', '--exclude-standard', ...spec], dir);
  const patch = await git(['diff', base, ...spec], dir);
  let out = '';
  if (stat.stdout.trim()) out += `## changed files\n${stat.stdout.trim()}\n`;
  if (untracked.stdout.trim()) out += `## new (uncommitted) files\n${untracked.stdout.trim()}\n`;
  if (patch.stdout.trim()) out += `## patch\n${patch.stdout}`;
  if (!out) out = '(no changes)';
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n… (diff truncated)` : out;
}

// Of `files` (relative to dir), those that still hold merge conflict markers.
export function filesWithMarkers(dir, files) {
  return files.filter((f) => {
    try {
      return /^<{7} |^>{7} /m.test(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch {
      return false;
    }
  });
}

export async function mergeInProgress(dir) {
  const r = await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], dir);
  return r.code === 0;
}

export async function conflictedFiles(dir) {
  const r = await git(['diff', '--name-only', '--diff-filter=U'], dir);
  return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

export async function mergeBranch(dir, branch) {
  const r = await git([...(await identity(dir)), 'merge', '--no-ff', '--no-edit', branch], dir);
  if (r.code === 0) return { ok: true, conflicts: [] };
  return { ok: false, conflicts: await conflictedFiles(dir), error: (r.stderr || r.stdout).trim() };
}

export async function finishMerge(dir) {
  await git(['add', '-A'], dir);
  const r = await git([...(await identity(dir)), 'commit', '-q', '--no-verify', '--no-edit'], dir);
  return r.code === 0;
}
