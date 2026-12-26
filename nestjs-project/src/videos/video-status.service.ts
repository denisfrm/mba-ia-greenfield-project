import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Video, VideoErrorReason, VideoStatus } from './entities/video.entity';
import {
  CLAIM_LEASE_MINUTES,
  MAX_PROCESSING_ATTEMPTS,
  STALLED_AFTER_SECONDS,
} from './videos.constants';

const NOT_CLAIMED = `(claimed_at IS NULL OR claimed_at < now() - interval '${CLAIM_LEASE_MINUTES} minutes')`;

export interface ProcessingResult {
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  container: string;
  thumbnailKey: string;
}

/**
 * The only writer of `status`. Each transition is a conditional update, so a
 * repeated or late caller changes nothing and learns it from the result.
 */
@Injectable()
export class VideoStatusService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  async markProcessing(id: string): Promise<boolean> {
    const result = await this.videoRepository.update(
      { id, status: VideoStatus.DRAFT },
      { status: VideoStatus.PROCESSING, queued_at: () => 'now()' },
    );
    return result.affected === 1;
  }

  /**
   * Takes one attempt, unless another run holds the video. Counting here and
   * not in the queue keeps the limit when a job is lost and enqueued again.
   */
  async claimAttempt(id: string): Promise<boolean> {
    const result = await this.videoRepository
      .createQueryBuilder()
      .update()
      .set({
        processing_attempts: () => 'processing_attempts + 1',
        claimed_at: () => 'now()',
      })
      .where({ id, status: VideoStatus.PROCESSING })
      .andWhere('processing_attempts < :max', { max: MAX_PROCESSING_ATTEMPTS })
      .andWhere(NOT_CLAIMED)
      .execute();
    return result.affected === 1;
  }

  /** Gives the claim back for a retry; a claim taken since then is kept. */
  async releaseAttempt(id: string, attempt: number): Promise<void> {
    await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING, processing_attempts: attempt },
      { claimed_at: null },
    );
  }

  /** Ends a video whose last run died without recording a result. */
  async failWhenAttemptsAreUsedUp(id: string): Promise<boolean> {
    const result = await this.videoRepository
      .createQueryBuilder()
      .update()
      .set({
        status: VideoStatus.ERROR,
        error_reason: VideoErrorReason.PROCESSING_FAILED,
      })
      .where({ id, status: VideoStatus.PROCESSING })
      .andWhere('processing_attempts >= :max', { max: MAX_PROCESSING_ATTEMPTS })
      .andWhere(NOT_CLAIMED)
      .execute();
    return result.affected === 1;
  }

  /** Videos in `processing` that no run holds, queued more than a minute ago. */
  async findStalled(): Promise<string[]> {
    const videos = await this.videoRepository
      .createQueryBuilder()
      .select('id')
      .where({ status: VideoStatus.PROCESSING })
      .andWhere(
        `queued_at < now() - interval '${STALLED_AFTER_SECONDS} seconds'`,
      )
      .andWhere(NOT_CLAIMED)
      .orderBy('queued_at')
      .getRawMany<{ id: string }>();
    return videos.map(({ id }) => id);
  }

  async touchQueuedAt(id: string): Promise<void> {
    await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING },
      { queued_at: () => 'now()' },
    );
  }

  async markError(id: string, reason: VideoErrorReason): Promise<boolean> {
    const result = await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING },
      { status: VideoStatus.ERROR, error_reason: reason },
    );
    return result.affected === 1;
  }

  async markReady(id: string, result: ProcessingResult): Promise<boolean> {
    const update = await this.videoRepository.update(
      { id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: result.durationSeconds,
        width: result.width,
        height: result.height,
        video_codec: result.videoCodec,
        audio_codec: result.audioCodec,
        container: result.container,
        thumbnail_key: result.thumbnailKey,
      },
    );
    return update.affected === 1;
  }
}
