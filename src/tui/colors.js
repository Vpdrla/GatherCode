// Each tool has a color family; each member of that tool gets its own shade, so a glance tells
// which AI a pane, a chat line or a task belongs to.
export const TOOL_INFO = {
  claude: { label: 'Claude Code', shades: ['#E8825A', '#F5B07A', '#C9603C', '#FFC9A8'] },
  agy: { label: 'Antigravity', shades: ['#5B9BFF', '#93BCFF', '#3A73D9', '#BFD6FF'] },
  codex: { label: 'Codex', shades: ['#3CC384', '#7ED9AA', '#24965F', '#B1EBCC'] },
  opencode: { label: 'OpenCode', shades: ['#B88AF5', '#D5B5FF', '#9160DB', '#E6D3FF'] },
  gemini: { label: 'Gemini CLI', shades: ['#2EC4D6', '#7FDCE6', '#1A97A6', '#B5ECF2'] },
  qwen: { label: 'Qwen Code', shades: ['#E0609E', '#F29CC4', '#B83C78', '#F8C6DD'] },
  copilot: { label: 'Copilot CLI', shades: ['#A7B1C2', '#CDD4DF', '#7D879A', '#E3E7EE'] },
  amp: { label: 'Amp', shades: ['#E8C547', '#F3DC86', '#BF9F25', '#F8EBB8'] },
};
export const TOOL_ORDER = ['claude', 'agy', 'codex', 'opencode', 'gemini', 'qwen', 'copilot', 'amp'];
const OTHER = ['#E5C07B', '#56B6C2', '#E06C75', '#ABB2BF'];

export const toolLabel = (tool) => TOOL_INFO[tool]?.label ?? tool ?? '?';

// members: [{name, tool}] in team order → { name: color }
export function assignColors(members) {
  const used = {};
  const out = {};
  for (const m of members) {
    const shades = TOOL_INFO[m.tool]?.shades ?? OTHER;
    const i = used[m.tool] ?? 0;
    used[m.tool] = i + 1;
    out[m.name] = shades[i % shades.length];
  }
  return out;
}

// → [{tool, label, names}] in TOOL_ORDER, then any others; team order within a tool
export function groupByTool(order, members) {
  const groups = new Map();
  for (const n of order) {
    const tool = members[n]?.tool ?? '?';
    if (!groups.has(tool)) groups.set(tool, []);
    groups.get(tool).push(n);
  }
  const rank = (t) => (TOOL_ORDER.includes(t) ? TOOL_ORDER.indexOf(t) : TOOL_ORDER.length);
  return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([tool, names]) => ({ tool, label: toolLabel(tool), names }));
}

export const paneOrder = (order, members) => groupByTool(order, members).flatMap((g) => g.names);
