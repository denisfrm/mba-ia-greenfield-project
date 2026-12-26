import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../channels/channels.module';
import { StorageModule } from '../storage/storage.module';
import { Video } from './entities/video.entity';
import { VideoQueueService } from './video-queue.service';
import { VideoStatusService } from './video-status.service';
import { VideoUploadsService } from './video-uploads.service';
import { VIDEO_PROCESSING_QUEUE } from './videos.constants';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';

@Module({
  imports: [
    ChannelsModule,
    StorageModule,
    TypeOrmModule.forFeature([Video]),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
  controllers: [VideosController],
  providers: [
    VideoQueueService,
    VideoStatusService,
    VideoUploadsService,
    VideosService,
  ],
  exports: [
    StorageModule,
    TypeOrmModule,
    VideoQueueService,
    VideoStatusService,
  ],
})
export class VideosModule {}
