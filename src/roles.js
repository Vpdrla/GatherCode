// Roles: what a member with a role does. A role is a Markdown file, <name>.md, with a one-line
// description in its front matter and instructions in its body:
//   ---
//   description: Breaks things on purpose
//   ---
//   Try empty input, huge input and unicode on everything you touch.
// They come built in, from you (<GATHERCODE_HOME>/roles) and from the project (.gathercode/roles); a file
// with the same name replaces the one before it (project over yours over built-in). Members get the
// description and instructions of their roles; the lead sees every role's description.
import fs from 'node:fs';
import path from 'node:path';
import { gathercodeHome } from './accounts.js';

const MAX_INSTRUCTIONS = 8000;
const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/i;

export const BUILTIN_ROLES = Object.freeze({
  design: { description: 'Shapes the solution before it is built: structure, interfaces, data', instructions: 'Decide how the pieces fit before code is written: modules, interfaces, data shapes and their names. Write the decisions down where teammates will see them (record_decision for ones later work must follow), and keep them as small as the request allows.' },
  build: { description: 'Writes the code that does what the task asks', instructions: 'Implement the task completely, following the project\'s existing style and the team\'s decisions. Run the code and its tests before you mark the task done.' },
  testing: { description: 'Writes and runs tests; looks for the cases that break', instructions: 'Write tests that pin the behaviour the task asks for, including edge cases (empty, large, invalid and unusual input). Run the whole suite and report what fails, with the command that shows it.' },
  review: { description: 'Checks teammates\' work before it counts as done', instructions: 'Read the change against its task: does it do what was asked, does it fit the plan, does it break anything? Run what you can. Ask for changes only for real problems, with file:line and what to change.' },
  docs: { description: 'Writes what people need to use and maintain the change', instructions: 'Update the README, usage notes and comments that the change makes wrong or incomplete. Write for someone new to the project; show commands and examples that actually work.' },
  research: { description: 'Finds out before the team decides: libraries, APIs, existing code', instructions: 'Before the team commits to an approach, look at the existing code and the options (libraries, APIs, earlier decisions). Report what you found, with sources, and recommend one option with its trade-offs.' },
  security: { description: 'Looks for ways the change could be abused or leak data', instructions: 'Check input handling, authentication and authorization, secrets, injection, and what gets logged or sent elsewhere. Report each problem with how it could be exploited and the fix.' },
  frontend: { description: 'Builds what users see and touch: screens, components, styling', instructions: 'Build the user-facing part: layout, components, states (loading, empty, error) and keyboard and screen-reader access. Match the existing look, and check it in the running app, not only in code.' },
  backend: { description: 'Builds the server side: APIs, data, storage, background jobs', instructions: 'Build the server side: endpoints, data models, storage and jobs. Validate input at the boundary, handle failures explicitly, and keep the API the team agreed on (record_decision when you change it).' },
  devops: { description: 'Keeps it building and running: CI, packaging, config, deploys', instructions: 'Make the change build, test and run the same way everywhere: scripts, CI, dependencies, configuration and packaging. Never put secrets in files; say which settings the user must provide.' },
});

// Starter roles for a new team, in member order: the first member (who leads unless you choose
// otherwise) shapes and checks the work, the others build and test it. Change them any time with
// /role give <member> <roles> or "roles" in team.json; "auto" lets the lead decide.
const STARTER = [['design', 'review'], ['build'], ['testing'], ['research', 'docs'], ['security', 'review'], ['frontend'], ['backend'], ['devops']];
export function starterRoles(index, teamSize) {
  if (teamSize <= 1) return ['design', 'build', 'testing'];
  if (teamSize === 2) return index === 0 ? ['design', 'build', 'review'] : ['build', 'testing'];
  return [...(STARTER[index] ?? ['build'])];
}

const roleDir = ({ root, home = gathercodeHome(), global = false }) => (global ? path.join(home, 'roles') : path.join(root, '.gathercode', 'roles'));

export function roleFile({ root, home = gathercodeHome(), name, global = false }) {
  return path.join(roleDir({ root, home, global }), `${String(name).toLowerCase()}.md`);
}

function parse(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const front = m ? m[1] : '';
  const body = (m ? m[2] : text).trim();
  let description = /^description:\s*(.*)$/m.exec(front)?.[1]?.trim() ?? '';
  if (/^".*"$/.test(description)) {
    try {
      description = JSON.parse(description);
    } catch {
      /* keep as written */
    }
  }
  return { description: description.slice(0, 300), instructions: body.length > MAX_INSTRUCTIONS ? `${body.slice(0, MAX_INSTRUCTIONS - 1)}…` : body };
}

function readDir(dir, source, into) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md'));
  } catch {
    return;
  }
  for (const f of names.sort()) {
    const name = f.slice(0, -3).toLowerCase();
    if (!NAME.test(name)) continue;
    try {
      const file = path.join(dir, f);
      if (!fs.statSync(file).isFile()) continue;
      into.set(name, { name, ...parse(fs.readFileSync(file, 'utf8')), source, file });
    } catch {
      /* unreadable: skipped */
    }
  }
}

// → Map<name, { name, description, instructions, source: 'built-in'|'you'|'project', file? }>
export function loadRoles({ root, home = gathercodeHome() } = {}) {
  const roles = new Map(Object.entries(BUILTIN_ROLES).map(([name, r]) => [name, { name, ...r, source: 'built-in' }]));
  readDir(path.join(home, 'roles'), 'you', roles);
  if (root) readDir(path.join(root, '.gathercode', 'roles'), 'project', roles);
  return roles;
}

export function writeRole({ root, home = gathercodeHome(), name, description, instructions = '', global = false }) {
  if (!NAME.test(String(name ?? ''))) throw new Error('A role name is letters, digits, ".", "-" and "_" (up to 40), starting with a letter or digit.');
  const file = roleFile({ root, home, name, global });
  if (fs.existsSync(file)) throw new Error(`The role ${name} already exists: ${file}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `---\ndescription: ${JSON.stringify(String(description ?? '').trim())}\n---\n\n${String(instructions).trim()}\n`);
  return file;
}

export function removeRole({ root, home = gathercodeHome(), name, global = false }) {
  if (!NAME.test(String(name ?? ''))) return false;
  const file = roleFile({ root, home, name, global });
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}
