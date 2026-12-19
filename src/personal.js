// Your personal setup (plugins, custom agents and commands, personal instructions and rules) for members
// that run on an isolated account. Each tool lists what is safe to share (tool.personal): folders are
// linked, single files are copied. Some entries are shared only when you choose (personalSetup in
// config.json): your permission rules (on by default), hooks and MCP servers (off by default). Login
// files and every other setting are never read, linked or copied. A system account already uses the
// tool's own folder, so it is never touched.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getTool } from './tools/index.js';

const MANIFEST = '.gathercode-personal.json'; // what GatherCode put in the account folder

const lstat = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const readBuf = (p) => {
  try {
    return fs.statSync(p).isFile() ? fs.readFileSync(p) : null;
  } catch {
    return null;
  }
};
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// config.json "personalSetup": true | false | { permissions, hooks, mcpServers } → what to share, or null
export function normalizePersonal(v) {
  if (v === false || v === null || (isObject(v) && v.enabled === false)) return null;
  const o = isObject(v) ? v : {};
  return { permissions: o.permissions !== false, hooks: o.hooks === true, mcpServers: o.mcpServers === true };
}

// → the tool's entries you share now (entries with `when` only while that option is on)
function specs(tool, { home = os.homedir(), env = process.env, share = normalizePersonal(true) } = {}) {
  if (!tool.personal) return [];
  const all = [tool.personal({ home, env })].flat().filter(Boolean);
  return all.map((e) => (e.when && !share?.[e.when] ? { ...e, off: true } : e));
}

// What of your setup exists for each tool: { claude: ['plugins', 'CLAUDE.md'], ... }
export function personalSummary(ids, opts = {}) {
  const out = {};
  for (const id of ids) {
    const have = new Set();
    for (const s of specs(getTool(id), opts)) {
      if (s.off) continue;
      for (const d of s.dirs ?? []) if (isDir(path.join(s.src, d))) have.add(d);
      for (const f of s.files ?? []) if (readBuf(path.join(s.src, f)) !== null) have.add(f);
    }
    if (have.size) out[id] = [...have];
  }
  return out;
}

// Link (folders) and copy (files) your setup into an isolated account folder. Entries the account
// already has of its own are left alone; GatherCode's own earlier links and copies are refreshed.
// → names of the entries in place.
export function linkPersonalSetup(tool, acct, opts = {}) {
  if (acct.system) return [];
  const all = specs(tool, opts);
  const keys = tool.personalKeys ? tool.personalKeys({ home: opts.home ?? os.homedir(), env: opts.env ?? process.env }) : [];
  if (!all.length && !keys.length) return [];
  const manifestFile = path.join(acct.dir, MANIFEST);
  const manifest = readJson(manifestFile) ?? {};
  manifest.links ??= {};
  manifest.files ??= {};
  manifest.keys ??= {};
  const before = JSON.stringify(manifest);
  const out = new Set();
  for (const s of all) linkEntry(s, acct, manifest, out);
  const share = opts.share ?? normalizePersonal(true);
  for (const k of keys) shareKey(k, acct, manifest, !!share?.[k.when], out);
  if (JSON.stringify(manifest) !== before) {
    fs.mkdirSync(acct.dir, { recursive: true });
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  }
  return [...out];
}

// One key of one of your settings files (e.g. agy's permission rules) into the account's own file of the
// same name, next to what the tool wrote there itself; taken out again when you stop sharing it.
function shareKey(k, acct, manifest, on, out) {
  const to = path.join(acct.dir, k.to);
  const id = `${k.to}#${k.key}`;
  const mine = readJson(k.from);
  const value = on && isObject(mine) ? mine[k.key] : undefined;
  const cur = readJson(to);
  if (value === undefined) {
    if (manifest.keys[id] && isObject(cur) && k.key in cur) {
      delete cur[k.key];
      fs.writeFileSync(to, JSON.stringify(cur, null, 2));
    }
    delete manifest.keys[id];
    return;
  }
  if (isObject(cur) && k.key in cur && !manifest.keys[id]) return; // the account's own
  const next = { ...(isObject(cur) ? cur : {}), [k.key]: value };
  if (JSON.stringify(next) !== JSON.stringify(cur)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, JSON.stringify(next, null, 2));
  }
  manifest.keys[id] = true;
  out.add(k.key);
}

function linkEntry(s, acct, manifest, outSet) {
  const root = path.join(acct.dir, s.dst ?? '');
  if (path.resolve(s.src) === path.resolve(root)) return;
  const out = { push: (x) => outSet.add(x) };
  const off = !!s.off; // an entry you do not share now: GatherCode's earlier copies and links go

  for (const d of s.dirs ?? []) {
    const from = path.join(s.src, d);
    const to = path.join(root, d);
    const key = path.posix.join(s.dst ?? '', d);
    const st = lstat(to);
    const ours = !!manifest.links[key] && st?.isSymbolicLink();
    if (off || !isDir(from)) {
      if (ours) fs.rmSync(to, { force: true, recursive: true });
      delete manifest.links[key];
      continue;
    }
    if (st && !ours) {
      // the account has its own, or a link it made itself
      if (st.isSymbolicLink() && real(to) === real(from)) out.push(d);
      continue;
    }
    if (ours && real(to) === real(from)) {
      out.push(d);
      continue;
    }
    if (ours) fs.rmSync(to, { force: true, recursive: true });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    manifest.links[key] = from;
    out.push(d);
  }

  for (const f of s.files ?? []) {
    const from = path.join(s.src, f);
    const to = path.join(root, f);
    const key = path.posix.join(s.dst ?? '', f);
    const text = off ? null : readBuf(from);
    const cur = readBuf(to);
    const ours = !!manifest.files[key] && cur !== null && hash(cur) === manifest.files[key];
    if (text === null) {
      if (ours) fs.rmSync(to, { force: true });
      delete manifest.files[key];
      continue;
    }
    if (cur !== null && !ours) {
      if (!lstat(to)) delete manifest.files[key];
      continue; // the account's own file
    }
    if (cur === null && lstat(to)) continue; // something else is there (a folder?): leave it
    if (cur === null || !cur.equals(text)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text);
    }
    manifest.files[key] = hash(text);
    out.push(f);
  }
}

// The only two keys read from your Claude Code settings: which plugins are on, and where their
// marketplaces are. Everything else in that file (env, API key helpers, ...) stays unread.
export function claudePluginSettings({ home = os.homedir(), env = process.env } = {}) {
  const file = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json');
  const s = readJson(file);
  if (!isObject(s)) return {};
  const out = {};
  if (isObject(s.enabledPlugins)) out.enabledPlugins = s.enabledPlugins;
  if (isObject(s.extraKnownMarketplaces)) out.extraKnownMarketplaces = s.extraKnownMarketplaces;
  return out;
}

// Extra settings a tool's member files carry for your setup (only Claude Code has any): your plugins,
// your permission rules (not defaultMode: the team's permission setting decides the mode) and, when you
// choose, your hooks.
export function personalSettings(tool, opts = {}) {
  if (tool.id !== 'claude') return {};
  const share = opts.share ?? normalizePersonal(true);
  const out = claudePluginSettings(opts);
  const s = readJson(path.join((opts.env ?? process.env).CLAUDE_CONFIG_DIR || path.join(opts.home ?? os.homedir(), '.claude'), 'settings.json'));
  if (share?.permissions && isObject(s?.permissions)) {
    const { defaultMode, ...rules } = s.permissions; // eslint-disable-line no-unused-vars
    if (Object.keys(rules).length) out.permissions = rules;
  }
  if (share?.hooks && isObject(s?.hooks)) out.hooks = s.hooks;
  return out;
}

// Your own MCP servers, when you choose to share them (personalSetup.mcpServers). Claude Code: only the
// "mcpServers" key of ~/.claude.json (your user-level servers; never your account or other projects).
// Antigravity's mcp_config.json is copied as a file (tool.personal).
export function personalMcpServers(tool, opts = {}) {
  const share = opts.share ?? normalizePersonal(true);
  if (tool.id !== 'claude' || !share?.mcpServers) return {};
  const env = opts.env ?? process.env;
  const file = env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(opts.home ?? os.homedir(), '.claude.json');
  const s = readJson(file);
  return isObject(s?.mcpServers) ? s.mcpServers : {};
}
