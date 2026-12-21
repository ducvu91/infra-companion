# Governance

Infra Companion is a small open-source project with a single maintainer. This page says how decisions are made, so contributors know what to expect.

## Roles

- **Maintainer** (`@xShiroeNguyenx`): owns the repository, reviews and merges changes, decides what goes into each release, publishes releases, and handles security reports.
- **Contributors**: anyone who opens an issue, sends a pull request, improves the documentation, or helps other users.

## How decisions are made

- Day-to-day decisions are made by the maintainer, in the open, in issues and pull requests.
- A proposal that changes the security model (what the AI may run, what an outside agent may see, how secrets are stored) gets extra care: it is discussed in an issue first, and the safe choice wins when the trade-off is unclear.
- The project's design principles are written in [CONTRIBUTING.md](CONTRIBUTING.md): local-first, secrets never in list data or on command lines, AI access read-only by default, diagnostics that never run fixes.

## Releases

- Releases are tagged `vX.Y.Z`, and the tag must match the version in the `package.json` files. A CI guard enforces this.
- Every push runs type checking, tests and a production build on Windows, Linux and macOS, plus a secret scan. A release is published only from a tag that has passed these checks.
- User-visible changes are recorded in [CHANGELOG.md](CHANGELOG.md).

## Becoming a maintainer

Contributors who have made several useful changes, reviewed others' work well, and follow the [Code of Conduct](CODE_OF_CONDUCT.md) may be invited to become co-maintainers. The invitation is the maintainer's decision, and access starts with limited rights.

## Security and conduct

- Report security issues privately, as described in [SECURITY.md](SECURITY.md).
- Conduct problems are handled as described in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Changing this document

Changes to this document are made by pull request and approved by the maintainer.
