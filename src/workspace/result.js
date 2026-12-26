// What happens to a run's result: bringing it into the branch you are on, and removing the folders and
// branches of runs you no longer need. Both act on your repository, so they stop rather than guess.
import fs from 'node:fs';
import path from 'node:path';
import { git, conflictedFiles, mergeInProgress, identity } from './git.js';
import { listSessions, loadState, saveState } from '../team/state.js';

const out = async (args, cwd) => (await git(args, cwd)).stdout.trim();
const lines = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);
const isIn = async (top, ref, into) => (await git(['merge-base', '--is-ancestor', ref, into], top)).code === 0;
const oneLine = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const some = (list, n = 5) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;
export const resultBranch = (id) => `gathercode/${id}/integration`;

// → { ok, text, into?, tip?, squash? }. merged: the last merge recorded for this session (a squash leaves
// no trace in git's history).
export async function mergeResult({ root, branch, task, squash = false, merged = null }) {
  const no = (text) => ({ ok: false, text });
  const top = await out(['rev-parse', '--show-toplevel'], root);
  if (!top || (await git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], top)).code !== 0) return no(`The result branch ${branch} is not there.`);
  const into = await out(['symbolic-ref', '-q', '--short', 'HEAD'], top);
  if (!into) return no('Your folder is not on a branch (detached HEAD). Check out the branch the result should go into, then try again.');
  if (await mergeInProgress(top)) return no('A merge is already in progress in your folder. Finish or abort it first.');
  const tip = await out(['rev-parse', branch], top);
  if ((await isIn(top, tip, 'HEAD')) || (merged?.tip === tip && merged.into === into)) return { ...no(`The result is already in ${into}.`), into };
  const dirty = lines((await git(['status', '--porcelain', '--untracked-files=no'], top)).stdout).map((l) => l.replace(/^\S+\s+/, ''));
  if (dirty.length) return no(`You have uncommitted changes (${some(dirty)}). Commit or stash them, then try again.`);

  const message = `GatherCode: ${oneLine(task, 100)}`;
  const who = await identity(top);
  const r = squash ? await git([...who, 'merge', '--squash', branch], top) : await git([...who, 'merge', '--no-ff', '-m', message, branch], top);
  const done = r.code === 0 && squash ? await git([...who, 'commit', '-q', '-m', message], top) : r;
  if (done.code !== 0) {
    const conflicts = await conflictedFiles(top);
    const why = (done.stderr || done.stdout).trim();
    // your tracked files had no changes of their own, so this only takes back what the merge did
    if (squash) await git(['reset', '-q', '--merge'], top);
    else if (await mergeInProgress(top)) await git(['merge', '--abort'], top);
    return no(
      conflicts.length
        ? `The result conflicts with ${into} in ${some(conflicts)}, so nothing was changed. Commit what you have and ask the team to go on ("bring this up to date with ${into}"), or merge it yourself: git merge ${branch}`
        : `git could not merge the result, so nothing was changed: ${oneLine(why, 400)}`,
    );
  }
  const files = lines(await out(['diff', '--name-only', 'HEAD~1', 'HEAD'], top)).length;
  return { ok: true, into, tip, squash, files, text: `The result is now in ${into}: ${files} file${files === 1 ? '' : 's'} changed${squash ? ', in one commit' : ''}. (To take it back: git reset --hard HEAD~1)` };
}

const alive = (pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

// gathercode merge: a session that no process has open.
export async function mergeSession(root, id, { squash = false } = {}) {
  const st = loadState(root, id);
  if (st.ws?.mode !== 'git') return { ok: false, text: 'That run worked in your folder directly (no git), so its result is already there.' };
  if (st.cleaned) return { ok: false, text: `Session ${id} was cleaned up; its branches are gone.` };
  if (!(st.hasResult ?? st.phase === 'done')) return { ok: false, text: `Session ${id} has no result yet (it is ${st.phase}). Continue it with: gathercode --resume ${id}` };
  const r = await mergeResult({ root, branch: resultBranch(id), task: st.task, squash, merged: st.merged });
  if (r.ok) saveState(root, id, { ...st, merged: { into: r.into, tip: r.tip, squash, at: Date.now() } });
  return r;
}

// Folders and branches of sessions, by session id: what git and .gathercode/worktrees have.
async function leftovers(top) {
  const all = new Map();
  const at = (id) => all.get(id) ?? all.set(id, { id, branches: [], worktrees: [] }).get(id);
  for (const b of lines(await out(['for-each-ref', '--format=%(refname:short)', 'refs/heads/gathercode/'], top))) {
    const [, id, member] = b.split('/');
    if (id && member) at(id).branches.push(b);
  }
  const base = path.join(top, '.gathercode', 'worktrees');
  let dirs = [];
  try {
    dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    /* none */
  }
  for (const d of dirs) at(d.name).worktrees = fs.readdirSync(path.join(base, d.name), { withFileTypes: true }).filter((w) => w.isDirectory()).map((w) => path.join(base, d.name, w.name));
  return [...all.values()];
}

// Why a session must stay (null: it can go). hard: not even with --force.
async function keepReason(top, s, st, into) {
  if (st && alive(st.pid)) return { hard: true, why: 'it is open in a running GatherCode' };
  if (!st) return { why: 'GatherCode has no record of it' };
  const tip = s.branches.includes(resultBranch(s.id)) ? await out(['rev-parse', resultBranch(s.id)], top) : null;
  if (!(st.hasResult ?? st.phase === 'done')) return { why: `it is not finished (${st.phase}): gathercode --resume ${s.id}` };
  for (const w of s.worktrees) if (await out(['status', '--porcelain'], w)) return { why: `there are uncommitted files in ${path.relative(top, w)}` };
  const landed = !tip || (await isIn(top, tip, 'HEAD')) || st.merged?.tip === tip || !(await out(['diff', '--name-only', st.ws.start ?? st.ws.base, tip], top));
  if (!landed) return { why: `its result is not in ${into} yet: gathercode merge ${s.id}` };
  const only = [];
  for (const b of s.branches) if (!(await isIn(top, b, 'HEAD')) && !(tip && (await isIn(top, b, tip)))) only.push(b);
  return only.length ? { why: `some work is only on its branches (${some(only, 3)}): gathercode clean ${s.id} --force removes it` } : null;
}

// Removes the folders and branches of finished sessions whose work is in your branch. id: only that one.
// force: also one with work that would be lost (needs id). Reports and logs stay.
// → { removed: [{ id, task }], kept: [{ id, task, why }] }
export async function cleanSessions(root, { id = null, force = false, dryRun = false, except = [] } = {}) {
  const removed = [];
  const kept = [];
  const top = await out(['rev-parse', '--show-toplevel'], root);
  const tasks = new Map(listSessions(root).map((s) => [s.id, s.task]));
  const found = top ? (await leftovers(top)).filter((s) => (!id || s.id === id) && !except.includes(s.id)) : [];
  if (id && !found.length) return { removed, kept: [{ id, task: tasks.get(id) ?? '', why: tasks.has(id) ? 'it left nothing to clean' : 'No such session in this folder' }] };
  const into = (await out(['symbolic-ref', '-q', '--short', 'HEAD'], top || root)) || 'your branch';
  for (const s of found) {
    const task = oneLine(tasks.get(s.id) ?? '', 60);
    let st = null;
    try {
      st = loadState(root, s.id);
    } catch {
      /* no record, or not readable */
    }
    const keep = await keepReason(top, s, st, into);
    if (keep && (keep.hard || !(force && id))) {
      kept.push({ id: s.id, task, why: keep.why });
      continue;
    }
    if (!dryRun) {
      for (const w of s.worktrees) await git(['worktree', 'remove', '--force', w], top);
      fs.rmSync(path.join(top, '.gathercode', 'worktrees', s.id), { recursive: true, force: true });
      await git(['worktree', 'prune'], top);
      if (s.branches.length) await git(['branch', '-q', '-D', ...s.branches], top);
      if (st) saveState(root, s.id, { ...st, cleaned: true });
    }
    removed.push({ id: s.id, task });
  }
  return { removed, kept };
}

export function formatClean({ removed, kept }, { dryRun = false } = {}) {
  const row = (s) => `${s.id}${s.task ? ` (${s.task})` : ''}`;
  if (!removed.length && !kept.length) return 'Nothing to clean: no earlier run left folders or branches here.';
  return [...removed.map((s) => `${dryRun ? 'Would remove' : 'Removed'} ${row(s)}: its work folders and branches`), ...kept.map((s) => `Kept ${row(s)}: ${s.why}`)].join('\n');
}
