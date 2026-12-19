import claude from './claude.js';
import agy from './agy.js';
import codex from './codex.js';
import opencode from './opencode.js';

export const TOOLS = { claude, agy, codex, opencode };

// Environment that points a tool at an account. A system account uses the tool's own
// config location, so nothing is overridden.
export function envFor(tool, acct) {
  return acct?.system ? {} : tool.accountEnv(acct.dir);
}

export function getTool(id) {
  const t = TOOLS[id];
  if (!t) throw new Error(`unknown tool: ${id} (supported: ${Object.keys(TOOLS).join(', ')})`);
  return t;
}
