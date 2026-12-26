---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-26T16:02:09-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T16:02:09-03:00"
  docs/project-plan.md: "2026-12-24T11:46:33-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Let a channel owner upload a video of up to 10 GiB straight to object storage, have it processed by a separate worker, and then stream and download it through a unique URL.

Each SI is one slice and one commit, and its tests are named after the IDs.

---

## Step Implementations

### SI-03.1 — Infrastructure and the minimal path

**Description:** The thinnest route through every layer: start an upload, send the file, complete it, and see the worker bring it to `ready`.

**Technical actions:**

- Add `minio` (digest from TD-11, `MINIO_API_STALE_UPLOADS_EXPIRY=240h`), `minio-init`, `redis` (append-only) and `video-worker` to `compose.yaml`, with volumes and health checks; add `ffmpeg` to `Dockerfile.dev`
- Install the libraries pinned in `library-refs.md`; add the `start:worker` script
- Create `src/config/storage.config.ts` and `src/config/queue.config.ts`; extend `env.validation.ts` and `.env.example`
- Isolate the tests: `DB_NAME=streamtube_test`, `test` queue prefix, `-test` buckets, public endpoint reachable from the container, schema recreated from the migrations; one shared `ALL_ENTITIES` list with `Video` in every suite
- Create the `Video` entity and generate the `CreateVideos` migration
- Create `StorageModule`, `VideosModule` (start, part URLs, complete, detail) and the worker with probe, thumbnail and the `ready` transition

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/database/migrations.integration-spec.ts` | Integration | INF-02, INF-03 |
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | PROC-04 (constraint) |
| `src/video-worker/worker.module.spec.ts` | Unit | The worker module starts |
| `src/storage/storage.service.integration-spec.ts` | Integration | UP-03 against MinIO |
| `src/video-worker/video-processing.service.integration-spec.ts` | Integration | PROC-03, PROC-04 with FFmpeg |
| `test/videos-upload.e2e-spec.ts` | E2E | UP-01, UP-03, PROC-01 |

**Dependencies:** None

**Acceptance criteria:** INF-01, INF-02, INF-03, UP-01, UP-03, PROC-01, PROC-03, PROC-04

---

### SI-03.2 — Upload rules

**Description:** Bounds, accepted types, title and the unique public ID.

**Technical actions:**

- Validate `CreateVideoDto`; derive the title from the filename
- Retry the insert on a `public_id` collision

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/video-title.util.spec.ts` | Unit | UP-07 |
| `src/videos/video-uploads.service.integration-spec.ts` | Integration | UP-02, UP-05 with a forced collision |
| `test/videos-upload.e2e-spec.ts` | E2E | UP-02, UP-06, UP-07, UP-08 |

**Dependencies:** SI-03.1

**Acceptance criteria:** UP-02, UP-05, UP-06, UP-07, UP-08

---

### SI-03.3 — Resume and safe completion

**Description:** Show the stored parts, refuse an incomplete file, and make completion repeatable.

**Technical actions:**

- Add the upload state route
- Check every part before completing; handle repeated and simultaneous completion

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/video-uploads.service.integration-spec.ts` | Integration | PROC-02 with simultaneous calls |
| `test/videos-upload.e2e-spec.ts` | E2E | UP-04, UP-09, UP-12, UP-14, PROC-02 |

**Dependencies:** SI-03.2

**Acceptance criteria:** UP-04, UP-09, UP-12, UP-14, PROC-02

---

### SI-03.4 — Processing failures

**Description:** Separate permanent from temporary failures and record the reason.

**Technical actions:**

- Classify probe results; cap attempts at 3 with growing intervals
- Restrict the accepted demuxers and remove URLs from FFmpeg output

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-worker/media.service.integration-spec.ts` | Integration | PROC-05, PROC-06 with generated files |
| `src/video-worker/video-processing.service.integration-spec.ts` | Integration | PROC-05 to PROC-08 |

**Dependencies:** SI-03.1

**Acceptance criteria:** PROC-05, PROC-06, PROC-07, PROC-08

---

### SI-03.5 — Recovery

**Description:** No video stays in `processing` after a worker or queue outage.

**Technical actions:**

- Add the recovery job and its scheduler
- Make the producer fail fast while Redis is down

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-worker/video-recovery.service.integration-spec.ts` | Integration | PROC-09, PROC-10 |

**Dependencies:** SI-03.4

**Acceptance criteria:** PROC-09, PROC-10

---

### SI-03.6 — Streaming, download and access

**Description:** Deliver the file to its owner only.

**Technical actions:**

- Add the stream and download redirects; complete the video detail
- Cover every route with the access tests

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/videos-playback.e2e-spec.ts` | E2E | PLAY-01 to PLAY-05 |
| `test/videos-access.e2e-spec.ts` | E2E | ACC-01, ACC-02 on every route |

**Dependencies:** SI-03.3, SI-03.4

**Acceptance criteria:** PLAY-01, PLAY-02, PLAY-03, PLAY-04, PLAY-05, ACC-01, ACC-02

---

### SI-03.7 — Rate limit and storage outage

**Description:** Limit only the start of an upload and fail cleanly without storage.

**Technical actions:**

- Skip the throttler on the controller and enable it on `POST /videos`
- Map storage failures to 503 and leave no draft

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/videos-upload.e2e-spec.ts` | E2E | UP-10, UP-11, UP-13 |

**Dependencies:** SI-03.6

**Acceptance criteria:** UP-10, UP-11, UP-13

---

### SI-03.8 — Cleanup of abandoned uploads

**Description:** Remove drafts older than 7 days without touching a finished file.

**Technical actions:**

- Add the cleanup job and its scheduler

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-worker/upload-cleanup.service.integration-spec.ts` | Integration | CLN-01, CLN-02, CLN-03 |

**Dependencies:** SI-03.5

**Acceptance criteria:** CLN-01, CLN-02, CLN-03

---

### SI-03.9 — Documentation

**Description:** Bring the documentation in line with the code.

**Technical actions:**

- Update both `CLAUDE.md` files, `README.md`, `openapi.json`, `api.http` and the queue in `software-arch.mermaid`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/openapi-export.integration-spec.ts` | Integration | DOC-01: every video route is in the committed `openapi.json` and in `CLAUDE.md` |

**Dependencies:** SI-03.7, SI-03.8

**Acceptance criteria:** DOC-01

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | Set by the application, because the storage key needs it before the insert |
| public_id | varchar(11) | unique, not null | `crypto.randomBytes(8)` in base64url |
| channel_id | uuid | FK → channels.id, not null | |
| title | varchar(100) | not null | |
| original_filename | varchar(255) | not null | Used only as the download name |
| content_type | varchar(20) | not null | `video/mp4` or `video/webm` |
| size_bytes | bigint | not null | Read as a number |
| status | enum | not null, default `'draft'` | `'draft'`, `'processing'`, `'ready'`, `'error'` |
| error_reason | enum | nullable | `'INVALID_FILE'`, `'NO_VIDEO_STREAM'`, `'DURATION_UNKNOWN'`, `'PROCESSING_FAILED'` |
| upload_id | text | not null | S3 multipart upload ID |
| storage_key | varchar(100) | not null | `{id}/original` in the videos bucket |
| thumbnail_key | varchar(100) | nullable | `{id}.jpg` in the thumbnails bucket |
| duration_seconds | double precision | nullable | |
| width | integer | nullable | |
| height | integer | nullable | |
| video_codec | varchar(50) | nullable | |
| audio_codec | varchar(50) | nullable | Stays null when there is no audio |
| container | varchar(10) | nullable | `mp4` or `webm`, by family |
| processing_attempts | smallint | not null, default `0` | At most 3 |
| claimed_at | timestamp | nullable | Start of the current processing run; cleared on a temporary failure |
| queued_at | timestamp | nullable | Last time the video was handed to the queue |
| created_at | timestamp | not null, auto-generated | Defines the 7-day limit |
| updated_at | timestamp | not null, auto-generated | |

**Relations:** Video → Channel (many-to-one), Channel → Video (one-to-many)
**Indexes:** `(public_id)` — unique, `(channel_id)`, `(status, queued_at)`, `(status, created_at)`
**Checks:** `ready` requires `duration_seconds`, `width`, `height`, `video_codec`, `container` and `thumbnail_key`; `error` requires `error_reason`

---

### API Contracts

Every route requires `Authorization: Bearer <access_token>`. `:publicId` is the 11-character ID. Every route with `:publicId` answers 404 VIDEO_NOT_FOUND for an unknown or foreign video, and every route answers 401 without a valid token.

#### POST /videos (SI-03.1)

**Request body:**
- filename: string, required — 1 to 255 characters
- size_bytes: integer, required — 1 to 10737418240
- content_type: string, required — `video/mp4` or `video/webm`
- title: string, optional — 1 to 100 characters

**Response 201:**
- id: string — the public ID
- title: string
- status: `draft`
- part_size_bytes: 67108864
- part_count: integer

**Error responses:** 400 VALIDATION_ERROR, 429, 503 STORAGE_UNAVAILABLE

#### POST /videos/:publicId/upload/part-urls (SI-03.1)

**Request body:**
- part_numbers: integer[], required — 1 to 160 unique values

**Response 200:**
- parts: array of { part_number, size_bytes, url }
- expires_in_seconds: 3600

The client sends each part with `PUT` and exactly `size_bytes` bytes.

**Error responses:** 400 VALIDATION_ERROR (malformed list), 400 PART_NUMBER_OUT_OF_RANGE, 409 UPLOAD_NOT_IN_PROGRESS, 503 STORAGE_UNAVAILABLE

#### GET /videos/:publicId/upload (SI-03.3)

**Response 200:**
- part_size_bytes: integer
- part_count: integer
- uploaded_parts: array of { part_number, size_bytes }

**Error responses:** 409 UPLOAD_NOT_IN_PROGRESS, 503 STORAGE_UNAVAILABLE

#### POST /videos/:publicId/upload/complete (SI-03.1, SI-03.3)

**Response 200:**
- id: string
- status: string — `processing`, or the current status when repeated

**Error responses:** 409 UPLOAD_INCOMPLETE, 503 STORAGE_UNAVAILABLE

#### GET /videos/:publicId (SI-03.1, SI-03.6)

**Response 200:**
- id, title, status, original_filename, content_type, size_bytes, created_at
- error_reason: string or null
- duration_seconds: number or null
- metadata: { width, height, video_codec, audio_codec, container } or null
- thumbnail_url: string or null — valid for 1 hour, only when `ready`

#### GET /videos/:publicId/stream (SI-03.6)

**Response 302:** `Location` with a storage URL valid for 6 hours, `Cache-Control: private, no-store`

**Error responses:** 409 VIDEO_NOT_READY

#### GET /videos/:publicId/download (SI-03.6)

**Response 302:** `Location` with a storage URL valid for 15 minutes that answers `Content-Disposition: attachment` with the original filename (RFC 5987), `Cache-Control: private, no-store`

**Error responses:** 409 VIDEO_NOT_READY

---

### Authorization Matrix

| Endpoint | Public | Authenticated | Owner | Notes |
|----------|--------|---------------|-------|-------|
| POST /videos | | ✓ | | Video is created in the caller's channel; 10 per minute per IP |
| POST /videos/:publicId/upload/part-urls | | | ✓ | Others receive 404 |
| GET /videos/:publicId/upload | | | ✓ | Others receive 404 |
| POST /videos/:publicId/upload/complete | | | ✓ | Others receive 404 |
| GET /videos/:publicId | | | ✓ | Others receive 404 |
| GET /videos/:publicId/stream | | | ✓ | Others receive 404 |
| GET /videos/:publicId/download | | | ✓ | Others receive 404 |

---

### Error Catalog

Same envelope as Phase 02: `{ statusCode, error, message }`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Unknown ID, or a video of another channel |
| PART_NUMBER_OUT_OF_RANGE | 400 | Part number is outside the upload range | A part number above `part_count` |
| UPLOAD_NOT_IN_PROGRESS | 409 | Upload is not in progress | Part URLs or upload state of a video that is not a draft, or of a draft whose upload no longer exists |
| UPLOAD_INCOMPLETE | 409 | Upload has missing parts | Completion with a part missing or with the wrong size |
| VIDEO_NOT_READY | 409 | Video is not ready | Stream or download before `ready`, or in `error` |
| STORAGE_UNAVAILABLE | 503 | Storage is unavailable | Storage unreachable, timed out or answering 5xx |

---

### Events/Messages

#### process-video

**Queue:** `video-processing`

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideoQueueService` in the API, and in the worker for recovery and cleanup (per `phase-03-videos/TD-01`)
**Consumer:** `VideoProcessor` in `video-worker` (per `phase-03-videos/TD-04`)
**Trigger:** a video moves from `draft` to `processing`, or the recovery job finds one with no live job
**Delivery semantics:** at-least-once; `jobId` is the video UUID, 3 attempts with exponential backoff from 30 s, and a database claim that caps attempts (per `phase-03-videos/TD-08`)

#### recover-videos

**Queue:** `video-maintenance`

**Payload:** `{}`

**Producer:** job scheduler, every 60 s
**Consumer:** `MaintenanceProcessor`
**Trigger:** schedule
**Delivery semantics:** at-least-once; repeating it is harmless (per `phase-03-videos/TD-08`)

#### clean-up-uploads

**Queue:** `video-maintenance`

**Payload:** `{}`

**Producer:** job scheduler, every hour
**Consumer:** `MaintenanceProcessor`
**Trigger:** schedule
**Delivery semantics:** at-least-once; repeating it is harmless (per `phase-03-videos/TD-09`)

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
│   └── SI-03.3 ──────────┐
└── SI-03.4 ──────────────┤
    └── SI-03.5           └── SI-03.6
        └── SI-03.8           └── SI-03.7

SI-03.7 + SI-03.8
└── SI-03.9
```

Linearized implementation order: SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9

## Deliverables

- [x] Upload of up to 10 GiB straight to storage, with resume and automatic draft
- [x] Automatic processing with duration, metadata and thumbnail
- [x] Unique 11-character URL per video
- [x] Streaming with `206 Partial Content` and download with the original filename
- [x] Status cycle `draft → processing → ready | error` stored in the database
- [x] Recovery after worker or queue outages, and cleanup of abandoned uploads
- [x] MinIO, Redis and `video-worker` started by `docker compose up`
- [x] `CreateVideos` migration, reversible
- [x] One real 10 GiB upload with the API responding throughout
- [x] `CLAUDE.md`, `README.md`, `openapi.json` and the architecture diagram updated
- [x] Full suite passes (`docker compose exec nestjs-api npm test -- --runInBand`)
- [x] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [x] Type check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [x] Lint passes (`docker compose exec nestjs-api npm run lint`)
