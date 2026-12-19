# Security policy

## Reporting a vulnerability

Please don't open a public issue for security problems. Instead, report them privately on GitHub under
**Security → Report a vulnerability** in this repository. Tell us what you found, how to reproduce it and what an
attacker could do with it. We try to reply within a week, and we'll credit you in the release notes unless you'd
rather we didn't.

## Supported versions

Security fixes are made to the latest release.

## How GatherCode handles your accounts

- Each account is its own folder under `~/.gathercode/accounts/` (or `$GATHERCODE_HOME`). The tool signs in by
  itself and keeps its login there. GatherCode doesn't open, copy or upload those files; `gathercode doctor` only
  checks whether a folder is empty.
- Members coordinate through a local bridge server. It only listens on `127.0.0.1`, requires a random token for
  each session and checks the `Host` header.
- Files GatherCode adds to a workspace for a turn (rules, MCP config) are removed afterwards and are never
  committed.
- `permission: "yolo"` and `--yolo` let agents run any command without asking. Only use them in an environment you
  can afford to throw away.
