# phase-03-videos — Progress

**Status:** completed
**SIs:** 9/9 completed

### SI-03.1 — Infrastructure and the minimal path
- **Status:** completed
- **Tests:** 26/26 passing (migrations.integration-spec.ts, video.entity.integration-spec.ts, storage.service.integration-spec.ts, video-processing.service.integration-spec.ts, worker.module.integration-spec.ts, videos-upload.e2e-spec.ts); `scripts/check-infra.sh` ok
- **Observations:** `@nestjs/bullmq` 12 ships only ES modules, so 11.0.5 is used. TypeORM 0.3 refuses `ioredis` 6, so 5.11.1 is used. Tests now run on their own database, buckets and queue prefix; before, they wiped the development database.

### SI-03.2 — Upload rules
- **Status:** completed
- **Tests:** slice gate 42/42 passing (video-title.util.spec.ts, video-uploads.service.integration-spec.ts, videos-upload.e2e-spec.ts and the earlier video suites)
- **Observations:** Filename and title also refuse control characters, because PostgreSQL rejects a NUL and the API would answer 500.

### SI-03.3 — Resume and safe completion
- **Status:** completed
- **Tests:** slice gate 50/50 passing (video-uploads.service.integration-spec.ts, videos-upload.e2e-spec.ts and the earlier video suites)
- **Observations:** A part replaced between the check and the completion also answers UPLOAD_INCOMPLETE.

### SI-03.4 — Processing failures
- **Status:** completed
- **Tests:** slice gate 70/70 passing (media.service.integration-spec.ts, video-processing.service.integration-spec.ts and the earlier video suites)
- **Observations:** FFmpeg also reports a dropped connection as invalid data, so network messages are checked first and treated as temporary.

### SI-03.5 — Recovery
- **Status:** completed
- **Tests:** slice gate 76/76 passing (video-recovery.service.integration-spec.ts, worker.module.integration-spec.ts and the earlier video suites)
- **Observations:** BullMQ waits without limit when Redis was already down at start, even with the offline queue disabled, so enqueueing has its own 5 s limit.

### SI-03.6 — Streaming, download and access
- **Status:** completed
- **Tests:** slice gate 115/115 passing (content-disposition.util.spec.ts, videos-playback.e2e-spec.ts, videos-access.e2e-spec.ts and the earlier video suites)
- **Observations:** The access suite compares its route list with the OpenAPI document, so a new video route without an access test fails.

### SI-03.7 — Rate limit and storage outage
- **Status:** completed
- **Tests:** slice gate 118/118 passing (videos-upload.e2e-spec.ts and the earlier video suites)
- **Observations:** Outage mapping also checked by hand against a refused connection, an unknown host and a storage that accepts the connection and never answers: 503 in every case.

### SI-03.8 — Cleanup of abandoned uploads
- **Status:** completed
- **Tests:** slice gate 123/123 passing (upload-cleanup.service.integration-spec.ts, worker.module.integration-spec.ts and the earlier video suites)
- **Observations:** none

### SI-03.9 — Documentation
- **Status:** completed
- **Tests:** 12/12 passing in openapi-export.integration-spec.ts, 59/59 in the video e2e suites; `scripts/check-large-upload.sh` ok: 10 GiB sent in 9 s, ready after 10 s, 48 of 48 API requests answered during it
- **Observations:** `openapi:export` now runs from the build. Through ts-node the Swagger plugin did not apply, so every request body, the auth ones included, was exported empty. The root `CLAUDE.md` still said `next-frontend` was not initialized; corrected.

### Independent verification
- **Status:** completed
- **Tests:** 7 new cases, in videos-upload.e2e-spec.ts, media.service.integration-spec.ts and video-processing.service.integration-spec.ts
- **Observations:** two faults found and fixed. A long title or filename ending in an emoji such as ❤️ answered 500 instead of 400. A file cut before its first frame used all 3 attempts instead of ending at once as `INVALID_FILE`.
