import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoQueueService } from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';
import { DRAFT_LIFETIME_DAYS } from './worker.constants';

/** Removes drafts nobody finished uploading, and the parts they hold. */
@Injectable()
export class UploadCleanupService {
  private readonly logger = new Logger(UploadCleanupService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly videoStatusService: VideoStatusService,
    private readonly videoQueueService: VideoQueueService,
  ) {}

  async cleanUp(): Promise<void> {
    const expired = await this.videoRepository
      .createQueryBuilder('video')
      .where({ status: VideoStatus.DRAFT })
      .andWhere(
        `video.created_at < now() - interval '${DRAFT_LIFETIME_DAYS} days'`,
      )
      .getMany();
    for (const draft of expired) {
      try {
        await this.cleanUpOne(draft);
      } catch (error) {
        this.logger.error(`Could not clean up draft ${draft.id}`, error);
      }
    }
  }

  private async cleanUpOne(draft: Video): Promise<void> {
    // After the abort nobody can finish the file, so what storage says is final.
    await this.storageService.abortMultipartUpload(
      draft.storage_key,
      draft.upload_id,
    );
    const size = await this.storageService.getVideoSize(draft.storage_key);
    if (size === null) {
      await this.videoRepository.delete({
        id: draft.id,
        status: VideoStatus.DRAFT,
      });
      return;
    }
    if (size !== draft.size_bytes) {
      throw new Error(`Stored file has ${size} bytes, not ${draft.size_bytes}`);
    }
    if (await this.videoStatusService.markProcessing(draft.id)) {
      await this.videoQueueService.enqueue(draft.id);
    }
  }
}
