import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import type { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { createMp4, createWebm } from '../test/media-fixtures';
import {
  createOwner,
  insertVideo,
  storeVideoFile,
} from '../test/video-fixtures';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { MediaService } from './media.service';
import { VideoProcessingService } from './video-processing.service';
import { WorkerModule } from './worker.module';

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
    const thumbnail = await module.get(MediaService).probe(thumbnailUrl);
    expect(thumbnail).toMatchObject({ videoCodec: 'mjpeg', width: 1280 });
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
    expect(extractFrame.mock.calls[0][1]).toBeCloseTo(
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
});
