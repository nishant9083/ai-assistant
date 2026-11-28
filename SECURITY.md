# Security policy

CodePilot runs commands, edits files and connects to MCP servers on the user's machine, so security reports matter a lot
to us.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through
[GitHub Security Advisories](https://github.com/nishant9083/ai-assistant/security/advisories/new) ("Report a
vulnerability"). Include what you found, how to reproduce it, and the impact you expect. We aim to reply within a week
and will keep you updated until it is fixed. We're happy to credit you in the release notes.

## Supported versions

Security fixes go into the latest release.

## In scope

For example:

- ways for the agent to run commands or change files **without** the approval the permission mode requires;
- bypasses of deny rules or of the protection for sensitive files (`.env`, keys, `.git`, settings);
- workspace MCP servers starting without the user's trust;
- prompt injection through files, web pages or MCP results that leads to actions the user did not approve;
- leaking secrets (API keys, MCP inputs) or sending data anywhere other than the configured model server and search
  provider;
- web fetches reaching local or private network addresses.

Out of scope: a model giving bad advice, or actions the user explicitly approved or allowed through rules or Auto mode.
