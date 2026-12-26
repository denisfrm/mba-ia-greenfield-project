import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoStatusService } from '../videos/video-status.service';
import { MediaService } from './media.service';
import {
  INTERNAL_URL_TTL_SECONDS,
  THUMBNAIL_POSITION,
} from './worker.constants';

@Injectable()
export class VideoProcessingService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly videoStatusService: VideoStatusService,
    private readonly mediaService: MediaService,
  ) {}

  async process(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOneBy({
      id: videoId,
      status: VideoStatus.PROCESSING,
    });
    if (!video) return;

    const url = await this.storageService.signInternalVideoUrl(
      video.storage_key,
      INTERNAL_URL_TTL_SECONDS,
    );
    const info = await this.mediaService.probe(url);
    const frame = await this.extractThumbnail(url, info.durationSeconds);
    const thumbnailKey = `${video.id}.jpg`;
    await this.storageService.putThumbnail(thumbnailKey, frame);
    await this.videoStatusService.markReady(video.id, {
      ...info,
      thumbnailKey,
    });
  }

  private async extractThumbnail(
    url: string,
    durationSeconds: number,
  ): Promise<Buffer> {
    const frame = await this.mediaService.extractFrame(
      url,
      durationSeconds * THUMBNAIL_POSITION,
    );
    if (frame.length > 0) return frame;
    // A very short video may have no frame after that point.
    const firstFrame = await this.mediaService.extractFrame(url, 0);
    if (firstFrame.length === 0) throw new Error('No frame could be extracted');
    return firstFrame;
  }
}
