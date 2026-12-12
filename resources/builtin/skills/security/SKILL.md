---
name: security
description: Finds and fixes security vulnerabilities — injection, broken authentication and authorization, secrets in code, unsafe file and input handling, vulnerable dependencies — and writes secure code. Use for a security review or audit, when handling user input, authentication, file uploads, queries, cryptography or secrets, or when the user asks whether code is safe.
---

# Security

## Reviewing code

1. Map where untrusted data enters: HTTP parameters, headers, cookies, request bodies, file uploads, CLI arguments,
   environment, message queues, files and data from other systems.
2. Follow each input to where it is used (grep, find_references). The dangerous places are queries, shell commands,
   HTML output, file paths, URLs fetched by the server, deserialization, templates, redirects, and logs.
3. Check the access control on every entry point: who may call it, and is ownership of the object checked — not only
   that the user is logged in.
4. Go through [reference/checklist.md](reference/checklist.md) for the areas the code touches.
5. Search for secrets: `grep -rniE "(api[_-]?key|secret|password|token|private[_-]?key)\s*[:=]"`, and check that
   `.env` files are git-ignored. Never print secret values in your answer: name the file and line.
6. Check dependencies with the ecosystem's audit tool when available: `npm audit`, `pip-audit`, `cargo audit`,
   `govulncheck ./...`, `bundle audit`, `dotnet list package --vulnerable`.

Report each finding with: severity, `file:line`, the vulnerable flow (where the input comes from, where it is used), a
concrete exploit scenario, and the fix. Don't report theoretical issues as vulnerabilities: say what makes them
exploitable or call them hardening suggestions.

## Writing secure code

- Parameterized queries or the ORM's query builder — never string-built SQL. Pass command arguments as an array, never
  through a shell string.
- Escape output for its context (HTML, attributes, URLs, JavaScript); use the framework's auto-escaping.
- Validate input at the boundary against an allow-list (type, length, format, range); reject, don't "clean".
- Resolve file paths and check they stay inside the intended folder; never use user input as a path directly.
- Check authorization on the server for every request and every object.
- Use the platform's vetted libraries for password hashing (argon2, bcrypt, scrypt), tokens (a CSPRNG) and encryption;
  never write your own crypto.
- Keep secrets in environment variables or a secret manager, never in code, logs or error messages.
- Fail closed: on error, deny access.
