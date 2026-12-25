// Session persistence: <root>/.gathercode/sessions/<id>/state.json
import fs from 'node:fs';
import path from 'node:path';
import { sessionDirFor } from './setup.js';

export const statePath = (root, id) => path.join(sessionDirFor(root, id), 'state.json');

export function saveState(root, id, data) {
  const file = statePath(root, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
  return file;
}

export function loadState(root, id) {
  const file = statePath(root, id);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot load session ${id} (${file}): ${e.code ?? e.message}`);
  }
  if (data?.version !== 1) throw new Error(`Unknown save format for session ${id}.`);
  return data;
}

// Sessions in this folder, newest first: [{id, task, phase, updatedAt}]
export function listSessions(root) {
  const dir = path.join(root, '.gathercode', 'sessions');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .map((id) => {
      try {
        const file = statePath(root, id);
        const st = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { id, task: st.task, phase: st.cleaned ? 'cleaned' : st.phase, updatedAt: fs.statSync(file).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
