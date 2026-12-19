import fs from 'node:fs/promises';
import path from 'node:path';
import { git, isRepoWithCommits, isRepo } from './git.js';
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
  return { mode: 'git', root, top, rel, sessionId, base, dirs, branches, integration: null, injectors, warnings };
}

export async function createIntegration(ws) {
  const wt = path.join(ws.top, '.gathercode', 'worktrees', ws.sessionId, 'integration');
  const branch = `gathercode/${ws.sessionId}/integration`;
  const r = await git(['worktree', 'add', '-q', '-b', branch, wt, ws.base], ws.top);
  if (r.code !== 0) throw new Error(`git worktree add failed: ${r.stderr.trim()}`);
  ws.integration = { dir: path.join(wt, ws.rel), worktree: wt, branch };
  return ws.integration;
}
