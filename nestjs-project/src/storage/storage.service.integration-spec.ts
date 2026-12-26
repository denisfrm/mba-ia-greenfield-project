import { randomUUID } from 'crypto';
import storageConfig from '../config/storage.config';
import { putPart, storeVideoFile } from '../test/video-fixtures';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let storageService: StorageService;
  let key: string;

  beforeAll(() => {
    storageService = new StorageService(storageConfig());
  });

  beforeEach(() => {
    key = `${randomUUID()}/original`;
  });

  afterAll(() => storageService.onApplicationShutdown());

  it('UP-03 signs a part URL valid for 1 hour that takes only the signed size', async () => {
    const uploadId = await storageService.createMultipartUpload(
      key,
      'video/mp4',
    );
    const url = await storageService.signPartUrl(key, uploadId, 1, 10);

    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('3600');
    expect((await putPart(url, Buffer.alloc(11))).status).toBe(403);
    expect((await putPart(url, Buffer.alloc(10))).status).toBe(200);
    expect(await storageService.listParts(key, uploadId)).toEqual([
      { partNumber: 1, sizeBytes: 10, etag: expect.any(String) as string },
    ]);
  });

  it('joins the parts into an object only a signed URL can read', async () => {
    const file = Buffer.from('the file');
    await storeVideoFile(storageService, key, file);

    const url = await storageService.signInternalVideoUrl(key, 60);
    const signed = await fetch(url);
    expect(Buffer.from(await signed.arrayBuffer())).toEqual(file);
    expect((await fetch(url.split('?')[0])).status).toBe(403);
  });

  it('stores a thumbnail as a JPEG behind a URL valid for 1 hour', async () => {
    await storageService.putThumbnail(`${key}.jpg`, Buffer.from('image'));

    const url = await storageService.signThumbnailUrl(`${key}.jpg`);
    const response = await fetch(url);
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(await response.text()).toBe('image');
  });
});
