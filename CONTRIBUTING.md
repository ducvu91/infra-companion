# Contributing to Infra Companion

Thank you for thinking about helping. This is a small project, so a short issue or a focused pull request is welcome. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first.

## Before you start

- **Bugs and ideas:** open an issue. For a bug, include the app version, your operating system, what you expected, and what happened.
- **Security problems:** do not open an issue. Follow [SECURITY.md](SECURITY.md).
- **Large changes:** open an issue first so we can agree on the approach before you spend time on code.

### Never post real infrastructure details

Issues, logs, screenshots, tests and docs are public. Please remove or replace anything real: addresses, hostnames, users, passwords, keys, tokens, company or customer names. Use these placeholders instead:

| What | Use |
|---|---|
| Public IP | `203.0.113.10`, `203.0.113.11` |
| Domain | `example.com`, `example.net` |
| App hosts | `app-01` ... `app-09`, `web-01` |
| Jump host | `gate.example.com`, `gate-01` |
| Users | `deploy`, `admin` |
| Internal IP | `10.20.30.40` |

Do not commit keys or PEM files, even as test fixtures. Generate them when the test runs.

## Setting up

You need Node 20 or newer (24 recommended) and pnpm 9.

```bash
pnpm install
pnpm dev          # start the Electron app (HMR for the renderer)
pnpm typecheck    # TypeScript check across all packages
pnpm test         # unit tests
pnpm build        # production build
```

Run `pnpm dev` from the repository root. Do not run `npx electron .` at the root: the app entry is inside `apps/desktop`.

### Running the full test suite

Some tests use `node:sqlite` and need Node 22.5 or newer. To run them with Electron's bundled Node, run vitest **from `packages/core`**, not from the repository root, so that the 30-second timeout in `packages/core/vitest.config.ts` applies. See the "Running tests" section of the [README](README.md) for the exact commands. Running from the root can make unrelated tests fail with "Test timed out", because the cryptographic tests are slow by design.

Please do not lower cryptographic cost parameters (argon2id and similar) to make tests faster.

## Project layout and rules

This is a pnpm monorepo:

- `packages/core`: parsing, scoring and decision logic as **pure functions** with unit tests.
- `packages/shared`: types shared by the main process and the interface.
- `packages/plugin-sdk`: the SDK for third-party plugins.
- `apps/desktop`: Electron main process, preload, and the React interface.

A few boundaries are enforced on purpose:

1. **The renderer must not import `@infra/core`.** It would pull `ssh2` into the web bundle. Share logic through IPC, or write a small copy in the renderer.
2. **Put decisions in `packages/core`.** Parsing, calculation and "should this run?" logic belong in a pure function next to a test, not in a handler or a component.
3. **Runtime dependencies** must also be declared in `apps/desktop/package.json`, because the build only reads that file.
4. **Database migrations are append-only.** Add a new migration at the end; never edit one that has shipped.
5. **Secrets never go in list data** sent to the interface (use flags such as `hasPassword`), and never on a command line.
6. **Diagnostic features never run fixes.** They show a command with a copy button.
7. **Translations:** the interface is available in English, Vietnamese and Japanese. Add every new string to all three languages at the same time.

## Tests

Put tests next to the code they cover, as `*.test.ts` in `packages/core/src`. Fix a test only when the new behaviour is more correct; do not loosen a test to hide a real bug. Do not hard-code a network port in a test: bind to an ephemeral port and assert on that.

## Pull requests

1. Fork, create a branch, and keep the change focused on one thing.
2. Make sure `pnpm typecheck`, `pnpm test` and `pnpm build` pass. If your change only touches the interface, say so in the description.
3. Describe what changed and what a user will notice. Add a screenshot for visual changes, using sample data only.
4. Write the commit message in English, on one line, in the form `<type>: <what you did>, <what the user sees>`, for example `fix: the tunnel list keeps its order after a restart`.
5. Do not change version numbers or create tags. The maintainer handles releases.

## Licence

By contributing you agree that your contribution is released under the project's [MIT licence](LICENSE).
