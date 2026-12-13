---
name: api-testing
description: Calls, tests and debugs HTTP APIs — REST and GraphQL requests with curl or scripts, checking status codes, headers and JSON bodies, authentication, reading OpenAPI specs, and writing automated API tests. Use when working on a backend endpoint, debugging an API error (4xx/5xx, CORS, auth), checking a webhook, or exploring a third-party API.
---

# Calling and testing APIs

## Make the request

Use `curl` from run_command. **On Windows PowerShell, `curl` is an alias for Invoke-WebRequest: write `curl.exe`**
(Git Bash and cmd use the real curl).

```bash
curl -sS -i http://localhost:3000/api/health                       # -i: status line and headers
curl -sS http://localhost:3000/api/users/1 | python -m json.tool   # pretty JSON (or: | jq .)
curl -sS -X POST http://localhost:3000/api/users \
  -H "Content-Type: application/json" \
  -d '{"name": "Ann", "email": "ann@example.com"}'
curl -sS -H "Authorization: Bearer $API_TOKEN" https://api.example.com/v1/me
curl -sS -o /dev/null -w "%{http_code} %{time_total}s\n" http://localhost:3000/   # status and time only
curl -sS -F "file=@report.pdf" http://localhost:3000/upload         # multipart upload
```

- JSON bodies are easier and safer in a file: write it to the scratch folder and send it with
  `-d @$CODEPILOT_SCRATCH/body.json`. PowerShell quoting of inline JSON is error-prone.
- Take tokens and keys from environment variables or the project's `.env`, and never print them in your answer.
- `-v` shows the full exchange (TLS, redirects, request headers) when debugging connection problems.

For a sequence of calls (log in, use the token, check results), write a short script in the scratch folder (Python
`urllib.request` / `requests`, or Node's built-in `fetch`) instead of chaining curl commands.

## Check the response

- Status code first: is it the one the API documents? `401` (not authenticated) vs `403` (not allowed) vs `404` vs
  `422` (validation) tell different stories.
- Headers: `Content-Type`, caching, `Location` after create, rate-limit headers.
- Body: the shape and types the client expects, error format, pagination fields.
- Edge cases: missing and invalid fields, wrong types, empty lists, very long values, unauthenticated and other users'
  resources, repeated (idempotent) requests.

## Debugging an API

- `5xx`: read the server's log output (command_output on the dev server job) for the stack trace; reproduce with the
  exact request.
- `4xx`: compare the request with what the handler expects (route, method, content type, body schema, auth header).
- CORS errors appear only in browsers: check the preflight with
  `curl -i -X OPTIONS -H "Origin: http://localhost:5173" -H "Access-Control-Request-Method: POST" URL` and the
  server's CORS configuration.
- Find the handler from the route: grep for the path (`"/api/users"`) or the router definition.

## GraphQL

```bash
curl -sS http://localhost:4000/graphql -H "Content-Type: application/json" \
  -d '{"query": "query($id: ID!) { user(id: $id) { id name } }", "variables": {"id": "1"}}'
```

GraphQL usually answers `200` even for errors: check the `errors` array.

## OpenAPI / Swagger

Look for `openapi.json|yaml`, `swagger.json`, or a `/docs`, `/openapi.json` endpoint. Use it for the exact paths,
parameters, bodies and auth scheme rather than guessing.

## Automated API tests

Follow the project's test setup: supertest (Express/Node), `TestClient` (FastAPI), Django/DRF `APIClient`, Spring
`MockMvc`, Go `httptest`, Rails request specs. Test status, body and side effects (database rows) for success,
validation errors, and authorization (another user's resource must be refused). See the writing-tests skill.

## Third-party APIs

Read the official API reference (web_fetch) for the endpoint and version, use sandbox or test keys, and respect rate
limits. Never call an API that sends emails, charges money or changes real data without the user's go-ahead.
