# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub:
**Security → Report a vulnerability** on this repository. Include what you found, how to reproduce it and what an
attacker could do with it. We aim to answer within a week and will credit you in the release notes unless you
prefer otherwise.

## Supported versions

Security fixes go into the latest release.

## How GatherCode handles your accounts

- Each account is a separate folder under `~/.gathercode/accounts/` (or `$GATHERCODE_HOME`). The tool itself signs
  in and keeps its login there. GatherCode never opens, copies or sends those files; `gathercode doctor` only checks
  whether a folder is empty.
- Members coordinate through a local bridge server that listens on `127.0.0.1` only, requires a random per-session
  token and checks the `Host` header.
- Files GatherCode adds to a workspace for a turn (rules, MCP config) are removed afterwards and never committed.
- `permission: "yolo"` and `--yolo` let agents run any command without asking. Use them only in a disposable
  environment.
