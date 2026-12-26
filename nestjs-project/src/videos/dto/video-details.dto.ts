import { ApiProperty } from '@nestjs/swagger';
import { VideoErrorReason, VideoStatus } from '../entities/video.entity';

export class VideoMetadataDto {
  @ApiProperty({ example: 1920 })
  width: number;

  @ApiProperty({ example: 1080 })
  height: number;

  @ApiProperty({ example: 'h264' })
  video_codec: string;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ example: 'mp4' })
  container: string;
}

export class VideoDetailsDto {
  @ApiProperty({ example: 'k3J9xQ0aZ_8' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty({ enum: VideoErrorReason, nullable: true })
  error_reason: VideoErrorReason | null;

  @ApiProperty()
  original_filename: string;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty()
  size_bytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 12.5 })
  duration_seconds: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Signed URL, valid for 1 hour, present once the video is ready',
  })
  thumbnail_url: string | null;

  @ApiProperty()
  created_at: Date;
}
