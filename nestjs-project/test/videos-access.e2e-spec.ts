import request from 'supertest';
import { buildSwaggerDocument } from '../src/swagger/swagger-document';
import { insertVideo } from '../src/test/video-fixtures';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { type SignedInOwner, VideosApp } from './support/videos-app';

type Method = 'get' | 'post';

// Every row needs a body: Jest hands a missing one its `done` callback.
const VIDEO_ROUTES: [Method, string, object][] = [
  ['get', '/videos/{publicId}', {}],
  ['get', '/videos/{publicId}/upload', {}],
  ['post', '/videos/{publicId}/upload/part-urls', { part_numbers: [1] }],
  ['post', '/videos/{publicId}/upload/complete', {}],
  ['get', '/videos/{publicId}/stream', {}],
  ['get', '/videos/{publicId}/download', {}],
];
const ALL_ROUTES: [Method, string, object][] = [
  ['post', '/videos', {}],
  ...VIDEO_ROUTES,
];

describe('Video access (e2e)', () => {
  let api: VideosApp;
  let owner: SignedInOwner;
  let stranger: SignedInOwner;

  beforeAll(async () => {
    api = await VideosApp.start();
  });

  beforeEach(async () => {
    await api.reset();
    owner = await api.signIn('owner');
    stranger = await api.signIn('stranger');
  });

  afterAll(() => api.app.close());

  it('ACC-01 and ACC-02 are tested on every video route that exists', () => {
    const { paths } = buildSwaggerDocument(api.app);
    const existing = Object.entries(paths)
      .filter(([path]) => path.startsWith('/videos'))
      .flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method} ${path}`),
      );
    expect(existing.sort()).toEqual(
      ALL_ROUTES.map(([method, path]) => `${method} ${path}`).sort(),
    );
  });

  it.each(ALL_ROUTES)(
    'ACC-01 refuses %s %s without a valid token',
    async (method, path, body) => {
      const video = await insertVideo(api.dataSource, owner.channel);
      const url = path.replace('{publicId}', video.public_id);
      const server = request(api.app.getHttpServer());

      await server[method](url).send(body).expect(401);
      await server[method](url)
        .set('Authorization', 'Bearer not-a-token')
        .send(body)
        .expect(401);
    },
  );

  describe.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.READY])(
    'when the video is %s',
    (status) => {
      it.each(VIDEO_ROUTES)(
        'ACC-02 answers a stranger on %s %s as if the video did not exist',
        async (method, path, body) => {
          const video = await insertVideo(api.dataSource, owner.channel, {
            status,
            ...(status === VideoStatus.READY && {
              duration_seconds: 1,
              width: 640,
              height: 360,
              video_codec: 'h264',
              container: 'mp4',
              thumbnail_key: 'thumbnail.jpg',
            }),
          });
          const call = (publicId: string) =>
            method === 'get'
              ? api.get(path.replace('{publicId}', publicId), stranger)
              : api.post(path.replace('{publicId}', publicId), stranger, body);

          const foreign = await call(video.public_id).expect(404);
          const unknown = await call('AAAAAAAAAAA').expect(404);

          expect(foreign.body).toEqual({
            statusCode: 404,
            error: 'VIDEO_NOT_FOUND',
            message: 'Video not found',
          });
          expect(foreign.body).toEqual(unknown.body);
          expect(
            await api.dataSource
              .getRepository(Video)
              .findOneByOrFail({ id: video.id }),
          ).toEqual(video);
        },
      );
    },
  );
});
