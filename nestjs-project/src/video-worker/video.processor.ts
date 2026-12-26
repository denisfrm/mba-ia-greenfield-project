import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { ProcessVideoJobData } from '../videos/video-queue.service';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { VideoProcessingService } from './video-processing.service';
import { PROCESSING_CONCURRENCY } from './worker.constants';

@Processor(VIDEO_PROCESSING_QUEUE, { concurrency: PROCESSING_CONCURRENCY })
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(private readonly videoProcessingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    await this.videoProcessingService.process(job.data.videoId);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<ProcessVideoJobData> | undefined, error: Error): void {
    this.logger.warn(
      `Attempt on video ${job?.data.videoId} failed: ${error.message}`,
    );
  }
}
