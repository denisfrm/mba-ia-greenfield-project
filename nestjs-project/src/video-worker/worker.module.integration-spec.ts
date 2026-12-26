import { getQueueToken } from '@nestjs/bullmq';
import { NestFactory } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { VideoProcessor } from './video.processor';
import { VIDEO_MAINTENANCE_QUEUE } from './worker.constants';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('starts on its own, with a running queue consumer', async () => {
    const app = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });

    const processor = app.get(VideoProcessor);
    await processor.worker.waitUntilReady();
    expect(processor.worker.isRunning()).toBe(true);

    const maintenance = app.get<Queue>(getQueueToken(VIDEO_MAINTENANCE_QUEUE));
    const schedulers = await maintenance.getJobSchedulers();
    const intervals = schedulers.map(({ name, every }) => [name, every]);
    expect(intervals.sort()).toEqual([
      ['clean-up-uploads', 3_600_000],
      ['recover-videos', 60_000],
    ]);
    await app.close();
  }, 30000);
});
