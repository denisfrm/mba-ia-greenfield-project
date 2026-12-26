---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-26T17:15:06-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T16:12:57-03:00"
  docs/project-plan.md: "2026-12-24T11:46:33-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Let a channel owner upload a video of up to 10 GiB straight to object storage, have it processed by a separate worker, and then stream and download it through a unique URL.

Each SI is one slice and one commit.

---

## Requirements

The user approved these criteria on 2026-12-26. Every test that proves one carries its ID in the name.

### Upload a large video

- **UP-01** WHEN an owner starts an upload with filename, size and type THEN the system SHALL answer 201 with the video's public ID, status `draft`, a part size of 64 MiB and the number of parts.
- **UP-02** The system SHALL accept a declared size from 1 byte to 10,737,418,240 bytes, both included.
- **UP-03** WHEN the owner asks for the URLs of a set of parts THEN the system SHALL answer with one signed URL per part, valid for 1 hour, pointing at the storage host and not at the API.
- **UP-04** WHEN the owner asks for the state of a draft's upload THEN the system SHALL list the parts already stored, so that only the missing ones are sent.
- **UP-05** The system SHALL give each video a public ID of 11 URL-safe characters that no other video has.
- **UP-06** WHEN an upload starts with a title of 1 to 100 characters THEN the system SHALL store that title.
- **UP-07** WHEN an upload starts with no title THEN the system SHALL use the filename without its extension, cut to 100 characters.
- **UP-08** IF the declared type is not `video/mp4` or `video/webm`, the size is outside the bounds, or the title exceeds 100 characters THEN the system SHALL answer 400 `VALIDATION_ERROR` and create no video.
- **UP-09** IF the owner completes an upload that has a missing part THEN the system SHALL answer 409 `UPLOAD_INCOMPLETE` and keep the video in `draft`.
- **UP-10** IF storage is unavailable when an upload starts THEN the system SHALL answer 503 `STORAGE_UNAVAILABLE` and leave no draft behind.
- **UP-11** IF one IP starts more than 10 uploads in a minute THEN the system SHALL answer 429.
- **UP-12** IF a requested part number is outside the upload's range THEN the system SHALL answer 400 and sign nothing.
- **UP-13** The system SHALL NOT limit the request rate of the other video routes.
- **UP-14** IF the part URLs or the upload state are requested for a video that is no longer a draft THEN the system SHALL answer 409 `UPLOAD_NOT_IN_PROGRESS`.

### Automatic processing

- **PROC-01** WHEN the owner completes an upload with every part stored THEN the system SHALL move the video from `draft` to `processing` and queue it, without waiting for the processing to finish.
- **PROC-02** WHEN the same upload is completed again, in sequence or at the same time, THEN the system SHALL answer with the video's current status and process it only once.
- **PROC-03** WHEN processing succeeds THEN the system SHALL store the duration, width, height, video codec, container and file size, plus the audio codec when there is one, and a JPEG thumbnail 1280 px wide from the frame at 10% of the duration.
- **PROC-04** The system SHALL set a video to `ready` only with duration, metadata and thumbnail stored.
- **PROC-05** IF the file is unreadable, is not in the MP4 or WebM family, or has no video stream other than cover art THEN the system SHALL set `error` with reason `INVALID_FILE` or `NO_VIDEO_STREAM` with no further attempt.
- **PROC-06** IF the file does not declare a duration THEN the system SHALL set `error` with reason `DURATION_UNKNOWN` with no further attempt.
- **PROC-07** IF processing fails for a temporary cause THEN the system SHALL try up to 3 times in total with growing intervals, then set `error` with reason `PROCESSING_FAILED`.
- **PROC-08** IF a video ends in `error` THEN the system SHALL keep its original file and show the owner the status and the reason.
- **PROC-09** IF a worker dies while processing THEN the system SHALL bring the video to `ready` or `error` once a worker is running again.
- **PROC-10** IF the queue is unavailable when an upload is completed THEN the system SHALL keep the video in `processing` and queue it after the queue returns.

### Watch and download

- **PLAY-01** WHEN the owner opens the stream of a `ready` video THEN the system SHALL answer 302 to a signed storage URL valid for 6 hours.
- **PLAY-02** WHEN a player requests a byte range from that URL THEN the system SHALL answer 206 with only that range.
- **PLAY-03** WHEN the owner downloads a `ready` video THEN the system SHALL answer 302 to a signed storage URL valid for 15 minutes that serves the file as an attachment with its original filename.
- **PLAY-04** WHEN the owner reads a video by its public ID THEN the system SHALL return title, status, error reason, duration, metadata and, when `ready`, a signed thumbnail URL.
- **PLAY-05** IF the video is not `ready` THEN the system SHALL answer 409 `VIDEO_NOT_READY` to stream and download.
- **ACC-01** IF a request to any video route has no valid access token THEN the system SHALL answer 401.
- **ACC-02** IF a signed-in user who is not the owner calls any route of a video THEN the system SHALL answer 404 `VIDEO_NOT_FOUND`, the same answer as for an ID that does not exist.

### Clean up abandoned uploads

- **CLN-01** WHEN a draft is more than 7 days old THEN the system SHALL delete the draft and its stored parts.
- **CLN-02** WHILE a draft is 7 days old or less the system SHALL keep it and its stored parts, so that the upload can be resumed.
- **CLN-03** IF an expired draft already has its complete file in storage THEN the system SHALL send it to processing instead of deleting it.

### Run and document the phase

- **INF-01** WHEN a developer runs `docker compose up` in `nestjs-project/` THEN the system SHALL start storage, queue and worker with the API, and create both private buckets.
- **INF-02** WHEN the migrations run THEN the system SHALL create the videos table linked to `channels`.
- **INF-03** WHEN the migration is reverted THEN the system SHALL remove the videos table and keep the other tables.
- **DOC-01** The system SHALL describe in `CLAUDE.md` and `openapi.json` every video route, the queue, the worker and the storage as they exist in the code.

### Must never

| # | Must never | Criterion |
| --- | --- | --- |
| N1 | Someone other than the owner sees, watches, downloads or completes a video, or learns that it exists | ACC-02 |
| N2 | The original of a fully uploaded video is deleted, by a processing failure or by the cleanup | PROC-08, CLN-03 |
| N3 | Video bytes pass through the API on upload, streaming or download | UP-03, PLAY-01, PLAY-03 |
| N4 | A video stays in `processing` forever after a crash | PROC-09, PROC-10 |
| N5 | A video is `ready` without duration, metadata and thumbnail | PROC-04 |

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
| `src/video-worker/worker.module.integration-spec.ts` | Integration | The worker module starts |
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

### Order of Operations

**Start (UP-01, UP-10).** Resolve the channel, generate the UUID and `public_id`, create the multipart upload, then insert the draft. A failed insert aborts the multipart upload and rethrows; a `public_id` collision retries the insert only, up to 5 times. No draft exists before storage answered. A crash between the two steps leaves only stored state with no parts, which storage expires after 10 days.

**Sign parts (UP-03, UP-12, UP-14).** Up to 160 unique part numbers in one request. Every number is checked before the first signature. Every part is 64 MiB except the last, which is the remainder.

**Upload gone while still a draft (UP-04, UP-14).** It happens when storage finished the file and the status update failed. If the object exists with the declared size, the upload state lists every part as stored, so the client completes again and step 5 below finishes the job; part URLs answer `UPLOAD_NOT_IN_PROGRESS`. If the object does not exist, both answer `UPLOAD_NOT_IN_PROGRESS`.

**Complete (PROC-01, PROC-02, UP-09).**
1. Not a draft: return the current status.
2. List the parts. When the upload is gone, go to step 5.
3. Every part from 1 to N must be stored with its expected size, or answer `UPLOAD_INCOMPLETE`.
4. Complete the multipart upload with the ETags storage listed. `false` means another request finished it.
5. The object must exist with the declared size. If not: a video that is no longer a draft returns its status, any other answers `UPLOAD_INCOMPLETE`.
6. `UPDATE ... SET status='processing', queued_at=now() WHERE id=? AND status='draft'`. Only the request that changed the row enqueues.
7. A failed enqueue is logged and the answer is still `processing`: the committed row is the queue's source of truth and the recovery job enqueues it. This is the one place the service rule against swallowing errors does not fit, because the request did succeed.

**Process (PROC-03 to PROC-08).**
1. Claim: `UPDATE ... SET processing_attempts = processing_attempts + 1, claimed_at = now() WHERE id=? AND status='processing' AND processing_attempts < 3 AND (claimed_at IS NULL OR claimed_at < now() - 6 minutes) RETURNING *`. With no row, set `error` with `PROCESSING_FAILED` only when the attempts are used up and the last claim is absent or older than 6 minutes; otherwise stop, because another run holds the video. The timeouts below add up to 5 minutes at most.
2. Probe over an internal signed URL, 60 s timeout. Checks in order: container family, a video stream with `attached_pic = 0`, a duration above zero.
3. Extract the frame at 10% of the duration; when that gives no frame, take the first one. A file with no frame at all is a permanent failure. 60 s timeout.
4. Store the thumbnail, then set `ready` with every field in one `UPDATE ... WHERE status='processing'`.
5. A permanent failure sets `error` and ends the job as done. A temporary failure on attempt 3 sets `PROCESSING_FAILED`; before that `claimed_at` is cleared, the error is rethrown and BullMQ retries after 30 s, then 60 s.

A probe failure is permanent only when FFmpeg reports invalid data or a refused format and the object still answers a HEAD request. Everything else is temporary.

**Recover (PROC-09, PROC-10).** Every video in `processing` whose `queued_at` is more than 60 s old, that no run holds (`claimed_at` absent or older than 6 minutes) and that has no live job (waiting, active, delayed or prioritized) has its dead job removed, gets a new `queued_at` and is enqueued. The attempt counter lives in the database, so a file that kills the worker each time ends in `error` after 3 attempts.

**Clean up (CLN-01 to CLN-03).** For each draft older than 7 days: abort the multipart upload, then look for the object. After the abort nobody can complete it, so the answer is final. Object present with the declared size: move to `processing` and enqueue. Absent: `DELETE ... WHERE id=? AND status='draft'`. A failure on one draft is logged and the others continue.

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
