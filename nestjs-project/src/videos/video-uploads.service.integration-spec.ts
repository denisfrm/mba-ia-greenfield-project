import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { WorkerModule } from '../video-worker/worker.module';
import { StorageService } from '../storage/storage.service';
import type { User } from '../users/entities/user.entity';
import { cleanAllTables } from '../test/create-test-data-source';
import { createOwner, putPart } from '../test/video-fixtures';
import { Video } from './entities/video.entity';
import { VideoQueueService } from './video-queue.service';
import { VideoUploadsService } from './video-uploads.service';

const UPLOAD = {
  filename: 'holiday.mp4',
  size_bytes: 1000,
  content_type: 'video/mp4',
};

describe('VideoUploadsService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoUploadsService;
  let user: User;

  beforeAll(async () => {
    // Holds every dependency; never initialised, so no queue consumer starts.
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    dataSource = module.get(DataSource);
    service = module.get(VideoUploadsService);
  }, 30000);

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    ({ user } = await createOwner(dataSource));
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(() => module.close());

  it('UP-05 gives another ID when the generated one is taken', async () => {
    const first = await service.start(user.id, UPLOAD);
    jest
      .spyOn(
        service as unknown as { generatePublicId(): string },
        'generatePublicId',
      )
      .mockReturnValueOnce(first.id);

    const second = await service.start(user.id, UPLOAD);

    expect(second.id).toMatch(/^[\w-]{11}$/);
    expect(second.id).not.toBe(first.id);
    expect(await dataSource.getRepository(Video).count()).toBe(2);
  });

  it('PROC-02 processes a video once when completed many times at once', async () => {
    const video = await uploadOnePart();
    const enqueue = jest
      .spyOn(module.get(VideoQueueService), 'enqueue')
      .mockResolvedValue();

    const answers = await Promise.all(
      Array.from({ length: 8 }, () =>
        service.complete(video.public_id, user.id),
      ),
    );

    expect(answers).toEqual(
      Array(8).fill({ id: video.public_id, status: 'processing' }),
    );
    expect(enqueue.mock.calls).toEqual([[video.id]]);
  });

  it('PROC-02 repairs a draft whose file storage had already finished', async () => {
    const video = await uploadOnePart();
    const storageService = module.get(StorageService);
    const parts = await storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    await storageService.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      parts!,
    );
    const enqueue = jest
      .spyOn(module.get(VideoQueueService), 'enqueue')
      .mockResolvedValue();

    const state = await service.getUpload(video.public_id, user.id);
    expect(state.uploaded_parts).toEqual([
      { part_number: 1, size_bytes: 1000 },
    ]);

    const answer = await service.complete(video.public_id, user.id);
    expect(answer.status).toBe('processing');
    expect(enqueue).toHaveBeenCalledWith(video.id);
  });

  it('UP-14 refuses a draft whose upload no longer exists in storage', async () => {
    const video = await uploadOnePart();
    await module
      .get(StorageService)
      .abortMultipartUpload(video.storage_key, video.upload_id);

    await expect(
      service.getUpload(video.public_id, user.id),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_NOT_IN_PROGRESS' });
    await expect(
      service.signParts(video.public_id, user.id, [1]),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_NOT_IN_PROGRESS' });
    await expect(
      service.complete(video.public_id, user.id),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_INCOMPLETE' });
  });

  async function uploadOnePart(): Promise<Video> {
    const { id } = await service.start(user.id, UPLOAD);
    const { parts } = await service.signParts(id, user.id, [1]);
    await putPart(parts[0].url, Buffer.alloc(1000, 1));
    return dataSource.getRepository(Video).findOneByOrFail({ public_id: id });
  }
});
