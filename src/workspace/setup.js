import fs from 'node:fs/promises';
import path from 'node:path';
import { git, isRepoWithCommits, isRepo, commitAll, mergeBranch, mergeInProgress } from './git.js';
import { Injector } from './inject.js';

async function ensureExcluded(top) {
  const common = (await git(['rev-parse', '--git-common-dir'], top)).stdout.trim();
  const file = path.resolve(top, common, 'info', 'exclude');
  await fs.mkdir(path.dirname(file), { recursive: true });
  let cur = '';
  try {
    cur = await fs.readFile(file, 'utf8');
  } catch {
    /* none yet */
  }
  if (!/^\.gathercode\/?$/m.test(cur)) {
    await fs.writeFile(file, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}.gathercode/\n`);
  }
}

// One workspace per member: a git worktree on branch gathercode/<session>/<member>, or (no git /
// no commits) the folder itself shared by everyone.
export async function prepareMemberWorkspaces({ root, sessionId, names }) {
  root = path.resolve(root);
  const warnings = [];
  const dirs = {};
  const branches = {};
  const injectors = {};
  if (!(await isRepoWithCommits(root))) {
    warnings.push(
      (await isRepo(root))
        ? 'The repository has no commits yet, so every member works in the same folder (shared-folder mode).'
        : 'Not a git repository, so every member works in the same folder (shared-folder mode). The plan keeps members on separate files.',
    );
    const shared = new Injector(root);
    for (const n of names) {
      dirs[n] = root;
      branches[n] = null;
      injectors[n] = shared;
    }
    return { mode: 'shared', root, top: root, rel: '', sessionId, base: null, dirs, branches, integration: null, injectors, warnings };
  }

  const top = path.resolve((await git(['rev-parse', '--show-toplevel'], root)).stdout.trim());
  // Ask git where root sits inside the repo: comparing paths breaks when root is reached through
  // a symlink (macOS /var -> /private/var) or a Windows 8.3 short name.
  const prefix = (await git(['rev-parse', '--show-prefix'], root)).stdout.trim().replace(/\/+$/, '');
  const rel = prefix ? path.join(...prefix.split('/')) : '';
  const base = (await git(['rev-parse', 'HEAD'], top)).stdout.trim();
  const on = await branchOf(top);
  await ensureExcluded(top);

  const dirty = (await git(['status', '--porcelain'], top)).stdout.trim();
  if (dirty) warnings.push("Uncommitted changes are not included in the members' working copies. Commit first if they are needed.");

  const wtRoot = path.join(top, '.gathercode', 'worktrees', sessionId);
  for (const name of names) {
    const wt = path.join(wtRoot, name);
    const branch = `gathercode/${sessionId}/${name}`;
    const r = await git(['worktree', 'add', '-q', '-b', branch, wt, base], top);
    if (r.code !== 0) throw new Error(`git worktree add failed (${name}): ${r.stderr.trim()}`);
    dirs[name] = path.join(wt, rel);
    branches[name] = branch;
    injectors[name] = new Injector(dirs[name]);
  }
  return { mode: 'git', root, top, rel, sessionId, base, start: base, on, dirs, branches, integration: null, injectors, warnings };
}

const branchOf = async (dir) => (await git(['symbolic-ref', '-q', '--short', 'HEAD'], dir)).stdout.trim(); // '' when detached
const branchExists = async (top, branch) => (await git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], top)).code === 0;
const headOf = async (dir) => (await git(['rev-parse', 'HEAD'], dir)).stdout.trim();

// The folder and branch every member's work is merged into. One per session: a later request (or a run
// that ended while integrating) finds the one that is there.
export async function createIntegration(ws) {
  if (ws.integration) return ws.integration;
  const wt = path.join(ws.top, '.gathercode', 'worktrees', ws.sessionId, 'integration');
  const branch = `gathercode/${ws.sessionId}/integration`;
  if (!(await branchExists(ws.top, branch))) {
    const r = await git(['worktree', 'add', '-q', '-b', branch, wt, ws.base], ws.top);
    if (r.code !== 0) throw new Error(`git worktree add failed: ${r.stderr.trim()}`);
  } else if ((await git(['rev-parse', '--abbrev-ref', 'HEAD'], wt)).stdout.trim() !== branch) {
    await git(['worktree', 'prune'], ws.top);
    const r = await git(['worktree', 'add', '-q', wt, branch], ws.top);
    if (r.code !== 0) throw new Error(`git worktree add failed: ${r.stderr.trim()}`);
  } else if (await mergeInProgress(wt)) await git(['merge', '--abort'], wt);
  ws.integration = { dir: path.join(wt, ws.rel), worktree: wt, branch };
  return ws.integration;
}

// The next request in the same session: members start from the result so far, plus what you committed on
// your branch since. apart: members whose branch holds work that is not part of the result (left out for
// conflicts, or a solution that was not kept): it stays there, and they go on in a new branch.
// → warnings
export async function startNextRound(ws, { apart = new Set() } = {}) {
  const warnings = [];
  const { worktree } = await createIntegration(ws);
  const now = await branchOf(ws.top);
  const elsewhere = ws.on !== undefined && now !== ws.on; // on another branch now: its commits are not for this result
  const mine = elsewhere ? { ok: true } : await mergeBranch(worktree, await headOf(ws.top));
  if (elsewhere) warnings.push(`This run started on ${ws.on || 'a detached HEAD'} and your folder is on ${now || 'a detached HEAD'} now, so the team goes on from its own result, without the commits there.`);
  if (!mine.ok) {
    await git(['merge', '--abort'], worktree);
    warnings.push(`The commits on your branch conflict with the team's result${mine.conflicts.length ? ` (${mine.conflicts.join(', ')})` : ''}, so the team goes on from its own result without them.`);
  }
  if ((await git(['status', '--porcelain'], ws.top)).stdout.trim()) warnings.push("Uncommitted changes in your folder are not included in the members' working copies. Commit first if they are needed.");
  const tip = await headOf(worktree);
  for (const [name, dir] of Object.entries(ws.dirs)) {
    await commitAll(dir, `gathercode(${name}): leftovers`, ws.injectors[name]);
    if (!apart.has(name)) {
      if ((await git(['merge', '-q', '--ff-only', tip], dir)).code === 0) continue;
      if ((await mergeBranch(dir, tip)).ok) continue;
      await git(['merge', '--abort'], dir);
    }
    const own = `gathercode/${ws.sessionId}/${name}`;
    let n = 2;
    while (await branchExists(ws.top, `${own}-${n}`)) n++;
    const r = await git(['checkout', '-q', '-b', `${own}-${n}`, tip], dir);
    if (r.code !== 0) throw new Error(`Could not bring ${name}'s folder up to date: ${r.stderr.trim()}`);
    ws.branches[name] = `${own}-${n}`;
  }
  ws.base = tip;
  return warnings;
}

// One member's latest work into the result. → { changed, conflicts }
export async function intoResult(ws, name, message) {
  await commitAll(ws.dirs[name], message, ws.injectors[name]);
  const { worktree } = await createIntegration(ws);
  const before = await headOf(worktree);
  const r = await mergeBranch(worktree, ws.branches[name]);
  if (!r.ok) await git(['merge', '--abort'], worktree);
  return { changed: r.ok && (await headOf(worktree)) !== before, conflicts: r.conflicts };
}
