# Contributing to GatherCode

Thanks for helping! Bug reports, fixes, new tool adapters and documentation are all welcome.

## Getting started

```bash
git clone https://github.com/Vpdrla/GatherCode.git
cd GatherCode
npm install
npm test            # must pass before and after your change
npm run demo        # the full flow with fake CLIs, no accounts needed
```

You need Node.js 22 or newer and git. No real AI account is needed for development: `src/mock/fake-cli.js`
speaks the headless JSON format of all four tools and is driven by `FAKE_*` environment variables (see the top
of that file).

## Making a change

1. Open an issue first for anything bigger than a small fix, so we can agree on the approach.
2. Work on a branch. Keep each pull request to one topic.
3. Write the test first: reproduce the bug or describe the new behavior in `test/`, watch it fail, then make it
   pass. Tests use `node:test`; UI tests use `ink-testing-library`.
4. Run `npm test`. CI runs it on Linux, macOS and Windows with Node 22 and 24.
5. Update `README.md` and `CHANGELOG.md` (under "Unreleased") when users will notice the change.

## Guidelines

- Runtime dependencies stay minimal (currently `ink`, `react` and `htm`). Discuss before adding one.
- No build step: plain ES modules, Node built-ins first.
- All user-facing text is English. Keep messages short and say what to do next.
- **Never read, copy or send the login files** inside account folders. Isolation works only through each tool's
  own config-folder environment variable.
- Spawn CLIs through `src/util/proc.js` (no `shell: true`), so paths with spaces and Windows `.cmd` shims work.
- Pass a CLI flag only when its `--help` lists it (`has(flags, …)`), so older CLIs keep working.

## Adding a tool

A tool adapter lives in `src/tools/<id>.js` and is registered in `src/tools/index.js`. It describes how to run the
CLI headless (`buildArgs`, `stdin`), how to parse its JSON stream into GatherCode events (`createParser`), which
environment variable isolates an account (`accountEnv`), how to sign in (`login`), the flags it cannot work without
(`requiredFlags`) and how to install it (`install`). Add a matching `--vendor` mode to the fake CLI and parser tests
in `test/parse.test.js`.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By taking part you agree to it.
