// GatherCode settings: <GATHERCODE_HOME>/config.json, then <workspace>/.gathercode/config.json, then overrides.
import fs from 'node:fs';
import path from 'node:path';
import { gathercodeHome } from './accounts.js';
import { trustState } from './trust.js';

const tool = (command) => ({ command, prefixArgs: [], extraArgs: [] });

export const DEFAULTS = Object.freeze({
  language: 'English', // free text: the language members write messages and reports in
  turnTimeoutMin: 30,
  mcpServers: {},
  // SKILL.md folders every member gets (from your tools, enabled Claude Code plugins and this project)
  skills: { enabled: true, extraDirs: [], claudePlugins: true },
  // members on isolated accounts get your plugins, custom agents and commands, personal instructions and rules;
  // { permissions (on), hooks (off), mcpServers (off) } chooses what else (false: nothing)
  personalSetup: true,
  // --sandbox / team.json "sandbox": true runs members in containers of this image (gathercode sandbox build)
  sandbox: { image: 'gathercode-sandbox', runtime: 'docker', base: 'node:22-bookworm-slim', host: null, env: [], mounts: [] },
  // tell you when the team needs you or is done: terminal bell, desktop notification, webhook (Slack, Discord, ...)
  notify: { bell: true, desktop: true, webhook: null, events: ['approval', 'question', 'permission', 'stuck', 'paused', 'done', 'error'] },
  tools: {
    claude: tool('claude'),
    agy: tool('agy'), // add "exclusive": true/false to override (default: true on macOS/Windows)
    codex: tool('codex'),
    opencode: tool('opencode'),
    gemini: tool('gemini'),
    qwen: tool('qwen'),
    copilot: tool('copilot'),
    amp: tool('amp'),
  },
});

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, extra) {
  if (!isPlainObject(extra)) return structuredClone(base);
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) continue;
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : structuredClone(v);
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

// Settings a project's own .gathercode/config.json may not set: a cloned repository must not be
// able to send your tasks and questions somewhere else, or choose what runs your accounts and
// what the sandbox lets in (its runtime, image, mounts and variables). Turning the sandbox on
// (team.json "sandbox": true) only takes access away, so a project may do that.
const USER_ONLY = [['notify', 'webhook'], ['sandbox'], ...['command', 'prefixArgs'].map((k) => ['tools', '*', k])];

export function loadConfig({ workspace, overrides = {}, home = gathercodeHome() } = {}) {
  let cfg = structuredClone(DEFAULTS);
  const ignored = [];
  const project = workspace ? readJson(path.join(workspace, '.gathercode', 'config.json')) : null;
  // Drops one key path (a "*" step means every key at that level) from the project layer.
  const drop = (obj, keys, at = []) => {
    if (!isPlainObject(obj)) return;
    const [k, ...more] = keys;
    for (const key of k === '*' ? Object.keys(obj) : [k]) {
      if (obj[key] === undefined) continue;
      if (more.length) drop(obj[key], more, [...at, key]);
      else (ignored.push([...at, key].join('.')), delete obj[key]);
    }
  };
  for (const keys of USER_ONLY) drop(project, keys);
  // a project's own MCP servers run only once you trust the project (gathercode trust)
  const heldBack = [];
  if (isPlainObject(project?.mcpServers) && Object.keys(project.mcpServers).length && workspace && !trustState(workspace, { home }).trusted) {
    heldBack.push(...Object.keys(project.mcpServers));
    delete project.mcpServers;
  }
  for (const layer of [readJson(path.join(home, 'config.json')), project, overrides]) cfg = deepMerge(cfg, layer);
  cfg.ignored = ignored; // project settings left out (set them in ~/.gathercode/config.json instead)
  cfg.heldBack = heldBack; // the project's MCP servers, until you trust it
  return cfg;
}
