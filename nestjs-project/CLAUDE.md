# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Storage, queue and worker:** `bash scripts/check-infra.sh` (on the host) — expect `ok INF-01`

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — processes videos with FFmpeg; same code and image as the API, started from `src/worker.ts`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — captures e-mails, UI on port `8025`
- `minio` — S3-compatible object storage, API on port `9000`, console on `9001`, user/password `streamtube`
- `minio-init` — creates the private buckets `videos` and `thumbnails`, then exits
- `redis` — BullMQ queues, reachable only inside the Compose network

The worker starts with the stack and does not reload on file changes: after editing code it uses, run `docker compose restart video-worker`. On a clean checkout it waits for `npm install`, and its jobs fail until the migrations have run.

A `.env` created before Phase 03 lacks the required `S3_ACCESS_KEY` and `S3_SECRET_KEY`: copy the storage and queue block from `.env.example`. After pulling changes to `Dockerfile.dev`, run `docker compose up -d --build`.

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs video-worker
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
npm run openapi:export                   # Rebuild and regenerate openapi.json
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share one test environment, separate from the development one: database `streamtube_test`, buckets `videos-test` and `thumbnails-test`, queue prefix `test`. `src/test/setup-env.ts` selects it and `src/test/global-setup.ts` rebuilds the schema from the migrations before each run. A new migration must be added to the list in `global-setup.ts`, and a new entity to `src/test/schema.ts`.

The suites use the real PostgreSQL, MinIO, Redis, Mailpit and FFmpeg. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `globalSetup` and `setup-env.ts` in `setupFiles`, before `dotenv/config` — they keep the tests off the development data. `dotenv` never overrides a variable that is already set, so the order matters.
- `dotenv/config` in `setupFiles` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos

A channel owner uploads a file of up to 10 GiB, the worker processes it, and only that owner can watch or download it. Video bytes never pass through the API: the client exchanges them with storage through signed URLs. Decisions are in `docs/decisions/technical-decisions-phase-03-videos.md`.

### Modules

- `src/videos/` — `VideosModule`: routes, `Video` entity (`videos` table, belongs to a channel) and four services. `VideoUploadsService` handles the upload, `VideosService` reads and delivers, `VideoStatusService` is the only writer of `status`, `VideoQueueService` enqueues.
- `src/storage/` — `StorageModule`: `StorageService` is the only code that talks to S3.
- `src/video-worker/` — `WorkerModule`: root module of the worker process. `AppModule` must never import it, or the API would process videos.

### Endpoints

Every route needs an access token. Every route with `:publicId` answers 404 `VIDEO_NOT_FOUND` to anyone but the owner, the same as for an unknown ID.

| Route | Purpose |
|-------|---------|
| `POST /videos` | Creates the draft and starts the upload; 10 per minute per IP |
| `POST /videos/:publicId/upload/part-urls` | Signs one storage URL per part, valid for 1 hour |
| `GET /videos/:publicId/upload` | Lists the parts already stored, to resume |
| `POST /videos/:publicId/upload/complete` | Joins the parts and queues the processing; safe to repeat |
| `GET /videos/:publicId` | Status, error reason, metadata and thumbnail URL |
| `GET /videos/:publicId/stream` | 302 to a storage URL valid for 6 hours, which serves byte ranges |
| `GET /videos/:publicId/download` | 302 to a storage URL valid for 15 minutes, as an attachment |

Parts have 64 MiB, except the last. The client sends each with `PUT` and exactly the `size_bytes` it was told; storage refuses any other size.

### Status

`draft` → `processing` → `ready` or `error`. A database constraint refuses `ready` without duration, metadata and thumbnail, and `error` without a reason: `INVALID_FILE`, `NO_VIDEO_STREAM`, `DURATION_UNKNOWN` or `PROCESSING_FAILED`. The original file is never deleted. Always change the status through `VideoStatusService`, whose updates are conditional on the current status.

### Queue and worker

| Queue | Job | When |
|-------|-----|------|
| `video-processing` | `process-video` | An upload is completed |
| `video-maintenance` | `recover-videos` | Every 60 seconds: enqueues videos left in `processing` with no job |
| `video-maintenance` | `clean-up-uploads` | Every hour: deletes drafts more than 7 days old and their parts |

- Delivery is at-least-once, so handlers must tolerate a repeated job.
- The limit of 3 attempts is counted in the `videos` table, not only in BullMQ, because a job can be lost and enqueued again. A run holds the video for 6 minutes through `claimed_at`.
- A file that is itself invalid ends in `error` at once. Any other failure is retried after 30 and 60 seconds.
- FFmpeg reads the file through a signed URL and never copies it to disk.

### Storage

- `S3_ENDPOINT` is the address inside the Compose network. `S3_PUBLIC_ENDPOINT` is the address clients reach, and only signs URLs: the signature covers the host. This is why it is `http://localhost:9000` in development.
- Keys are `{id}/original` in `videos` and `{id}.jpg` in `thumbnails`.
- `MINIO_API_STALE_UPLOADS_EXPIRY` must stay above the 7 days a draft lives.

### Large upload check

`bash scripts/check-large-upload.sh`, on the host, sends a real 10 GiB file and checks that the API keeps answering. It needs the API running and about 11 GiB free on Docker's disk, and deletes what it created.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
