// Setup helpers for a team run: CLI probing, concurrency gates, per-turn tool preparation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeCli } from '../probe.js';
import { getTool } from '../tools/index.js';
import { agentMd } from '../tools/shared.js';
import { DEFAULT_AGENTS, SKILL_MD } from './prompts.js';
import { linkSkills } from '../skills.js';
import { linkPersonalSetup, personalSettings, personalMcpServers } from '../personal.js';

export const MCP_SERVER = fileURLToPath(new URL('../bridge/mcp-server.js', import.meta.url));

export class Semaphore {
  constructor(capacity) {
    this.capacity = Math.max(1, capacity | 0);
    this.used = 0;
    this.queue = [];
  }
  acquire() {
    if (this.used < this.capacity) {
      this.used++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }
  release() {
    const next = this.queue.shift();
    if (next) next();
    else this.used = Math.max(0, this.used - 1);
  }
}

export function toolConfig(toolCfgs, id) {
  const t = getTool(id);
  const c = toolCfgs?.[id] ?? {};
  return { command: c.command || t.defaultCommand, prefixArgs: c.prefixArgs ?? [], extraArgs: c.extraArgs ?? [], exclusive: c.exclusive };
}

// → Map<toolId, {installed, version, flags}>
export async function probeTools(ids, toolCfgs, capabilities = null, { wrap = null } = {}) {
  const out = new Map();
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      const given = capabilities instanceof Map ? capabilities.get(id) : capabilities?.[id];
      if (given) return out.set(id, given);
      const c = toolConfig(toolCfgs, id);
      out.set(id, await probeCli(c.command, c.prefixArgs, { helpArgs: getTool(id).helpArgs, wrap }));
    }),
  );
  return out;
}

export function isExclusive(id, toolCfgs) {
  if (id !== 'agy') return false;
  const v = toolCfgs?.agy?.exclusive;
  return typeof v === 'boolean' ? v : process.platform === 'darwin' || process.platform === 'win32';
}

// inside: how a sandboxed CLI reaches the bridge ({ node: 'node', url }); null for a CLI on this machine.
export function bridgeSpec(server, member, inside = null) {
  return { command: inside?.node ?? process.execPath, args: [MCP_SERVER], env: { GC_URL: inside?.url ?? server.url, GC_TOKEN: server.token, GC_MEMBER: member } };
}

// Called by Member before each CLI run on `acct`: writes MCP/rules/agent files and returns argOpts.
// personal: { home?, env?, warn? } shares your setup with isolated accounts (null: off).
export function makePrepareTurn({ ws, sessionDir, server, rules, mcpServers = {}, skills = [], personal = null, inside = null }) {
  return async (member, acct) => {
    let extraSettings = {};
    let personalMcp = {};
    if (!acct.system) {
      fs.mkdirSync(acct.dir, { recursive: true });
      for (const v of Object.values(member.tool.accountEnv(acct.dir))) {
        if (typeof v === 'string' && v.startsWith(acct.dir)) fs.mkdirSync(v, { recursive: true });
      }
      if (personal) {
        try {
          linkPersonalSetup(member.tool, acct, personal);
          extraSettings = personalSettings(member.tool, personal);
          personalMcp = personalMcpServers(member.tool, personal);
        } catch (e) {
          personal.warn?.(`Could not share your ${member.tool.label} setup with ${acct.name}: ${e.message}`);
        }
      }
    }
    const argOpts = await member.tool.prepare({
      member: member.name,
      dir: ws.dirs[member.name],
      accountDir: acct.dir,
      sessionDir,
      injector: ws.injectors[member.name],
      bridge: bridgeSpec(server, member.name, inside),
      node: inside?.node ?? process.execPath,
      rules,
      defaultAgents: member.tool.supportsSubagents ? DEFAULT_AGENTS : {},
      skillMd: SKILL_MD,
      mcpServers: { ...personalMcp, ...mcpServers },
      extraSettings,
      untrusted: !!member.untrusted,
    });
    await linkSkills(ws.injectors[member.name], member.tool, skills);
    return { argOpts: argOpts ?? {}, rulesPrefix: member.tool.rulesVia === 'prompt' ? rules : '' };
  };
}

// define_agent: claude/agy get a real subagent file; other tools get the persona in their next prompt.
export async function writeAgentFile({ tool, injector, def }) {
  if (!tool.defineAgentPath) return false;
  await injector.put(tool.defineAgentPath(def.name), agentMd(def.name, def.description, def.prompt));
  return true;
}

export function sessionDirFor(root, id) {
  return path.join(root, '.gathercode', 'sessions', id);
}
