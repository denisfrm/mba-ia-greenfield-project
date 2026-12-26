import { createServer, type RequestListener, type Server } from 'http';
import type { AddressInfo } from 'net';
import {
  createAudio,
  createAudioWithCover,
  createAvi,
  createLiveWebm,
  createMp4,
  createWebm,
} from '../test/media-fixtures';
import { MediaCommandError, RejectedMediaError } from './media.errors';
import { MediaService } from './media.service';

describe('MediaService (integration)', () => {
  const service = new MediaService();
  let server: Server;

  afterEach(() => new Promise((resolve) => server.close(resolve)));

  async function serve(listener: RequestListener): Promise<string> {
    server = createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/file?X-Amz-Signature=secret`;
  }

  const serveFile = (file: Buffer) => serve((_req, res) => res.end(file));

  async function probeError(url: string): Promise<Error> {
    return service.probe(url).then(
      () => {
        throw new Error('The probe should have failed');
      },
      (error: Error) => error,
    );
  }

  it.each([
    ['text', () => Buffer.from('not a video'), 'INVALID_FILE'],
    ['an empty file', () => Buffer.alloc(0), 'INVALID_FILE'],
    ['a cut MP4', () => createMp4().subarray(0, 20_000), 'INVALID_FILE'],
    [
      'an MP4 cut in its header',
      () => createMp4().subarray(0, 600),
      'INVALID_FILE',
    ],
    [
      'a WebM cut in its header',
      () => createWebm().subarray(0, 300),
      'INVALID_FILE',
    ],
    ['another container', createAvi, 'INVALID_FILE'],
    ['audio only', createAudio, 'NO_VIDEO_STREAM'],
    ['audio with cover art', createAudioWithCover, 'NO_VIDEO_STREAM'],
  ])('PROC-05 rejects %s', async (_case, createFile, reason) => {
    const error = await probeError(await serveFile(createFile()));
    expect(error).toBeInstanceOf(RejectedMediaError);
    expect(error).toMatchObject({ reason });
  });

  it('PROC-05 rejects a playlist without opening the address it lists', async () => {
    const requests: string[] = [];
    const url = await serve((req, res) => {
      requests.push(req.url!);
      res.end(
        '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n/secret\n#EXT-X-ENDLIST\n',
      );
    });

    expect(await probeError(url)).toMatchObject({ reason: 'INVALID_FILE' });
    expect(requests).not.toContain('/secret');
  });

  it('PROC-06 rejects a WebM that declares no duration', async () => {
    const error = await probeError(await serveFile(createLiveWebm()));
    expect(error).toMatchObject({ reason: 'DURATION_UNKNOWN' });
  });

  it('PROC-07 treats a dropped connection as temporary', async () => {
    const start = createMp4().subarray(0, 3000);
    const url = await serve((_req, res) => {
      res.writeHead(200, { 'content-length': 99_999 });
      res.write(start);
      setTimeout(() => res.destroy(), 50);
    });

    expect(await probeError(url)).toBeInstanceOf(MediaCommandError);
  });

  it.each([
    ['MP4', createMp4, 3000],
    ['WebM', createWebm, 300],
    ['WebM', createWebm, 5000],
  ])(
    'PROC-07 treats a %s dropped before its first frame as temporary',
    async (_case, createFile, sentBytes) => {
      const file = createFile();
      const url = await serve((_req, res) => {
        res.writeHead(200, { 'content-length': file.length });
        res.write(file.subarray(0, sentBytes));
        setTimeout(() => res.destroy(), 50);
      });

      await expect(service.extractFrame(url, 0, 0)).rejects.toBeInstanceOf(
        MediaCommandError,
      );
    },
  );

  it('keeps signed URLs out of its error messages', async () => {
    const url = await serve((_req, res) => {
      res.statusCode = 500;
      res.end();
    });

    const { message } = await probeError(url);
    expect(message).toContain('<url>');
    expect(message).not.toContain('secret');
  });
});
