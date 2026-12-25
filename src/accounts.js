// Registry of logged-in accounts. Each account has its own folder that the tool uses as its
// config home, so several logins of the same tool can run side by side. A system account instead
// uses the tool's own config location (your everyday login). Credentials inside those folders are
// never read by GatherCode.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getTool, TOOLS } from './tools/index.js';

export function gathercodeHome() {
  return process.env.GATHERCODE_HOME || path.join(os.homedir(), '.gathercode');
}

const safe = (s) => String(s).replace(/[\\/:*?"<>|\s]+/g, '_');

export class AccountStore {
  constructor({ home = gathercodeHome(), userHome = os.homedir(), env = process.env } = {}) {
    this.home = home;
    this.userHome = userHome;
    this.env = env;
    this.file = path.join(home, 'accounts.json');
    this.claims = new Map(); // account id -> Set of member names using it now
    this.accounts = [];
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.accounts = (data.accounts ?? []).map((a) => this.#hydrate(a));
    } catch {
      this.accounts = [];
    }
  }

  // Accounts another GatherCode process registered since this one started (the UI attached to a run).
  refresh() {
    let saved = [];
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8')).accounts ?? [];
    } catch {
      /* nothing saved, or being written: keep what we have */
    }
    for (const a of saved) if (!this.get(a.tool, a.name)) this.accounts.push(this.#hydrate(a));
  }

  #hydrate(a) {
    const system = a.system === true && !!TOOLS[a.tool]?.systemDir;
    const dir = system ? TOOLS[a.tool].systemDir({ home: this.userHome, env: this.env }) : path.join(this.home, 'accounts', `${a.tool}-${safe(a.name)}`);
    return { id: `${a.tool}:${a.name}`, tool: a.tool, name: a.name, system, dir, limitedUntil: a.limitedUntil ?? null, addedAt: a.addedAt ?? Date.now(), share: Number.isInteger(a.share) && a.share > 0 ? a.share : null };
  }

  save() {
    fs.mkdirSync(this.home, { recursive: true });
    const accounts = this.accounts.map(({ tool, name, system, limitedUntil, addedAt, share }) => ({ tool, name, ...(system ? { system } : {}), limitedUntil, addedAt, ...(share ? { share } : {}) }));
    fs.writeFileSync(this.file, JSON.stringify({ accounts }, null, 2));
  }

  list(tool) {
    return this.accounts.filter((a) => !tool || a.tool === tool);
  }

  get(tool, name) {
    return this.accounts.find((a) => a.tool === tool && a.name === name) ?? null;
  }

  // system: use the tool's own login and config instead of a separate folder
  add(tool, name, { system = false } = {}) {
    const t = getTool(tool);
    name = String(name ?? '').trim();
    if (!name) throw new Error('Account name is empty.');
    if (this.get(tool, name)) throw new Error(`Account already registered: ${tool} ${name}`);
    const mine = system && this.list(tool).find((a) => a.system);
    if (mine) throw new Error(`An account already uses your own ${t.label} login: ${mine.name}.`);
    const a = this.#hydrate({ tool, name, system, addedAt: Date.now() });
    if (!a.system) fs.mkdirSync(a.dir, { recursive: true });
    this.accounts.push(a);
    this.save();
    return a;
  }

  remove(tool, name) {
    const before = this.accounts.length;
    this.accounts = this.accounts.filter((a) => !(a.tool === tool && a.name === name));
    if (this.accounts.length === before) return false;
    this.save();
    return true;
  }

  isAvailable(acct, now = Date.now()) {
    const a = this.get(acct.tool, acct.name) ?? acct;
    return !a.limitedUntil || a.limitedUntil <= now;
  }

  markLimited(acct, resetAt) {
    const a = this.get(acct.tool, acct.name);
    if (!a) return;
    a.limitedUntil = resetAt;
    this.save();
  }

  markOk(acct) {
    const a = this.get(acct.tool, acct.name);
    if (a && a.limitedUntil) {
      a.limitedUntil = null;
      this.save();
    }
  }

  earliestReset(accts) {
    const times = accts.map((x) => this.get(x.tool, x.name)?.limitedUntil).filter((t) => t);
    return times.length ? Math.min(...times) : null;
  }

  // How many members may use this account at the same time (tool default unless set).
  shareOf(acct) {
    const a = this.get(acct.tool, acct.name) ?? acct;
    return a.share ?? getTool(a.tool).share ?? 1;
  }

  setShare(tool, name, n) {
    const a = this.get(tool, name);
    if (!a) throw new Error(`No such account: ${tool} ${name}`);
    if (!Number.isInteger(n) || n < 1) throw new Error('share must be a whole number of 1 or more.');
    a.share = n;
    this.save();
    return a;
  }

  holders(acct) {
    return [...(this.claims.get(acct.id) ?? [])];
  }

  holder(acct) {
    return this.holders(acct)[0] ?? null;
  }

  canUse(acct, member) {
    const set = this.claims.get(acct.id);
    return !set || set.has(member) || set.size < this.shareOf(acct);
  }

  claim(acct, member) {
    if (!this.canUse(acct, member)) return false;
    if (!this.claims.has(acct.id)) this.claims.set(acct.id, new Set());
    this.claims.get(acct.id).add(member);
    return true;
  }

  release(acct, member) {
    const set = this.claims.get(acct.id);
    if (!set) return;
    set.delete(member);
    if (!set.size) this.claims.delete(acct.id);
  }
}
