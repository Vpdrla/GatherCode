// Files GatherCode adds to an agent's workspace (rules, agy MCP config, agent defs, skills).
// They must never be committed: restoreAll() before committing, reapply() right after.
import fs from 'node:fs/promises';
import path from 'node:path';

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function lexists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function readOrNull(p) {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return null;
  }
}

export class Injector {
  constructor(dir) {
    this.dir = dir;
    this.entries = new Map(); // rel -> { original: string|null, content: string } or { original: null, link: target }
    this.createdDirs = new Set();
  }

  // note every folder level inside this.dir that is missing, so restore can remove them again
  // (not mkdir's return value: on Windows it does not always match the path we built)
  async #parent(abs) {
    const missing = [];
    for (let d = path.dirname(abs); d.length > this.dir.length && !(await exists(d)); d = path.dirname(d)) missing.push(d);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    for (const d of missing) this.createdDirs.add(d);
  }

  async #write(rel, content) {
    const abs = path.join(this.dir, rel);
    await this.#parent(abs);
    await fs.writeFile(abs, content);
  }

  async #writeLink(rel, target) {
    const abs = path.join(this.dir, rel);
    await this.#parent(abs);
    await fs.rm(abs, { force: true });
    await fs.symlink(target, abs, process.platform === 'win32' ? 'junction' : 'dir');
  }

  // Link a folder into the workspace (a shared skill). Paths the project already has are left alone.
  async link(rel, target) {
    rel = rel.split(path.sep).join('/');
    const prev = this.entries.get(rel);
    if (prev && !prev.link) return false;
    if (!prev && (await lexists(path.join(this.dir, rel)))) return false;
    this.entries.set(rel, { original: null, link: target });
    await this.#writeLink(rel, target);
    return true;
  }

  async put(rel, contentOrFn) {
    rel = rel.split(path.sep).join('/');
    const prev = this.entries.get(rel);
    const original = prev ? prev.original : await readOrNull(path.join(this.dir, rel));
    const content = typeof contentOrFn === 'function' ? contentOrFn(original) : contentOrFn;
    this.entries.set(rel, { original, content });
    await this.#write(rel, content);
  }

  paths() {
    return [...this.entries.keys()];
  }

  async restoreAll() {
    for (const [rel, { original }] of this.entries) {
      const abs = path.join(this.dir, rel);
      if (original === null) await fs.rm(abs, { force: true });
      else await fs.writeFile(abs, original);
    }
    const dirs = [...this.createdDirs].sort((a, b) => b.length - a.length);
    for (const d of dirs) {
      try {
        await fs.rmdir(d);
      } catch {
        /* not empty or gone */
      }
    }
  }

  // For resume after a crash or stop: what to put back so injected files never get committed.
  snapshot() {
    return { dir: this.dir, entries: [...this.entries].map(([rel, e]) => [rel, e.original]), createdDirs: [...this.createdDirs] };
  }

  static async revert(snap) {
    for (const [rel, original] of snap?.entries ?? []) {
      const abs = path.join(snap.dir, rel);
      try {
        if (original === null) await fs.rm(abs, { force: true });
        else await fs.writeFile(abs, original);
      } catch {
        /* folder gone */
      }
    }
    for (const d of [...(snap?.createdDirs ?? [])].sort((a, b) => b.length - a.length)) {
      try {
        await fs.rmdir(d);
      } catch {
        /* not empty or gone */
      }
    }
  }

  async reapply() {
    for (const [rel, e] of this.entries) await (e.link ? this.#writeLink(rel, e.link) : this.#write(rel, e.content));
  }
}
