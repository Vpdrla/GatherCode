import fs from 'node:fs';
import path from 'node:path';

export const has = (flags, f) => flags == null || flags.has(f);

export function agentMd(name, description, prompt) {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(String(description))}\n---\n\n${prompt}\n`;
}

export function mergeJson(orig, mutate) {
  let o = {};
  try {
    o = orig ? JSON.parse(orig) : {};
  } catch {
    o = {};
  }
  mutate(o);
  return JSON.stringify(o, null, 2);
}

export function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

export function findFile(root, name) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const hit = findFile(p, name);
      if (hit) return hit;
    }
  }
  return null;
}
