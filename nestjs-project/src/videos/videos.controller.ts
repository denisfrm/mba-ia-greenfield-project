import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreatePartUrlsDto } from './dto/create-part-urls.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import {
  CompletedUploadDto,
  PartUrlsDto,
  StartedUploadDto,
  UploadStateDto,
} from './dto/upload-response.dto';
import { VideoDetailsDto } from './dto/video-details.dto';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };

@ApiTags('videos')
@ApiBearerAuth('access-token')
@ApiResponse({
  status: 401,
  description: 'Missing or invalid access token',
  schema: errorSchema,
})
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videosService: VideosService,
    private readonly videoUploadsService: VideoUploadsService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Creates the video as a draft in the caller’s channel and tells how to split the file into parts.',
  })
  @ApiResponse({ status: 201, type: StartedUploadDto })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: errorSchema,
  })
  async start(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<StartedUploadDto> {
    return this.videoUploadsService.start(user.sub, dto);
  }

  @Post(':publicId/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign upload URLs for parts',
    description:
      'Returns one storage URL per part. The client sends each part with PUT, straight to storage.',
  })
  @ApiResponse({ status: 200, type: PartUrlsDto })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or part number out of range',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'The upload is not in progress',
    schema: errorSchema,
  })
  async signParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CreatePartUrlsDto,
  ): Promise<PartUrlsDto> {
    return this.videoUploadsService.signParts(
      publicId,
      user.sub,
      dto.part_numbers,
    );
  }

  @Get(':publicId/upload')
  @ApiOperation({
    summary: 'Get the state of an upload',
    description:
      'Lists the parts storage already has, so an interrupted upload sends only the missing ones.',
  })
  @ApiResponse({ status: 200, type: UploadStateDto })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'The upload is not in progress',
    schema: errorSchema,
  })
  async getUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadStateDto> {
    return this.videoUploadsService.getUpload(publicId, user.sub);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Joins the stored parts and queues the video for processing, without waiting for it. Repeating it answers the current status.',
  })
  @ApiResponse({ status: 200, type: CompletedUploadDto })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'The upload has missing parts',
    schema: errorSchema,
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<CompletedUploadDto> {
    return this.videoUploadsService.complete(publicId, user.sub);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Returns the status, metadata and thumbnail of an owned video.',
  })
  @ApiResponse({ status: 200, type: VideoDetailsDto })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  async getDetails(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoDetailsDto> {
    return this.videosService.getDetails(publicId, user.sub);
  }
}
