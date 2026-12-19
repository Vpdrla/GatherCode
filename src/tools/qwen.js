// Qwen Code (`qwen --output-format stream-json`). Writes the same stream as Claude Code; MCP servers
// come from a file passed with --mcp-config.
import path from 'node:path';
import { createClaudeParser } from './parse-claude.js';
import { has, writeFile } from './shared.js';

export default {
  id: 'qwen',
  label: 'Qwen Code',
  defaultCommand: 'qwen',
  supportsSubagents: false,
  rulesVia: 'prompt',
  helpArgs: ['--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.qwen/skills', // project skill folder this tool reads
  requiredFlags: ['--output-format', '--mcp-config'],
  install: 'npm install -g @qwen-code/qwen-code (or see https://github.com/QwenLM/qwen-code)',

  // QWEN_HOME is the whole ~/.qwen (sign-in, settings, sessions)
  accountEnv: (dir) => ({ QWEN_HOME: dir }),
  systemDir: ({ home, env }) => env.QWEN_HOME || path.join(home, '.qwen'),
  // your setup shared with isolated accounts (never settings.json, .env or the sign-in files)
  personal: ({ home, env }) => ({ src: env.QWEN_HOME || path.join(home, '.qwen'), dst: '', dirs: ['commands', 'agents'], files: ['QWEN.md', 'AGENTS.md'] }),

  buildArgs(o = {}, flags = null) {
    // the prompt comes on stdin
    const a = ['--output-format', 'stream-json'];
    const ao = o.argOpts ?? {};
    if (o.model && has(flags, '--model')) a.push('-m', o.model);
    if (o.sessionId && has(flags, '--resume')) a.push('--resume', o.sessionId);
    if (ao.mcpConfigPath) a.push('--mcp-config', ao.mcpConfigPath);
    // a project you have not trusted: only GatherCode's servers and yours from config.json, not the project's
    if (o.untrusted && ao.mcpNames && has(flags, '--allowed-mcp-server-names')) a.push('--allowed-mcp-server-names', ...ao.mcpNames);
    // headless Qwen Code cannot ask, and its auto mode leaves out editing and commands there: auto and
    // yolo both let it act (GatherCode's own gate and reviews still check the work)
    if (has(flags, '--approval-mode')) a.push('--approval-mode', o.permission === 'ask' ? 'auto-edit' : 'yolo');
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  stdin: (prompt) => prompt,

  createParser: createClaudeParser,

  async prepare(ctx) {
    const d = path.join(ctx.sessionDir, 'members', ctx.member);
    // alwaysLoadTools: the model gets GatherCode's tools directly, not behind Qwen Code's tool search
    const mcpServers = { ...(ctx.mcpServers ?? {}), gathercode: { ...ctx.bridge, alwaysLoadTools: true } };
    return {
      mcpConfigPath: writeFile(path.join(d, 'qwen-mcp.json'), JSON.stringify({ mcpServers }, null, 2)),
      mcpNames: Object.keys(mcpServers),
      env: { QWEN_CODE_SUPPRESS_YOLO_WARNING: '1' },
    };
  },

  defineAgentPath: null,
  attach: ({ sessionId, argOpts = {} }) => ({ args: [...(sessionId ? ['--resume', sessionId] : []), ...(argOpts.mcpConfigPath ? ['--mcp-config', argOpts.mcpConfigPath] : [])] }),
  login: () => ({ args: [], hint: 'When Qwen Code opens, sign in with /auth, then quit with /quit.' }),
  transcript: null,
};
