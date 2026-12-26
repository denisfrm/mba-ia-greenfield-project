import { execFileSync } from 'child_process';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import type { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import {
  createAudio,
  createAvi,
  createLiveWebm,
  createMp4,
  createWebm,
} from '../test/media-fixtures';
import {
  createOwner,
  insertVideo,
  storeVideoFile,
} from '../test/video-fixtures';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoQueueService } from '../videos/video-queue.service';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { MediaService } from './media.service';
import { VideoProcessingService } from './video-processing.service';
import { WorkerModule } from './worker.module';

const cutMp4 = () => createMp4().subarray(0, 600);
const cutWebm = () => createWebm().subarray(0, 5000);

describe('VideoProcessingService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let storageService: StorageService;
  let service: VideoProcessingService;
  let channel: Channel;

  beforeAll(async () => {
    // Never initialised, so the queue consumers stay off and tests drive each run.
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    dataSource = module.get(DataSource);
    storageService = module.get(StorageService);
    service = module.get(VideoProcessingService);
  }, 30000);

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    ({ channel } = await createOwner(dataSource));
  });

  afterAll(() => module.close());

  async function processFile(file: Buffer): Promise<Video> {
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      size_bytes: file.length,
    });
    await storeVideoFile(storageService, video.storage_key, file);
    await service.process(video.id);
    return reload(video);
  }

  function reload(video: Video): Promise<Video> {
    return dataSource.getRepository(Video).findOneByOrFail({ id: video.id });
  }

  it('PROC-03 stores duration, metadata and a 1280 px JPEG thumbnail', async () => {
    const file = createMp4(2);
    const video = await processFile(file);

    expect(video).toMatchObject({
      status: 'ready',
      width: 640,
      height: 360,
      video_codec: 'h264',
      audio_codec: 'aac',
      container: 'mp4',
      size_bytes: file.length,
      thumbnail_key: `${video.id}.jpg`,
    });
    expect(video.duration_seconds).toBeCloseTo(2, 1);

    const thumbnailUrl = await storageService.signThumbnailUrl(
      video.thumbnail_key!,
    );
    const probe = execFileSync('ffprobe', [
      ...'-v error -of csv=p=0 -show_entries stream=codec_name,width'.split(
        ' ',
      ),
      thumbnailUrl,
    ]);
    expect(probe.toString().trim()).toBe('mjpeg,1280');
  }, 30000);

  it('PROC-03 leaves the audio codec empty when a WebM has no audio', async () => {
    const video = await processFile(createWebm(1));

    expect(video).toMatchObject({
      status: 'ready',
      video_codec: 'vp8',
      audio_codec: null,
      container: 'webm',
    });
  }, 30000);

  it('PROC-03 takes the thumbnail from the frame at 10% of the duration', async () => {
    const extractFrame = jest.spyOn(module.get(MediaService), 'extractFrame');
    const video = await processFile(createMp4(3));

    expect(extractFrame).toHaveBeenCalledTimes(1);
    expect(extractFrame.mock.calls[0][2]).toBeCloseTo(
      video.duration_seconds! * 0.1,
      3,
    );
    extractFrame.mockRestore();
  }, 30000);

  it('PROC-04 does not mark a video ready when the thumbnail is missing', async () => {
    const putThumbnail = jest
      .spyOn(storageService, 'putThumbnail')
      .mockRejectedValue(new Error('storage down'));
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
    });
    await storeVideoFile(storageService, video.storage_key, createMp4(1));

    await expect(service.process(video.id)).rejects.toThrow();
    expect((await reload(video)).status).toBe('processing');
    putThumbnail.mockRestore();
  }, 30000);

  it('PROC-05 ends a file that is not a video in error, with one attempt', async () => {
    const file = Buffer.from('not a video');
    const video = await processFile(file);

    expect(video).toMatchObject({
      status: 'error',
      error_reason: 'INVALID_FILE',
      processing_attempts: 1,
    });
  });

  it.each([
    ['PROC-05', 'an MP4 cut in its header', cutMp4, 'INVALID_FILE'],
    ['PROC-05', 'a WebM cut before a frame', cutWebm, 'INVALID_FILE'],
    ['PROC-05', 'an AVI', createAvi, 'INVALID_FILE'],
    ['PROC-05', 'an audio file', createAudio, 'NO_VIDEO_STREAM'],
    ['PROC-06', 'a WebM with no duration', createLiveWebm, 'DURATION_UNKNOWN'],
  ])(
    '%s ends %s in error, with one attempt',
    async (_id, _case, createFile, reason) => {
      const video = await processFile(createFile());

      expect(video).toMatchObject({
        status: 'error',
        error_reason: reason,
        processing_attempts: 1,
      });
    },
    30000,
  );

  it('PROC-08 keeps the original of a video that ends in error', async () => {
    const file = Buffer.from('not a video');
    const video = await processFile(file);

    const url = await storageService.signInternalVideoUrl(
      video.storage_key,
      60,
    );
    const original = await fetch(url);
    expect(Buffer.from(await original.arrayBuffer())).toEqual(file);
  });

  describe('when storage refuses the thumbnail', () => {
    let video: Video;
    let putThumbnail: jest.SpyInstance;

    beforeEach(async () => {
      const file = createMp4(1);
      video = await insertVideo(dataSource, channel, {
        status: VideoStatus.PROCESSING,
        size_bytes: file.length,
      });
      await storeVideoFile(storageService, video.storage_key, file);
      putThumbnail = jest
        .spyOn(storageService, 'putThumbnail')
        .mockRejectedValue(new Error('storage down'));
    });

    afterEach(() => putThumbnail.mockRestore());

    it('PROC-07 fails the job twice for a retry, then ends in error', async () => {
      await expect(service.process(video.id)).rejects.toThrow('storage down');
      await expect(service.process(video.id)).rejects.toThrow('storage down');
      expect(await reload(video)).toMatchObject({
        status: 'processing',
        processing_attempts: 2,
      });

      await service.process(video.id);

      expect(await reload(video)).toMatchObject({
        status: 'error',
        error_reason: 'PROCESSING_FAILED',
        processing_attempts: 3,
      });
      expect(await storageService.getVideoSize(video.storage_key)).toBe(
        video.size_bytes,
      );
    }, 30000);

    it('PROC-07 becomes ready when a later attempt succeeds', async () => {
      await expect(service.process(video.id)).rejects.toThrow('storage down');
      putThumbnail.mockRestore();

      await service.process(video.id);

      expect(await reload(video)).toMatchObject({
        status: 'ready',
        processing_attempts: 2,
      });
    }, 30000);
  });

  it('PROC-07 treats a missing file as temporary, not as an invalid one', async () => {
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
    });

    const error = await service.process(video.id).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('404');
    expect((error as Error).message).not.toContain('X-Amz-Signature');
    expect((await reload(video)).status).toBe('processing');
  });

  it('PROC-07 queues 3 attempts with growing intervals', async () => {
    const queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
    });
    await module.get(VideoQueueService).enqueue(video.id);

    const job = await queue.getJob(video.id);
    expect(job?.opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential', delay: 30_000 },
    });
    await queue.obliterate({ force: true });
  });

  it('PROC-02 processes once when the queue delivers a job twice', async () => {
    const file = createMp4(1);
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      size_bytes: file.length,
    });
    await storeVideoFile(storageService, video.storage_key, file);

    await Promise.all([service.process(video.id), service.process(video.id)]);
    await service.process(video.id);

    expect(await reload(video)).toMatchObject({
      status: 'ready',
      processing_attempts: 1,
    });
  }, 30000);
});
