// Slash commands as data (for /help and for suggestions while typing) and the suggestion logic.
// suggest() is pure: the input line plus what is known (members, roles, accounts) → what to offer.

// args: placeholders in order. <member> <role> <roles> <tool> <account> <task> complete from ctx;
// a [a|b] or <a|b> made only of plain words completes to those words; anything else is free text.
export const COMMANDS = [
  { name: 'team', about: 'see and change the team', subs: [
    { name: 'list', about: 'members with their tools, roles and accounts' },
    { name: 'add', args: '<name> <tool> <account> [--roles a,b] [--model m]', about: 'add a member' },
    { name: 'set', args: '<member> key=value…', about: 'change roles, accounts, model, effort, permission' },
    { name: 'remove', args: '<member>', about: 'take a member off the team' },
  ] },
  { name: 'role', about: 'the roles members can have', subs: [
    { name: 'list', about: 'every role and what it does' },
    { name: 'give', args: '<member> <roles>', about: 'set a member\'s roles (a,b or auto)' },
    { name: 'show', args: '<role>', about: 'what a role tells a member to do' },
    { name: 'add', args: '<name> <what it does>', about: 'make a role for this project' },
    { name: 'edit', args: '<role>', about: 'write how a role works, in your editor' },
    { name: 'remove', args: '<role>', about: 'remove a role you made' },
  ] },
  { name: 'account', about: 'accounts members sign in with', subs: [
    { name: 'list', about: 'accounts and who is using them' },
    { name: 'add', args: '<tool> <name>', about: 'register an account and sign in' },
    { name: 'set', args: '<tool> <account> share=<n>', about: 'how many members may use it at once' },
    { name: 'remove', args: '<tool> <account>', about: 'forget an account' },
  ] },
  { name: 'approve', args: '[changes…]', about: 'approve the plan, or ask for changes' },
  { name: 'attach', args: '<member>', about: 'open that member\'s own CLI, then come back' },
  { name: 'switch', args: '<member> <account>', about: 'move a member to another account' },
  { name: 'stop', args: '[member]', about: 'pause one member, or everything' },
  { name: 'lead', args: '<member>', about: 'make that member the lead' },
  { name: 'diff', args: '[member|task]', about: 'the result, or what a member or task has changed so far' },
  { name: 'merge', args: '[squash]', about: 'bring the result into your branch (squash: as one commit)' },
  { name: 'usage', about: 'tokens and cost so far, by member and account' },
  { name: 'plan', about: 'the whole board' },
  { name: 'chat', about: 'the whole team chat, scrollable' },
  { name: 'focus', about: 'one member, large, with every line (Ctrl+G)' },
  { name: 'grid', about: 'every member side by side' },
  { name: 'trust', args: '[yes|remove]', about: 'the project\'s own MCP servers, hooks and plugins' },
  { name: 'doctor', about: 'check tools, accounts and setup' },
  { name: 'skills', about: 'the skills members share' },
  { name: 'sessions', about: 'past sessions in this folder' },
  { name: 'resume', args: '[id]', about: 'continue a stopped session' },
  { name: 'clean', about: 'remove work folders and branches of earlier runs you have merged' },
  { name: 'help', about: 'all commands and keys' },
  { name: 'quit', about: 'stop everything and leave' },
];

const ALIASES = { '?': 'help', exit: 'quit', roles: 'role', accounts: 'account', 'team-view': 'grid' };
export const findCommand = (name) => COMMANDS.find((c) => c.name === (ALIASES[name] ?? name));

const placeholders = (args = '') => args.match(/<[^>]+>|\[[^\]]+\]|\S+/g) ?? [];
const MAX = 60; // the UI shows a window of them

// → { items: [{ label, hint, insert }] }. insert is the whole new input line, or null for a usage hint.
export function suggest(value, ctx = {}) {
  const v = String(value ?? '');
  const get = (k) => (typeof ctx[k] === 'function' ? ctx[k]() : ctx[k]) ?? [];
  const pick = (all, word, make) => all.filter((x) => x.toLowerCase().startsWith(word.toLowerCase())).slice(0, MAX).map(make);

  if (/^@\S*$/.test(v)) return { items: pick(get('members'), v.slice(1), (n) => ({ label: `@${n}`, hint: 'message only this member', insert: `@${n} ` })) };
  if (!v.startsWith('/')) return { items: [] };

  const words = v.slice(1).split(' ');
  const last = words[words.length - 1];
  const before = (n) => `/${words.slice(0, n).join(' ')}${n ? ' ' : ''}`;
  if (words.length === 1) {
    return {
      items: pick(COMMANDS.map((c) => c.name), last, (name) => {
        const c = findCommand(name);
        const more = c.subs || c.args;
        return { label: `/${c.name}${c.subs ? ` ${c.subs.map((s) => s.name).join('|')}` : c.args ? ` ${c.args}` : ''}`, hint: c.about, insert: `/${c.name}${more ? ' ' : ''}` };
      }),
    };
  }
  const cmd = findCommand(words[0].toLowerCase());
  if (!cmd) return { items: [] };
  let spec = cmd;
  let first = 1; // index of the first argument word
  if (cmd.subs) {
    if (words.length === 2) return { items: pick(cmd.subs.map((s) => s.name), last, (name) => {
      const s = cmd.subs.find((x) => x.name === name);
      return { label: `/${cmd.name} ${s.name}${s.args ? ` ${s.args}` : ''}`, hint: s.about, insert: `${before(1)}${s.name}${s.args ? ' ' : ''}` };
    }) };
    spec = cmd.subs.find((s) => s.name === words[1].toLowerCase());
    if (!spec) return { items: [] };
    first = 2;
  }
  const ph = placeholders(spec.args);
  const i = words.length - 1 - first;
  const p = ph[i];
  if (!p) return { items: [] };
  const usage = { label: `/${cmd.name}${spec === cmd ? '' : ` ${spec.name}`} ${spec.args}`, hint: spec.about, insert: null };
  const choices = valuesFor(p, words.slice(first, words.length - 1), get);
  if (!choices) return { items: [usage] };
  const items = pick(choices, last, (x) => ({ label: x, hint: '', insert: `${before(words.length - 1)}${x}${i < ph.length - 1 ? ' ' : ''}` }));
  if (items.length) items[0].hint = `${p} · ${spec.about}`;
  return { items: items.length ? items : [usage] };
}

function valuesFor(p, earlier, get) {
  const inner = p.slice(1, -1);
  if (inner === 'member') return get('members');
  if (inner === 'member|task') return [...get('members'), ...get('tasks')];
  if (inner === 'role') return get('roles');
  if (inner === 'roles') return ['auto', ...get('roles')];
  if (inner === 'tool') return get('tools');
  if (inner === 'account') {
    // the accounts of the tool named earlier (/account set <tool> <account>), or of the member (/switch <member> <account>)
    const accounts = get('accounts');
    const key = earlier[0];
    const tool = get('tools').includes(key) ? key : get('memberTools')[key];
    return accounts.filter((a) => !tool || a.tool === tool).map((a) => a.name);
  }
  if (/^[\w-]+(\|[\w-]+)+$/.test(inner)) return inner.split('|');
  return null;
}

// /help, built from the same table
export function helpText() {
  const rows = [];
  for (const c of COMMANDS) rows.push([`/${c.name}${c.subs ? ` ${c.subs.map((x) => x.name).join('|')}` : c.args ? ` ${c.args}` : ''}`, c.about]);
  const w = Math.min(40, Math.max(...rows.map((r) => r[0].length)));
  return [
    'Plain text goes to the lead (the whole team) · @name text goes to one member',
    'Type / and the start of a command: what can follow is shown as you type.',
    '',
    ...rows.map(([a, b]) => `${a.padEnd(w)}  ${b}`),
    '',
    'Keys: Tab complete a command, or select the next member · ↑↓ pick a suggestion or earlier input',
    '      Ctrl+G one member large ↔ everyone · PgUp/PgDn scroll a member · Shift+PgUp/PgDn the chat · Esc close',
    'Mouse: the wheel scrolls what is under it, a click selects a pane (hold Shift to select text)',
  ].join('\n');
}
