import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { StorageUnavailableException } from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { attachmentDisposition } from './content-disposition.util';
import {
  CONNECTION_TIMEOUT_MS,
  DOWNLOAD_URL_TTL_SECONDS,
  MAX_REQUEST_ATTEMPTS,
  PART_URL_TTL_SECONDS,
  REQUEST_TIMEOUT_MS,
  STREAM_URL_TTL_SECONDS,
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_URL_TTL_SECONDS,
} from './storage.constants';

export interface StoredPart {
  partNumber: number;
  sizeBytes: number;
  etag: string;
}

@Injectable()
export class StorageService implements OnApplicationShutdown {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client;
  /** Only signs URLs: the signature covers the host the client will call. */
  private readonly publicClient: S3Client;

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {
    this.client = this.createClient(config.endpoint);
    this.publicClient = this.createClient(config.publicEndpoint);
  }

  onApplicationShutdown(): void {
    this.client.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const { UploadId } = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.videosBucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    return UploadId!;
  }

  async signPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    sizeBytes: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.config.videosBucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: sizeBytes,
      }),
      {
        expiresIn: PART_URL_TTL_SECONDS,
        // Signing the length is what makes storage refuse a part of another size.
        signableHeaders: new Set(['content-length', 'host']),
      },
    );
  }

  /** `null` when the upload was already completed, aborted or expired. */
  async listParts(key: string, uploadId: string): Promise<StoredPart[] | null> {
    return this.ignoring(['NoSuchUpload'], null, () =>
      this.readAllParts(key, uploadId),
    );
  }

  /** `false` when another request finished it, or replaced a part meanwhile. */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: StoredPart[],
  ): Promise<boolean> {
    return this.ignoring(['NoSuchUpload', 'InvalidPart'], false, async () => {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.config.videosBucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map(({ partNumber, etag }) => ({
              PartNumber: partNumber,
              ETag: etag,
            })),
          },
        }),
      );
      return true;
    });
  }

  /** `null` when the object does not exist. */
  async getVideoSize(key: string): Promise<number | null> {
    return this.ignoring(['NotFound', 'NoSuchKey'], null, async () => {
      const { ContentLength } = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.videosBucket, Key: key }),
      );
      return ContentLength!;
    });
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.ignoring(['NoSuchUpload'], undefined, async () => {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.config.videosBucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    });
  }

  async signStreamUrl(key: string): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new GetObjectCommand({ Bucket: this.config.videosBucket, Key: key }),
      { expiresIn: STREAM_URL_TTL_SECONDS },
    );
  }

  async signDownloadUrl(key: string, filename: string): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new GetObjectCommand({
        Bucket: this.config.videosBucket,
        Key: key,
        ResponseContentDisposition: attachmentDisposition(filename),
      }),
      { expiresIn: DOWNLOAD_URL_TTL_SECONDS },
    );
  }

  /** URL for the worker, on the address reachable inside the network. */
  async signInternalVideoUrl(key: string, expiresIn: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.config.videosBucket, Key: key }),
      { expiresIn },
    );
  }

  async putThumbnail(key: string, body: Buffer): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.thumbnailsBucket,
        Key: key,
        Body: body,
        ContentType: THUMBNAIL_CONTENT_TYPE,
      }),
    );
  }

  async signThumbnailUrl(key: string): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new GetObjectCommand({ Bucket: this.config.thumbnailsBucket, Key: key }),
      { expiresIn: THUMBNAIL_URL_TTL_SECONDS },
    );
  }

  private async readAllParts(
    key: string,
    uploadId: string,
  ): Promise<StoredPart[]> {
    const parts: StoredPart[] = [];
    let marker: string | undefined;
    do {
      const page = await this.client.send(
        new ListPartsCommand({
          Bucket: this.config.videosBucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
      );
      for (const part of page.Parts ?? []) {
        parts.push({
          partNumber: part.PartNumber!,
          sizeBytes: part.Size!,
          etag: part.ETag!,
        });
      }
      marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
    } while (marker);
    return parts;
  }

  private async ignoring<T, F>(
    errorNames: string[],
    fallback: F,
    operation: () => Promise<T>,
  ): Promise<T | F> {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        errorNames.includes(error.name)
      ) {
        return fallback;
      }
      throw error;
    }
  }

  private createClient(endpoint: string): S3Client {
    const client = new S3Client({
      endpoint,
      region: this.config.region,
      credentials: {
        accessKeyId: this.config.accessKey,
        secretAccessKey: this.config.secretKey,
      },
      forcePathStyle: true,
      // Keeps checksum parameters, which the client cannot compute, out of part URLs.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      maxAttempts: MAX_REQUEST_ATTEMPTS,
      requestHandler: {
        connectionTimeout: CONNECTION_TIMEOUT_MS,
        requestTimeout: REQUEST_TIMEOUT_MS,
        throwOnRequestTimeout: true,
      },
    });
    // Wraps every operation, after the client's own retries.
    client.middlewareStack.add(
      (next) => async (args) => {
        try {
          return await next(args);
        } catch (error) {
          if (!isOutage(error)) throw error;
          this.logger.error('Storage is unavailable', error);
          throw new StorageUnavailableException();
        }
      },
      { step: 'initialize', name: 'mapOutage' },
    );
    return client;
  }
}

/**
 * Unreachable, timed out or failing by itself, as opposed to refusing a request.
 * The SDK counts attempts only for requests it tried to send, which leaves out
 * mistakes made while building one.
 */
function isOutage(error: unknown): boolean {
  const { $metadata: metadata } = error as Partial<
    Pick<S3ServiceException, '$metadata'>
  >;
  if (error instanceof S3ServiceException) {
    return (metadata?.httpStatusCode ?? 0) >= 500;
  }
  return metadata?.attempts !== undefined;
}
