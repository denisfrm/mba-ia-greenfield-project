import storageConfig from '../src/config/storage.config';
import { StorageService } from '../src/storage/storage.service';
import { putPart } from '../src/test/video-fixtures';
import { Video } from '../src/videos/entities/video.entity';
import { type SignedInOwner, VideosApp } from './support/videos-app';

const MIB = 1024 * 1024;

describe('Video upload (e2e)', () => {
  let api: VideosApp;
  let owner: SignedInOwner;
  let storageService: StorageService;

  beforeAll(async () => {
    api = await VideosApp.start();
    storageService = api.app.get(StorageService, { strict: false });
  });

  beforeEach(async () => {
    await api.reset();
    owner = await api.signIn();
  });

  afterAll(() => api.app.close());

  function findVideo(publicId: string): Promise<Video> {
    return api.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: publicId });
  }

  it('UP-01 starts an upload as a draft in the caller’s channel', async () => {
    const response = await api
      .post('/videos', owner, {
        filename: 'holiday.mp4',
        size_bytes: 64 * MIB + 1,
        content_type: 'video/mp4',
      })
      .expect(201);

    expect(response.body).toMatchObject({
      id: expect.stringMatching(/^[\w-]{11}$/) as string,
      status: 'draft',
      part_size_bytes: 67_108_864,
      part_count: 2,
    });
    const { id } = response.body as { id: string };
    expect(await findVideo(id)).toMatchObject({
      channel_id: owner.channel.id,
      status: 'draft',
      size_bytes: 64 * MIB + 1,
    });
  });

  it.each([
    [1, 1],
    [64 * MIB, 1],
    [10_737_418_240, 160],
  ])('UP-02 accepts a size of %i bytes, in %i part(s)', async (size, parts) => {
    const upload = await api.startUpload(owner, { size_bytes: size });
    expect(upload.part_count).toBe(parts);
  });

  it('UP-06 stores the title it receives', async () => {
    const title = 'T'.repeat(100);
    const { id } = await api.startUpload(owner, { title });
    expect((await findVideo(id)).title).toBe(title);
  });

  it('UP-07 uses the filename without its extension when there is no title', async () => {
    const { id, title } = await api.startUpload(owner, {
      filename: `${'n'.repeat(120)}.mp4`,
    });
    expect(title).toBe('n'.repeat(100));
    expect((await findVideo(id)).title).toBe('n'.repeat(100));
  });

  it.each([
    ['a type other than MP4 and WebM', { content_type: 'video/quicktime' }],
    ['an empty file', { size_bytes: 0 }],
    ['a file over 10 GiB', { size_bytes: 10_737_418_241 }],
    ['a fractional size', { size_bytes: 1.5 }],
    ['a title over 100 characters', { title: 'T'.repeat(101) }],
    ['a long title ending in ❤️', { title: `${'T'.repeat(99)}❤️` }],
    ['a long filename ending in ❤️', { filename: `${'n'.repeat(254)}❤️` }],
    ['an empty title', { title: '' }],
    ['a missing filename', { filename: undefined }],
    ['a filename with a NUL character', { filename: 'a\u0000.mp4' }],
  ])('UP-08 refuses %s and creates no video', async (_case, overrides) => {
    const response = await api
      .post('/videos', owner, {
        filename: 'holiday.mp4',
        size_bytes: 1000,
        content_type: 'video/mp4',
        ...overrides,
      })
      .expect(400);

    expect(response.body).toMatchObject({ error: 'VALIDATION_ERROR' });
    expect(await api.dataSource.getRepository(Video).count()).toBe(0);
  });

  it('UP-03 answers one storage URL per part, valid for 1 hour', async () => {
    const { id } = await api.startUpload(owner, { size_bytes: 64 * MIB + 1 });

    const { parts, expires_in_seconds } = await api.signParts(
      owner,
      id,
      [1, 2],
    );

    expect(expires_in_seconds).toBe(3600);
    expect(parts.map((p) => [p.part_number, p.size_bytes])).toEqual([
      [1, 64 * MIB],
      [2, 1],
    ]);
    for (const { url } of parts) {
      expect(new URL(url).origin).toBe(process.env.S3_PUBLIC_ENDPOINT);
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('3600');
    }
  });

  it('PROC-01 completing moves the video to processing and queues it', async () => {
    const { id } = await api.uploadFile(owner, Buffer.alloc(1000, 1));

    const response = await api
      .post(`/videos/${id}/upload/complete`, owner)
      .expect(200);

    expect(response.body).toEqual({ id, status: 'processing' });
    const video = await findVideo(id);
    expect(video.status).toBe('processing');
    const jobs = await api.queue.getJobs(['waiting']);
    expect(jobs.map((job) => job.data)).toEqual([{ videoId: video.id }]);
  });

  it('UP-04 resumes: lists the stored parts, so only the missing one is sent', async () => {
    const file = Buffer.alloc(64 * MIB + 10, 7);
    const { id } = await api.startUpload(owner, { size_bytes: file.length });
    const { parts } = await api.signParts(owner, id, [1, 2]);
    await putPart(parts[1].url, file.subarray(64 * MIB));

    const interrupted = await api
      .get(`/videos/${id}/upload`, owner)
      .expect(200);
    expect(interrupted.body).toEqual({
      part_size_bytes: 64 * MIB,
      part_count: 2,
      uploaded_parts: [{ part_number: 2, size_bytes: 10 }],
    });

    await putPart(parts[0].url, file.subarray(0, 64 * MIB));
    await api.post(`/videos/${id}/upload/complete`, owner).expect(200);
    const video = await findVideo(id);
    expect(video.status).toBe('processing');
    expect(await storageService.getVideoSize(video.storage_key)).toBe(
      file.length,
    );
  }, 30000);

  it('UP-09 refuses to complete with a missing part and keeps the draft', async () => {
    const { id } = await api.startUpload(owner, { size_bytes: 64 * MIB + 10 });
    const { parts } = await api.signParts(owner, id, [2]);
    await putPart(parts[0].url, Buffer.alloc(10));

    const response = await api
      .post(`/videos/${id}/upload/complete`, owner)
      .expect(409);

    expect(response.body).toMatchObject({ error: 'UPLOAD_INCOMPLETE' });
    const video = await findVideo(id);
    expect(video.status).toBe('draft');
    expect(await storageService.getVideoSize(video.storage_key)).toBeNull();
    expect(await api.queue.getJobCounts('waiting')).toEqual({ waiting: 0 });
  });

  it('UP-12 refuses a part number outside the upload and signs nothing', async () => {
    const { id } = await api.startUpload(owner, { size_bytes: 1000 });

    const above = await api
      .post(`/videos/${id}/upload/part-urls`, owner, { part_numbers: [1, 2] })
      .expect(400);
    expect(above.body).toMatchObject({ error: 'PART_NUMBER_OUT_OF_RANGE' });
    expect(above.body).not.toHaveProperty('parts');

    for (const part_numbers of [[0], [-1], [1.5], [1, 1], []]) {
      const response = await api
        .post(`/videos/${id}/upload/part-urls`, owner, { part_numbers })
        .expect(400);
      expect(response.body).toMatchObject({ error: 'VALIDATION_ERROR' });
    }
  });

  it('UP-14 refuses part URLs and upload state once it is no longer a draft', async () => {
    const { id } = await api.uploadFile(owner, Buffer.alloc(1000, 1));
    await api.post(`/videos/${id}/upload/complete`, owner).expect(200);

    const urls = await api
      .post(`/videos/${id}/upload/part-urls`, owner, { part_numbers: [1] })
      .expect(409);
    const state = await api.get(`/videos/${id}/upload`, owner).expect(409);

    expect(urls.body).toMatchObject({ error: 'UPLOAD_NOT_IN_PROGRESS' });
    expect(state.body).toMatchObject({ error: 'UPLOAD_NOT_IN_PROGRESS' });
  });

  it('PROC-02 completing again answers the current status and queues nothing new', async () => {
    const { id } = await api.uploadFile(owner, Buffer.alloc(1000, 1));
    await api.post(`/videos/${id}/upload/complete`, owner).expect(200);
    await api.queue.drain();

    const again = await api
      .post(`/videos/${id}/upload/complete`, owner)
      .expect(200);

    expect(again.body).toEqual({ id, status: 'processing' });
    expect(await api.queue.getJobCounts('waiting')).toEqual({ waiting: 0 });
  });

  it('UP-10 answers 503 and leaves no draft when storage is down', async () => {
    const outage = new StorageService({
      ...storageConfig(),
      endpoint: 'http://minio:1',
    });
    const { client } = storageService as unknown as { client: unknown };
    Object.assign(storageService, {
      client: (outage as unknown as { client: unknown }).client,
    });

    try {
      const response = await api
        .post('/videos', owner, {
          filename: 'holiday.mp4',
          size_bytes: 1000,
          content_type: 'video/mp4',
        })
        .expect(503);
      expect(response.body).toEqual({
        statusCode: 503,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Storage is unavailable',
      });
      expect(await api.dataSource.getRepository(Video).count()).toBe(0);
    } finally {
      Object.assign(storageService, { client });
      outage.onApplicationShutdown();
    }
  });

  it('UP-11 refuses the 11th upload started in a minute from one IP', async () => {
    for (let i = 0; i < 10; i++) await api.startUpload(owner);

    await api
      .post('/videos', owner, {
        filename: 'holiday.mp4',
        size_bytes: 1000,
        content_type: 'video/mp4',
      })
      .expect(429);

    expect(await api.dataSource.getRepository(Video).count()).toBe(10);
  });

  it('UP-13 does not limit the other video routes', async () => {
    const { id } = await api.startUpload(owner);
    const requests = [
      () => api.get(`/videos/${id}`, owner),
      () => api.get(`/videos/${id}/upload`, owner),
      () =>
        api.post(`/videos/${id}/upload/part-urls`, owner, {
          part_numbers: [1],
        }),
      () => api.post(`/videos/${id}/upload/complete`, owner),
      () => api.get(`/videos/${id}/stream`, owner),
      () => api.get(`/videos/${id}/download`, owner),
    ];

    for (const send of requests) {
      const statuses = new Set<number>();
      for (let i = 0; i < 15; i++) statuses.add((await send()).status);
      expect(statuses).not.toContain(429);
    }
  });
});
