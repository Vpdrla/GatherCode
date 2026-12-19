// Project trust: what a project's own files would make members run (MCP servers, hooks, plugins,
// helper commands), and whether you said yes to exactly that. GatherCode runs each CLI without its
// own UI, which skips the CLI's trust prompt, so GatherCode asks instead. The answer is kept in your
// own GATHERCODE_HOME (trust.json), per project folder and per fingerprint of what would run: when
// that changes, you are asked again. Only the parts that run something are read.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gathercodeHome } from './accounts.js';

const readJson = (file) => {
  if (!fs.existsSync(file)) return { missing: true };
  try {
    return { data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return { unreadable: true };
  }
};

const fileHash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const cmdOf = (s) => (isObj(s) ? (s.url ? s.url : [s.command, ...(Array.isArray(s.args) ? s.args : [])].flat().filter(Boolean).join(' ')) : String(s));

// MCP servers in { mcpServers: {...} } (Claude Code, Antigravity, GatherCode) files
function mcpFile(items, dir, where, tool, key = 'mcpServers') {
  const r = readJson(path.join(dir, where));
  if (r.missing) return;
  if (r.unreadable) return items.push({ tool, where, what: 'could not be read, so it counts as code to trust' });
  for (const [name, s] of Object.entries(isObj(r.data?.[key]) ? r.data[key] : {})) {
    if (name !== 'gathercode') items.push({ tool, where, what: `MCP server "${name}": ${cmdOf(s)}` }); // GatherCode's own bridge
  }
}

const CLAUDE_HELPERS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'];

function claudeSettings(items, dir, where) {
  const r = readJson(path.join(dir, where));
  if (r.missing) return;
  if (r.unreadable) return items.push({ tool: 'claude', where, what: 'could not be read, so it counts as code to trust' });
  const s = isObj(r.data) ? r.data : {};
  for (const [event, groups] of Object.entries(isObj(s.hooks) ? s.hooks : {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) items.push({ tool: 'claude', where, what: `${event} hook: ${h?.command ?? h?.url ?? h?.prompt ?? JSON.stringify(h)}` });
    }
  }
  for (const k of CLAUDE_HELPERS) if (s[k]) items.push({ tool: 'claude', where, what: `${k}: ${s[k]}` });
  if (s.statusLine) items.push({ tool: 'claude', where, what: `status line: ${s.statusLine.command ?? JSON.stringify(s.statusLine)}` });
  for (const [p, on] of Object.entries(isObj(s.enabledPlugins) ? s.enabledPlugins : {})) if (on) items.push({ tool: 'claude', where, what: `plugin: ${p}` });
  for (const m of Object.keys(isObj(s.extraKnownMarketplaces) ? s.extraKnownMarketplaces : {})) items.push({ tool: 'claude', where, what: `plugin marketplace: ${m}` });
}

function opencodeConfig(items, dir) {
  for (const where of ['opencode.json', 'opencode.jsonc']) {
    const r = readJson(path.join(dir, where));
    if (r.missing) continue;
    if (r.unreadable) {
      items.push({ tool: 'opencode', where, what: 'could not be read, so it counts as code to trust' });
      continue;
    }
    const mcp = isObj(r.data?.mcp) ? r.data.mcp : {};
    for (const [name, s] of Object.entries(isObj(mcp.servers) ? mcp.servers : mcp)) {
      if (name === 'servers' || name === 'gathercode') continue;
      items.push({ tool: 'opencode', where, what: `MCP server "${name}": ${cmdOf(s)}` });
    }
    for (const p of Array.isArray(r.data?.plugin) ? r.data.plugin : []) items.push({ tool: 'opencode', where, what: `plugin: ${p}` });
  }
  for (const d of ['.opencode/plugin', '.opencode/plugins']) {
    const abs = path.join(dir, d);
    let names = [];
    try {
      names = fs.readdirSync(abs).filter((f) => fs.statSync(path.join(abs, f)).isFile());
    } catch {
      continue;
    }
    for (const f of names.sort()) items.push({ tool: 'opencode', where: `${d}/${f}`, what: `plugin file (${fileHash(path.join(abs, f))})` });
  }
}

// Antigravity: workspace hooks and plugins
function agyExtras(items, dir) {
  const hooks = path.join(dir, '.agents', 'hooks.json');
  if (fs.existsSync(hooks)) items.push({ tool: 'agy', where: '.agents/hooks.json', what: `hooks (${fileHash(hooks)})` });
  let plugins = [];
  try {
    plugins = fs.readdirSync(path.join(dir, '.agents', 'plugins'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return;
  }
  for (const p of plugins.sort()) items.push({ tool: 'agy', where: `.agents/plugins/${p}`, what: 'plugin' });
}

function codexConfig(items, dir) {
  const abs = path.join(dir, '.codex');
  let names = [];
  try {
    names = fs.readdirSync(abs).filter((f) => /\.(toml|json|rules)$/.test(f) && fs.statSync(path.join(abs, f)).isFile());
  } catch {
    return;
  }
  for (const f of names.sort()) items.push({ tool: 'codex', where: `.codex/${f}`, what: `Codex project settings (${fileHash(path.join(abs, f))})` });
}

// → [{ tool: 'gathercode'|'claude'|'agy'|'opencode'|'codex', where, what }]
export function projectRunnables(dir) {
  const items = [];
  mcpFile(items, dir, '.gathercode/config.json', 'gathercode');
  mcpFile(items, dir, '.mcp.json', 'claude');
  claudeSettings(items, dir, '.claude/settings.json');
  claudeSettings(items, dir, '.claude/settings.local.json');
  mcpFile(items, dir, '.agents/mcp_config.json', 'agy');
  agyExtras(items, dir);
  opencodeConfig(items, dir);
  codexConfig(items, dir);
  return items;
}

const fingerprint = (items) => crypto.createHash('sha256').update(JSON.stringify(items.map((i) => [i.tool, i.where, i.what]))).digest('hex');
const keyOf = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};
const trustFile = (home) => path.join(home, 'trust.json');

function readTrust(home) {
  const r = readJson(trustFile(home));
  return isObj(r.data?.projects) ? r.data : { version: 1, projects: {} };
}

function writeTrust(home, data) {
  fs.mkdirSync(home, { recursive: true });
  const file = trustFile(home);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows */
  }
}

// → { items, trusted, explicit, untrustedTools: [] }. trusted: nothing to run, or you said yes to this.
export function trustState(dir, { home = gathercodeHome() } = {}) {
  const items = projectRunnables(dir);
  const explicit = items.length > 0 && readTrust(home).projects[keyOf(dir)]?.fingerprint === fingerprint(items);
  const trusted = !items.length || explicit;
  return { items, trusted, explicit, untrustedTools: trusted ? [] : [...new Set(items.map((i) => i.tool))] };
}

export function trustProject(dir, { home = gathercodeHome() } = {}) {
  const data = readTrust(home);
  data.projects[keyOf(dir)] = { fingerprint: fingerprint(projectRunnables(dir)), at: new Date().toISOString() };
  writeTrust(home, data);
}

export function forgetProject(dir, { home = gathercodeHome() } = {}) {
  const data = readTrust(home);
  const had = !!data.projects[keyOf(dir)];
  delete data.projects[keyOf(dir)];
  writeTrust(home, data);
  return had;
}

const TOOL_LABEL = { gathercode: 'every member', claude: 'Claude Code members', agy: 'Antigravity members', opencode: 'OpenCode members', codex: 'Codex members' };

export function formatRunnables(items) {
  const out = [];
  for (const tool of Object.keys(TOOL_LABEL)) {
    const mine = items.filter((i) => i.tool === tool);
    if (!mine.length) continue;
    out.push(`  For ${TOOL_LABEL[tool]}:`);
    for (const i of mine) out.push(`    ${i.where}: ${i.what}`);
  }
  return out.join('\n');
}
