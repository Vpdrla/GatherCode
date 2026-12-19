// The team's skill library: the SKILL.md folders a user already has for any of their tools (and the
// skills inside enabled Claude Code plugins), gathered once per session, copied into the session folder
// and linked into every member's workspace in that tool's own skill folder. SKILL.md is the same format
// for Claude Code, Codex, Antigravity and OpenCode, so a skill written for one works for all of them.
// Only skill folders and two keys of ~/.claude/settings.json are read: never login files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_DEPTH = 6; // plugin folders are scanned this deep at most

// Read the YAML frontmatter fields GatherCode needs (name, description).
export function readFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v === '|' || v === '>' || v === '|-' || v === '>-') {
      const block = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) block.push(lines[++i].trim());
      v = block.join(' ');
    }
    out[kv[1]] = v.replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// Skill folders directly inside dir: <dir>/<skill>/SKILL.md
function skillsIn(dir, source) {
  if (!isDir(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir).sort()) {
    if (entry.startsWith('.') || entry === 'node_modules') continue;
    const sd = path.join(dir, entry);
    const file = path.join(sd, 'SKILL.md');
    if (!isDir(sd) || !fs.existsSync(file)) continue;
    let fm = {};
    try {
      fm = readFrontmatter(fs.readFileSync(file, 'utf8').slice(0, 8000));
    } catch {
      continue;
    }
    out.push({ name: String(fm.name || entry).trim(), description: String(fm.description ?? '').trim().slice(0, 300), dir: sd, source });
  }
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Every "<plugin>/skills" folder under root, not descending into skill folders themselves.
function pluginSkillDirs(root, depth = 0) {
  if (depth > MAX_DEPTH || !isDir(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root).sort()) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const p = path.join(root, entry);
    if (!isDir(p)) continue;
    if (entry === 'skills') out.push(p);
    else out.push(...pluginSkillDirs(p, depth + 1));
  }
  return out;
}

// Skills of the Claude Code plugins that are installed and not switched off.
function claudePluginSkills(claudeHome) {
  const plugins = path.join(claudeHome, 'plugins');
  if (!isDir(plugins)) return [];
  const enabled = readJson(path.join(claudeHome, 'settings.json'))?.enabledPlugins ?? {};
  const record = readJson(path.join(plugins, 'installed_plugins.json'));
  let roots = [];
  if (record?.plugins && typeof record.plugins === 'object') {
    for (const [key, v] of Object.entries(record.plugins)) {
      if (enabled[key] === false) continue;
      for (const inst of Array.isArray(v) ? v : [v]) if (inst?.installPath) roots.push(inst.installPath);
    }
  } else {
    // no install record: installed copies live outside marketplaces/ (which holds whole catalogs)
    roots = fs.readdirSync(plugins).filter((e) => e !== 'marketplaces' && !e.startsWith('.')).map((e) => path.join(plugins, e));
  }
  return roots.flatMap((r) => pluginSkillDirs(r)).flatMap((d) => skillsIn(d, 'claude-plugin'));
}

// → [{ name, description, dir, source }], first occurrence of a name wins (project first).
export function discoverSkills({ root, home = os.homedir(), env = process.env, extraDirs = [], sources = {} } = {}) {
  const on = (k) => sources[k] !== false;
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const claudeHome = path.join(home, '.claude');
  const groups = [];
  if (root) {
    groups.push(skillsIn(path.join(root, '.gathercode', 'skills'), 'project'));
    for (const d of ['.claude/skills', '.agents/skills', '.opencode/skills', '.gemini/skills', '.qwen/skills', '.github/skills']) groups.push(skillsIn(path.join(root, d), 'project'));
  }
  for (const d of extraDirs) groups.push(skillsIn(path.resolve(root ?? '.', d), 'extra'));
  if (on('user')) {
    groups.push(skillsIn(path.join(claudeHome, 'skills'), 'claude'));
    groups.push(skillsIn(path.join(home, '.agents', 'skills'), 'agents'));
    for (const d of ['.gemini/config/skills', '.gemini/skills', '.gemini/antigravity-cli/skills']) groups.push(skillsIn(path.join(home, d), 'antigravity'));
    groups.push(skillsIn(path.join(xdg, 'opencode', 'skills'), 'opencode'));
    groups.push(skillsIn(path.join(home, '.qwen', 'skills'), 'qwen'));
    groups.push(skillsIn(path.join(home, '.copilot', 'skills'), 'copilot'));
    groups.push(skillsIn(path.join(xdg, 'amp', 'skills'), 'amp'));
  }
  if (on('claudePlugins')) groups.push(claudePluginSkills(claudeHome));
  const seen = new Set();
  const out = [];
  for (const s of groups.flat()) {
    if (s.name === 'gathercode-collab' || seen.has(s.name)) continue;
    seen.add(s.name);
    out.push(s);
  }
  return out;
}

// The skills a session shares, from the `skills` section of config.json:
// { enabled = true, extraDirs = [], claudePlugins = true, home? (tests) }.
export function findSkills(root, opts = {}) {
  if (opts.enabled === false) return [];
  return discoverSkills({ root, home: opts.home, extraDirs: opts.extraDirs ?? [], sources: { claudePlugins: opts.claudePlugins !== false } });
}

const SOURCE_LABELS = {
  project: 'This project',
  extra: 'Extra folders (skills.extraDirs)',
  claude: 'Claude Code skills',
  agents: 'Codex skills',
  antigravity: 'Antigravity and Gemini CLI skills',
  opencode: 'OpenCode skills',
  qwen: 'Qwen Code skills',
  copilot: 'Copilot CLI skills',
  amp: 'Amp skills',
  'claude-plugin': 'Claude Code plugins',
};
const SHORT_SOURCES = { project: 'project', extra: 'extra', claude: 'claude', agents: 'codex', antigravity: 'antigravity', opencode: 'opencode', qwen: 'qwen', copilot: 'copilot', amp: 'amp', 'claude-plugin': 'claude plugins' };
const plural = (n) => `${n} skill${n === 1 ? '' : 's'}`;

// "claude 3, claude plugins 12": how many skills came from where, in discovery order.
export function skillCounts(skills) {
  const counts = new Map();
  for (const s of skills) counts.set(s.source, (counts.get(s.source) ?? 0) + 1);
  return [...counts].map(([src, n]) => `${SHORT_SOURCES[src] ?? src} ${n}`).join(', ');
}

// The `gathercode skills` listing: grouped by where each skill comes from.
export function formatSkills(skills) {
  if (!skills.length) return 'No skills found. Put SKILL.md folders in ~/.claude/skills (or your other tools\' skill folders) or .gathercode/skills in this project.';
  const out = [];
  let src = null;
  for (const s of skills) {
    if (s.source !== src) {
      src = s.source;
      if (out.length) out.push('');
      out.push(SOURCE_LABELS[src] ?? src);
    }
    const d = (s.description ?? '').replace(/\s+/g, ' ').trim();
    const desc = d ? ` — ${d.length > 90 ? `${d.slice(0, 89).trimEnd()}…` : d}` : '';
    out.push(`  ${s.name}${desc}`);
  }
  out.push('', `${plural(skills.length)}, shared with every member. The same skill in this project wins over your own copy.`);
  return out.join('\n');
}

function folderSize(dir, limit) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else total += st.size;
      if (total > limit) return;
    }
  };
  walk(dir);
  return total;
}

const folderName = (name) => name.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 64) || 'skill';

// Copy the skills into dest (replacing what was there). Skills over maxBytes are skipped.
export function snapshotSkills(skills, dest, { maxBytes = 20 * 1024 * 1024, warn = () => {} } = {}) {
  fs.rmSync(dest, { recursive: true, force: true });
  const used = new Set();
  const out = [];
  for (const s of skills) {
    try {
      if (folderSize(s.dir, maxBytes) > maxBytes) {
        warn(`Skill ${s.name} is too large to share (over ${Math.round(maxBytes / 1048576) || 1} MB); skipped.`);
        continue;
      }
      let folder = folderName(s.name);
      for (let i = 2; used.has(folder); i++) folder = `${folderName(s.name)}-${i}`;
      used.add(folder);
      const p = path.join(dest, folder);
      fs.cpSync(s.dir, p, { recursive: true, dereference: true, filter: (src) => !['node_modules', '.git'].includes(path.basename(src)) });
      out.push({ ...s, folder, path: p });
    } catch (e) {
      warn(`Could not copy skill ${s.name}: ${e.message}`);
    }
  }
  return out;
}

// One line per skill for the team rules.
export function skillsIndex(skills, max = 40) {
  const lines = skills.slice(0, max).map((s) => `- ${s.name}${s.description ? `: ${s.description.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`);
  if (skills.length > max) lines.push(`- … and ${skills.length - max} more in your skill folder`);
  return lines.join('\n');
}

// Link the session's skills into a member's workspace, in the tool's own project skill folder.
export async function linkSkills(injector, tool, skills) {
  if (!tool.skillsDir || !injector) return 0;
  let n = 0;
  for (const s of skills) if (await injector.link(`${tool.skillsDir}/${s.folder}`, s.path)) n++;
  return n;
}
