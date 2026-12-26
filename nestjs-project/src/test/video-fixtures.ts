import { randomBytes, randomUUID } from 'crypto';
import type { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import type { StorageService } from '../storage/storage.service';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';

export async function createOwner(
  dataSource: DataSource,
  name = 'owner',
): Promise<{ user: User; channel: Channel }> {
  const user = await dataSource
    .getRepository(User)
    .save({ email: `${name}@example.com`, password: 'hash' });
  const channel = await dataSource
    .getRepository(Channel)
    .save({ name, nickname: name, user_id: user.id });
  return { user, channel };
}

export async function insertVideo(
  dataSource: DataSource,
  channel: Channel,
  overrides: Partial<Video> = {},
): Promise<Video> {
  const id = overrides.id ?? randomUUID();
  const repository = dataSource.getRepository(Video);
  await repository.insert({
    id,
    public_id: randomBytes(8).toString('base64url'),
    channel_id: channel.id,
    title: 'A video',
    original_filename: 'video.mp4',
    content_type: 'video/mp4',
    size_bytes: 1000,
    upload_id: 'upload-id',
    storage_key: `${id}/original`,
    ...overrides,
  });
  return repository.findOneByOrFail({ id });
}

/** Sends a small file through a real one-part upload. */
export async function storeVideoFile(
  storageService: StorageService,
  key: string,
  file: Buffer,
): Promise<void> {
  const uploadId = await storageService.createMultipartUpload(key, 'video/mp4');
  const url = await storageService.signPartUrl(key, uploadId, 1, file.length);
  const response = await putPart(url, file);
  if (!response.ok) throw new Error(`Part refused: ${response.status}`);
  await storageService.completeMultipartUpload(
    key,
    uploadId,
    (await storageService.listParts(key, uploadId))!,
  );
}

export function putPart(url: string, body: Buffer): Promise<Response> {
  return fetch(url, { method: 'PUT', body: new Uint8Array(body) });
}
