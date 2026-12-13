# Security checklist by area

Check the areas the code touches.

## Injection

- SQL / NoSQL: queries built with string concatenation or interpolation; `$where`, raw query helpers; ORDER BY or
  column names taken from input (use an allow-list).
- Shell: `exec`, `system`, `subprocess(..., shell=True)`, `child_process.exec`, backticks with input. Use argument
  arrays (`execFile`, `subprocess.run([...])`).
- Code: `eval`, `new Function`, `pickle.loads`, `yaml.load` (use `safe_load`), Java/.NET deserialization of untrusted
  data, template rendering of user-supplied templates.
- LDAP, XPath, header injection (CR/LF in headers), log injection.

## Web

- XSS: `innerHTML`, `dangerouslySetInnerHTML`, `v-html`, `|safe`, `{{{ }}}`, unescaped output in server templates.
- CSRF protection on state-changing requests that use cookies.
- Open redirects: redirect targets from input must be checked against an allow-list.
- SSRF: the server fetching URLs from input — block internal addresses, allow-list hosts.
- CORS: `Access-Control-Allow-Origin: *` together with credentials; reflecting the Origin header.
- Cookies: `HttpOnly`, `Secure`, `SameSite` on session cookies.
- Security headers where the app serves HTML: Content-Security-Policy, X-Content-Type-Options.

## Authentication and sessions

- Passwords hashed with argon2/bcrypt/scrypt, never plain or fast hashes (MD5, SHA-1, SHA-256 alone).
- Rate limiting / lockout on login, password reset and one-time codes.
- Session IDs regenerated on login; logout invalidates the session server-side.
- JWT: algorithm pinned (no `none`), signature verified, expiry checked, secrets strong.
- Password reset tokens: random, single-use, short-lived.

## Authorization

- Every endpoint checks permissions, not only the UI.
- Object-level checks: loading `/orders/:id` verifies the order belongs to the user (IDOR).
- Mass assignment: request bodies bound directly to models can set `isAdmin`, `ownerId`, …
- Admin and debug endpoints are not exposed.

## Files

- Path traversal: `..` and absolute paths in file names; resolve and check the result stays in the folder.
- Uploads: size limits, type checked by content not only extension, stored outside the web root, random names.
- Archive extraction (zip slip): entry paths must stay inside the target folder.
- Temporary files created securely; permissions not world-writable.

## Data and secrets

- Secrets, tokens and personal data not logged, not in error responses, not in URLs.
- Sensitive data encrypted in transit (TLS, certificate verification not disabled) and at rest where required.
- Randomness for security uses a CSPRNG (`crypto.randomBytes`, `secrets`), not `Math.random` / `random`.

## Dependencies and configuration

- Known-vulnerable packages (audit tools); unpinned or typo-squatted packages.
- Debug mode, verbose errors or default credentials in production configuration.
- Containers running as root; secrets baked into images.
