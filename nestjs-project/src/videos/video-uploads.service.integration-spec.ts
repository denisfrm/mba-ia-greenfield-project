import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { WorkerModule } from '../video-worker/worker.module';
import type { User } from '../users/entities/user.entity';
import { cleanAllTables } from '../test/create-test-data-source';
import { createOwner } from '../test/video-fixtures';
import { Video } from './entities/video.entity';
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
});
