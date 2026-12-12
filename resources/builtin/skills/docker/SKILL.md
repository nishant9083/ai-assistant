---
name: docker
description: Writes and debugs Dockerfiles and Docker Compose setups — building images, running and inspecting containers, reading logs, fixing build failures, networking and volume problems, and making images smaller and more secure. Use for any task involving Docker, containers, docker-compose.yml or container builds.
---

# Docker

Commands run non-interactively: use `-d` for long-running containers, `-T` with `docker compose exec`, and never
`-it`. Long builds and `docker compose up` (without `-d`) belong in a background run_command.

## Look before changing

```bash
docker version                         # is the daemon running?
docker compose ps                      # services, state, ports
docker compose logs --tail 100 api     # a service's recent logs (add -f only in a background command)
docker ps -a --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
docker inspect <container> --format "{{json .State}}"
docker compose config                  # the resolved compose file (env substituted) — catches YAML mistakes
docker compose exec -T api env         # environment inside a container (don't print secret values in answers)
```

## Debugging

| Problem                               | Check                                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Container exits right away            | `docker compose logs <svc>`; `docker inspect … .State.ExitCode`; the CMD/ENTRYPOINT; missing env vars |
| Build fails                           | Read the failing step; `docker build --progress=plain --no-cache .` for full output                   |
| "Connection refused" between services | Use the service name as host (`db:5432`), not `localhost`; the app must listen on `0.0.0.0`           |
| Port not reachable from the host      | `ports: "3000:3000"` mapping; app listens on `0.0.0.0`; nothing else on the host port                 |
| File changes don't show               | Bind mount path; image rebuilt? (`docker compose up -d --build`)                                      |
| Permission denied on volumes          | User ID in the container vs file owner on the host; `user:` in compose                                |
| Out of disk                           | `docker system df`; cleaning (`docker system prune`) deletes data: ask first                          |

## Writing a good Dockerfile

```dockerfile
# build stage
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# runtime stage: only what is needed to run
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

- Pin base image versions (`node:22-slim`, `python:3.12-slim`), prefer slim/alpine/distroless when compatible.
- Order layers from least to most often changing: copy dependency manifests and install before copying the source,
  so the dependency layer is cached.
- Multi-stage builds keep compilers and dev dependencies out of the final image.
- Add a `.dockerignore` (`node_modules`, `.git`, `.env`, build output, logs).
- Run as a non-root user; never bake secrets into the image (use runtime env vars or build secrets:
  `RUN --mount=type=secret,id=npmrc …`).
- Exec-form `CMD ["…"]` so signals reach the app; add a `HEALTHCHECK` or compose `healthcheck` for services others
  depend on (`depends_on: condition: service_healthy`).

## Compose

Keep configuration in environment variables (`env_file: .env`), name volumes for data that must survive
(`volumes: [db-data:/var/lib/postgresql/data]`), and use profiles or override files for dev-only services. After
changes: `docker compose config`, then `docker compose up -d --build` and check `ps` and `logs`.

Removing containers, images or volumes (`down -v`, `rm`, `prune`) can delete data: ask before doing it.
