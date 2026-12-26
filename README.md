# GatherCode

[![CI](https://github.com/Vpdrla/GatherCode/actions/workflows/ci.yml/badge.svg)](https://github.com/Vpdrla/GatherCode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

GatherCode runs a team of AI coding agents (Claude Code, Antigravity, Codex, OpenCode, Gemini CLI, Qwen Code,
Copilot CLI and Amp) on one task, from a single terminal, using the accounts you have. The agents talk to each
other, agree on a plan, split up the work and run in parallel. If one account runs out of usage, that agent moves
to the next account on its list and picks up the same conversation.

![Four members at work, each in its own pane: the task board on the right, the team chat below, and claude-a moving to its next account when the first one runs out](docs/images/tui.png)

*The demo, `gathercode --mock`: no accounts and no tokens needed.*

What you get:

- Add as many members and accounts as you like. `maxParallel` (default 6) only limits how many run at the same time.
- Give each member one or more roles, or set `auto` and let those members divide the work between themselves.
- The flow is kickoff, lead election, planning, your approval, then the work itself. Any member can propose a
  change along the way and the lead decides. Members message each other directly and ask each other for reviews.
- Members are the real CLIs (`claude`, `agy`, `codex`, `opencode`, `gemini`, `qwen`, `copilot`, `amp`), so subagents, MCP servers, web search and the
  rest of each tool's features keep working. `/attach` opens a member's CLI if you want to talk to it yourself.
- The `SKILL.md` skills you already use in any of these tools, plus the skills from the Claude Code plugins you
  have installed, are available to every member.
- In a git repository each member works in its own worktree and branch. A member's work is merged in before
  anything that depends on it starts, and everything ends up on `gathercode/<session>/integration`.

## Requirements

- Node.js 22 or newer, and git
- At least one of these CLIs, signed in with your own account:

| Tool | Install | How accounts are kept apart |
|---|---|---|
| Claude Code | `npm install -g @anthropic-ai/claude-code` ([docs](https://docs.claude.com/en/docs/claude-code/setup)) | `CLAUDE_CONFIG_DIR` per account |
| Antigravity | see [antigravity.google/docs/cli/install](https://antigravity.google/docs/cli/install) | `HOME` per account (see the macOS/Windows note below) |
| Codex | `npm install -g @openai/codex` ([repo](https://github.com/openai/codex)) | `CODEX_HOME` per account |
| OpenCode | `npm install -g opencode-ai` ([docs](https://opencode.ai/docs)) | `XDG_CONFIG_HOME` / `XDG_DATA_HOME` per account |
| Gemini CLI | `npm install -g @google/gemini-cli` ([repo](https://github.com/google-gemini/gemini-cli)) | `GEMINI_CLI_HOME` per account |
| Qwen Code | `npm install -g @qwen-code/qwen-code` ([repo](https://github.com/QwenLM/qwen-code)) | `QWEN_HOME` per account |
| Copilot CLI | `npm install -g @github/copilot` ([repo](https://github.com/github/copilot-cli)) | `COPILOT_HOME` per account (see the note below) |
| Amp | `npm install -g @sourcegraph/amp` ([ampcode.com](https://ampcode.com)) | `XDG_CONFIG_HOME` / `XDG_DATA_HOME` per account |

Notes on the newer tools:

- **Gemini CLI:** since June 2026 a personal Google sign-in (free or Google AI Pro/Ultra) works only in Antigravity.
  Gemini CLI still works with a Gemini API key or Gemini Code Assist on Google Cloud. To give an account its own
  key, put `GEMINI_API_KEY=...` in `.gemini/.env` in that account's folder.
- **Copilot CLI:** it keeps its sign-in in the system keychain where there is one. Separate `COPILOT_HOME` folders
  may then share one GitHub login, so use one Copilot account per machine, or sign in with a token per account.
- **Amp:** a headless run stops when Amp wants to ask before a risky command. Give Amp members `permission: yolo`
  if they should run everything.
- **Gemini CLI and Qwen Code** can't ask for approval when they run headless, and without it they can't edit files
  or run commands. So `permission: auto` lets them act; GatherCode's gate and reviews still check their work.
- **Antigravity** refuses commands and MCP tools (GatherCode's own included) when no one can approve them. With
  `permission: auto`, each run is given rules for that run only (never saved): commands, web pages and the team's
  MCP servers are allowed, and your own `permissions` from agy's `settings.json` are kept, so your deny rules still
  win. With `ask`, only GatherCode's tools are allowed. Anything agy still refuses shows in the member's pane.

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

If you run `gathercode` before adding any accounts, the setup wizard opens automatically.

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

Each account gets its own folder, `~/.gathercode/accounts/<tool>-<name>/`, and the tool uses it as its config
folder. GatherCode doesn't read or upload the login files in it. Set `GATHERCODE_HOME` if you want everything stored
somewhere else.

#### Using the login you already have

If a tool is already set up on your computer, the wizard offers to use that login directly
(`gathercode account add claude mine --system` does the same). Members on that account run the tool just like you
do, with your plugins, settings and history. Removing the account from GatherCode's list leaves your login alone.

#### Bringing your setup to other accounts

Members on a separate account still get most of your setup:

- Claude Code: links to your `plugins`, `agents`, `commands` and `output-styles` folders, and a copy of your
  `CLAUDE.md` (with the plugins you enabled turned on)
- Codex: your `prompts` and `AGENTS.md`
- OpenCode: your plugins, agents, commands and `AGENTS.md`
- Antigravity: your plugins and global rules (`GEMINI.md`, `AGENTS.md`, `config/rules/`)

Your permission rules are copied as well (Claude Code's `permissions` and Antigravity's), so members are allowed
and denied the same things you are. The default permission mode is left out because the team sets that itself.
Two more things are shared only if you turn them on in `config.json`:

```json
{ "personalSetup": { "permissions": true, "hooks": false, "mcpServers": false } }
```

- `hooks`: your Claude Code hooks (from `settings.json`) and Antigravity's `hooks.json`. They're off by default
  because every member runs them, so a notification hook would go off once per member.
- `mcpServers`: your own MCP servers, meaning Claude Code's user-level ones (only the `mcpServers` key of
  `~/.claude.json`) and Antigravity's `mcp_config.json`. They're off by default because their settings can contain
  tokens, and every member starts its own copy of each server.

Nothing else is touched: no login files, no history, and no other part of `settings.json`, `~/.claude.json`,
`config.toml` or `opencode.json`. Anything an account already has of its own stays as it is, and whatever GatherCode
added is removed when you stop sharing it. Set `"personalSetup": false` to turn all of this off. Accounts that use
your own login (`--system`) already have everything, so this doesn't apply to them.

### Doctor

```bash
gathercode doctor          # Node, git, each CLI and its flags, account folders, this folder, team.json
gathercode doctor --live   # also runs one short real turn per account
```

For each problem it finds, doctor prints the command that fixes it. With `--live` it also tells you which accounts
work, which are out of usage and which fail (for example because the sign-in expired).

### Team

If there's no team file, each registered account becomes a member, and it falls back to the other accounts of the
same tool. Members start with roles in the order they're listed: `design, review` for the first (who leads unless
you choose otherwise), then `build`, `testing`, `research, docs`, `security, review`, `frontend`, `backend` and
`devops`, then `build` again. A team of one gets `design, build, testing`, and a team of two splits them. Change them
any time with `/role give <member> <roles>`, or `"auto"` to let the lead decide. If you have fewer than three accounts, members share them so you still end up with
three, which means a single subscription is enough for a team. (Antigravity accounts can't be shared, so a lone agy
account gives you one member.) To set up the team yourself:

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
| `tool` | `claude` · `agy` · `codex` · `opencode` · `gemini` · `qwen` · `copilot` · `amp` |
| `model`, `effort` | Model and reasoning effort passed to the tool (empty: the tool's default) |
| `roles` | One or more roles, e.g. `["design", "review"]`, including [your own](#roles). With `"auto"`, the auto members split whatever work is left |
| `accounts` | Accounts of the same tool, used in order. When one runs out, the next one takes over |
| `permission` | `auto` (default): edits are allowed and the tool judges risky actions. Claude Code uses its own auto mode when the CLI and the account support it, and otherwise allows edits plus a fixed list of tools. Codex uses its automatic review in the workspace sandbox. `ask` (Claude Code only): you confirm every request in the GatherCode UI. `yolo`: everything is allowed |
| `lead` | A member name, or `auto`. With `auto`, the first member leads, except with `planning: "full"`, where the members vote (a tie goes to whoever is listed first) |
| `planning` | `auto` (default): the lead drafts right away and the teammates talk the plan over with it · `quick`: no review (also `--quick`) · `full`: every member also weighs in on the request first and votes a lead (also `--full`) |
| `approvePlan` | Ask for your approval of the agreed plan before running it |
| `gate` | A command such as `"npm test"` that runs in the owner's folder whenever a task is marked done. If it fails, the task goes back to its owner along with the end of the output. After three tries the task is marked blocked. Default `null` (no gate). `gateTimeoutMin` sets the time limit for one run (default 10) |
| `pr` | `true`: when the run ends, push the integration branch to `origin` and open a pull request with the GitHub CLI (`gh`), listing every task and the report. `"draft"`: the same, as a draft. `false` (default): nothing leaves your machine |
| `crossReview` | On by default. If the team uses more than one tool, a task without a reviewer gets one from a different tool (for example, a Codex member reviews Claude Code's work). The task only counts as done after the reviewer approves it |
| Others | `maxPlanRounds`: rounds of plan negotiation (3). `cooldownMin`: how long an account rests when its reset time is unknown (60). `waitForReset`: when everyone is out of usage, wait for the earliest reset (on). `msgWakeCap`: how many times in a row a member can be woken just for messages (3) |

You can also edit the team in the UI with `/team add|set|remove|list`.

### Roles

A role describes what a member should do. Ten are built in (`design`, `build`, `testing`, `review`, `docs`,
`research`, `security`, `frontend`, `backend`, `devops`). You can add your own, or override a built-in one, with a Markdown file:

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

The description is a single line and everything after it is the instructions. Members with the role see both
every time they plan, work or review, no matter which tool they run on. The lead sees all role descriptions when it
divides the work, and `auto` members choose from them. If two roles have the same name, a project role beats your
own, and yours beats the built-in one.

In the UI, `/role give <member> design,review` sets a member's roles, `/role add <name> <what it does>` makes a new
one, and `/role edit <name>` opens it in your editor (`$VISUAL` or `$EDITOR`, Notepad on Windows, otherwise nano).
Editing a built-in role copies it into the project first. Role, model, effort, permission and account changes made
in the UI take effect on each member's next turn; a member you add or remove joins or leaves at the next run. Before
a plan exists, the board lists the team with each member's roles, and a zoomed-in pane (`Ctrl+G`) shows them in its
top line.
`gathercode doctor` points out roles in `team.json` that don't have a description yet.

## How a run goes

```bash
cd my-project
gathercode "add a login page"     # or just gathercode, and type the task in the UI
```

A run usually goes like this, though the steps can overlap:

1. Choosing a lead. This is the lead from `team.json`, or the first member. With `planning: "full"`, every member
   first reads the request and replies with how it understands it, how it would approach it, which roles it wants
   and who it votes for as lead. The votes decide.
2. Planning. The lead drafts stages, tasks, owners, dependencies and reviewers, and rates the job as small, medium
   or large. A small job stays as one task plus a reviewer. Then the team talks it over in the chat: the lead tells
   the team why it split the work that way, each teammate answers the lead (agrees or objects, which part it takes,
   what it needs from whom), and the lead revises, saying whose suggestions it took. Teammates see what was said in
   the round before. This goes for up to three rounds, and you're shown any disagreement that's left. `--quick`
   skips the talk.
3. Approval. Press Enter to approve, or type your changes and press Enter to send them to the lead.

   ![The team talks the plan over: codex-1 objects, claude-a revises it, everyone agrees, and the plan waits for your approval](docs/images/plan.png)

4. Doing the work. Each task goes to its owner as soon as its dependencies are done, and if it depends on a
   teammate's work, that branch is merged in first. Only members with new work, messages or review requests are
   woken up, and the lead is woken when proposals pile up. If work gets stuck, the lead is asked first, then you.
5. Checking the work. When an owner marks a task done, the `gate` command runs in the owner's folder, then the
   task's reviewer approves it or asks for changes. Only then is the task done and dependent work can start. A
   failed gate or a change request sends the task back to its owner with the output or the reviewer's notes. If a
   reviewer asks for changes three times, the task is marked blocked for the lead or you to settle.
6. Finishing. When everything is done, the lead decides whether to wrap up. All branches are merged into the
   integration branch and the lead writes a final report (`.gathercode/sessions/<session>/REPORT.md`). GatherCode
   adds a Checks table to the report with each task's gate results and review verdict. Conflict markers are never
   committed: if a conflict can't be resolved during integration, that member's branch is left out and the report
   explains how to merge it yourself. With `pr`, the branch is pushed and a pull request is opened.

### After a run

The result is on its own branch, `gathercode/<session>/integration`; your checkout is as you left it. From there:

- **Look at it:** `/diff` shows everything `/merge` would bring.
- **Take it:** `/merge` brings it into the branch you're on, as a merge commit, and `/merge squash` as a single
  commit. It stops if you have uncommitted changes, and if there's a conflict it changes nothing and says where.
  Without the UI: `gathercode merge [session] [--squash]`.
- **Ask for more:** just type it. The same members, who remember the work, take it as the next request: they start
  from the result plus whatever you've committed since, plan it, and add to the same branch. Each round has its own
  report (`REPORT-2.md`, …). Later: `gathercode --resume <session> "also add a dark mode"`.
- **Ask one member:** `@name why did you…` gets an answer in the chat. If you ask for a change, that member makes it
  and it goes into the result, without a plan, gate or review.
- **Clean up:** every run leaves a folder and a branch per member. `gathercode clean` (or `/clean`) removes those of
  runs whose result is in your branch and keeps the rest, saying why: not merged yet, not finished, open somewhere,
  or holding work that is nowhere else. `--dry-run` only lists them. Reports stay.

### The screen

- The UI takes the whole terminal, like vim or less: scrolling shows nothing from before you started it, and your
  shell comes back as it was when you quit.
- The bottom line keeps a spinner turning while anyone is working, with who is working on what and for how long
  (`codex-1 working on t2 3m 12s`). A member that has shown nothing for two minutes is marked `no output for …`,
  so you can tell busy from stuck.
- The default view has one pane per member, grouped by tool: Claude Code, Antigravity, Codex, OpenCode, Gemini CLI,
  Qwen Code, Copilot CLI, then Amp.
- The small panes keep to what matters: what the member says, the tools it uses and errors. A line that repeats is
  shown once (`×3`). `Ctrl+G` zooms in on one member and shows every line, thinking and tool output included.
- The top line of a pane shows the member's name, `★` if it's the lead, what it's doing (`working on t2`,
  `reviewing the plan`) and, dimmed, its tool and account. If a member fails, the full reason is shown in red.
- Each tool has its own color: orange for Claude Code, blue for Antigravity, green for Codex, purple for OpenCode,
  cyan for Gemini CLI, pink for Qwen Code, silver for Copilot CLI and yellow for Amp. Members on the same tool get
  different shades of that color.
- A member's color is used for its pane border, its name in the team chat and its tasks on the board, so it's easy
  to tell who's doing what.
- The selected member has a double border, and a member that failed has a red one.
- Long lines wrap inside their pane instead of being cut off, and wide characters (Korean, Chinese, emoji) are
  measured as two columns. Panes are laid out in as few columns as keep each one tall enough to follow.
- The board is on the right in wide terminals and at the bottom in narrow ones. Task titles wrap under themselves.
  If there are too many members to fit, you see the panes around the selected one, and Tab brings the others into
  view.
- The team chat shows the planning talk as a conversation (`codex-1 → claude-a: objects: …`), along with messages
  between members and from you.

### Keys and commands

| Input | Action |
|---|---|
| plain text | To the lead (an instruction for the whole team) |
| `@name text` | Directly to that member |
| `Tab` / `Shift+Tab` | Select a member (double border), when no suggestion is showing |
| `Ctrl+G` | Switch between all panes and the selected member zoomed in (also `/focus` and `/grid`). `/plan` shows the board full size |
| `Alt+1`…`Alt+9` | Select a member by its position |
| `PgUp` / `PgDn` / `End` | Scroll the selected member's output |
| Mouse wheel | Scroll what's under the mouse: the team chat, a member's pane or long output. A click selects a pane. While the UI has the mouse, hold `Shift` to select text (`Option` in iTerm2, `Fn` in Terminal.app), or start with `--no-mouse` |
| `Shift+PgUp` / `Shift+PgDn` | Scroll the team chat |
| `Esc` | Close a window · deny in the permission window |
| `/` | Shows the commands (`↑` `↓` scroll through all of them); as you type, what can follow (subcommands, member, role, tool and account names) |
| `Tab` / `Enter` on a suggestion | Take it (`↑` `↓` pick another) |
| `↑` `↓` | Input history, or scroll long output such as `/help` and `/doctor`. In a text of several lines: move between them |
| `←` `→`, `Home` `End` | Move in what you typed. `Ctrl`/`Alt` + `←` `→` by word; `Ctrl+W`, `Ctrl+U`, `Ctrl+K` cut a word, to the start, to the end |
| `Alt+Enter`, `Ctrl+J`, or `\` then `Enter` | A new line. Pasted text keeps its lines and is never sent halfway |

| Command | Action |
|---|---|
| `/chat` | The whole team chat, every message in full; `↑` `↓` `PgUp` `PgDn` or the wheel scroll it |
| `/attach <name>` | Open that member's CLI on the same account and conversation. When you quit, you're back in the UI and the member knows what you talked about |
| `/switch <name> <account>` | Move a member to another account yourself (the conversation carries over, as with automatic switching) |
| `/stop [name]` | Pause a member (send it an `@name` message to wake it up). Without a name, stops everything |
| `/lead <name>` | Change the lead |
| `/approve [changes]` | Approve the plan or request changes |
| `/diff [name\|task]` | The result, next to your branch. With a name or task: what that member (or the task's owner) has changed so far |
| `/merge [squash]` | Bring the result into the branch you're on (see [After a run](#after-a-run)) |
| `/clean` | Remove the work folders and branches of earlier runs you've merged |
| `/usage` | Tokens and cost so far, by member and by account (what each CLI reports; the cost is at API prices, which a subscription doesn't bill) |
| `/team …`, `/account …` | Manage the team and accounts (`/account add` opens the sign-in) |
| `/role give\|add\|edit\|show\|list\|remove` | Give members roles and write your own (see [Roles](#roles)) |
| `/trust [yes\|remove]` | See the project's own MCP servers, hooks and plugins, and trust them for running members |
| `/doctor`, `/skills` | Check tools, accounts and setup, or list the skills members share |
| `/sessions`, `/resume` | List past sessions, or resume a stopped one |
| `/help`, `/quit` | Show help, or quit (`Ctrl+C` works too) |

In the permission window (for `ask` members), press `y` to allow, `a` to allow that tool for the rest of the
session, or `n` to deny.

## Running out of usage

- If a turn fails and the CLI's error says something like "hit your session limit", "weekly limit", "usage limit",
  "rate limit", "quota", "RESOURCE_EXHAUSTED", "too many requests" or "429", the account is marked as out of usage.
  If the message says when the limit resets ("resets 3pm", "try again in 2 hours"), the account rests until then.
  Otherwise it rests for `cooldownMin` minutes. Only the error itself counts, not what the member wrote during the
  turn, and a turn that timed out or that you stopped never marks an account as out of usage.
- The member then moves to the next account in its `accounts` list that isn't resting and still has room (see
  `share` below), and the interrupted turn runs again.
  - Claude Code: the transcript is copied into the new account's folder, so the conversation carries on.
  - Other tools: a new conversation starts with a handoff summary built from the board, the member's tasks and its
    last output.
- If all of a member's accounts are out, the member waits ("out of usage, resumes HH:MM") and the lead decides
  whether to give its tasks to someone else. If the lead runs out, another member takes over as lead. If the whole
  team is out, GatherCode waits for the earliest reset and then continues by itself.
- Several members can use one account at the same time, up to its `share` (1 for Antigravity, 3 for the
  others). Change it with `gathercode account set <tool> <name> share=<n>`. Keep in mind that members on
  the same account also share its usage limit.

## Resuming

Each session is saved in `<workspace>/.gathercode/sessions/<session>/`: the board, each member's conversation id
and account, the event log and the report. `gathercode --resume` reopens the latest session, and
`gathercode --resume <session>` reopens a specific one. Work that's already finished is skipped, and a session that
has its result takes your next request.

## Compare mode

```bash
gathercode compare "write a CSV import for the orders table"
```

Each member solves the whole request alone, in its own worktree, without seeing anyone else's work (the `gate`
still checks each solution). The lead then compares them and keeps the best one, and only that branch is
integrated. The report ranks the solutions and lists every member's branch so you can look at the others too.
Since every member writes a full solution, this costs a lot more, so save it for tasks where the choice of approach
really matters. Compare mode needs a git repository.

## Project rules and decisions

- `.gathercode/rules.md`: rules for this project that you only write once ("use tabs", "never touch `legacy/`").
  Every member reads them, on top of its own tool's instruction files.
- `.gathercode/decisions.md`: when the team agrees on something that later work should follow (a library, a
  convention, an interface), a member records it with `record_decision`. Teammates hear about it right away, and
  later sessions in this project start with the latest decisions. You can edit or delete lines whenever you like.

`.gathercode/` is ignored by git by default. To share these two files with your team, run
`git add -f .gathercode/rules.md .gathercode/decisions.md`.

## Running without you

```bash
gathercode --headless "add a login page"   # no UI: progress is printed line by line
gathercode queue add "add a login page"     # queue tasks for this folder...
gathercode queue add "write the API docs"
gathercode queue run                        # ...and run them one after another (e.g. overnight)
gathercode queue list                       # status, branch or pull request of each
```

Since nobody is around to answer, a few things work differently without the UI. The agreed plan runs without
waiting for approval, members who ask a question are told to decide for themselves and mention it in their
summary, and permission requests from `ask` members are denied. If the team gets stuck, the run stops instead of
waiting, and you can pick it up later with `gathercode --resume <session>`. Each queued task runs in its own
session, and when the queue is done `.gathercode/queue-summary.md` lists the results. If you've never opened the
UI, the first run without it needs `--accept-terms` (only once).

GatherCode lets you know when the team needs you or has finished: a plan to approve, a question, a permission
request, a stuck run, everyone out of usage, the end of a run or an error. Each of these rings the terminal bell
and shows a desktop notification (macOS and Linux). To get them in Slack, Discord or anything else that accepts a
JSON POST, add a webhook in `config.json`. It receives `text` and `content` (both hold the message), `event`, and
the session and task. The webhook is only read from your own `~/.gathercode/config.json`, not from a project's, so
a repository you clone can't send your notifications somewhere else.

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

The team keeps working after you close the terminal or `/quit` the UI, and you can reattach any time, from as many
terminals as you like. You're still in charge: the plan waits for your approval and questions wait for your
answer (you'll get a notification). `/stop` in an attached UI stops the team. Once the run is over and no UI is
attached, the background process exits on its own. Its output goes to `.gathercode/sessions/<session>/serve.log`.
`serve` accepts the same options as a normal run (`--no-approve`, `--quick`, `--sandbox` and so on). If nobody
will be watching at all, use `--headless` instead.

The UI connects to the background process over `127.0.0.1` using a random key that only your user can read
(`.gathercode/sessions/<session>/serve.json`), and it can't do anything the regular UI can't.

## Sandbox

```bash
gathercode sandbox build                # once: builds the image (Node.js, git and every npm-installed CLI above)
gathercode --sandbox "add a login page" # or "sandbox": true in .gathercode/team.json
```

With `--sandbox`, every member's CLI and the `gate` run in a Docker container that can only see:

- this project (read-write), at the same path as on your computer
- that member's account folder (read-write), and nothing else from your home folder
- GatherCode's own scripts (read-only), so members can reach the team
- anything you add with `sandbox.mounts`

Your other files, SSH keys and cloud credentials are out of reach. So are environment variables, apart from API
keys, proxy settings and whatever you list in `sandbox.env`. Note that the sandbox restricts files, not the network:
on Linux the containers share your network (the team listens on `127.0.0.1`). They also run as your user, so any
files they create belong to you.

- Requirements: Docker (or a compatible CLI set in `sandbox.runtime`) on Linux or macOS. On Windows, run GatherCode
  inside WSL.
- The image: members use the CLIs inside the image, not the ones on your computer, and GatherCode checks which
  options those support. `gathercode sandbox check` (or `gathercode doctor --sandbox`) shows which CLIs the image
  has. The default image doesn't include the Antigravity CLI and only has Node.js tooling. Since the gate runs in
  the same image, for a Python or Go project (or for agy members) build your own image with what you need and point
  `sandbox.image` at it.
- macOS: Claude Code stores its login in the Keychain, which a container can't see, so sign each account in once
  from inside the sandbox with `gathercode account login claude <name> --sandbox`. The sandbox has also had less
  testing on macOS than on Linux.
- `host`: the name containers use to reach your computer. You can leave it out for Docker (it's 127.0.0.1 on Linux
  and `host.docker.internal` elsewhere). Podman on macOS needs `host.containers.internal`.
- `sandbox` settings are only read from your own `~/.gathercode/config.json`. A project can turn the sandbox on, but
  it can't choose the runtime, image, mounts or variables.

```json
{ "sandbox": { "image": "gathercode-sandbox", "runtime": "docker", "base": "node:22-bookworm-slim", "env": ["MY_TOKEN"], "mounts": ["/data/fixtures:ro"] } }
```

## Skills

Every member gets the same skills, placed in its own tool's skill folder, so a Codex or Antigravity member can use a
skill you wrote for Claude Code. GatherCode looks for skills in:

| Where | Folders |
| --- | --- |
| This project | `.gathercode/skills`, `.claude/skills`, `.agents/skills`, `.opencode/skills`, `.gemini/skills`, `.qwen/skills`, `.github/skills` |
| `skills.extraDirs` | any folders you list in `config.json` |
| Your tools | `~/.claude/skills`, `~/.agents/skills` (Codex), `~/.gemini/config/skills` (Antigravity), `~/.gemini/skills`, `~/.config/opencode/skills`, `~/.qwen/skills`, `~/.copilot/skills`, `~/.config/amp/skills` |
| Claude Code plugins | skills from the plugins you installed, unless you turned the plugin off |

A skill is a folder containing a `SKILL.md` file. If two skills have the same name, the one that comes first in
this table wins. `gathercode skills` lists what members will get.

When a session starts, the skills are copied into the session folder, so editing a skill during a run won't change
it in the middle of a member's work. Each member's worktree gets links to those copies. The links are removed
before every commit, so they never show up in your history. GatherCode only reads the `SKILL.md` folders and the
plugin install record (`~/.claude/plugins/installed_plugins.json`, plus `enabledPlugins` in
`~/.claude/settings.json`). Skill folders larger than 20 MB are skipped.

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

- `language`: the language members use for messages, plans and the report. Any language name works ("Japanese",
  "Português" and so on).
- `command`: the CLI to run. Use a full path if it isn't on your PATH.
- `exclusive`: run only one agy at a time (on by default on macOS and Windows).
- `mcpServers`: extra MCP servers connected to every member. Servers defined by a project only run once you trust
  it (see [Project trust](#project-trust)). Claude Code members on `auto` can use their tools without asking.
- `skills`: `enabled: false` turns off shared skills, `extraDirs` adds skill folders (relative to the workspace),
  and `claudePlugins: false` leaves out the skills from your Claude Code plugins.
- `notify`: how GatherCode lets you know it needs you or has finished (see
  [Running without you](#running-without-you)).
- `personalSetup`: which parts of your own setup members on separate accounts get (see [Accounts](#accounts)).
- `sandbox`: the container members run in with `--sandbox` (see [Sandbox](#sandbox)).

Some settings decide which programs run or where your data goes, so a project's `.gathercode/config.json` can't
set them: each tool's `command` and `prefixArgs`, `notify.webhook`, and `sandbox`. These are only read from your own
`~/.gathercode/config.json`, and GatherCode tells you when it ignores one.

GatherCode only passes flags that appear in the CLI's `--help`, so an older CLI won't fail on an option it doesn't
know. `gathercode doctor` tells you if a CLI is too old for something GatherCode needs.

## Project trust

A project can include its own code for members to run: MCP servers (in `.gathercode/config.json`, `.mcp.json`,
`.agents/mcp_config.json` or `opencode.json`), Claude Code hooks, helper commands and plugins (in
`.claude/settings.json`), Antigravity hooks and plugins (`.agents/hooks.json`, `.agents/plugins/`), OpenCode
plugins, Codex project settings (`.codex/`), Gemini CLI and Qwen Code settings (`.gemini/settings.json`,
`.qwen/settings.json`: MCP servers, hooks, tool commands) and Copilot CLI's (`.github/mcp.json`,
`.copilot/mcp-config.json`, `.github/hooks/`). Normally each CLI would ask you before running these, but
GatherCode runs the CLIs without their own screens, so it asks you itself:

```
This project has its own MCP servers, hooks or plugins that members' CLIs would run:
  For Claude Code, Qwen Code and Copilot CLI members:
    .mcp.json: MCP server "files": npx files-mcp
  For Claude Code members:
    .claude/settings.json: PreToolUse hook: ./audit.sh
Trust this project and let members run them? [y/N]
```

Until you say yes, members run without them:

- Claude Code gets only GatherCode's MCP servers and your own settings (`--strict-mcp-config`,
  `--setting-sources user`). Members on your own login (`--system`) still get the user-level MCP servers from your
  `~/.claude.json`, which GatherCode passes in itself. Members on a separate account get yours only if you share
  them with `personalSetup.mcpServers`.
- Antigravity and OpenCode get GatherCode's servers instead of the project's. Antigravity also runs without the
  project's hooks, and OpenCode without its plugins (`--pure`).
- Codex isn't told to trust the folder.
- Gemini CLI gets a `.gemini/settings.json` with only GatherCode's servers for the turn (no project servers, hooks or
  tool commands); it's put back afterwards. Qwen Code is limited to GatherCode's servers
  (`--allowed-mcp-server-names`). Copilot CLI gets only GatherCode's servers; in a project you trust, GatherCode
  passes the project's own servers to it as well.

Antigravity has no way to switch off a project's own plugins (`.agents/plugins/`). They're listed so you know about
them, but GatherCode can't stop agy from loading them. Your own setup isn't affected. Projects that contain none of
these are never asked about.

```bash
gathercode trust          # what this project would run; trust it (or not)
gathercode trust remove   # take it back
```

Runs without the UI (`--headless`, `queue`) never ask. They leave the project's own code out and tell you so.
Your answer is saved in `~/.gathercode/trust.json` for that folder and for exactly those commands, so if any of them
changes, you're asked again. `gathercode doctor` shows whether the project is trusted.

## ⚠ Terms of service

GatherCode only runs each tool's official CLI with your own accounts. Even so, rotating between several
subscription accounts to get around usage limits may break the terms of service of Anthropic, Google, OpenAI or
other providers. Only use accounts that belong to you, and stay within what their terms allow. GatherCode shows
this notice the first time you run it, and the team only starts once you accept it (Esc quits instead).

## Troubleshooting

| Problem | Fix |
|---|---|
| Something isn't working | Run `gathercode doctor` (and `gathercode doctor --live`). It tells you what's wrong and how to fix it |
| "<tool> CLI not found" | Install the CLI, or put its full path in `tools.<tool>.command` in `config.json`. Only that member drops out and the rest carry on |
| An account looks signed out | `gathercode account login <tool> <name>` opens the sign-in again in the same folder |
| agy accounts get mixed up on macOS/Windows | agy may store its login in the system keychain, so separate `HOME` folders aren't enough. Stick to one agy account there |
| Work stops as "blocked" | Answer in the question window and your reply goes to the lead. You can also write `@lead-name …` |
| Where's the result? | On the branch `gathercode/<session>/integration`: `/merge` or `gathercode merge` brings it into yours (see [After a run](#after-a-run)) |
| `.gathercode/worktrees` takes up space | `gathercode clean` removes what earlier runs left behind |
| Not a git repository | All members work in the same folder, and the plan tries to keep their files apart. Run `git init` and make one commit to give each member its own worktree |
| The screen looks broken | Use a terminal at least 80 columns wide (narrower terminals get a stacked layout) |
| `--sandbox`: "image is not there yet" | Run `gathercode sandbox build` once, or set `sandbox.image` to your own image |
| `--sandbox`: a member says it's signed out | On macOS, run `gathercode account login <tool> <name> --sandbox`. Elsewhere, `gathercode sandbox check` shows whether the image has that CLI |

## Development

```bash
npm test          # covers every tool's output format, account switching, lead election, planning,
                  # proposals, stall detection, doctor, the setup wizard and the UI, using fake CLIs
npm run test:real # the CLIs you have installed, run for real against local stand-ins for their model APIs
npm run demo      # = gathercode --mock
```

Where things are:

- `src/team/engine.js`: the team engine
- `src/member.js`: members and account switching
- `src/tools/*`: running each tool and parsing its output
- `src/bridge/*`: the shared MCP tools members use
- `src/board.js`: the task board
- `src/tui/*`: the Ink UI
- `src/doctor.js`, `src/wizard.js`: doctor and the setup wizard
- `src/mock/fake-cli.js`: the fake CLI used by the demo and the tests

If you'd like to contribute, see [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © GatherCode contributors
