import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';

export enum VideoStatus {
  DRAFT = 'draft',
  PROCESSING = 'processing',
  READY = 'ready',
  ERROR = 'error',
}

export enum VideoErrorReason {
  INVALID_FILE = 'INVALID_FILE',
  NO_VIDEO_STREAM = 'NO_VIDEO_STREAM',
  DURATION_UNKNOWN = 'DURATION_UNKNOWN',
  PROCESSING_FAILED = 'PROCESSING_FAILED',
}

@Entity('videos')
@Index(['status', 'queued_at'])
@Index(['status', 'created_at'])
@Check(
  'CHK_videos_ready_is_complete',
  `"status" <> 'ready' OR ("duration_seconds" IS NOT NULL AND "width" IS NOT NULL AND "height" IS NOT NULL AND "video_codec" IS NOT NULL AND "container" IS NOT NULL AND "thumbnail_key" IS NOT NULL)`,
)
@Check(
  'CHK_videos_error_has_reason',
  `"status" <> 'error' OR "error_reason" IS NOT NULL`,
)
export class Video {
  // Set by the application: the storage key needs it before the insert.
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ type: 'varchar', length: 11, unique: true })
  public_id: string;

  @Index()
  @Column({ type: 'uuid' })
  channel_id: string;

  @Column({ type: 'varchar', length: 100 })
  title: string;

  @Column({ type: 'varchar', length: 255 })
  original_filename: string;

  @Column({ type: 'varchar', length: 20 })
  content_type: string;

  @Column({
    type: 'bigint',
    transformer: {
      to: (value: number) => value,
      from: (value: string) => Number(value),
    },
  })
  size_bytes: number;

  @Column({ type: 'enum', enum: VideoStatus, default: VideoStatus.DRAFT })
  status: VideoStatus;

  @Column({ type: 'enum', enum: VideoErrorReason, nullable: true })
  error_reason: VideoErrorReason | null;

  @Column({ type: 'text' })
  upload_id: string;

  @Column({ type: 'varchar', length: 100 })
  storage_key: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  thumbnail_key: string | null;

  @Column({ type: 'double precision', nullable: true })
  duration_seconds: number | null;

  @Column({ type: 'integer', nullable: true })
  width: number | null;

  @Column({ type: 'integer', nullable: true })
  height: number | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  video_codec: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  audio_codec: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  container: string | null;

  @Column({ type: 'smallint', default: 0 })
  processing_attempts: number;

  @Column({ type: 'timestamp', nullable: true })
  claimed_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  queued_at: Date | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Channel, (channel) => channel.videos)
  @JoinColumn({ name: 'channel_id' })
  channel: Channel;
}
