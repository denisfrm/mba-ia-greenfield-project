---
libs:
  bullmq:
    version: "^6.9.1"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-26T16:02:09-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-26T16:02:09-03:00"
  ioredis:
    version: "^5.11.1"
    context7_id: null
    fetched_at: "2026-12-26T16:02:09-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-26T16:02:09-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-26T16:02:09-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T16:02:09-03:00"
---

# phase-03-videos — Library References

Docs came from Context7 through its HTTP API, because the MCP server is not configured in this environment. Items marked **[ran]** were also executed on 2026-12-26 against the versions above, MinIO from TD-11 and Redis 7.

## bullmq

**Source:** `/taskforcesh/bullmq` (Context7). Maps to `phase-03-videos/TD-01` and `TD-08`.

- **Fail fast without Redis:** a producer with `connection: { enableOfflineQueue: false }` makes `queue.add` reject at once instead of waiting for the reconnection (`patterns/failing-fast-when-redis-is-down`). Redis must be reachable for the command to be accepted, so a failure right after startup is expected and covered by the recovery job.
- **Duplicates:** `queue.add` with a `jobId` that still exists is ignored, even when that job is completed. With `removeOnComplete: true` the same ID is accepted again. **[ran]**
- **Retries:** `attempts: 3, backoff: { type: 'exponential', delay }` runs the handler 3 times; `UnrecoverableError` stops after the first. **[ran]**
- **Stalled jobs:** a killed worker returns the job to the queue once; the second kill fails it with `job stalled more than allowable limit` and the handler does not run. **[ran]**
- **Schedulers:** `queue.upsertJobScheduler(id, { every: ms }, { name })` creates or updates one scheduler; repeating the call keeps a single one. **[ran]**
- **Shutdown:** `await worker.close()` waits for the active jobs (`guide/going-to-production`).

## @nestjs/bullmq

**Source:** `/nestjs/docs.nestjs.com` (Context7). Maps to `phase-03-videos/TD-01` and `TD-04`. Peer range accepts NestJS 11 and BullMQ 6. Version 12 ships only ES modules, which this CommonJS project and its Jest setup cannot load.

```typescript
@Processor('video-processing', { concurrency: 2 })
export class VideoProcessor extends WorkerHost {
  async process(job: Job<{ videoId: string }>): Promise<void> {}
}
```

- `BullModule.forRootAsync` sets the shared connection and `prefix`; `BullModule.registerQueue({ name })` registers a queue; `@InjectQueue(name)` injects it.
- A module that registers a `@Processor` starts consuming. The processors therefore live only in `WorkerModule`.

## ioredis

BullMQ 6 declares it as optional and throws at startup when it is missing, so it is installed explicitly. **[ran]** Version 5 is used: BullMQ accepts 5 or later, and TypeORM 0.3.28 declares `^5.0.4` as a peer. Context7 was not consulted for it: the project uses it only through BullMQ.

## @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` (Context7). Maps to `phase-03-videos/TD-02`, `TD-03` and `TD-07`.

```typescript
const url = await getSignedUrl(
  publicClient,
  new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, ContentLength }),
  { expiresIn: 3600, signableHeaders: new Set(['content-length', 'host']) },
);
```

- `signableHeaders` is what enforces headers outside `x-amz-*`. Without it a part of any size is accepted. With it a wrong size gets 403. **[ran]**
- `requestChecksumCalculation: 'WHEN_REQUIRED'` on the client keeps checksum parameters out of the signed URL. **[ran]**
- `forcePathStyle: true` is required for MinIO.
- `ListParts` returns pages of up to 1,000 parts; this phase has at most 160. The service still follows `NextPartNumberMarker`.
- `ResponseContentDisposition` on `GetObjectCommand` sets the download name, including `filename*=UTF-8''...`. **[ran]**
