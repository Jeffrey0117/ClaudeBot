# Security

ClaudeBot lets a Telegram chat run an AI with your user account's permissions, so a security report is worth more than most bug reports. Thank you for taking the time.

## Reporting a vulnerability

Please do not open a public issue. Report it privately on GitHub:

**[Report a vulnerability](https://github.com/Jeffrey0117/ClaudeBot/security/advisories/new)** (the Security tab → Report a vulnerability)

Only you and the maintainer can see the report. A few lines are enough: the file and line, what a sender can make happen, and a fix if you have one in mind.

## What is supported

The latest code on `master`. There are no maintained release branches.

## Before you report

- By default the Claude CLI runs without its permission prompts (`SKIP_PERMISSIONS=true`), so the AI can change any file your account can. That is the documented design. A report is about a way around what is meant to hold: the chat ID whitelist, login, the ✅/❌ confirmation before dangerous commands, the credential-file guards, remote-only isolation, or the relay's pairing checks.
- The [Security section of the README](README.md#security) lists what the code enforces.
