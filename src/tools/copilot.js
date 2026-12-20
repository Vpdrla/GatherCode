// GitHub Copilot CLI (`copilot --output-format json`). MCP servers are added for the session with
// --additional-mcp-config. Copilot loads a project's own MCP settings only in a folder it trusts, and
// its --trust-folder cannot be used when a conversation continues (--resume), so GatherCode passes a
// trusted project's servers in that file itself, and none of an untrusted project's.
import fs from 'node:fs';
import path from 'node:path';
import { createCopilotParser } from './parse-copilot.js';
import { has, writeFile } from './shared.js';

export default {
  id: 'copilot',
  label: 'Copilot CLI',
  defaultCommand: 'copilot',
  supportsSubagents: false,
  rulesVia: 'prompt',
  helpArgs: ['--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.github/skills', // project skill folder this tool reads
  requiredFlags: ['--output-format', '--additional-mcp-config'],
  install: 'npm install -g @github/copilot (or see https://github.com/github/copilot-cli)',

  // COPILOT_HOME is the whole ~/.copilot (settings, sessions; the sign-in too where there is no keychain)
  accountEnv: (dir) => ({ COPILOT_HOME: dir }),
  systemDir: ({ home, env }) => env.COPILOT_HOME || path.join(home, '.copilot'),
  // your setup shared with isolated accounts (never config.json or settings.json)
  personal: ({ home, env }) => ({ src: env.COPILOT_HOME || path.join(home, '.copilot'), dst: '', dirs: ['agents', 'instructions'], files: ['copilot-instructions.md'] }),

  buildArgs(o = {}, flags = null) {
    // the prompt comes on stdin
    const a = ['--output-format', 'json', '--no-ask-user'];
    const ao = o.argOpts ?? {};
    if (o.model && has(flags, '--model')) a.push('--model', o.model);
    if (o.effort && has(flags, '--reasoning-effort')) a.push('--reasoning-effort', o.effort);
    if (o.sessionId && has(flags, '--resume')) a.push(`--resume=${o.sessionId}`);
    if (ao.mcpConfigPath) a.push('--additional-mcp-config', `@${ao.mcpConfigPath}`);
    // without permission flags a headless run denies every tool that needs approval
    if (o.permission === 'yolo' && has(flags, '--allow-all')) a.push('--allow-all');
    else if (has(flags, '--allow-all-tools')) a.push('--allow-all-tools');
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  stdin: (prompt) => prompt,

  createParser: createCopilotParser,

  async prepare(ctx) {
    const d = path.join(ctx.sessionDir, 'members', ctx.member);
    const entry = (s) => ({ command: s.command, args: s.args ?? [], env: s.env ?? {}, tools: ['*'] });
    const mcpServers = {};
    // a project you trust: its own servers (.mcp.json, .github/mcp.json, .copilot/mcp-config.json)
    if (!ctx.untrusted && ctx.dir) {
      for (const f of ['.mcp.json', '.github/mcp.json', '.copilot/mcp-config.json']) {
        try {
          const own = JSON.parse(fs.readFileSync(path.join(ctx.dir, f), 'utf8')).mcpServers;
          for (const [name, s] of Object.entries(own && typeof own === 'object' ? own : {})) if (s?.command || s?.url) mcpServers[name] = s.command ? { tools: ['*'], ...s } : s;
        } catch {
          /* no such file, or not JSON */
        }
      }
    }
    for (const [name, s] of Object.entries(ctx.mcpServers ?? {})) if (s?.command) mcpServers[name] = entry(s);
    mcpServers.gathercode = entry(ctx.bridge);
    return { mcpConfigPath: writeFile(path.join(d, 'copilot-mcp.json'), JSON.stringify({ mcpServers }, null, 2)) };
  },

  defineAgentPath: null,
  attach: ({ sessionId, argOpts = {} }) => ({ args: [...(sessionId ? [`--resume=${sessionId}`] : []), ...(argOpts.mcpConfigPath ? ['--additional-mcp-config', `@${argOpts.mcpConfigPath}`] : [])] }),
  login: () => ({ args: ['login'], hint: 'Sign in with your GitHub account in the browser (the account needs a Copilot plan).' }),
  transcript: null,
};
