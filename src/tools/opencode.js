// OpenCode (`opencode run`). Many providers/models; MCP bridge via an injected opencode.json.
import path from 'node:path';
import { createOpencodeParser } from './parse-opencode.js';
import { has, mergeJson } from './shared.js';

export default {
  id: 'opencode',
  label: 'OpenCode',
  defaultCommand: 'opencode',
  supportsSubagents: false,
  rulesVia: 'prompt',
  helpArgs: ['run', '--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.opencode/skills', // project skill folder this tool reads
  requiredFlags: ['--format'],
  install: 'npm install -g opencode-ai (or see https://opencode.ai/docs)',

  accountEnv: (dir) => ({ XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data') }),
  // its sign-ins and sessions live in the data folder
  systemDir: ({ home, env }) => path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode'),
  // your setup shared with isolated accounts (never opencode.json: it may hold provider keys)
  personal: ({ home, env }) => ({
    src: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode'),
    dst: 'config/opencode',
    dirs: ['plugin', 'plugins', 'agent', 'agents', 'command', 'commands'],
    files: ['AGENTS.md'],
  }),

  buildArgs(o = {}, flags = null) {
    const a = ['run', '--format', 'json'];
    const opt = (flag, short, v) => v && has(flags, flag) && a.push(short, v);
    opt('--model', '-m', o.model);
    opt('--variant', '--variant', o.effort);
    opt('--session', '-s', o.sessionId);
    if (o.permission === 'yolo' && has(flags, '--auto')) a.push('--auto');
    if (o.untrusted && has(flags, '--pure')) a.push('--pure'); // a project you have not trusted: no plugins
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  stdin: (prompt) => prompt,

  createParser: createOpencodeParser,

  async prepare(ctx) {
    const local = (s) => ({ type: 'local', command: [s.command, ...(s.args ?? [])], environment: s.env ?? {} });
    await ctx.injector.put('opencode.json', (orig) =>
      mergeJson(orig, (o) => {
        o.mcp = o.mcp && typeof o.mcp === 'object' && !ctx.untrusted ? o.mcp : {};
        if (ctx.untrusted) delete o.plugin; // a project you have not trusted: only GatherCode's servers
        o.mcp.servers = { ...(o.mcp.servers ?? {}) };
        for (const [name, s] of Object.entries(ctx.mcpServers ?? {})) if (s?.command) o.mcp.servers[name] = local(s);
        o.mcp.servers.gathercode = local(ctx.bridge);
      }),
    );
    return {};
  },

  defineAgentPath: null,
  attach: ({ sessionId }) => ({ args: sessionId ? ['-s', sessionId] : [] }),
  login: () => ({ args: ['auth', 'login'], hint: 'Pick a provider (OpenRouter, Anthropic, ...) and sign in or enter an API key.' }),
  transcript: null,
};
