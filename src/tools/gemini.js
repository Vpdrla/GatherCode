// Gemini CLI (`gemini -p --output-format stream-json`). Its MCP servers come from the workspace's
// .gemini/settings.json, which Gemini reads only in a folder it trusts: GatherCode gives each turn its
// own trusted-folders file naming just that folder, and puts its servers in that settings file for
// the turn (put back afterwards). A project you have not trusted gets only GatherCode's servers there.
import path from 'node:path';
import { createGeminiParser } from './parse-gemini.js';
import { has, mergeJson, writeFile } from './shared.js';

export default {
  id: 'gemini',
  label: 'Gemini CLI',
  defaultCommand: 'gemini',
  supportsSubagents: false,
  rulesVia: 'prompt',
  helpArgs: ['--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.gemini/skills', // project skill folder this tool reads
  injectsWorkspace: true, // writes .gemini/settings.json in the member's folder for each turn
  requiredFlags: ['--output-format', '--prompt'],
  install: 'npm install -g @google/gemini-cli (or see https://github.com/google-gemini/gemini-cli)',

  // GEMINI_CLI_HOME moves the whole ~/.gemini (sign-in, settings, sessions) into the account folder
  accountEnv: (dir) => ({ GEMINI_CLI_HOME: dir }),
  systemDir: ({ home, env }) => path.join(env.GEMINI_CLI_HOME || home, '.gemini'),
  // your setup shared with isolated accounts (never settings.json, .env or the sign-in files)
  personal: ({ home, env }) => ({ src: path.join(env.GEMINI_CLI_HOME || home, '.gemini'), dst: '.gemini', dirs: ['commands', 'agents', 'extensions'], files: ['GEMINI.md', 'AGENTS.md'] }),

  buildArgs(o = {}, flags = null) {
    // the prompt comes on stdin; -p "" only switches to headless mode (its text is appended to stdin)
    const a = ['--output-format', 'stream-json', '-p', ''];
    if (o.model && has(flags, '--model')) a.push('-m', o.model);
    if (o.sessionId && has(flags, '--resume')) a.push('--resume', o.sessionId);
    // headless Gemini cannot ask before running a command, and without approval it cannot edit or run
    // anything: auto and yolo both let it act (GatherCode's own gate and reviews still check the work)
    if (has(flags, '--approval-mode')) a.push('--approval-mode', o.permission === 'ask' ? 'auto_edit' : 'yolo');
    a.push(...(o.extraArgs ?? []));
    return a;
  },

  stdin: (prompt) => prompt,

  createParser: createGeminiParser,

  async prepare(ctx) {
    const server = (s) => ({ command: s.command, args: s.args ?? [], env: s.env ?? {}, trust: true });
    await ctx.injector.put('.gemini/settings.json', (orig) =>
      // a project you have not trusted: only GatherCode's servers in its settings for the turn (no
      // project servers, hooks or tool commands)
      mergeJson(ctx.untrusted ? '' : orig, (o) => {
        o.mcpServers = { ...(o.mcpServers && typeof o.mcpServers === 'object' ? o.mcpServers : {}) };
        for (const [name, s] of Object.entries(ctx.mcpServers ?? {})) if (s?.command) o.mcpServers[name] = server(s);
        o.mcpServers.gathercode = server(ctx.bridge);
      }),
    );
    const d = path.join(ctx.sessionDir, 'members', ctx.member);
    const trusted = writeFile(path.join(d, 'gemini-trusted-folders.json'), JSON.stringify({ [ctx.dir]: 'TRUST_FOLDER' }, null, 2));
    return { env: { GEMINI_CLI_TRUSTED_FOLDERS_PATH: trusted } };
  },

  defineAgentPath: null,
  attach: ({ sessionId }) => ({ args: sessionId ? ['--resume', sessionId] : [] }),
  login: () => ({ args: [], hint: 'When Gemini CLI opens, choose how to sign in (/auth), then quit with /quit. With an API key instead, put GEMINI_API_KEY=... in .gemini/.env in the account folder.' }),
  transcript: null,
};
