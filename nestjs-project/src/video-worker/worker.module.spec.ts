import { NestFactory } from '@nestjs/core';
import { VideoProcessor } from './video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('starts on its own, with a running queue consumer', async () => {
    const app = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });

    const processor = app.get(VideoProcessor);
    await processor.worker.waitUntilReady();
    expect(processor.worker.isRunning()).toBe(true);
    await app.close();
  }, 30000);
});
