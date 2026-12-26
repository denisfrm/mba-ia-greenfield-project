import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import type { VideoDetailsDto } from './dto/video-details.dto';
import { Video, VideoStatus } from './entities/video.entity';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {}

  /**
   * The only way a route loads a video. A foreign video and an unknown ID fail
   * alike, so the answer never reveals that a video exists.
   */
  async findOwned(publicId: string, userId: string): Promise<Video> {
    const video = await this.videoRepository.findOneBy({
      public_id: publicId,
      channel: { user_id: userId },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  async getStreamUrl(publicId: string, userId: string): Promise<string> {
    const video = await this.findReady(publicId, userId);
    return this.storageService.signStreamUrl(video.storage_key);
  }

  async getDownloadUrl(publicId: string, userId: string): Promise<string> {
    const video = await this.findReady(publicId, userId);
    return this.storageService.signDownloadUrl(
      video.storage_key,
      video.original_filename,
    );
  }

  private async findReady(publicId: string, userId: string): Promise<Video> {
    const video = await this.findOwned(publicId, userId);
    if (video.status !== VideoStatus.READY) throw new VideoNotReadyException();
    return video;
  }

  async getDetails(publicId: string, userId: string): Promise<VideoDetailsDto> {
    const video = await this.findOwned(publicId, userId);
    const isReady = video.status === VideoStatus.READY;
    return {
      id: video.public_id,
      title: video.title,
      status: video.status,
      error_reason: video.error_reason,
      original_filename: video.original_filename,
      content_type: video.content_type,
      size_bytes: video.size_bytes,
      duration_seconds: video.duration_seconds,
      metadata: isReady
        ? {
            width: video.width!,
            height: video.height!,
            video_codec: video.video_codec!,
            audio_codec: video.audio_codec,
            container: video.container!,
          }
        : null,
      thumbnail_url: isReady
        ? await this.storageService.signThumbnailUrl(video.thumbnail_key!)
        : null,
      created_at: video.created_at,
    };
  }
}
