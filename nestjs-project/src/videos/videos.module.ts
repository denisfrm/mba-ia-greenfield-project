import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../channels/channels.module';
import queueConfig from '../config/queue.config';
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
    BullModule.registerQueueAsync({
      name: VIDEO_PROCESSING_QUEUE,
      inject: [queueConfig.KEY],
      useFactory: (config: ConfigType<typeof queueConfig>) => ({
        connection: {
          host: config.host,
          port: config.port,
          // Fails at once when Redis drops, so completing an upload never hangs.
          enableOfflineQueue: false,
        },
        prefix: config.prefix,
      }),
    }),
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
