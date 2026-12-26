import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Video, VideoStatus } from './entities/video.entity';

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
