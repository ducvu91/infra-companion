# Security Policy

Infra Companion stores SSH credentials and connects to production servers, so security reports are taken seriously.

## Supported versions

Only the **latest release** receives security fixes. Please update to the newest version on the
[Releases page](https://github.com/xShiroeNguyenx/infra-companion/releases/latest) before reporting, and say which version you tested.

## How to report a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private reporting instead:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the problem, the version, your operating system, and the steps to reproduce it.

If that option is not available, open a public issue that says only *"I need to report a security issue privately"*, without any technical detail, and the maintainer will arrange a private channel.

Do not include real server addresses, hostnames, passwords, keys or tokens in a report. Use placeholders such as `203.0.113.10`, `app-01` and `example.com`.

## What to expect

This is a one-person, open-source project, so the following are goals, not guarantees:

- an acknowledgement within about **7 days**;
- an assessment and a plan within about **30 days**;
- a fix in a new release, with credit in the release notes if you want it.

Please give the maintainer a reasonable time to fix the problem before you disclose it publicly.

## What is in scope

Reports about any of these are especially welcome:

- **The vault**: key derivation (argon2id), AES-256-GCM field encryption, auto-lock, the "reveal a saved secret" path, the sync blob and its passphrase handling.
- **The MCP server for outside AI agents**: anything that lets an agent see an address or a credential, run a write command, skip an approval, or reuse an approval for another command or host.
- **The AI assistant**: command classification (read-only versus not), output masking, and the approval dialog.
- **Phone remote**: pairing, the PIN, end-to-end encryption, per-host permission levels, and the command confirmation.
- **Plugins**: escaping the sandboxed iframe, abusing the permission model, or bypassing catalog signature and checksum checks.
- **SSH handling**: host-key verification (TOFU), jump chains, login scripts, tunnels.
- **Updates and downloads**: the auto-update channel and any helper binary the app downloads (checked against a pinned hash).

## What is out of scope

- Problems that need an attacker who already controls the user's unlocked computer or the user's OS account.
- Findings in the third-party servers a user connects to.
- Missing code signing on the Windows installer. This is a known limitation (the installer triggers a SmartScreen warning).
- Reports produced by an automated scanner with no demonstration that the issue can be exploited.

## Security design in brief

- Secrets are encrypted per field; list data sent to the interface carries flags such as `hasPassword`, never the secret.
- Secrets never appear on command lines; they go through short-lived restricted files or stdin.
- AI access is read-only by default; hosts are exposed to AI as a label and an ID only.
- Diagnostic features never run fixes; they show a command to copy.

See the **Security Model** section of the [README](README.md) for more.
