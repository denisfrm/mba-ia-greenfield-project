import { randomUUID } from 'crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import type { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { createOwner, insertVideo, putPart } from '../test/video-fixtures';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import type { ProcessVideoJobData } from '../videos/video-queue.service';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { UploadCleanupService } from './upload-cleanup.service';
import { WorkerModule } from './worker.module';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FILE = Buffer.alloc(1000, 1);

describe('UploadCleanupService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let queue: Queue<ProcessVideoJobData>;
  let storageService: StorageService;
  let service: UploadCleanupService;
  let channel: Channel;

  beforeAll(async () => {
    // Never initialised, so no consumer takes the jobs these tests look at.
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    dataSource = module.get(DataSource);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storageService = module.get(StorageService);
    service = module.get(UploadCleanupService);
  }, 30000);

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    ({ channel } = await createOwner(dataSource));
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  /** A draft of the given age with its only part already stored. */
  async function createDraft(age: number): Promise<Video> {
    const id = randomUUID();
    const key = `${id}/original`;
    const uploadId = await storageService.createMultipartUpload(
      key,
      'video/mp4',
    );
    await putPart(
      await storageService.signPartUrl(key, uploadId, 1, FILE.length),
      FILE,
    );
    return insertVideo(dataSource, channel, {
      id,
      storage_key: key,
      upload_id: uploadId,
      size_bytes: FILE.length,
      created_at: new Date(Date.now() - age),
    });
  }

  const find = (video: Video) =>
    dataSource.getRepository(Video).findOneBy({ id: video.id });

  const storedParts = (video: Video) =>
    storageService.listParts(video.storage_key, video.upload_id);

  it('CLN-01 deletes a draft more than 7 days old and its parts', async () => {
    const draft = await createDraft(7 * DAY + MINUTE);

    await service.cleanUp();

    expect(await find(draft)).toBeNull();
    expect(await storedParts(draft)).toBeNull();
    expect(await storageService.getVideoSize(draft.storage_key)).toBeNull();
  });

  it('CLN-01 goes on when one draft fails', async () => {
    await createDraft(9 * DAY);
    await createDraft(8 * DAY);
    jest
      .spyOn(storageService, 'abortMultipartUpload')
      .mockRejectedValueOnce(new Error('storage hiccup'));

    await service.cleanUp();
    expect(await dataSource.getRepository(Video).count()).toBe(1);

    await service.cleanUp();
    expect(await dataSource.getRepository(Video).count()).toBe(0);
  });

  it('CLN-02 keeps a draft that is not yet 7 days old, with its parts', async () => {
    const draft = await createDraft(7 * DAY - MINUTE);

    await service.cleanUp();

    expect(await find(draft)).toEqual(draft);
    expect(await storedParts(draft)).toHaveLength(1);
  });

  it('CLN-03 processes an expired draft whose file is complete', async () => {
    const draft = await createDraft(8 * DAY);
    await storageService.completeMultipartUpload(
      draft.storage_key,
      draft.upload_id,
      (await storedParts(draft))!,
    );

    await service.cleanUp();

    expect((await find(draft))?.status).toBe('processing');
    expect(await storageService.getVideoSize(draft.storage_key)).toBe(1000);
    const jobs = await queue.getJobs(['waiting']);
    expect(jobs.map((job) => job.data.videoId)).toEqual([draft.id]);
  });

  it('CLN-03 never touches old videos that are no longer drafts', async () => {
    const video = await createDraft(30 * DAY);
    await storageService.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      (await storedParts(video))!,
    );
    await dataSource
      .getRepository(Video)
      .update(video.id, { status: VideoStatus.PROCESSING });

    await service.cleanUp();

    expect((await find(video))?.status).toBe('processing');
    expect(await storageService.getVideoSize(video.storage_key)).toBe(1000);
  });
});
