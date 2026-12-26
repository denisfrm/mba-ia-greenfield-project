import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class StartedUploadDto {
  @ApiProperty({ example: 'k3J9xQ0aZ_8' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 67_108_864 })
  part_size_bytes: number;

  @ApiProperty({ example: 160 })
  part_count: number;
}

export class PartUrlDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({
    description: 'Exact number of bytes this part must have',
    example: 67_108_864,
  })
  size_bytes: number;

  @ApiProperty({ description: 'Storage URL that receives the part with PUT' })
  url: string;
}

export class PartUrlsDto {
  @ApiProperty({ type: [PartUrlDto] })
  parts: PartUrlDto[];

  @ApiProperty({ example: 3600 })
  expires_in_seconds: number;
}

export class CompletedUploadDto {
  @ApiProperty({ example: 'k3J9xQ0aZ_8' })
  id: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.PROCESSING })
  status: VideoStatus;
}

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: 67_108_864 })
  size_bytes: number;
}

export class UploadStateDto {
  @ApiProperty({ example: 67_108_864 })
  part_size_bytes: number;

  @ApiProperty({ example: 160 })
  part_count: number;

  @ApiProperty({ type: [UploadedPartDto] })
  uploaded_parts: UploadedPartDto[];
}
