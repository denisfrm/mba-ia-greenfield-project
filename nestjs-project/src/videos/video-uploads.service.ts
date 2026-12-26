import * as crypto from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUniqueViolationOnColumn } from '../common/database/unique-violation.util';
import {
  PartNumberOutOfRangeException,
  UploadIncompleteException,
  UploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import { ChannelsService } from '../channels/channels.service';
import { PART_URL_TTL_SECONDS } from '../storage/storage.constants';
import { StorageService, type StoredPart } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import type {
  CompletedUploadDto,
  PartUrlsDto,
  StartedUploadDto,
  UploadStateDto,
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
    const video = await this.findDraft(publicId, userId);
    if (partNumbers.some((number) => number > partCount(video.size_bytes))) {
      throw new PartNumberOutOfRangeException();
    }
    const stored = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    if (!stored) throw new UploadNotInProgressException();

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

  async getUpload(publicId: string, userId: string): Promise<UploadStateDto> {
    const video = await this.findDraft(publicId, userId);
    const stored =
      (await this.storageService.listParts(
        video.storage_key,
        video.upload_id,
      )) ?? (await this.partsOfFinishedFile(video));
    return {
      part_size_bytes: PART_SIZE_BYTES,
      part_count: partCount(video.size_bytes),
      uploaded_parts: stored.map(({ partNumber, sizeBytes }) => ({
        part_number: partNumber,
        size_bytes: sizeBytes,
      })),
    };
  }

  async complete(
    publicId: string,
    userId: string,
  ): Promise<CompletedUploadDto> {
    const video = await this.videosService.findOwned(publicId, userId);
    if (video.status !== VideoStatus.DRAFT) {
      return { id: video.public_id, status: video.status };
    }

    const parts = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    if (parts) {
      if (!hasEveryPart(video, parts)) throw new UploadIncompleteException();
      await this.storageService.completeMultipartUpload(
        video.storage_key,
        video.upload_id,
        parts,
      );
    }

    // Whoever finished the file, only what storage holds now decides.
    if (!(await this.isFileStored(video))) {
      const { status } = await this.videosService.findOwned(publicId, userId);
      if (status === VideoStatus.DRAFT) throw new UploadIncompleteException();
      return { id: video.public_id, status };
    }

    if (await this.videoStatusService.markProcessing(video.id)) {
      await this.enqueue(video.id);
      return { id: video.public_id, status: VideoStatus.PROCESSING };
    }
    const { status } = await this.videosService.findOwned(publicId, userId);
    return { id: video.public_id, status };
  }

  private async findDraft(publicId: string, userId: string): Promise<Video> {
    const video = await this.videosService.findOwned(publicId, userId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new UploadNotInProgressException();
    }
    return video;
  }

  /**
   * Storage may finish the file and the status update then fail. Showing every
   * part as stored leads the client to complete again, which repairs the draft.
   */
  private async partsOfFinishedFile(
    video: Video,
  ): Promise<Omit<StoredPart, 'etag'>[]> {
    if (!(await this.isFileStored(video))) {
      throw new UploadNotInProgressException();
    }
    return Array.from({ length: partCount(video.size_bytes) }, (_, index) => ({
      partNumber: index + 1,
      sizeBytes: partSize(video.size_bytes, index + 1),
    }));
  }

  private async isFileStored(video: Video): Promise<boolean> {
    const size = await this.storageService.getVideoSize(video.storage_key);
    return size === video.size_bytes;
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

/** Storage joins whatever parts it has, so a gap must be caught here. */
function hasEveryPart(video: Video, parts: StoredPart[]): boolean {
  return (
    parts.length === partCount(video.size_bytes) &&
    parts.every(
      ({ partNumber, sizeBytes }) =>
        partNumber <= parts.length &&
        sizeBytes === partSize(video.size_bytes, partNumber),
    )
  );
}
