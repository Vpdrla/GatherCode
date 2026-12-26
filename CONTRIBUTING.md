# Contributing to GatherCode

Thanks for your interest in GatherCode. Bug reports, fixes, new tool adapters and documentation improvements are all welcome.

## Getting started

```bash
git clone https://github.com/Vpdrla/GatherCode.git
cd GatherCode
npm install
npm test            # should pass before and after your change
npm run demo        # runs the full flow with fake CLIs, no accounts needed
```

You'll need Node.js 22 or newer and git. You don't need a real AI account for development: `src/mock/fake-cli.js`
imitates the headless JSON output of every supported tool and is controlled with `FAKE_*` environment variables (they're
described at the top of that file).

## Making a change

1. For anything bigger than a small fix, please open an issue first so we can agree on the approach.
2. Work on a branch, and keep each pull request to a single topic.
3. Start with a test: reproduce the bug or describe the new behavior in `test/`, check that it fails, then make it
   pass. Tests use `node:test`, and UI tests use `ink-testing-library`.
4. Run `npm test`. CI runs it on Linux, macOS and Windows with Node 22 and 24.
   If you changed how a CLI is started or read (`src/tools/`, `src/runner.js`), also run `npm run test:real`: it runs
   the real CLIs you have installed against local stand-ins for their model APIs, so it needs no account. CI does
   this with the latest version of each CLI, on such changes and once a week.
5. If users will notice the change, update `README.md` and add an entry under "Unreleased" in `CHANGELOG.md`.

## Guidelines

- We keep runtime dependencies to a minimum (currently `ink`, `react`, `htm` and
  `string-width`). Please ask before adding one.
- There's no build step. Use plain ES modules and prefer Node built-ins.
- User-facing text is in English. Keep messages short and tell the user what to do next.
- Don't read, copy or upload the login files in account folders. Accounts are kept apart only through each tool's
  own config-folder environment variable.
- Start CLIs through `src/util/proc.js` (no `shell: true`) so that paths with spaces and Windows `.cmd` shims work.
- Only pass a CLI flag if it appears in the CLI's `--help` (`has(flags, …)`), so older CLIs keep working.

## Adding a tool

Each tool adapter lives in `src/tools/<id>.js` and is registered in `src/tools/index.js`. An adapter describes:

- how to run the CLI headless (`buildArgs`, `stdin`)
- how to turn its JSON stream into GatherCode events (`createParser`)
- which environment variable keeps accounts apart (`accountEnv`)
- how to sign in (`login`)
- which flags it can't work without (`requiredFlags`)
- how to install it (`install`)

Also add a matching `--vendor` mode to the fake CLI, and parser tests in `test/parse.test.js`, and
an entry in `test/real/real-clis.test.js`: a fake CLI only shows that GatherCode does what we believe the tool wants.

## Releasing (maintainers)

1. In a pull request: `npm version <x.y.z> --no-git-tag-version`, and move what is under "Unreleased" in
   `CHANGELOG.md` to a heading with that version and date.
2. After it's merged and CI is green on `main`: `git checkout main && git pull`, then `npm pack --dry-run` to see
   what will be published, and `npm publish`.
3. Create a GitHub release with the tag `v<x.y.z>` on `main` and that version's changelog section as its notes.

## Code of conduct

This project follows our [Code of Conduct](CODE_OF_CONDUCT.md). By taking part, you agree to follow it.
