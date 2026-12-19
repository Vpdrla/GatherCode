# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-19

First public release.

- A team of AI coding CLIs (Claude Code, Antigravity, Codex, OpenCode) on one task, from one terminal, across as
  many accounts as you have: members agree on a plan, split the work, run in parallel and switch to their next
  account when one runs out of usage, carrying on the same conversation.
- Planning sized to the job (`auto`, `quick`, `full`), your approval before work starts, and roles you define.
- Proof, not promises: a `gate` command per task, cross-model review, no committed conflict markers, an
  integration branch and, if you want, a pull request.
- Your setup comes along: skills, plugins, agents, instructions, rules and permission rules, whatever the tool.
- Runs without you: `--headless`, a task queue, background runs (`serve` / `attach` / `stop`) and notifications.
- Compare mode, project rules and decisions, `/diff`, `/attach` to talk to a member's CLI directly.
- Safety: login files are never read, a project's own code runs only once you trust it, and `--sandbox` runs
  members in a Docker container that sees only the project.
