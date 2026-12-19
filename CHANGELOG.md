# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- Antigravity members failed every turn with newer `agy` versions ("--input-format stream-json reads prompts from
  stdin"): GatherCode no longer passes `-p` along with the stdin prompt.
- A failed turn was taken for an account out of usage whenever the member's own output mentioned "rate limit",
  "quota" or "429" (for example while building a rate limiter), and a timed-out turn could be too. Now only the
  CLI's error counts, and timeouts and stops never do, so working accounts are no longer benched and switched.
- The team started working while the first-run terms notice was still on screen, and Esc counted as accepting it.
  A task given on the command line now waits until you press Enter; Esc quits.
- On your own Claude Code login, a project you have not trusted also lost your user-level MCP servers
  (`--strict-mcp-config`). They are now passed in.

### Changed
- A calmer screen: the small panes show what members say, the tools they use and errors, with repeats shown once;
  `Ctrl+G` still shows every line. Pane headers say what a member is doing in words, and a failed member's reason
  is shown in full. The header and member bar are shorter.
- A failing member warns once, not on every retry.

### Added
- Four more CLIs as team members: Gemini CLI, Qwen Code, GitHub Copilot CLI and Amp. Each has its own
  accounts, colors, skill folder, MCP bridge and project-trust handling, and is tested against output these CLIs
  really produce.
- Suggestions while typing `/` or `@`: commands, subcommands and member, role, tool and account names
  (`Tab` or `Enter` takes one).
- In the UI: `/role give`, `/role edit` (opens your editor), `/trust`, `/doctor` and `/skills`; long output scrolls.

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
