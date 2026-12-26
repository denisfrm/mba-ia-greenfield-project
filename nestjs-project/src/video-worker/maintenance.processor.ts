import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { VideoRecoveryService } from './video-recovery.service';
import {
  RECOVER_VIDEOS_INTERVAL_MS,
  RECOVER_VIDEOS_JOB,
  VIDEO_MAINTENANCE_QUEUE,
} from './worker.constants';

const SCHEDULED_JOB_OPTIONS = { removeOnComplete: true, removeOnFail: true };

@Processor(VIDEO_MAINTENANCE_QUEUE)
export class MaintenanceProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(
    @InjectQueue(VIDEO_MAINTENANCE_QUEUE) private readonly queue: Queue,
    private readonly videoRecoveryService: VideoRecoveryService,
  ) {
    super();
  }

  /** Repeating this at each start changes nothing, and survives a lost Redis. */
  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      RECOVER_VIDEOS_JOB,
      { every: RECOVER_VIDEOS_INTERVAL_MS },
      { name: RECOVER_VIDEOS_JOB, opts: SCHEDULED_JOB_OPTIONS },
    );
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case RECOVER_VIDEOS_JOB:
        return this.videoRecoveryService.recover();
      default:
        throw new Error(`Unknown maintenance job: ${job.name}`);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(`Job ${job?.name} failed`, error);
  }
}
