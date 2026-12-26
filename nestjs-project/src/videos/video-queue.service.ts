import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  ENQUEUE_TIMEOUT_MS,
  FIRST_RETRY_DELAY_MS,
  MAX_PROCESSING_ATTEMPTS,
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

export interface ProcessVideoJobData {
  videoId: string;
}

const LIVE_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
];

@Injectable()
export class VideoQueueService {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  /**
   * The video ID is the job ID, so a video never has two jobs at once. Fails
   * within seconds when Redis is down: BullMQ alone waits for the first
   * connection with no limit.
   */
  async enqueue(videoId: string): Promise<void> {
    const added = this.queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      {
        jobId: videoId,
        attempts: MAX_PROCESSING_ATTEMPTS,
        backoff: { type: 'exponential', delay: FIRST_RETRY_DELAY_MS },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('The queue did not answer in time')),
        ENQUEUE_TIMEOUT_MS,
      );
    });
    try {
      await Promise.race([added, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async hasLiveJob(videoId: string): Promise<boolean> {
    return LIVE_STATES.includes(await this.queue.getJobState(videoId));
  }

  /** A dead job would make the queue ignore a new one with the same ID. */
  async removeDeadJob(videoId: string): Promise<void> {
    await this.queue.remove(videoId);
  }
}
