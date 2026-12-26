---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-24
scope_description: "Backend foundation for video upload and processing: job queue, 10GB direct-to-storage upload, storage layout, FFmpeg worker, unique video URL, streaming/download delivery, access policy, status lifecycle and abandoned uploads."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — delivers the videos module, the storage and queue integration, the video worker and the new Compose services.
- `next-frontend/` — no open decision: the video UI is out of scope for this phase. The API contract defined here is what a later phase consumes.

_Given, not reopened:_ object storage is S3-compatible, MinIO locally (`docs/diagrams/software-arch.mermaid`). Authentication, error envelope, validation and rate limiting come from Phase 02.

_Evidence:_ items marked **[spike 2026-12-24]** were run against `cgr.dev/chainguard/minio` (RELEASE.2026-12-21) with `@aws-sdk/client-s3` 3.1197.0. Versions come from the npm registry on the same date; installed `@nestjs/common` is 11.1.16, Node is 25.6.0.

---

## TD-01: Job Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the queue as "TBD". Jobs are few, long (FFmpeg over files up to 10GB) and must survive a worker crash. The queue must run as a real service in Compose.

**Options:**

### Option A: BullMQ + Redis
- `bullmq` 6.9.1 with the official `@nestjs/bullmq`, whose peer range accepts NestJS 11 and BullMQ 6. Adds a `redis` service.
- **Pros:** Official NestJS integration. Attempts, exponential backoff and deduplication by `jobId` are built in. A job whose worker dies loses its lock and returns to the queue. Redis is the backend the BullMQ docs call the most battle-tested.
- **Cons:** New stateful service. Enqueue is not atomic with the PostgreSQL commit, so a crash between them needs a recovery path (TD-08). Redis needs persistence enabled to keep jobs across restarts.

### Option B: pg-boss (PostgreSQL)
- `pg-boss` 12.43.0 stores jobs in the existing database. `send()` accepts a `db` option that runs inside an open transaction.
- **Pros:** Status change and enqueue commit together, which removes the dual-write problem. Heartbeats, retries and dead letter queues are supported. No new service.
- **Cons:** No separate queue container, which departs from the architecture diagram and from the phase requirement that the queue start in Compose. No official NestJS module; TypeORM needs a small hand-written adapter. Job traffic shares the application database.

### Option C: RabbitMQ
- AMQP broker with `@golevelup/nestjs-rabbitmq` 9.3.0 or `@nestjs/microservices`. Adds a `rabbitmq` service.
- **Pros:** Mature broker, native acknowledgements and dead-letter exchanges, usable by workers in any language.
- **Cons:** Delayed retry with backoff must be assembled from TTL and dead-letter queues. Acknowledgement timeout must be raised for long jobs. `@golevelup/nestjs-rabbitmq` requires NestJS >= 11.1.24, above the installed version. Same dual-write problem as A.

**Recommendation:** **Option A (BullMQ + Redis)** — it gives retry, backoff and crash recovery without custom code, has the official NestJS module, and is a distinct queue service as the architecture requires. The price is Redis and a non-atomic enqueue. Option B is technically stronger on atomicity and would win if a separate queue service were not a requirement.

**Decision:** A (BullMQ + Redis)

**Libraries:** `bullmq@^6.9.1`, `@nestjs/bullmq@^11.0.5`, `ioredis@^5.11.1`

**Revisions:**
- 2026-12-26 — BullMQ 6 needs `ioredis` installed explicitly; version 5 is used because TypeORM 0.3 refuses 6. `@nestjs/bullmq` stays on 11.0.5, because version 12 ships only ES modules. A worker killed twice during a job makes BullMQ fail that job as stalled without running the handler, so the TD-08 sweep must also cover failed jobs **[spike 2026-12-26]**.

---

## TD-02: 10GB Upload Protocol

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The bytes must not pass through the API, and `docs/project-plan.md` §4 requires resuming after a connection failure. The handshake is a contract between the API and any client. S3 caps a multipart upload at 10,000 parts of 5 MiB to 5 GiB, and a single PUT at 5 GiB.

**Options:**

### Option A: S3 multipart with presigned part URLs
- The API creates the draft and the multipart upload, then signs URLs for the parts. The client PUTs each part straight to storage and asks the API to complete. Resuming means listing the parts already stored and signing only the missing ones.
- **Pros:** The API handles only small JSON requests. Resume and parallel parts come from S3 itself. Works unchanged on AWS S3. Signing `Content-Length` makes storage reject a part of the wrong size: 403 **[spike 2026-12-24]**.
- **Cons:** The client must split the file and track parts. Requires complete and resume endpoints. Incomplete uploads occupy storage until aborted (TD-09).

### Option B: Single presigned PUT
- The API signs one URL and the client sends the whole file.
- **Pros:** Simplest contract.
- **Cons:** On AWS S3 a single PUT stops at 5 GiB, so 10GB fails in production. Any connection drop restarts from zero.

### Option C: tus protocol (`@tus/server`)
- A resumable upload server receives chunks and forwards them to S3.
- **Pros:** Open protocol with ready-made clients and standardized resume.
- **Cons:** All 10GB flow through a Node process, so a separate upload service would be needed to protect the API. Doubles the network traffic.

**Recommendation:** **Option A (presigned multipart)** — the only option that keeps the bytes away from the API, resumes, and still works for 10GB on AWS S3. Parameters: limit of 10 GiB (10,737,418,240 bytes), 64 MiB parts (at most 160), part URLs valid for 1 hour. The API takes part ETags from storage when completing, so the client does not send them.

**Decision:** A (Presigned S3 multipart)

**Libraries:** `@aws-sdk/client-s3@^3.1197.0`, `@aws-sdk/s3-request-presigner@^3.1197.0`

**Revisions:**
- 2026-12-26 — Accepted types are MP4 and WebM only, by user decision. Storage completes an upload that has missing parts without an error, so the API must check that every part is present before completing. A second complete answers `NoSuchUpload` **[spike 2026-12-26]**.

---

## TD-03: Storage Layout and Endpoints

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Bucket and key organization is shared by the API, the worker, Compose and the environment schema. A presigned URL signs the host, so the name used inside Docker (`minio`) does not work in a browser on the host.

**Options:**

### Option A: One private bucket, prefix per video
- Keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. The original filename lives in the database.
- **Pros:** Everything about a video sits under one prefix. One bucket to create and configure.
- **Cons:** Lifecycle or public-read rules for thumbnails must be written per suffix rather than per bucket.

### Option B: Two private buckets (`videos`, `thumbnails`)
- Keys `{videoId}/original` and `{videoId}.jpg`.
- **Pros:** Independent policies: thumbnails can later become public or go behind a CDN without touching the videos.
- **Cons:** Two buckets to provision and two environment keys.

**Recommendation:** **Option B (two buckets)** — public listings in later phases need thumbnails without signed URLs, while originals stay private; separate buckets make that a configuration change. In both options the user's filename never enters the key, and two endpoints are configured: an internal one (`http://minio:9000`) and a public one used only to sign client URLs.

**Decision:** B (Two private buckets)

---

## TD-04: Worker Runtime

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** FFmpeg is CPU and I/O heavy and must not compete with HTTP requests. The architecture shows the worker as its own container.

**Options:**

### Option A: Separate container, same codebase
- A second entrypoint in `nestjs-project/src` boots a Nest application context without HTTP. A `video-worker` Compose service runs it from an image with FFmpeg.
- **Pros:** Isolated CPU, memory and restarts. Reuses entities, configuration and the storage service. Scales by replicas.
- **Cons:** One more container. API and worker share dependencies and are versioned together.

### Option B: Separate container, separate project
- A new subproject with its own `package.json`.
- **Pros:** Minimal image and full independence.
- **Cons:** Duplicates entities and configuration, or requires a shared package the monorepo does not have.

### Option C: Processor inside the API process
- The API consumes the queue and spawns FFmpeg.
- **Pros:** No new container.
- **Cons:** Processing competes with requests, and an API restart interrupts jobs. Contradicts the architecture diagram.

**Recommendation:** **Option A (separate container, same codebase)** — isolates processing as the architecture requires without duplicating the data model.

**Decision:** A (Separate container, same codebase)

---

## TD-05: Metadata Extraction and Thumbnail

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker needs `ffprobe` for metadata and `ffmpeg` for one frame. `fluent-ffmpeg`, the usual Node wrapper, is marked deprecated on npm. The base image's Debian 12 repository offers FFmpeg 5.1.9.

**Options:**

### Option A: Spawn the binaries, reading from a signed URL
- `ffprobe` and `ffmpeg` receive a short-lived internal URL and fetch only the ranges they need.
- **Pros:** No 10GB copy to the worker's disk. No wrapper library.
- **Cons:** Files whose index is at the end need extra range requests. A storage failure appears as an FFmpeg error. The signed URL must be kept out of logs.

### Option B: Spawn the binaries on a downloaded copy
- The worker downloads the original to a temporary directory first.
- **Pros:** Predictable local reads; download and media errors are easy to tell apart.
- **Cons:** Up to 10GB of disk and a full transfer per job, only to read headers and one frame.

### Option C: `fluent-ffmpeg` wrapper
- Same binaries through a fluent API.
- **Pros:** Less argument handling.
- **Cons:** Deprecated and unmaintained since 2024. Needs the binaries anyway.

**Recommendation:** **Option A (spawn over a signed URL)** — two short commands do not justify an abandoned dependency or a 10GB copy. Arguments are passed as an array, never through a shell, and each command has a timeout. The frame is taken at 10% of the duration and saved as a JPEG 1280 px wide. A file with no video stream is a permanent error.

**Decision:** A (Spawn FFmpeg over a signed URL)

**Revisions:**
- 2026-12-26 — Cover art is reported as a video stream with `attached_pic=1` and does not count as video. A WebM with no declared duration is a permanent error with its own reason, by user decision **[spike 2026-12-26]**.

---

## TD-06: Unique Video URL

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** `docs/project-plan.md` §4 asks for a short URL that never conflicts. Unlisted videos in Phase 04 will depend on the identifier not being guessable.

**Options:**

### Option A: Random short ID with a unique constraint
- 11 URL-safe characters (64 bits of entropy) from Node's `crypto.randomBytes(8)` in base64url, stored in a `public_id` column with a unique index. A collision triggers a new attempt.
- **Pros:** Short, not guessable and with no new dependency. The database guarantees uniqueness.
- **Cons:** Second identifier beside the primary key. Needs retry on collision.

### Option B: Reuse the UUID primary key
- `/videos/{uuid}`.
- **Pros:** Nothing to build.
- **Cons:** 36 characters, not the short URL the plan asks for. Exposes the internal key.

### Option C: Encoded sequence (Sqids)
- Encodes an incrementing number into a short string.
- **Pros:** Very short and collision-free by construction.
- **Cons:** Reversible, so videos can be enumerated, which breaks unlisted links in Phase 04.

**Recommendation:** **Option A (random short ID)** — the only option that is both short and not guessable; the unique index turns "never conflicts" into a database guarantee.

**Decision:** A (Random short ID, unique index)

---

## TD-07: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Players seek with `Range` requests and expect `206 Partial Content`. The architecture diagram has the frontend streaming from object storage. Access must be checked first (TD-10).

**Options:**

### Option A: API authorizes, then redirects to a signed URL
- `GET /videos/{publicId}/stream` and `/download` answer `302` to a short-lived storage URL. Download adds `Content-Disposition: attachment`.
- **Pros:** Storage serves the bytes and handles ranges: 206 with the correct `Content-Range` **[spike 2026-12-24]**. Follows the architecture. The API stays idle during playback.
- **Cons:** A signed URL works for whoever holds it until it expires. Playback longer than the validity needs a new URL.

### Option B: API proxies the ranges
- The API reads the range from storage and pipes it to the client.
- **Pros:** Access checked on every request. Storage stays unreachable from outside.
- **Cons:** All video traffic crosses the API, the bottleneck this phase exists to avoid.

### Option C: Transcode to HLS
- The worker produces segments and a playlist in several qualities.
- **Pros:** Adaptive quality.
- **Cons:** Heavy transcoding of files up to 10GB, more storage, and signing for every segment. The plan does not ask for multiple qualities.

**Recommendation:** **Option A (redirect to signed URL)** — meets streaming and download with no video traffic in the API. Validity: 6 hours for streaming, 15 minutes for download. The original is served as uploaded, so a codec the browser does not support will not play; fixing that requires transcoding, outside this phase.

**Decision:** A (Redirect to signed URL)

---

## TD-08: Status Lifecycle and Processing Failure

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The database status must reflect draft → processing → ready/error. The queue delivers at least once, and with TD-01 Option A the enqueue is not atomic with the commit.

**Options:**

### Option A: Four states, automatic retry, then `error`
- `draft → processing → ready | error`. Transitions are conditional updates on the current state. The job uses the video ID as `jobId`, with 3 attempts and exponential backoff. The last failure writes `error` and a reason code. A periodic sweep re-enqueues videos in `processing` that have no live job.
- **Pros:** Matches the required cycle. Duplicate delivery is harmless. Covers the crash between commit and enqueue. The original is never deleted on failure.
- **Cons:** `draft` covers both "uploading" and "not started". Needs the sweep.

### Option B: Extra states (`uploading`, `queued`)
- Splits the cycle further.
- **Pros:** More detail for a future UI.
- **Cons:** More transitions to protect. Upload progress already comes from the stored parts, so the states repeat known information.

### Option C: Four states, no automatic retry
- Any failure goes straight to `error`.
- **Pros:** Simplest.
- **Cons:** A brief storage or database outage permanently marks a good video as failed.

**Recommendation:** **Option A** — the smallest cycle that meets the requirement and tolerates crashes and duplicates. Permanent failures (invalid file, no video stream) skip the remaining attempts.

**Decision:** A (Four states with automatic retry)

---

## TD-09: Abandoned Uploads

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** Every started upload creates a draft and may leave gigabytes of parts behind. The period also defines how long a user can resume. Depends on TD-01 and TD-02.

**Options:**

### Option A: Scheduled job removes drafts and parts together
- A repeatable queue job aborts multipart uploads whose drafts are older than the limit and deletes those drafts.
- **Pros:** Database and storage stay consistent. Same behavior on MinIO and S3. Testable.
- **Cons:** More code. The storage's own expiry must be longer than the limit.

### Option B: Storage expiry only
- Storage removes stale parts; the drafts stay.
- **Pros:** No code.
- **Cons:** Leaves drafts that can never be completed. Configured differently on MinIO and on S3.

**Recommendation:** **Option A, with a 7-day limit** — enough to resume a 10GB upload over a weekend without holding storage indefinitely.

**Decision:** A (Scheduled cleanup, 7 days)

**Revisions:**
- 2026-12-26 — MinIO removes stale parts after 24 hours by default (`stale_uploads_expiry=24h`). Compose must raise it above 7 days **[spike 2026-12-26]**.

---

## TD-10: Who Can Watch and Download in This Phase

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** The platform promises anonymous viewing, but publishing and visibility only arrive in Phase 04 and anonymous viewing in Phase 05. The Figma upload screen states "Your videos will be private until you publish them."

**Options:**

### Option A: Owner only
- Every video route requires a JWT and ownership of the channel. Anyone else receives `404`, which does not reveal that the video exists.
- **Pros:** Honors the promise in the design. Opening access later is safer than closing it.
- **Cons:** Anonymous playback cannot be demonstrated in this phase.

### Option B: Anyone with the link, once `ready`
- Streaming and download are public; upload routes stay owner-only.
- **Pros:** Demonstrates anonymous viewing now.
- **Cons:** Exposes videos nobody published, and Phase 04 would have to withdraw access already given.

**Recommendation:** **Option A (owner only)** — without a publish action, no user has agreed to make a video public.

**Decision:** A (Owner only)

---

## TD-11: MinIO Image Source

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** MinIO's community edition stopped publishing images. On 2026-12-24 `minio/minio` on Docker Hub was denied and `quay.io/minio/minio` had no manifest, so the usual Compose line fails on a clean machine.

**Options:**

### Option A: Chainguard image pinned by digest
- `cgr.dev/chainguard/minio@sha256:...`, rebuilt from MinIO's source.
- **Pros:** Anonymous pull works. Runs the whole upload and streaming flow of TD-02 and TD-07 **[spike 2026-12-24]**. Includes `mc`.
- **Cons:** Third-party publisher. Long-term availability of an old digest is not guaranteed.

### Option B: Build from source in the repository
- A Dockerfile compiles a fixed MinIO tag.
- **Pros:** Does not depend on a third-party image.
- **Cons:** Slow first `docker compose up`, plus a Go build to maintain. Not tested.

### Option C: Another S3-compatible server
- For example SeaweedFS or Garage.
- **Pros:** Actively maintained projects.
- **Cons:** Departs from the storage the project prescribes. Compatibility with this flow was not tested.

**Recommendation:** **Option A (Chainguard, pinned by digest)** — keeps MinIO as the project prescribes and is the only source verified to work.

**Decision:** A (Chainguard, pinned by digest)

**Revisions:**
- 2026-12-26 — Verified digest: `sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7`.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Job queue technology | A — BullMQ + Redis | A (BullMQ + Redis) |
| TD-02 | Cross-layer | 10GB upload protocol | A — Presigned S3 multipart | A (Presigned S3 multipart) |
| TD-03 | Backend | Storage layout and endpoints | B — Two private buckets | B (Two private buckets) |
| TD-04 | Backend | Worker runtime | A — Separate container, same codebase | A (Separate container, same codebase) |
| TD-05 | Backend | Metadata extraction and thumbnail | A — Spawn FFmpeg over a signed URL | A (Spawn FFmpeg over a signed URL) |
| TD-06 | Cross-layer | Unique video URL | A — Random short ID, unique index | A (Random short ID, unique index) |
| TD-07 | Cross-layer | Streaming and download delivery | A — Redirect to signed URL | A (Redirect to signed URL) |
| TD-08 | Backend | Status lifecycle and failure | A — Four states with automatic retry | A (Four states with automatic retry) |
| TD-09 | Backend | Abandoned uploads | A — Scheduled cleanup, 7 days | A (Scheduled cleanup, 7 days) |
| TD-10 | Cross-layer | Access in this phase | A — Owner only | A (Owner only) |
| TD-11 | Repo-wide | MinIO image source | A — Chainguard, pinned by digest | A (Chainguard, pinned by digest) |
