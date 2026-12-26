import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoErrorReason } from '../videos/entities/video.entity';
import { VideoStatusService } from '../videos/video-status.service';
import { MAX_PROCESSING_ATTEMPTS } from '../videos/videos.constants';
import { RejectedMediaError } from './media.errors';
import { type MediaInfo, MediaService } from './media.service';
import {
  INTERNAL_URL_TTL_SECONDS,
  THUMBNAIL_POSITION,
} from './worker.constants';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly videoStatusService: VideoStatusService,
    private readonly mediaService: MediaService,
  ) {}

  /** Throws only when the queue should try again. */
  async process(videoId: string): Promise<void> {
    if (!(await this.videoStatusService.claimAttempt(videoId))) {
      await this.videoStatusService.failWhenAttemptsAreUsedUp(videoId);
      return;
    }
    const video = await this.videoRepository.findOneByOrFail({ id: videoId });
    try {
      await this.run(video);
    } catch (error) {
      await this.handleFailure(video, error);
    }
  }

  private async run(video: Video): Promise<void> {
    const url = await this.storageService.signInternalVideoUrl(
      video.storage_key,
      INTERNAL_URL_TTL_SECONDS,
    );
    const info = await this.mediaService.probe(url);
    const thumbnail = await this.extractThumbnail(url, info);
    const thumbnailKey = `${video.id}.jpg`;
    await this.storageService.putThumbnail(thumbnailKey, thumbnail);
    await this.videoStatusService.markReady(video.id, {
      ...info,
      thumbnailKey,
    });
  }

  private async extractThumbnail(
    url: string,
    { videoStreamIndex, durationSeconds }: MediaInfo,
  ): Promise<Buffer> {
    const frame = await this.mediaService.extractFrame(
      url,
      videoStreamIndex,
      durationSeconds * THUMBNAIL_POSITION,
    );
    if (frame.length > 0) return frame;
    // A very short video may have no frame after that point.
    const first = await this.mediaService.extractFrame(
      url,
      videoStreamIndex,
      0,
    );
    if (first.length === 0) {
      throw new RejectedMediaError(VideoErrorReason.INVALID_FILE);
    }
    return first;
  }

  private async handleFailure(video: Video, error: unknown): Promise<void> {
    if (
      error instanceof RejectedMediaError &&
      (await this.isFileIntact(video))
    ) {
      await this.videoStatusService.markError(video.id, error.reason);
      return;
    }
    if (video.processing_attempts >= MAX_PROCESSING_ATTEMPTS) {
      this.logger.error(`Giving up on video ${video.id}`, error);
      await this.videoStatusService.markError(
        video.id,
        VideoErrorReason.PROCESSING_FAILED,
      );
      return;
    }
    await this.videoStatusService.releaseAttempt(
      video.id,
      video.processing_attempts,
    );
    throw error;
  }

  /** Blames the file only while storage still serves it whole. */
  private async isFileIntact(video: Video): Promise<boolean> {
    try {
      const size = await this.storageService.getVideoSize(video.storage_key);
      return size === video.size_bytes;
    } catch {
      return false;
    }
  }
}
