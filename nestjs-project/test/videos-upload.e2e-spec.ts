import { Video } from '../src/videos/entities/video.entity';
import { type SignedInOwner, VideosApp } from './support/videos-app';

const MIB = 1024 * 1024;

describe('Video upload (e2e)', () => {
  let api: VideosApp;
  let owner: SignedInOwner;

  beforeAll(async () => {
    api = await VideosApp.start();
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
});
