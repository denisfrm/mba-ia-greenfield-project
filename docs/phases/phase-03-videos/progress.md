# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 1/9 completed

### SI-03.1 — Infrastructure and the minimal path
- **Status:** completed
- **Tests:** 26/26 passing (migrations.integration-spec.ts, video.entity.integration-spec.ts, storage.service.integration-spec.ts, video-processing.service.integration-spec.ts, worker.module.spec.ts, videos-upload.e2e-spec.ts); `scripts/check-infra.sh` ok
- **Observations:** `@nestjs/bullmq` 12 ships only ES modules, so 11.0.5 is used. TypeORM 0.3 refuses `ioredis` 6, so 5.11.1 is used. Tests now run on their own database, buckets and queue prefix; before, they wiped the development database.
