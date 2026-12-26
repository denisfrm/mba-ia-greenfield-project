import { Injectable, Logger } from '@nestjs/common';
import { VideoQueueService } from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';

/**
 * Enqueues every video left in `processing` with nothing working on it: the
 * worker died, or the queue was down when the upload was completed.
 */
@Injectable()
export class VideoRecoveryService {
  private readonly logger = new Logger(VideoRecoveryService.name);

  constructor(
    private readonly videoStatusService: VideoStatusService,
    private readonly videoQueueService: VideoQueueService,
  ) {}

  async recover(): Promise<void> {
    for (const id of await this.videoStatusService.findStalled()) {
      try {
        await this.recoverOne(id);
      } catch (error) {
        this.logger.error(`Could not recover video ${id}`, error);
      }
    }
  }

  private async recoverOne(id: string): Promise<void> {
    if (await this.videoQueueService.hasLiveJob(id)) return;
    await this.videoQueueService.removeDeadJob(id);
    await this.videoStatusService.touchQueuedAt(id);
    await this.videoQueueService.enqueue(id);
    this.logger.warn(`Video ${id} had no job and was queued again`);
  }
}
