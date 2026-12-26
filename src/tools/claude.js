// Claude Code (`claude`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClaudeParser } from './parse-claude.js';
import { has, writeFile, findFile } from './shared.js';

const MAIL_HOOK = fileURLToPath(new URL('../bridge/mail-hook.js', import.meta.url));
const AUTO_TOOLS = 'Bash,Edit,Write,Read,Glob,Grep,WebSearch,WebFetch,Agent,Task,TodoWrite,mcp__gathercode';

export default {
  id: 'claude',
  label: 'Claude Code',
  defaultCommand: 'claude',
  supportsSubagents: true,
  rulesVia: 'system-file',
  helpArgs: ['--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.claude/skills', // project skill folder this tool reads
  requiredFlags: ['--input-format', '--output-format', '--mcp-config'],
  install: 'npm install -g @anthropic-ai/claude-code (or see https://docs.claude.com/en/docs/claude-code/setup)',

  accountEnv: (dir) => ({ CLAUDE_CONFIG_DIR: dir }),
  // where Claude Code keeps its config when nothing overrides it (system accounts)
  systemDir: ({ home, env }) => env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
  // your setup shared with isolated accounts (never .credentials.json, settings.json or history)
  personal: ({ home, env }) => ({ src: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), dst: '', dirs: ['plugins', 'agents', 'commands', 'output-styles'], files: ['CLAUDE.md'] }),

  buildArgs(o = {}, flags = null) {
    const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
    const opt = (flag, v) => v && has(flags, flag) && a.push(flag, v);
    const ao = o.argOpts ?? {};
    opt('--resume', o.sessionId);
    opt('--model', o.model);
    opt('--effort', o.effort);
    opt('--mcp-config', ao.mcpConfigPath);
    opt('--agents', ao.agentsPath);
    opt('--settings', ao.settingsPath);
    if (has(flags, '--forward-subagent-text')) a.push('--forward-subagent-text');
    opt('--append-system-prompt-file', ao.systemPromptPath);
    // a project you have not trusted: only GatherCode's MCP servers, no project hooks, helpers or plugins
    if (o.untrusted) {
      if (has(flags, '--strict-mcp-config')) a.push('--strict-mcp-config');
      opt('--setting-sources', 'user');
    }
    if (o.permission === 'yolo') {
      if (has(flags, '--dangerously-skip-permissions')) a.push('--dangerously-skip-permissions');
    } else if (o.permission === 'ask') {
      opt('--permission-mode', 'default');
      opt('--permission-prompt-tool', 'mcp__gathercode__permission_prompt');
    } else {
      // auto: Claude Code's own auto mode (it judges risky actions) where the CLI and the account have it;
      // otherwise acceptEdits with an allow list
      const auto = o.autoMode !== false && flags?.has('--permission-mode=auto');
      opt('--permission-mode', auto ? 'auto' : 'acceptEdits');
      // the MCP servers you configured are there to be used (tool names: mcp__<server>__<tool>)
      opt('--allowedTools', [AUTO_TOOLS, ...(ao.mcpNames ?? []).map((n) => `mcp__${String(n).replace(/[^\w-]/g, '_')}__*`)].join(','));
      opt('--permission-prompts', 'none');
    }
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  // its own auto mode (--permission-mode auto) for permission "auto"; an account that cannot use it falls
  // back to acceptEdits (see Member.turn)
  autoMode: true,

  stdin: (prompt) => JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n',

  createParser: createClaudeParser,

  async prepare(ctx) {
    const d = path.join(ctx.sessionDir, 'members', ctx.member);
    // alwaysLoad: the team's tools are there from the start, not behind Claude Code's tool search
    const mcpServers = { ...(ctx.mcpServers ?? {}), gathercode: { type: 'stdio', ...ctx.bridge, alwaysLoad: true } };
    const hook = `"${ctx.node ?? process.execPath}" "${MAIL_HOOK}"`;
    const out = {
      mcpConfigPath: writeFile(path.join(d, 'mcp.json'), JSON.stringify({ mcpServers }, null, 2)),
      agentsPath: writeFile(path.join(d, 'agents.json'), JSON.stringify(ctx.defaultAgents ?? {}, null, 2)),
      // your hooks (when you share them) and GatherCode's own, which delivers teammates' messages
      settingsPath: writeFile(path.join(d, 'settings.json'), JSON.stringify({ ...(ctx.extraSettings ?? {}), hooks: { ...(ctx.extraSettings?.hooks ?? {}), PostToolUse: [...(ctx.extraSettings?.hooks?.PostToolUse ?? []), { matcher: '*', hooks: [{ type: 'command', command: hook, timeout: 10 }] }] } }, null, 2)),
      systemPromptPath: writeFile(path.join(d, 'system.md'), ctx.rules ?? ''),
      mcpNames: Object.keys(ctx.mcpServers ?? {}),
    };
    if (ctx.skillMd) await ctx.injector.put('.claude/skills/gathercode-collab/SKILL.md', ctx.skillMd);
    return out;
  },

  defineAgentPath: (name) => `.claude/agents/${name}.md`,

  attach({ sessionId, argOpts = {} }) {
    const args = sessionId ? ['--resume', sessionId] : [];
    if (argOpts.mcpConfigPath) args.push('--mcp-config', argOpts.mcpConfigPath);
    if (argOpts.systemPromptPath) args.push('--append-system-prompt-file', argOpts.systemPromptPath);
    return { args };
  },

  login: () => ({ args: [], hint: 'When Claude Code opens, sign in with /login, then leave with /exit.' }),

  transcript: {
    copy(fromDir, toDir, sessionId) {
      const src = findFile(path.join(fromDir, 'projects'), `${sessionId}.jsonl`);
      if (!src) return false;
      const dest = path.join(toDir, path.relative(fromDir, src));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      return true;
    },
  },
};
