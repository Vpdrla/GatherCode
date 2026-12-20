// Amp (`amp -x --stream-json`). Writes the same stream as Claude Code; MCP servers come from a file
// passed with --mcp-config. A session is a thread: the next turn continues it (amp threads continue).
import path from 'node:path';
import { createClaudeParser } from './parse-claude.js';
import { has, writeFile } from './shared.js';

export default {
  id: 'amp',
  label: 'Amp',
  defaultCommand: 'amp',
  supportsSubagents: false,
  rulesVia: 'prompt',
  helpArgs: ['--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.agents/skills', // project skill folder this tool reads
  requiredFlags: ['--execute', '--stream-json', '--mcp-config'],
  install: 'npm install -g @sourcegraph/amp (or see https://ampcode.com)',

  accountEnv: (dir) => ({ XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data') }),
  // its sign-in lives in the data folder
  systemDir: ({ home, env }) => path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'amp'),
  // your setup shared with isolated accounts (never settings.json)
  personal: ({ home, env }) => ({ src: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'amp'), dst: 'config/amp', dirs: ['skills', 'plugins'], files: ['AGENTS.md'] }),

  buildArgs(o = {}, flags = null) {
    // the prompt comes on stdin
    const a = o.sessionId ? ['threads', 'continue', o.sessionId] : [];
    a.push('-x', '--stream-json');
    const ao = o.argOpts ?? {};
    if (o.model && has(flags, '--model')) a.push('--model', o.model);
    if (o.effort && has(flags, '--effort')) a.push('--effort', o.effort);
    if (ao.mcpConfigPath) a.push('--mcp-config', ao.mcpConfigPath);
    // Amp asks before risky commands, and a headless run stops there; yolo skips that
    if (o.permission === 'yolo') a.push('--dangerously-allow-all');
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  stdin: (prompt) => prompt,

  createParser: createClaudeParser,

  async prepare(ctx) {
    const d = path.join(ctx.sessionDir, 'members', ctx.member);
    const mcpServers = {};
    for (const [name, s] of Object.entries(ctx.mcpServers ?? {})) if (s?.command) mcpServers[name] = { command: s.command, args: s.args ?? [], env: s.env ?? {} };
    mcpServers.gathercode = { command: ctx.bridge.command, args: ctx.bridge.args ?? [], env: ctx.bridge.env ?? {} };
    return { mcpConfigPath: writeFile(path.join(d, 'amp-mcp.json'), JSON.stringify(mcpServers, null, 2)) };
  },

  defineAgentPath: null,
  attach: ({ sessionId }) => ({ args: sessionId ? ['threads', 'continue', sessionId] : [] }),
  login: () => ({ args: ['login'], hint: 'Sign in to Amp in the browser.' }),
  transcript: null,
};
