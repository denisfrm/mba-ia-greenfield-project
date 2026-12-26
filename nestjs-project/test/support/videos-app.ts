import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import type { Channel } from '../../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../../src/test/create-test-data-source';
import { createOwner, putPart } from '../../src/test/video-fixtures';
import type {
  PartUrlsDto,
  StartedUploadDto,
} from '../../src/videos/dto/upload-response.dto';
import type { ProcessVideoJobData } from '../../src/videos/video-queue.service';
import { VIDEO_PROCESSING_QUEUE } from '../../src/videos/videos.constants';

export interface SignedInOwner {
  token: string;
  channel: Channel;
}

/** The API as `main.ts` configures it, plus helpers to act as a channel owner. */
export class VideosApp {
  private constructor(
    readonly app: INestApplication<App>,
    readonly dataSource: DataSource,
    readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  static async start(): Promise<VideosApp> {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication<INestApplication<App>>();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    return new VideosApp(
      app,
      module.get(DataSource),
      module.get(getQueueToken(VIDEO_PROCESSING_QUEUE)),
    );
  }

  async reset(): Promise<void> {
    await cleanAllTables(this.dataSource);
    await this.queue.obliterate({ force: true });
    this.app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  }

  async signIn(name = 'owner'): Promise<SignedInOwner> {
    const { user, channel } = await createOwner(this.dataSource, name);
    const token = this.app
      .get(JwtService, { strict: false })
      .sign({ sub: user.id, email: user.email });
    return { token, channel };
  }

  get(path: string, owner: SignedInOwner): request.Test {
    return request(this.app.getHttpServer())
      .get(path)
      .auth(owner.token, { type: 'bearer' });
  }

  post(path: string, owner: SignedInOwner, body?: object): request.Test {
    return request(this.app.getHttpServer())
      .post(path)
      .auth(owner.token, { type: 'bearer' })
      .send(body);
  }

  async startUpload(
    owner: SignedInOwner,
    overrides: object = {},
  ): Promise<StartedUploadDto> {
    const response = await this.post('/videos', owner, {
      filename: 'holiday.mp4',
      size_bytes: 1000,
      content_type: 'video/mp4',
      ...overrides,
    }).expect(201);
    return response.body as StartedUploadDto;
  }

  async signParts(
    owner: SignedInOwner,
    id: string,
    partNumbers: number[],
  ): Promise<PartUrlsDto> {
    const response = await this.post(`/videos/${id}/upload/part-urls`, owner, {
      part_numbers: partNumbers,
    }).expect(200);
    return response.body as PartUrlsDto;
  }

  /** Starts an upload and stores the whole file, without completing it. */
  async uploadFile(
    owner: SignedInOwner,
    file: Buffer,
    overrides: object = {},
  ): Promise<StartedUploadDto> {
    const upload = await this.startUpload(owner, {
      size_bytes: file.length,
      ...overrides,
    });
    const { parts } = await this.signParts(
      owner,
      upload.id,
      Array.from({ length: upload.part_count }, (_, i) => i + 1),
    );
    let offset = 0;
    for (const part of parts) {
      const chunk = file.subarray(offset, offset + part.size_bytes);
      const { status } = await putPart(part.url, chunk);
      if (status !== 200) throw new Error(`Part refused: ${status}`);
      offset += part.size_bytes;
    }
    return upload;
  }
}
