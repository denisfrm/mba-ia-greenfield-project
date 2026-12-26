import { DataSource } from 'typeorm';
import type { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { ALL_ENTITIES } from '../../test/schema';
import { createOwner, insertVideo } from '../../test/video-fixtures';
import { Video, VideoErrorReason, VideoStatus } from './video.entity';

const COMPLETE = {
  status: VideoStatus.READY,
  duration_seconds: 2,
  width: 640,
  height: 360,
  video_codec: 'h264',
  container: 'mp4',
  thumbnail_key: 'thumbnail.jpg',
};

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let channel: Channel;

  beforeAll(async () => {
    // The schema comes from the migrations, so its constraints are the real ones.
    dataSource = createTestDataSource(ALL_ENTITIES, { synchronize: false });
    await dataSource.initialize();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    ({ channel } = await createOwner(dataSource));
  });

  afterAll(() => dataSource.destroy());

  it('starts as a draft and reads the size back as a number', async () => {
    const video = await insertVideo(dataSource, channel, {
      size_bytes: 10_737_418_240,
    });

    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.size_bytes).toBe(10_737_418_240);
    expect(video.processing_attempts).toBe(0);
  });

  it.each([
    'duration_seconds',
    'width',
    'height',
    'video_codec',
    'container',
    'thumbnail_key',
  ] as const)('PROC-04 refuses a ready video without %s', async (column) => {
    await expect(
      insertVideo(dataSource, channel, { ...COMPLETE, [column]: null }),
    ).rejects.toThrow('CHK_videos_ready_is_complete');
  });

  it('PROC-04 accepts a ready video with every field stored', async () => {
    const video = await insertVideo(dataSource, channel, COMPLETE);
    expect(video.status).toBe(VideoStatus.READY);
  });

  it('PROC-08 refuses an error with no reason', async () => {
    await expect(
      insertVideo(dataSource, channel, { status: VideoStatus.ERROR }),
    ).rejects.toThrow('CHK_videos_error_has_reason');
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.ERROR,
      error_reason: VideoErrorReason.INVALID_FILE,
    });
    expect(video.error_reason).toBe('INVALID_FILE');
  });

  it('refuses a repeated public ID', async () => {
    await insertVideo(dataSource, channel, { public_id: 'aaaaaaaaaaa' });
    await expect(
      insertVideo(dataSource, channel, { public_id: 'aaaaaaaaaaa' }),
    ).rejects.toThrow('duplicate key');
  });

  it('loads the videos of a channel', async () => {
    const video = await insertVideo(dataSource, channel);
    const loaded = await dataSource
      .getRepository(Video)
      .findOneOrFail({ where: { id: video.id }, relations: ['channel'] });
    expect(loaded.channel.id).toBe(channel.id);
  });
});
