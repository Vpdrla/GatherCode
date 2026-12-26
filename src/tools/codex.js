// Codex CLI (`codex exec`). MCP bridge comes from a profile file layered on the account's config.
import path from 'node:path';
import { createCodexParser } from './parse-codex.js';
import { has, writeFile } from './shared.js';

const q = (s) => JSON.stringify(String(s));

// default_tools_approval_mode: `codex exec` has nobody to ask, so a call that needs approval is cancelled,
// GatherCode's own tools included. These servers are GatherCode's and the ones you configured for the team.
function tomlServer(name, { command, args = [], env = {} }) {
  let t = `[mcp_servers.${name}]\ncommand = ${q(command)}\nargs = [${args.map(q).join(', ')}]\ndefault_tools_approval_mode = "approve"\n`;
  const keys = Object.keys(env);
  if (keys.length) t += `\n[mcp_servers.${name}.env]\n${keys.map((k) => `${k} = ${q(env[k])}`).join('\n')}\n`;
  return t;
}

// A file-name-safe profile name that stays unique per member name.
export function profileName(member) {
  const safe = String(member).replace(/[^\w-]/g, '_');
  if (safe === member) return `gathercode-${safe}`;
  let h = 0;
  for (const ch of String(member)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `gathercode-${safe}-${h.toString(36)}`;
}

export default {
  id: 'codex',
  label: 'Codex',
  defaultCommand: 'codex',
  supportsSubagents: false,
  rulesVia: 'prompt',
  helpArgs: ['exec', '--help'],
  share: 3, // members that may use one account at once
  skillsDir: '.agents/skills', // project skill folder this tool reads
  requiredFlags: ['--json', '--skip-git-repo-check', '--profile'],
  install: 'npm install -g @openai/codex (or see https://github.com/openai/codex)',

  accountEnv: (dir) => ({ CODEX_HOME: dir }),
  systemDir: ({ home, env }) => env.CODEX_HOME || path.join(home, '.codex'),
  // your setup shared with isolated accounts (never auth.json or config.toml)
  personal: ({ home, env }) => ({ src: env.CODEX_HOME || path.join(home, '.codex'), dst: '', dirs: ['prompts'], files: ['AGENTS.md'] }),

  buildArgs(o = {}, flags = null) {
    const a = ['exec', '--json', '--skip-git-repo-check'];
    const ao = o.argOpts ?? {};
    if (o.model && has(flags, '--model')) a.push('-m', o.model);
    if (o.effort && has(flags, '--config')) a.push('-c', `model_reasoning_effort=${o.effort}`);
    if (ao.profile && has(flags, '--profile')) a.push('-p', ao.profile);
    // --trust is saved by Codex for this folder: not for a project whose own Codex settings you have not trusted
    if (!o.untrusted && has(flags, '--trust')) a.push('--trust');
    if (o.permission === 'yolo') {
      if (has(flags, '--dangerously-bypass-approvals-and-sandbox')) a.push('--dangerously-bypass-approvals-and-sandbox');
    } else if (flags?.has('--approve-for-me')) {
      a.push('--approve-for-me'); // Codex reviews risky actions itself, in the workspace-write sandbox; it refuses -s next to it
    } else if (has(flags, '--sandbox')) a.push('-s', 'workspace-write');
    a.push(...(o.extraArgs ?? []));
    if (o.sessionId) a.push('resume', o.sessionId);
    a.push('-');
    return a;
  },

  stdin: (prompt) => prompt,

  createParser: createCodexParser,

  async prepare(ctx) {
    let toml = '# written by GatherCode for this account; safe to delete\n';
    for (const [name, s] of Object.entries(ctx.mcpServers ?? {})) if (s?.command) toml += `\n${tomlServer(name, s)}`;
    toml += `\n${tomlServer('gathercode', ctx.bridge)}`;
    // one profile per member: several members may share this account (and its folder) at once
    const profile = profileName(ctx.member);
    writeFile(path.join(ctx.accountDir, `${profile}.config.toml`), toml);
    return { profile };
  },

  defineAgentPath: null,
  attach: ({ sessionId }) => ({ args: sessionId ? ['resume', sessionId] : [] }),
  login: () => ({ args: ['login'], hint: 'Sign in with your ChatGPT account in the browser.' }),
  transcript: null,
};
