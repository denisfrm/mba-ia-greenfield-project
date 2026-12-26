import * as crypto from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUniqueViolationOnColumn } from '../common/database/unique-violation.util';
import { ChannelsService } from '../channels/channels.service';
import { PART_URL_TTL_SECONDS } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import type {
  CompletedUploadDto,
  PartUrlsDto,
  StartedUploadDto,
} from './dto/upload-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { partCount, partSize } from './video-parts.util';
import { VideoQueueService } from './video-queue.service';
import { VideoStatusService } from './video-status.service';
import {
  MAX_PUBLIC_ID_ATTEMPTS,
  PART_SIZE_BYTES,
  PUBLIC_ID_BYTES,
} from './videos.constants';
import { titleFromFilename } from './video-title.util';
import { VideosService } from './videos.service';

@Injectable()
export class VideoUploadsService {
  private readonly logger = new Logger(VideoUploadsService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly videosService: VideosService,
    private readonly videoStatusService: VideoStatusService,
    private readonly videoQueueService: VideoQueueService,
  ) {}

  async start(userId: string, dto: CreateVideoDto): Promise<StartedUploadDto> {
    const channel = await this.channelsService.findByUserId(userId);
    const id = crypto.randomUUID();
    const storageKey = `${id}/original`;
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      dto.content_type,
    );
    const video = this.videoRepository.create({
      id,
      public_id: this.generatePublicId(),
      channel_id: channel.id,
      title: dto.title ?? titleFromFilename(dto.filename),
      original_filename: dto.filename,
      content_type: dto.content_type,
      size_bytes: dto.size_bytes,
      status: VideoStatus.DRAFT,
      upload_id: uploadId,
      storage_key: storageKey,
    });
    try {
      await this.insertWithUniquePublicId(video);
    } catch (error) {
      await this.storageService.abortMultipartUpload(storageKey, uploadId);
      throw error;
    }
    return {
      id: video.public_id,
      title: video.title,
      status: video.status,
      part_size_bytes: PART_SIZE_BYTES,
      part_count: partCount(video.size_bytes),
    };
  }

  async signParts(
    publicId: string,
    userId: string,
    partNumbers: number[],
  ): Promise<PartUrlsDto> {
    const video = await this.videosService.findOwned(publicId, userId);
    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => {
        const sizeBytes = partSize(video.size_bytes, partNumber);
        return {
          part_number: partNumber,
          size_bytes: sizeBytes,
          url: await this.storageService.signPartUrl(
            video.storage_key,
            video.upload_id,
            partNumber,
            sizeBytes,
          ),
        };
      }),
    );
    return { parts, expires_in_seconds: PART_URL_TTL_SECONDS };
  }

  async complete(
    publicId: string,
    userId: string,
  ): Promise<CompletedUploadDto> {
    const video = await this.videosService.findOwned(publicId, userId);
    const parts = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    await this.storageService.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      parts,
    );
    if (await this.videoStatusService.markProcessing(video.id)) {
      await this.enqueue(video.id);
    }
    return { id: video.public_id, status: VideoStatus.PROCESSING };
  }

  /** Each attempt is its own statement, so a collision leaves no open transaction. */
  private async insertWithUniquePublicId(video: Video): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.videoRepository.insert(video);
        return;
      } catch (error) {
        const canRetry =
          attempt < MAX_PUBLIC_ID_ATTEMPTS &&
          isUniqueViolationOnColumn(error, 'public_id');
        if (!canRetry) throw error;
        video.public_id = this.generatePublicId();
      }
    }
  }

  private generatePublicId(): string {
    return crypto.randomBytes(PUBLIC_ID_BYTES).toString('base64url');
  }

  /**
   * The committed `processing` row is what counts: the worker's recovery job
   * enqueues any such video that has no job. Failing the request here would
   * report an upload that did succeed as lost.
   */
  private async enqueue(videoId: string): Promise<void> {
    try {
      await this.videoQueueService.enqueue(videoId);
    } catch (error) {
      this.logger.error(`Could not enqueue video ${videoId}`, error);
    }
  }
}
