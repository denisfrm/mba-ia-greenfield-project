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
