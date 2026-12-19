# GatherCode

[![CI](https://github.com/Vpdrla/GatherCode/actions/workflows/ci.yml/badge.svg)](https://github.com/Vpdrla/GatherCode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Run a **team of AI coding agents** (Claude Code, Antigravity, Codex, OpenCode) on one task, from one terminal,
across **as many accounts as you have**. The members talk to each other, agree on a plan, split the work and run
in parallel. When an account runs out of usage, that member switches to its next account and carries on with the
same conversation.

![GatherCode team view](docs/images/tui.png)

- **Any number of members and accounts.** Only how many run at once is capped (`maxParallel`, default 6).
- **You assign roles**, several per member, or `auto` to let the auto members divide the work among themselves.
- **No fixed phases.** Kickoff → lead election → plan negotiation → your approval → execution. While the work runs,
  anyone can propose a change and the lead decides. Members message each other directly and ask for reviews.
- **Each tool keeps its own powers.** Members are the real CLIs (`claude`, `agy`, `codex`, `opencode`), so
  subagents, MCP servers, web search and everything else the tool can do still work. `/attach` opens a member's
  CLI so you can talk to it yourself.
- **Your skills come along.** The `SKILL.md` skills you already use, in Claude Code, Codex, Antigravity or
  OpenCode, and the skills of the Claude Code plugins you enabled, are given to every member, whatever its tool.
- **Isolated workspaces.** In a git repository every member gets its own worktree and branch, dependencies are
  merged in before dependent work starts, and everything is integrated on `gathercode/<session>/integration`.

## Requirements

- Node.js 22 or newer, and git
- At least one of these CLIs, signed in with your own account:

| Tool | Install | How accounts are kept apart |
|---|---|---|
| Claude Code | `npm install -g @anthropic-ai/claude-code` ([docs](https://docs.claude.com/en/docs/claude-code/setup)) | `CLAUDE_CONFIG_DIR` per account |
| Antigravity | see [antigravity.google/docs/cli/install](https://antigravity.google/docs/cli/install) | `HOME` per account (see the macOS/Windows note below) |
| Codex | `npm install -g @openai/codex` ([repo](https://github.com/openai/codex)) | `CODEX_HOME` per account |
| OpenCode | `npm install -g opencode-ai` ([docs](https://opencode.ai/docs)) | `XDG_CONFIG_HOME` / `XDG_DATA_HOME` per account |

Gemini CLI is not supported; use Antigravity.

## Quick start

```bash
git clone https://github.com/Vpdrla/GatherCode.git
cd GatherCode
npm install
npm link              # puts the gathercode command on your PATH

gathercode --mock     # try the whole flow with fake CLIs: no accounts, no tokens
gathercode init       # find your CLIs, add accounts, sign in
gathercode doctor     # check that everything is ready
cd ~/my-project
gathercode "add a login page"
```

`gathercode` starts the setup wizard by itself the first time you run it without any account.

## Setup

### Accounts

`gathercode init` walks you through it. You can also manage accounts by hand:

```bash
gathercode account add claude work        # Claude Code opens: /login, then /exit
gathercode account add claude personal
gathercode account add agy personal       # sign in with Google, then quit
gathercode account add codex personal     # sign in with ChatGPT in the browser
gathercode account add opencode free      # pick a provider, sign in or paste an API key
gathercode account login claude work      # sign in to an existing account again
gathercode account list
```

Each account gets its own folder, `~/.gathercode/accounts/<tool>-<name>/`, which the tool uses as its config folder.
**GatherCode never reads or sends the login files in it.** Set `GATHERCODE_HOME` to keep everything somewhere else.

**Your own login.** If a tool is already set up on your computer, the wizard offers to use that login as it is
(`gathercode account add claude mine --system` does the same). Members on it run the tool exactly as you do, with
your plugins, settings and history. Removing such an account from the list never touches your login.

**Your setup on other accounts.** Members on a separate account still get your setup: links to your Claude Code
`plugins`, `agents`, `commands` and `output-styles` folders and a copy of your `CLAUDE.md` (with the plugins you
enabled turned on), your Codex `prompts` and `AGENTS.md`, your OpenCode plugins, agents, commands and `AGENTS.md`,
and your Antigravity plugins and global rules (`GEMINI.md`, `AGENTS.md`, `config/rules/`). Your **permission
rules** come along too (Claude Code's `permissions` and Antigravity's, without the default mode: the team decides
that), so a member is allowed and denied what you are. Two more things only when you choose, in `config.json`:

```json
{ "personalSetup": { "permissions": true, "hooks": false, "mcpServers": false } }
```

- `hooks`: your Claude Code hooks (from `settings.json`) and Antigravity's `hooks.json`. Off by default because
  each member runs them, so a notification hook would ring once per member.
- `mcpServers`: your own MCP servers: Claude Code's user-level ones (only the `mcpServers` key of
  `~/.claude.json`) and Antigravity's `mcp_config.json`. Off by default because their settings can hold tokens and
  every member starts its own copy of each server.

Login files, history, and everything else in `settings.json`, `~/.claude.json`, `config.toml` and `opencode.json`
are never linked, copied or read. Whatever an account already has of its own is left alone, and what GatherCode put
there goes again when you stop sharing it. `"personalSetup": false` turns all of this off; accounts that use your
own login (`--system`) have all of it anyway.

### Doctor

```bash
gathercode doctor          # Node, git, each CLI and its flags, account folders, this folder, team.json
gathercode doctor --live   # also runs one short real turn per account
```

Every problem comes with the command that fixes it. `--live` tells apart accounts that work, accounts that are out
of usage, and accounts that fail (for example because the sign-in expired).

### Team

Without a team file, every registered account becomes one member with roles `auto`, falling back to the other
accounts of its tool. With fewer than three accounts, accounts are shared so you still get three members: **one
subscription is enough for a team.** To choose yourself:

```bash
gathercode team init    # writes .gathercode/team.json in the current folder
gathercode team         # shows the team and checks it
```

```json
{
  "lead": "auto",
  "maxParallel": 6,
  "approvePlan": true,
  "gate": "npm test",
  "members": [
    { "name": "architect", "tool": "claude", "model": "opus", "roles": ["design", "review"], "accounts": ["work", "personal"], "permission": "ask" },
    { "name": "builder", "tool": "agy", "model": "pro", "roles": "auto", "accounts": ["personal"] },
    { "name": "tester", "tool": "codex", "roles": ["testing"], "accounts": ["personal"] }
  ]
}
```

| Field | Meaning |
|---|---|
| `name` | Member name, used as `@name` in the UI and in messages |
| `tool` | `claude` · `agy` · `codex` · `opencode` |
| `model`, `effort` | Model and reasoning effort passed to the tool (empty: the tool's default) |
| `roles` | Several allowed, e.g. `["design", "review"]`, including [roles you make](#roles). `"auto"`: the auto members split the rest of the work |
| `accounts` | Account names of the same tool, used **top to bottom**; the next one takes over when one runs out |
| `permission` | `auto` (default: edits allowed, the tool judges risky actions; Claude Code uses its own auto mode where the CLI and the account have it, else edits plus an allow list) · `ask` (Claude Code only: every request is confirmed in the GatherCode UI) · `yolo` (everything allowed) |
| `lead` | `auto`: majority of the kickoff votes (ties go to the earlier member); or a member name |
| `planning` | `auto` (default): the lead drafts right away and teammates review only a large plan · `quick`: no review (also `--quick`) · `full`: every member weighs in, votes a lead and reviews the plan (also `--full`) |
| `approvePlan` | Ask for your approval of the agreed plan before running it |
| `gate` | A command, e.g. `"npm test"`, run in the owner's folder whenever a task is marked done. If it fails, the task goes back to its owner with the end of the output; after 3 failures it is blocked. `null` (default): no gate. `gateTimeoutMin` caps one run (10) |
| `pr` | `true`: when the run ends, push the integration branch to `origin` and open a pull request with the GitHub CLI (`gh`), with every task and the report in its description · `"draft"`: a draft pull request · `false` (default): nothing leaves your machine |
| `crossReview` | On by default: a task without a reviewer gets one from **another tool** (a Codex member reviews Claude Code's work, and so on), when the team has more than one tool. The task counts as done only once the reviewer approves |
| Others | `maxPlanRounds` (plan negotiation rounds, 3) · `cooldownMin` (pause when a reset time is unknown, 60) · `waitForReset` (when everyone is out, wait for the earliest reset, on) · `msgWakeCap` (message-only wake-ups in a row, 3) |

You can also edit the team in the UI with `/team add|set|remove|list`.

### Roles

A role says what a member with it does. Seven come built in (`design`, `build`, `testing`, `review`, `docs`,
`research`, `security`); make your own, or replace a built-in one, with a Markdown file:

```bash
gathercode role add qa "Breaks things on purpose"           # .gathercode/roles/qa.md, for this project
gathercode role add mentor "Explains every choice" --global # ~/.gathercode/roles/mentor.md, for all projects
gathercode role list                                         # every role, what it means, where it comes from
gathercode role show qa · gathercode role remove qa
```

```markdown
---
description: Breaks things on purpose
---
Try empty input, huge input and unicode on everything you touch. Run ./scripts/smoke.sh after every change.
```

The description is one line; the rest is the instructions. A member with the role gets both whenever it plans,
works or reviews, whatever its tool; the lead sees every role's description when it splits the work, and `auto`
members pick from them. A project's role replaces yours of the same name, and yours replace the built-in one.
In the UI: `/role give <member> design,review` sets a member's roles, `/role add <name> <what it does>` makes one
and `/role edit <name>` opens it in your editor (`$VISUAL`/`$EDITOR`, Notepad on Windows, else nano); editing a
built-in role first copies it into the project. Changes apply from the members' next turn.
`gathercode doctor` names roles in `team.json` that have no description yet.

## How a run goes

```bash
cd my-project
gathercode "add a login page"     # or just gathercode, and type the task in the UI
```

These are rules, not fixed phases:

1. **Lead.** The configured lead, or the first member. With `planning: "full"` every member first reads the
   request and replies with its understanding, approach, wanted roles and a vote for lead, and the votes decide.
2. **Plan, sized to the job.** The lead drafts stages, tasks, owners, dependencies and reviewers, and says whether
   the job is small, medium or large. A small job stays one task plus a reviewer. For a large job (always with
   `full`) the others agree or object; on objections the lead revises (up to 3 rounds) and remaining dissent is
   shown to you. `--quick` skips the review.
3. **Approval.** Enter approves. Type something and press Enter to send changes to the lead.
4. **Execution.** Tasks go to their owners as soon as their dependencies are done; a teammate's branch is merged in
   first when you depend on it. Only members with new work, messages or review requests are woken, and the lead when
   proposals pile up. When work is stuck the lead is asked first, then you.
5. **Proof.** A task the owner marks done goes to review: the `gate` command runs in the owner's folder, then the
   task's reviewer approves it or asks for changes with notes. Only then is it done, and only then does dependent
   work start. A failing gate or a change request sends the task back to its owner with the output or the notes.
6. **Finish.** When everything is done the lead decides whether to finish, all branches are merged into the
   integration branch and the lead writes a final report (`.gathercode/sessions/<session>/REPORT.md`). GatherCode
   adds a **Checks** table of its own to the report: each task's gate results and review verdict. Conflict markers
   are never committed: if a conflict at integration is not resolved, that member's branch is left out and the
   report says how to merge it yourself. With `pr`, the branch is pushed and a pull request opened.

### The screen

- **Every AI has its own pane and color.** The default view shows one pane per member, ordered by tool
  (Claude Code → Antigravity → Codex → OpenCode).
- **The small panes show only what matters:** what the member says, the tools it uses and errors, with a repeated
  line shown once (`×3`). `Ctrl+G` zooms one member with every line, thinking and tool output included.
- A pane's top line is the member, `★` for the lead, what it is doing (`working on t2`, `reviewing the plan`) and,
  dimmed, its tool and account. A failed member shows why in red, in full.
- Colors follow the tool: **Claude Code orange · Antigravity blue · Codex green · OpenCode purple**. Several members
  of one tool get different shades of the same color.
- The same color marks the member's pane border, its name in the team chat and its tasks on the board, so you can
  see at a glance who is doing what.
- The selected member has a double border; a failed member has a red border.
- The board sits on the right on wide terminals and below on narrow ones. With many members, only the panes around
  the selected one fit; Tab brings the others into view.

### Keys and commands

| Input | Action |
|---|---|
| plain text | To the lead (an instruction for the whole team) |
| `@name text` | Directly to that member |
| `Tab` / `Shift+Tab` | Select a member (double border) when there is no suggestion |
| `Ctrl+G` | All panes ↔ the selected member zoomed (`/focus`, `/grid`) · `/plan` shows the board large |
| `PgUp` / `PgDn` / `End` | Scroll the output |
| `Esc` | Close a window · deny in the permission window |
| `/` | Shows the commands; as you type, what can follow (subcommands, member, role, tool and account names) |
| `Tab` / `Enter` on a suggestion | Take it (`↑` `↓` pick another) |
| `↑` `↓` | Input history, or scroll long output such as `/help` and `/doctor` |

| Command | Action |
|---|---|
| `/attach <name>` | Open that member's CLI with **the same account and conversation**. When you quit it, the UI comes back and the member takes that conversation into account |
| `/switch <name> <account>` | Switch account by hand (the conversation carries over as with automatic switching) |
| `/stop [name]` | Pause a member (send it `@name` to wake it) · no name: stop everything |
| `/lead <name>` | Change the lead |
| `/approve [changes]` | Approve the plan or request changes |
| `/diff <name\|task>` | What that member (or the task's owner) has changed so far |
| `/team …` · `/account …` | Manage the team and accounts (`/account add` opens the sign-in) |
| `/role give\|add\|edit\|show\|list\|remove` | Give members roles and write your own ([Roles](#roles)) |
| `/trust [yes\|remove]` | What the project's own MCP servers, hooks and plugins are; trust them for running members |
| `/doctor` · `/skills` | Check tools, accounts and setup · the skills members share |
| `/sessions` · `/resume` | Past sessions · resume a stopped one |
| `/help` · `/quit` | Help · quit (`Ctrl+C` also quits) |

Permission window (permission `ask`): `y` allow · `a` allow that tool for this session · `n` deny.

## Running out of usage

- When a turn fails and its output says something like "hit your session limit", "weekly limit", "usage limit",
  "rate limit", "quota", "RESOURCE_EXHAUSTED" or "429", the account is marked **out of usage**. If the message says
  when it resets ("resets 3pm", "try again in 2 hours") it rests until then, otherwise for `cooldownMin` minutes.
- The member switches to the next account in its `accounts` list that is available and not in use by another member,
  and the interrupted turn runs again.
  - Claude Code: the transcript is copied into the new account's folder, so **the same conversation continues**.
  - Other tools: a new conversation starts with a handoff summary built from the board, the member's tasks and its
    last output.
- When all of a member's accounts are out, it rests ("out of usage, resumes HH:MM") and the lead decides whether to
  hand its tasks to someone else. If the lead runs out, the next member takes over. **If the whole team is out**,
  GatherCode waits for the earliest reset and continues on its own.
- Several members can use one account at the same time, up to its `share` (Claude Code, Codex and OpenCode: 3;
  Antigravity: 1). Change it with `gathercode account set <tool> <name> share=<n>`. Sharing an account also
  shares its usage limit.

## Resuming

Session state lives in `<workspace>/.gathercode/sessions/<session>/` (board, each member's conversation id and
account, the event log and the report). `gathercode --resume` (latest) or `gathercode --resume <session>` reopens it,
skipping finished work.

## Compare mode

```bash
gathercode compare "write a CSV import for the orders table"
```

Every member solves the whole request **on its own**, in its own worktree, without seeing the others' work (the
`gate` still checks each one). The lead then looks at every solution and keeps the best one: only that branch is
integrated. The report ranks them and lists every member's branch, so you can look at the others too. It costs a
full solution per member, so keep it for tasks where it matters which approach wins. It needs a git repository.

## Project rules and decisions

- `.gathercode/rules.md`: rules you write once for this project ("use tabs", "never touch `legacy/`"). Every
  member reads them, whatever its tool, in addition to its tool's own instruction files.
- `.gathercode/decisions.md`: when the team settles something later work should follow (a library, a convention, an
  interface), a member records it with `record_decision`. Teammates are told at once, and every later session in
  this project starts with the latest decisions. Edit or delete lines freely.

`.gathercode/` is kept out of git by default; `git add -f .gathercode/rules.md .gathercode/decisions.md` shares them
with your team.

## Running without you

```bash
gathercode --headless "add a login page"   # no UI: progress is printed line by line
gathercode queue add "add a login page"     # queue tasks for this folder...
gathercode queue add "write the API docs"
gathercode queue run                        # ...and run them one after another (e.g. overnight)
gathercode queue list                       # status, branch or pull request of each
```

Without the UI nobody is there to answer, so the agreed plan runs without approval, a member's question gets
"decide yourself and say so in your summary", and permission requests of `ask` members are denied. When the
team is stuck, the run stops instead of waiting; continue it later with `gathercode --resume <session>`. Each
queued task runs in its own session, and `.gathercode/queue-summary.md` lists the results when the queue is done.
The first run without the UI needs `--accept-terms` (once) if you have never opened the UI.

GatherCode tells you when the team needs you or is done: a plan to approve, a question, a permission request, a stuck run, everyone
out of usage, the end of a run or an error. Each rings the terminal bell and shows a desktop notification
(macOS, Linux). Add a webhook in `config.json` to get them in Slack, Discord or anything that accepts a JSON
POST: it receives `text` and `content` (the message), `event`, and the session and task. The webhook is only read
from your own `~/.gathercode/config.json`, never from a project's, so a cloned repository cannot redirect it.

```json
{ "notify": { "bell": true, "desktop": true, "webhook": "https://hooks.slack.com/services/…", "events": ["approval", "question", "permission", "stuck", "paused", "done", "error"] } }
```

## Running in the background

```bash
gathercode serve "add a login page"   # the team runs in a background process; the UI opens on it
gathercode serve -d "add a login page" # ...or do not open the UI
gathercode attach                      # open the UI on it again (from any terminal, in this folder)
gathercode attach --log                # print its progress instead
gathercode sessions                    # background runs are marked "running in the background"
gathercode stop                        # stop it (continue later: gathercode serve --resume <session>)
```

The team keeps working when you close the terminal or `/quit` the UI, and you can attach again whenever you like,
from as many terminals as you want. It is still your run: the plan waits for your approval and questions wait for
your answer (you get a notification). `/stop` in an attached UI stops the team. The background process ends by
itself once the run is over and no UI is attached; its output goes to `.gathercode/sessions/<session>/serve.log`.
`serve` takes the same options as a normal run (`--no-approve`, `--quick`, `--sandbox`, ...); for a run nobody
attends, use `--headless` instead.

The UI talks to the background process over `127.0.0.1` with a random key that only your user can read
(`.gathercode/sessions/<session>/serve.json`), and can only do what the UI can do.

## Sandbox

```bash
gathercode sandbox build                # once: builds the image (Node.js, git, Claude Code, Codex, OpenCode)
gathercode --sandbox "add a login page" # or "sandbox": true in .gathercode/team.json
```

With `--sandbox` every member's CLI, and the `gate`, runs in a Docker container that sees only:

- this project (read-write), at the same path as on your computer;
- that member's account folder (read-write), and nothing else from your home folder;
- GatherCode's own scripts (read-only), so members can reach the team;
- what you add with `sandbox.mounts`.

Your other files, SSH keys and cloud credentials are out of reach, and so are environment variables other than
API keys, proxy settings and what you list in `sandbox.env`. It limits files, not the network: on Linux
containers use your network (the team listens on `127.0.0.1`), and they run as your user, so files they write
stay yours.

- **Requirements:** Docker (or a compatible CLI in `sandbox.runtime`) on Linux or macOS. On Windows, run
  GatherCode inside WSL.
- **The image:** members use the CLIs in the image, not the ones on your computer (GatherCode asks those which
  options they support). `gathercode sandbox check` (or `gathercode doctor --sandbox`) says which it has. The default
  image has no Antigravity CLI and only Node.js tooling, and the gate runs in it, so for a Python or Go project
  (or agy members) build an image of your own with what you need and set `sandbox.image`.
- **macOS:** Claude Code keeps its login in the Keychain, which a container cannot see. Sign each account in
  once from inside the sandbox: `gathercode account login claude <name> --sandbox`. (On macOS the sandbox is
  less tested than on Linux.)
- `host`: the name containers reach your computer by. Leave it out for Docker (127.0.0.1 on Linux,
  `host.docker.internal` elsewhere); Podman on macOS needs `host.containers.internal`.
- `sandbox` settings are only read from your own `~/.gathercode/config.json`: a project can turn the sandbox on,
  but cannot choose its runtime, image, mounts or variables.

```json
{ "sandbox": { "image": "gathercode-sandbox", "runtime": "docker", "base": "node:22-bookworm-slim", "env": ["MY_TOKEN"], "mounts": ["/data/fixtures:ro"] } }
```

## Skills

Every member gets the same skills, in its own tool's skill folder, so a Codex or Antigravity member can follow a
skill you wrote for Claude Code. GatherCode looks in:

| Where | Folders |
| --- | --- |
| This project | `.gathercode/skills`, `.claude/skills`, `.agents/skills`, `.opencode/skills` |
| `skills.extraDirs` | any folders you list in `config.json` |
| Your tools | `~/.claude/skills`, `~/.agents/skills` (Codex), `~/.gemini/config/skills` (Antigravity), `~/.config/opencode/skills` |
| Claude Code plugins | the skills of the plugins you installed and did not disable |

A skill is a folder with a `SKILL.md` file. When two have the same name, the first one in this order wins.
`gathercode skills` lists what members will get.

At the start of a session the skills are copied into the session folder, so editing a skill mid-run does not
change it under a member's feet. Each member's worktree gets links to the copies; the links are removed before
every commit and never end up in your history. GatherCode only reads `SKILL.md` folders and the plugin install
record (`~/.claude/plugins/installed_plugins.json`, and `enabledPlugins` in `~/.claude/settings.json`); it never
opens login files. A skill folder over 20 MB is skipped.

## Configuration

`~/.gathercode/config.json`, overridden by `.gathercode/config.json` in the workspace:

```json
{
  "language": "English",
  "turnTimeoutMin": 30,
  "tools": {
    "claude": { "command": "claude", "extraArgs": [] },
    "agy": { "command": "agy", "exclusive": true },
    "codex": { "command": "codex" },
    "opencode": { "command": "opencode" }
  },
  "mcpServers": {},
  "skills": { "enabled": true, "extraDirs": [], "claudePlugins": true },
  "personalSetup": true
}
```

- `language`: the language members write messages, plans and the report in. Any language name works
  ("Japanese", "Português", …).
- `command`: the CLI to run; use a full path if it is not on your PATH.
- `exclusive`: run only one agy at a time (on by default on macOS and Windows).
- `mcpServers`: extra MCP servers connected to every member (a project's own run only once you trust it, see
  [Project trust](#project-trust)). Claude Code members on `auto` may use their tools without asking.
- `skills`: `enabled: false` gives members no shared skills; `extraDirs` adds skill folders (relative to the
  workspace); `claudePlugins: false` leaves out the skills of your Claude Code plugins.
- `notify`: how GatherCode tells you it needs you or is done (see [Running without you](#running-without-you)).
- `personalSetup`: give members on separate accounts your plugins, custom agents and commands, personal
  instructions and rules, permission rules, and if you choose hooks and MCP servers (see [Accounts](#accounts)).
- `sandbox`: the container members run in with `--sandbox` (see [Sandbox](#sandbox)).

A project's `.gathercode/config.json` cannot set what decides which programs run or where your data goes:
each tool's `command` and `prefixArgs`, `notify.webhook` and `sandbox` are only read from your own
`~/.gathercode/config.json` (GatherCode says so when it ignores one).

GatherCode only passes flags that the CLI's `--help` lists, so an older CLI does not fail on an unknown option.
`gathercode doctor` tells you when a CLI is too old for something GatherCode needs.

## Project trust

A project can bring its own code for members to run: MCP servers (in `.gathercode/config.json`, `.mcp.json`,
`.agents/mcp_config.json` or `opencode.json`), Claude Code hooks, helper commands and plugins (in
`.claude/settings.json`), Antigravity hooks and plugins (`.agents/hooks.json`, `.agents/plugins/`), OpenCode
plugins and Codex project settings (`.codex/`). Each CLI would normally ask you
before running them, but GatherCode runs the CLIs without their own screens, so GatherCode asks instead:

```
This project has its own MCP servers, hooks or plugins that members' CLIs would run:
  For Claude Code members:
    .mcp.json: MCP server "files": npx files-mcp
    .claude/settings.json: PreToolUse hook: ./audit.sh
Trust this project and let members run them? [y/N]
```

Until you say yes, members run **without** them: Claude Code gets only GatherCode's MCP servers and your own
settings (`--strict-mcp-config`, `--setting-sources user`), Antigravity and OpenCode get GatherCode's servers
in place of the project's (Antigravity also without the project's hooks, OpenCode without plugins, `--pure`), and
Codex is not told to trust the folder. Antigravity has no switch for a project's own plugins (`.agents/plugins/`):
they are listed so you know, but GatherCode cannot keep agy from loading them.
Your own MCP servers, plugins and settings are not affected. A project with none of these is not asked about.

```bash
gathercode trust          # what this project would run; trust it (or not)
gathercode trust remove   # take it back
```

Runs without the UI (`--headless`, `queue`) never ask: they run without the project's own code and say so.
Your answer is kept in `~/.gathercode/trust.json` for that folder and for exactly those commands: when one of them
changes, you are asked again. `gathercode doctor` shows whether the project is trusted.

## ⚠ Terms of service

GatherCode only runs each tool's official CLI with your own accounts. However, **rotating several subscription
accounts to get around usage limits may break the terms of service of Anthropic, Google, OpenAI or other
providers.** Use only accounts that are yours, within what their terms allow. GatherCode shows the same notice the
first time it runs.

## Troubleshooting

| Problem | Fix |
|---|---|
| Something does not work | Run `gathercode doctor` (and `gathercode doctor --live`): it names the problem and the fix |
| "<tool> CLI not found" | Install the CLI, or put its full path in `tools.<tool>.command` in `config.json`. Only that member drops out; the rest continue |
| An account seems signed out | `gathercode account login <tool> <name>` opens the sign-in in the same folder |
| agy accounts get mixed up on macOS/Windows | agy may keep its login in the system keychain, so separate `HOME` folders are not enough. Use one agy account there |
| Work stops as "blocked" | Answer in the question window; it goes to the lead. You can also write `@lead-name …` |
| Where is the result? | The finish banner shows the integration branch and the report path: `git log gathercode/<session>/integration` |
| Not a git repository | All members work in the same folder (the plan is asked to keep their files apart). `git init` and one commit give each member its own worktree |
| The screen looks broken | Use a terminal at least 80 columns wide (narrow terminals get a stacked layout) |
| `--sandbox`: "image is not there yet" | `gathercode sandbox build` once, or set `sandbox.image` to an image of your own |
| `--sandbox`: a member says it is signed out | On macOS: `gathercode account login <tool> <name> --sandbox`. Elsewhere: `gathercode sandbox check` shows whether the image has that CLI |

## Development

```bash
npm test          # the four tools' output formats, out-of-usage → switch → continue, lead election,
                  # plan negotiation, proposals, stall detection, doctor, setup wizard and the UI, all with fake CLIs
npm run demo      # = gathercode --mock
```

Layout: `src/team/engine.js` (team engine) · `src/member.js` (members and account switching) ·
`src/tools/*` (running and parsing each tool) · `src/bridge/*` (the shared MCP tools members use) ·
`src/board.js` (the board) · `src/tui/*` (Ink UI) · `src/doctor.js` · `src/wizard.js` ·
`src/mock/fake-cli.js` (fake CLI for the demo and the tests).

See [CONTRIBUTING.md](CONTRIBUTING.md) to get involved and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE) © GatherCode contributors
