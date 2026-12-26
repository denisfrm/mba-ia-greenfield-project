import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import type { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { createMp4 } from '../test/media-fixtures';
import {
  createOwner,
  insertVideo,
  putPart,
  storeVideoFile,
} from '../test/video-fixtures';
import type { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import {
  type ProcessVideoJobData,
  VideoQueueService,
} from '../videos/video-queue.service';
import { VideoUploadsService } from '../videos/video-uploads.service';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { VideoProcessingService } from './video-processing.service';
import { VideoRecoveryService } from './video-recovery.service';
import { WorkerModule } from './worker.module';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe('VideoRecoveryService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let queue: Queue<ProcessVideoJobData>;
  let service: VideoRecoveryService;
  let processing: VideoProcessingService;
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    // Never initialised, so no consumer takes the jobs these tests look at.
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    dataSource = module.get(DataSource);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    service = module.get(VideoRecoveryService);
    processing = module.get(VideoProcessingService);
  }, 30000);

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    ({ user, channel } = await createOwner(dataSource));
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  const reload = (video: Video) =>
    dataSource.getRepository(Video).findOneByOrFail({ id: video.id });

  const queuedIds = async () =>
    (await queue.getJobs(['waiting'])).map((job) => job.data.videoId);

  it('PROC-09 brings a video to ready after its worker died', async () => {
    const file = createMp4(1);
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      size_bytes: file.length,
      processing_attempts: 1,
      queued_at: minutesAgo(10),
      claimed_at: minutesAgo(7),
    });
    await storeVideoFile(module.get(StorageService), video.storage_key, file);

    await service.recover();
    expect(await queuedIds()).toEqual([video.id]);

    await processing.process(video.id);
    expect((await reload(video)).status).toBe('ready');
  }, 30000);

  it('PROC-09 ends in error a video whose 3 attempts all died', async () => {
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      processing_attempts: 3,
      queued_at: minutesAgo(10),
      claimed_at: minutesAgo(7),
    });

    await service.recover();
    expect(await queuedIds()).toEqual([video.id]);

    await processing.process(video.id);
    expect(await reload(video)).toMatchObject({
      status: 'error',
      error_reason: 'PROCESSING_FAILED',
    });
  });

  it('PROC-09 leaves alone a video that a worker still holds', async () => {
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      processing_attempts: 3,
      queued_at: minutesAgo(10),
      claimed_at: minutesAgo(4),
    });

    await service.recover();
    await processing.process(video.id);

    expect(await queuedIds()).toEqual([]);
    expect((await reload(video)).status).toBe('processing');
  });

  it('PROC-09 does not queue twice a video that still has a job', async () => {
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.PROCESSING,
      queued_at: minutesAgo(10),
    });
    await module.get(VideoQueueService).enqueue(video.id);

    await service.recover();

    expect(await queuedIds()).toEqual([video.id]);
    expect((await reload(video)).queued_at).toEqual(video.queued_at);
  });

  it('PROC-09 goes on when one video cannot be recovered', async () => {
    const videos = await Promise.all(
      [20, 10].map((minutes) =>
        insertVideo(dataSource, channel, {
          status: VideoStatus.PROCESSING,
          queued_at: minutesAgo(minutes),
        }),
      ),
    );
    jest
      .spyOn(module.get(VideoQueueService), 'hasLiveJob')
      .mockRejectedValueOnce(new Error('queue hiccup'));

    await service.recover();

    expect(await queuedIds()).toEqual([videos[1].id]);
  });

  it('PROC-10 accepts the upload while the queue is down and queues it later', async () => {
    const uploads = module.get(VideoUploadsService);
    const { id } = await uploads.start(user.id, {
      filename: 'a.mp4',
      size_bytes: 10,
      content_type: 'video/mp4',
    });
    const { parts } = await uploads.signParts(id, user.id, [1]);
    await putPart(parts[0].url, Buffer.alloc(10));

    // Closed by hand: a queue that never connected waits forever to close.
    const deadRedis = new Redis({ host: 'redis', port: 1 });
    deadRedis.on('error', () => {});
    const unreachable = new Queue(VIDEO_PROCESSING_QUEUE, {
      connection: deadRedis,
    });
    unreachable.on('error', () => {});
    const videoQueueService = module.get(VideoQueueService);
    Object.assign(videoQueueService, { queue: unreachable });
    const answer = await uploads.complete(id, user.id);
    Object.assign(videoQueueService, { queue });
    deadRedis.disconnect();

    expect(answer).toEqual({ id, status: 'processing' });
    expect(await queuedIds()).toEqual([]);

    const videos = dataSource.getRepository(Video);
    const video = await videos.findOneByOrFail({ public_id: id });
    expect(video.status).toBe('processing');
    await videos.update(video.id, { queued_at: minutesAgo(2) });
    await service.recover();
    expect(await queuedIds()).toEqual([video.id]);
  }, 30000);
});
