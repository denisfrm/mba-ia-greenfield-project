import { StorageService } from '../src/storage/storage.service';
import { insertVideo, storeVideoFile } from '../src/test/video-fixtures';
import {
  Video,
  VideoErrorReason,
  VideoStatus,
} from '../src/videos/entities/video.entity';
import { type SignedInOwner, VideosApp } from './support/videos-app';

const FILE = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
const THUMBNAIL = Buffer.from('a thumbnail');

describe('Video playback (e2e)', () => {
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

  async function createReadyVideo(): Promise<Video> {
    const video = await insertVideo(api.dataSource, owner.channel, {
      title: 'My holiday',
      original_filename: 'férias "2026".mp4',
      size_bytes: FILE.length,
      status: VideoStatus.READY,
      duration_seconds: 12.5,
      width: 640,
      height: 360,
      video_codec: 'h264',
      audio_codec: 'aac',
      container: 'mp4',
      thumbnail_key: 'playback-e2e.jpg',
    });
    await storeVideoFile(storageService, video.storage_key, FILE);
    await storageService.putThumbnail('playback-e2e.jpg', THUMBNAIL);
    return video;
  }

  async function follow(path: string, headers = {}): Promise<Response> {
    const { headers: answer } = await api.get(path, owner).expect(302);
    return fetch(answer.location, { headers });
  }

  it('PLAY-01 redirects the stream to a storage URL valid for 6 hours', async () => {
    const { public_id } = await createReadyVideo();

    const response = await api
      .get(`/videos/${public_id}/stream`, owner)
      .expect(302);

    const location = new URL(response.headers.location);
    expect(location.origin).toBe(process.env.S3_PUBLIC_ENDPOINT);
    expect(location.searchParams.get('X-Amz-Expires')).toBe('21600');
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('PLAY-02 answers 206 with only the requested range', async () => {
    const { public_id } = await createReadyVideo();

    const part = await follow(`/videos/${public_id}/stream`, {
      range: 'bytes=1000-1999',
    });

    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 1000-1999/5000');
    expect(part.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await part.arrayBuffer())).toEqual(
      FILE.subarray(1000, 2000),
    );
  });

  it('PLAY-03 downloads the whole file under its original name', async () => {
    const { public_id } = await createReadyVideo();
    const path = `/videos/${public_id}/download`;

    const { headers } = await api.get(path, owner).expect(302);
    const location = new URL(headers.location);
    expect(location.origin).toBe(process.env.S3_PUBLIC_ENDPOINT);
    expect(location.searchParams.get('X-Amz-Expires')).toBe('900');

    const download = await follow(path);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toBe(
      `attachment; filename="f_rias _2026_.mp4"; filename*=UTF-8''f%C3%A9rias%20%222026%22.mp4`,
    );
    expect(Buffer.from(await download.arrayBuffer())).toEqual(FILE);
  });

  it('PLAY-04 returns a ready video with metadata and a thumbnail URL', async () => {
    const { public_id } = await createReadyVideo();

    const response = await api.get(`/videos/${public_id}`, owner).expect(200);

    expect(response.body).toEqual({
      id: public_id,
      title: 'My holiday',
      status: 'ready',
      error_reason: null,
      original_filename: 'férias "2026".mp4',
      content_type: 'video/mp4',
      size_bytes: FILE.length,
      duration_seconds: 12.5,
      metadata: {
        width: 640,
        height: 360,
        video_codec: 'h264',
        audio_codec: 'aac',
        container: 'mp4',
      },
      thumbnail_url: expect.any(String) as string,
      created_at: expect.any(String) as string,
    });
    const { thumbnail_url } = response.body as { thumbnail_url: string };
    const thumbnail = await fetch(thumbnail_url);
    expect(Buffer.from(await thumbnail.arrayBuffer())).toEqual(THUMBNAIL);
  });

  it('PLAY-04 returns a draft with no metadata and no thumbnail', async () => {
    const { id } = await api.startUpload(owner);

    const response = await api.get(`/videos/${id}`, owner).expect(200);

    expect(response.body).toMatchObject({
      status: 'draft',
      duration_seconds: null,
      metadata: null,
      thumbnail_url: null,
    });
  });

  it('PROC-08 shows the owner why a video ended in error', async () => {
    const { public_id } = await insertVideo(api.dataSource, owner.channel, {
      status: VideoStatus.ERROR,
      error_reason: VideoErrorReason.NO_VIDEO_STREAM,
    });

    const response = await api.get(`/videos/${public_id}`, owner).expect(200);

    expect(response.body).toMatchObject({
      status: 'error',
      error_reason: 'NO_VIDEO_STREAM',
    });
  });

  it.each([
    { status: VideoStatus.DRAFT },
    { status: VideoStatus.PROCESSING },
    {
      status: VideoStatus.ERROR,
      error_reason: VideoErrorReason.INVALID_FILE,
    },
  ])('PLAY-05 refuses to stream or download: $status', async (state) => {
    const video = await insertVideo(api.dataSource, owner.channel, state);

    for (const action of ['stream', 'download']) {
      const response = await api
        .get(`/videos/${video.public_id}/${action}`, owner)
        .expect(409);
      expect(response.body).toMatchObject({ error: 'VIDEO_NOT_READY' });
      expect(response.headers.location).toBeUndefined();
    }
  });
});
