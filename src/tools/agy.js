// Antigravity CLI (`agy`). No system-prompt flag: rules, MCP config and agents are injected into the workspace.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgyParser } from './parse-agy.js';
import { has, agentMd, mergeJson } from './shared.js';

// In a headless run agy refuses whatever would need someone to approve it: commands, and MCP tools,
// GatherCode's own included. Permission "auto" allows those (with your own rules, deny included, kept);
// "ask" only GatherCode's bridge; "yolo" skips the checks (your deny rules still apply).
const RULE_KEYS = ['allow', 'deny', 'ask'];
const list = (v) => (Array.isArray(v) ? v.filter((r) => typeof r === 'string') : []);
function sessionRules(permission, ao) {
  const mine = ao.permissions ?? {};
  const servers = ao.mcpNames?.length ? ao.mcpNames : ['gathercode'];
  const ours = permission === 'ask' ? ['mcp(gathercode/*)'] : ['command(*)', 'url(*)', ...servers.map((n) => `mcp(${n}/*)`)];
  return { allow: [...new Set([...list(mine.allow), ...ours])], deny: list(mine.deny), ask: list(mine.ask) };
}

// Only the permissions key of the account's agy settings (on your own login, ~/.gemini is the account folder)
function accountRules({ accountDir, system }) {
  if (!accountDir) return { allow: [], deny: [], ask: [] };
  const file = system ? path.join(accountDir, 'antigravity-cli', 'settings.json') : path.join(accountDir, 'home', '.gemini', 'antigravity-cli', 'settings.json');
  let p = null;
  try {
    p = JSON.parse(fs.readFileSync(file, 'utf8'))?.permissions;
  } catch {
    /* no settings file, or not JSON */
  }
  return Object.fromEntries(RULE_KEYS.map((k) => [k, list(p?.[k])]));
}

export default {
  id: 'agy',
  label: 'Antigravity',
  defaultCommand: 'agy',
  supportsSubagents: true,
  rulesVia: 'workspace-file',
  helpArgs: ['--help'],
  share: 1, // members that may use one account at once (agy keeps a per-login lock)
  skillsDir: '.agents/skills', // project skill folder this tool reads
  requiredFlags: ['--input-format', '--output-format'],
  install: 'see https://antigravity.google/docs/cli/install',

  accountEnv(dir) {
    const home = path.join(dir, 'home');
    const env = { HOME: home, USERPROFILE: home };
    // keep the user's git identity even though HOME moved
    const gitconfig = path.join(os.homedir(), '.gitconfig');
    if (fs.existsSync(gitconfig)) env.GIT_CONFIG_GLOBAL = gitconfig;
    return env;
  },

  systemDir: ({ home }) => path.join(home, '.gemini'),
  // your setup shared with isolated accounts (never ~/.gemini itself: it holds the sign-in): plugins and
  // global rules always; hooks and MCP servers when you choose (personalSetup.hooks / .mcpServers)
  personal: ({ home }) => [
    { src: path.join(home, '.gemini', 'config'), dst: 'home/.gemini/config', dirs: ['plugins', 'rules'], files: ['AGENTS.md', 'GEMINI.md'] },
    { src: path.join(home, '.gemini'), dst: 'home/.gemini', files: ['AGENTS.md', 'GEMINI.md'] },
    { src: path.join(home, '.gemini', 'config'), dst: 'home/.gemini/config', files: ['hooks.json'], when: 'hooks' },
    { src: path.join(home, '.gemini', 'config'), dst: 'home/.gemini/config', files: ['mcp_config.json'], when: 'mcpServers' },
  ],
  // your permission rules (personalSetup.permissions), only that key of the CLI's settings.json
  personalKeys: ({ home }) => [{ from: path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), to: 'home/.gemini/antigravity-cli/settings.json', key: 'permissions', when: 'permissions' }],

  buildArgs(o = {}, flags = null) {
    // no -p: in stream-json input mode agy reads the prompt only from stdin and refuses one on the command line
    const a = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
    const opt = (flag, v) => v && has(flags, flag) && a.push(flag, v);
    opt('--conversation', o.sessionId);
    opt('--model', o.model);
    opt('--effort', o.effort);
    if (o.timeoutMin) opt('--print-timeout', `${o.timeoutMin}m`);
    if (o.permission === 'yolo') {
      if (has(flags, '--dangerously-skip-permissions')) a.push('--dangerously-skip-permissions');
    } else if (has(flags, '--settings')) {
      // settings for this run only, never saved; they replace the permissions key of settings.json, so
      // your own rules are carried in
      a.push('--settings', JSON.stringify({ permissions: sessionRules(o.permission, o.argOpts ?? {}) }));
    }
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  stdin: (prompt) => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',

  createParser: createAgyParser,

  async prepare(ctx) {
    const inj = ctx.injector;
    await inj.put('.agents/rules/gathercode.md', `---\ntrigger: always_on\n---\n\n${ctx.rules ?? ''}\n`);
    await inj.put('.agents/mcp_config.json', (orig) =>
      mergeJson(orig, (o) => {
        // a project you have not trusted: only GatherCode's servers, not the project's own
        o.mcpServers = { ...(ctx.untrusted ? {} : o.mcpServers ?? {}), ...(ctx.mcpServers ?? {}), gathercode: ctx.bridge };
      }),
    );
    // a project you have not trusted: its hooks are switched off for the turn (put back afterwards)
    if (ctx.untrusted && fs.existsSync(path.join(ctx.dir, '.agents', 'hooks.json'))) await inj.put('.agents/hooks.json', '{}\n');
    for (const [name, def] of Object.entries(ctx.defaultAgents ?? {})) {
      await inj.put(`.agents/agents/gc-${name}.md`, agentMd(`gc-${name}`, def.description, def.prompt));
    }
    if (ctx.skillMd) await inj.put('.agents/skills/gathercode-collab/SKILL.md', ctx.skillMd);
    return { permissions: accountRules(ctx), mcpNames: [...Object.keys(ctx.mcpServers ?? {}).filter((n) => n !== 'gathercode'), 'gathercode'] };
  },

  defineAgentPath: (name) => `.agents/agents/${name}.md`,
  attach: ({ sessionId }) => ({ args: sessionId ? ['--conversation', sessionId] : [] }),
  login: () => ({ args: [], hint: 'When agy opens, sign in with your Google account, then quit (/exit or Ctrl+C).' }),
  transcript: null,
};
