import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import databaseConfig from '../config/database.config';
import { envValidationSchema } from '../config/env.validation';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { UsersModule } from '../users/users.module';
import { VideosModule } from '../videos/videos.module';
import { MediaService } from './media.service';
import { MaintenanceProcessor } from './maintenance.processor';
import { UploadCleanupService } from './upload-cleanup.service';
import { VideoProcessingService } from './video-processing.service';
import { VideoRecoveryService } from './video-recovery.service';
import { VideoProcessor } from './video.processor';
import { VIDEO_MAINTENANCE_QUEUE } from './worker.constants';

/** Root module of the worker process. The API never imports the processors. */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, queueConfig, storageConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      inject: [databaseConfig.KEY],
      useFactory: (config: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres',
        host: config.host,
        port: config.port,
        username: config.username,
        password: config.password,
        database: config.name,
        autoLoadEntities: true,
        synchronize: false,
      }),
    }),
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (config: ConfigType<typeof queueConfig>) => ({
        connection: { host: config.host, port: config.port },
        prefix: config.prefix,
      }),
    }),
    // Channel relates to User, so TypeORM needs its entity registered too.
    UsersModule,
    VideosModule,
    BullModule.registerQueue({ name: VIDEO_MAINTENANCE_QUEUE }),
  ],
  providers: [
    MaintenanceProcessor,
    MediaService,
    UploadCleanupService,
    VideoProcessingService,
    VideoProcessor,
    VideoRecoveryService,
  ],
})
export class WorkerModule {}
