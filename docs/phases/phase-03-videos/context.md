---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-24T11:46:33-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T16:12:57-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-24T11:46:33-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição, publicação, visibilidade e listagem (Fase 04); acesso anônimo e contagem de visualizações (Fase 05); interface de vídeo no frontend; transcodificação; reprocessamento; cota de armazenamento.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — fora do escopo do desafio nesta fase.

**Sequencing notes:** Depends on Fase 01 and Fase 02.

**Neighbors (for boundary detection only):** Fase 02 — Cadastro, Login e Gerenciamento de Conta (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

**Requirements:** the approved criteria are in `phase-03-videos.md`, under Requirements.

**Product decisions, in the user's words:**

| Question | Answer |
|----------|--------|
| Who can watch and download | "Só o dono (Recommended)" |
| What the owner can do after an error | "Só ver o erro (Recommended)" |
| Where the title comes from | "Opcional, usa o arquivo (Recommended)" |
| Accepted formats | "Só MP4 e WebM" |
| Limit of uploads in progress | "Sem limite por canal (Recommended)" |
| What must never happen | "Acesso de terceiros, Perder o original, Bytes pela API, Vídeo preso ou falso pronto" |
| WebM with no duration in its header | "Sim, pode marcaro video como erro com motivo proprio." |
| A MOV declared as MP4, or an MKV declared as WebM, is accepted when it has video and duration | yes |
| Only starting an upload counts towards the 10 requests per minute | yes |

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Job Queue Technology | decided | A (BullMQ + Redis) | bullmq@^6.9.1, @nestjs/bullmq@^11.0.5, ioredis@^5.11.1 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Cross-layer | 10GB Upload Protocol | decided | A (Presigned S3 multipart) | @aws-sdk/client-s3@^3.1197.0, @aws-sdk/s3-request-presigner@^3.1197.0 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Storage Layout and Endpoints | decided | B (Two private buckets) | — |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Worker Runtime | decided | A (Separate container, same codebase) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Metadata Extraction and Thumbnail | decided | A (Spawn FFmpeg over a signed URL) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Cross-layer | Unique Video URL | decided | A (Random short ID, unique index) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Cross-layer | Streaming and Download Delivery | decided | A (Redirect to signed URL) | — |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Status Lifecycle and Processing Failure | decided | A (Four states with automatic retry) | — |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Abandoned Uploads | decided | A (Scheduled cleanup, 7 days) | — |
| phase-03-videos/TD-10 | technical-decisions-phase-03-videos.md | Cross-layer | Who Can Watch and Download in This Phase | decided | A (Owner only) | — |
| phase-03-videos/TD-11 | technical-decisions-phase-03-videos.md | Repo-wide | MinIO Image Source | decided | A (Chainguard, pinned by digest) | — |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03, phase-03-videos/TD-11 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-09 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-08, phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-08 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07, phase-03-videos/TD-10 |
| Download do vídeo pelo usuário | phase-03-videos/TD-07, phase-03-videos/TD-10 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** **Option A (BullMQ + Redis)** — it gives retry, backoff and crash recovery without custom code, has the official NestJS module, and is a distinct queue service as the architecture requires. The price is Redis and a non-atomic enqueue. Option B is technically stronger on atomicity and would win if a separate queue service were not a requirement.

**Revisions:**
- 2026-12-26 — BullMQ 6 needs `ioredis` installed explicitly; version 5 is used because TypeORM 0.3 refuses 6. `@nestjs/bullmq` stays on 11.0.5, because version 12 ships only ES modules. A worker killed twice during a job makes BullMQ fail that job as stalled without running the handler, so the TD-08 sweep must also cover failed jobs **[spike 2026-12-26]**.

**Libraries:** `bullmq@^6.9.1`, `@nestjs/bullmq@^11.0.5`, `ioredis@^5.11.1`

### phase-03-videos/TD-02

**Recommendation:** **Option A (presigned multipart)** — the only option that keeps the bytes away from the API, resumes, and still works for 10GB on AWS S3. Parameters: limit of 10 GiB (10,737,418,240 bytes), 64 MiB parts (at most 160), part URLs valid for 1 hour. The API takes part ETags from storage when completing, so the client does not send them.

**Revisions:**
- 2026-12-26 — Accepted types are MP4 and WebM only, by user decision. Storage completes an upload that has missing parts without an error, so the API must check that every part is present before completing. A second complete answers `NoSuchUpload` **[spike 2026-12-26]**.

**Libraries:** `@aws-sdk/client-s3@^3.1197.0`, `@aws-sdk/s3-request-presigner@^3.1197.0`

### phase-03-videos/TD-03

**Recommendation:** **Option B (two buckets)** — public listings in later phases need thumbnails without signed URLs, while originals stay private; separate buckets make that a configuration change. In both options the user's filename never enters the key, and two endpoints are configured: an internal one (`http://minio:9000`) and a public one used only to sign client URLs.

**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** **Option A (separate container, same codebase)** — isolates processing as the architecture requires without duplicating the data model.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** **Option A (spawn over a signed URL)** — two short commands do not justify an abandoned dependency or a 10GB copy. Arguments are passed as an array, never through a shell, and each command has a timeout. The frame is taken at 10% of the duration and saved as a JPEG 1280 px wide. A file with no video stream is a permanent error.

**Revisions:**
- 2026-12-26 — Cover art is reported as a video stream with `attached_pic=1` and does not count as video. A WebM with no declared duration is a permanent error with its own reason, by user decision **[spike 2026-12-26]**.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** **Option A (random short ID)** — the only option that is both short and not guessable; the unique index turns "never conflicts" into a database guarantee.

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** **Option A (redirect to signed URL)** — meets streaming and download with no video traffic in the API. Validity: 6 hours for streaming, 15 minutes for download. The original is served as uploaded, so a codec the browser does not support will not play; fixing that requires transcoding, outside this phase.

**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** **Option A** — the smallest cycle that meets the requirement and tolerates crashes and duplicates. Permanent failures (invalid file, no video stream) skip the remaining attempts.

**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** **Option A, with a 7-day limit** — enough to resume a 10GB upload over a weekend without holding storage indefinitely.

**Revisions:**
- 2026-12-26 — MinIO removes stale parts after 24 hours by default (`stale_uploads_expiry=24h`). Compose must raise it above 7 days **[spike 2026-12-26]**.

**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** **Option A (owner only)** — without a publish action, no user has agreed to make a video public.

**Libraries:** —

### phase-03-videos/TD-11

**Recommendation:** **Option A (Chainguard, pinned by digest)** — keeps MinIO as the project prescribes and is the only source verified to work.

**Revisions:**
- 2026-12-26 — Verified digest: `sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7`.

**Libraries:** —

## Inherited Conventions

- Backend config uses namespaced `registerAs` factories, one file per domain in `src/config/`, validated by the Joi schema in `src/config/env.validation.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `autoLoadEntities: true` and `synchronize: false`; schema changes only through migrations. _(from phase 01)_
- Services throw `DomainException` subclasses; global filters answer `{ statusCode, error, message }`. _(from phase 02)_
- Every route requires a JWT unless marked `@Public()`. _(from phase 02)_
- `ThrottlerGuard` is global with 10 requests per minute per route and IP; `@SkipThrottle()` exempts. _(from phase 02)_
- Response and request fields use `snake_case`. _(from phase 02)_

## Inherited Deferred Capabilities

_No inherited deferred capabilities affect this phase._

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Interface de vídeo no `next-frontend/` | deferred | O desafio limita a fase ao backend | — |

## Testing Requirements

Refer to the `testing-guide-nestjs-project` Skill. Storage, queue, database and FFmpeg are exercised for real; the commands are in `nestjs-project/CLAUDE.md`, under Test execution.
