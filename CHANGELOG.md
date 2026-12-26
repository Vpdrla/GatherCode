# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-26

### Added
- After a run, type the next request: the same team goes on from its result (and what you committed since), with a
  report per round. Before, what you typed then was lost without a word. `@name` asks one member, who answers in the
  chat or makes the change. Also `gathercode --resume <session> "next request"`.
- `/merge [squash]` and `gathercode merge` bring the result into your branch. They stop on uncommitted changes and
  change nothing on a conflict. `/diff` without a name shows what they would bring.
- `gathercode clean` and `/clean` remove the work folders and branches of runs you have merged, and never work that
  is nowhere else (unless you name the session and add `--force`).
- `/usage`: tokens and cost by member and account, kept over a resume.
- The input line: move the cursor, edit by word, write several lines, paste code with its line breaks. The terminal's
  cursor is where you type, so Korean, Japanese and Chinese input methods show the character being composed there.
- `npm run test:real` runs the real CLIs against local stand-ins for their model APIs; a workflow does it weekly.
- Four more CLIs as team members: Gemini CLI, Qwen Code, GitHub Copilot CLI and Amp. Each has its own
  accounts, colors, skill folder, MCP bridge and project-trust handling, and is tested against output these CLIs
  really produce.
- Suggestions while typing `/` or `@`: commands, subcommands and member, role, tool and account names
  (`Tab` or `Enter` takes one).
- In the UI: `/role give`, `/role edit` (opens your editor), `/trust`, `/doctor` and `/skills`; long output scrolls.
- The planning talk is shown in the team chat as a conversation: the lead's draft and why, each teammate's answer to
  the lead, and the lead's revision naming whose suggestions it took. Teammates see the previous round's comments.
- Built-in roles `frontend`, `backend` and `devops`. Before a plan exists, the board lists the team and each
  member's roles.
- Typing `/` lists every command; `↑` `↓` scroll through them.
- The UI takes the whole terminal (the alternate screen): scrolling shows nothing from before it started, and the
  shell comes back as it was on exit.
- A spinner and elapsed time at the bottom while members work, with a note when one has shown nothing for two
  minutes.
- The mouse wheel scrolls the team chat, a member's pane or long output, whichever is under it, and a click
  selects a pane (`--no-mouse` or `GATHERCODE_MOUSE=0` leaves the mouse to the terminal). `Shift+PgUp` /
  `Shift+PgDn` scroll the chat, and `/chat` shows all of it with every message in full.

### Changed
- Only the lines of the screen that changed are sent to the terminal (about 1/40 of the data while the spinner
  turns): no flicker, and light over SSH.
- A message to a stopped team says that nobody reads it, instead of nothing.
- A calmer screen: the small panes show what members say, the tools they use and errors, with repeats shown once;
  `Ctrl+G` still shows every line. Pane headers say what a member is doing in words, and a failed member's reason
  is shown in full. The header and member bar are shorter.
- A failing member warns once, not on every retry.
- Text wraps inside panes, the board and the chat instead of being cut off with `…`, measured in terminal columns
  (wide characters count as two). Pane headers always fit on one line, dropping the tool before the account.
  Panes are laid out in as few columns as keep each one tall enough, and the board is wider.
- With `planning: "auto"`, teammates now talk over every plan with the lead, not only large ones (one round in
  parallel when everyone agrees).
- A new team (no `team.json`, `gathercode team init`, the setup wizard) gives members starter roles instead of
  `auto`: design and review for the first, then build, testing and so on.

### Fixed
- Codex members failed every turn with the default permission: `--sandbox` and `--approve-for-me` cannot be used
  together in current Codex versions. And Codex cancelled every call to GatherCode's tools, because nobody can
  approve one in `codex exec`; they and the MCP servers you configured are now approved in the member's profile.
- A member could look busy forever after finishing its work: Claude Code does not exit while something it started
  in the background still runs (a local web server to check a page, say), so the team stopped answering. Once a
  member has handed in its work, a server it left running no longer holds its turn, and is stopped. If the work is
  not handed in yet, the turn waits for the background command (tests, a build) and the answer that follows, and
  the bottom line says so (`claude-a waiting for npm test`).
- Role and team changes made in a UI attached to a background run (`serve` / `attach`) did not reach the team.
  They do now, and every UI attached to that run shows them.
- GatherCode's tools are in Claude Code members' tool list from the start, instead of behind its tool search.
- A message you sent showed twice in the team chat.
- Antigravity members still failed every turn ("exit code 0") and showed nothing in their pane: agy 1.6 puts each
  event's fields under the event's name, which GatherCode did not read. agy also refused every command and every MCP
  call, GatherCode's own included, so agy members could not run tests, update the board or message teammates. Each
  run now gets rules for that run only (your own permission rules kept), MCP calls show as the tool they call, a
  resumed conversation no longer counts its earlier turns' tokens again, and whatever agy refuses is shown.
- Antigravity members failed every turn with newer `agy` versions ("--input-format stream-json reads prompts from
  stdin"): GatherCode no longer passes `-p` along with the stdin prompt.
- A failed turn was taken for an account out of usage whenever the member's own output mentioned "rate limit",
  "quota" or "429" (for example while building a rate limiter), and a timed-out turn could be too. Now only the
  CLI's error counts, and timeouts and stops never do, so working accounts are no longer benched and switched.
- The team started working while the first-run terms notice was still on screen, and Esc counted as accepting it.
  A task given on the command line now waits until you press Enter; Esc quits.
- On your own Claude Code login, a project you have not trusted also lost your user-level MCP servers
  (`--strict-mcp-config`). They are now passed in.
- Team changes made in the UI (`/role give`, `/team set`) were lost by the next command and never reached the
  running team or the screen. They now stick, apply from each member's next turn and show right away.
- A word that ended exactly at a pane's edge was moved to the next row.

## [0.1.0] - 2026-12-19

First public release.

- Run a team of AI coding CLIs (Claude Code, Antigravity, Codex, OpenCode) on one task from a single terminal,
  using the accounts you have. Members agree on a plan, split the work and run in parallel. When an account runs
  out of usage, the member moves to its next account and continues the same conversation.
- Planning that fits the size of the job (`auto`, `quick`, `full`), your approval before work starts, and roles you
  can define yourself.
- Checks on finished work: a `gate` command for each task, review by a member on a different tool, no committed
  conflict markers, an integration branch and, optionally, a pull request.
- Members get your own setup (skills, plugins, agents, instructions, rules and permission rules), whichever tool
  they run on.
- Unattended runs: `--headless`, a task queue, background runs (`serve` / `attach` / `stop`) and notifications.
- Compare mode, project rules and decisions, `/diff`, and `/attach` to talk to a member's CLI directly.
- Safety: login files are never read, a project's own code only runs once you trust it, and `--sandbox` runs
  members in a Docker container that can only see the project.
