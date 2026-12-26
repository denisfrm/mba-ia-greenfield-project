import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportSpec } from './openapi-export';
import {
  CLEAN_UP_UPLOADS_JOB,
  RECOVER_VIDEOS_JOB,
  VIDEO_MAINTENANCE_QUEUE,
} from './video-worker/worker.constants';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from './videos/videos.constants';

interface OpenApiFile {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, { properties: object }> };
}

describe('exportSpec (integration)', () => {
  let outputPath: string;
  let document: Record<string, unknown>;

  beforeAll(async () => {
    outputPath = join(tmpdir(), `openapi-test-${Date.now()}.json`);
    await exportSpec(outputPath);
    document = JSON.parse(readFileSync(outputPath, 'utf-8')) as Record<
      string,
      unknown
    >;
  }, 30_000);

  it('exports a valid OpenAPI 3.x document', () => {
    expect(document.openapi).toMatch(/^3\./);
  });

  it('sets info.title to "StreamTube API"', () => {
    const info = document.info as Record<string, unknown>;
    expect(info.title).toBe('StreamTube API');
  });

  it('sets info.version to "1.0"', () => {
    const info = document.info as Record<string, unknown>;
    expect(info.version).toBe('1.0');
  });

  it('includes access-token Bearer security scheme', () => {
    const components = document.components as Record<string, unknown>;
    const schemes = components.securitySchemes as Record<
      string,
      Record<string, unknown>
    >;
    expect(schemes['access-token']).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
  });

  it('includes non-empty components.schemas from DTO inference', () => {
    const components = document.components as Record<string, unknown>;
    const schemas = components.schemas as Record<string, unknown>;
    expect(Object.keys(schemas).length).toBeGreaterThan(0);
  });

  it('includes ApiErrorEnvelope schema with expected properties', () => {
    const components = document.components as Record<string, unknown>;
    const schemas = components.schemas as Record<
      string,
      Record<string, unknown>
    >;
    expect(schemas['ApiErrorEnvelope']).toBeDefined();
    const props = schemas['ApiErrorEnvelope'].properties as Record<
      string,
      unknown
    >;
    expect(props).toHaveProperty('statusCode');
    expect(props).toHaveProperty('error');
    expect(props).toHaveProperty('message');
    expect(props).toHaveProperty('code');
  });

  it('has at least one path with a 401 response referencing ApiErrorEnvelope', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const apiErrorRef = '#/components/schemas/ApiErrorEnvelope';

    const hasRef = Object.values(paths).some((methods) =>
      Object.values(methods).some((operation) => {
        const responses = operation.responses as Record<
          string,
          Record<string, unknown>
        >;
        const r401 = responses?.['401'];
        if (!r401) return false;
        const content = r401.content as Record<string, Record<string, unknown>>;
        const jsonContent = content?.['application/json'];
        const schema = jsonContent?.schema as Record<string, unknown>;
        return schema?.['$ref'] === apiErrorRef;
      }),
    );

    expect(hasRef).toBe(true);
  });

  it('protected auth endpoints include access-token security requirement', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const protectedPaths = [
      { path: '/auth/logout', method: 'post' },
      { path: '/auth/me', method: 'get' },
    ];

    for (const { path, method } of protectedPaths) {
      const operation = paths[path]?.[method];
      expect(operation).toBeDefined();
      const security = operation?.security as Array<Record<string, unknown>>;
      expect(security).toBeDefined();
      expect(security.some((req) => 'access-token' in req)).toBe(true);
    }
  });

  it('all auth endpoints have a non-empty summary', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const authPaths = Object.entries(paths).filter(([p]) =>
      p.startsWith('/auth/'),
    );

    expect(authPaths.length).toBeGreaterThan(0);

    for (const [, methods] of authPaths) {
      for (const operation of Object.values(methods)) {
        expect(typeof operation.summary).toBe('string');
        expect((operation.summary as string).length).toBeGreaterThan(0);
      }
    }
  });

  describe('documentation in the repository', () => {
    const root = join(__dirname, '..');
    const claudeMd = readFileSync(join(root, 'CLAUDE.md'), 'utf-8');
    const committed = JSON.parse(
      readFileSync(join(root, 'openapi.json'), 'utf-8'),
    ) as OpenApiFile;

    const videoRoutes = (file: OpenApiFile) =>
      Object.entries(file.paths)
        .filter(([path]) => path.startsWith('/videos'))
        .flatMap(([path, methods]) =>
          Object.keys(methods).map(
            (method) =>
              `${method.toUpperCase()} ${path.replace(/{(\w+)}/g, ':$1')}`,
          ),
        )
        .sort();

    it('DOC-01 openapi.json holds every video route, with its request body', () => {
      const routes = videoRoutes(document as unknown as OpenApiFile);

      expect(routes).toHaveLength(7);
      expect(videoRoutes(committed)).toEqual(routes);
      expect(
        Object.keys(committed.components.schemas.CreateVideoDto.properties),
      ).toEqual(['filename', 'size_bytes', 'content_type', 'title']);
    });

    it('DOC-01 CLAUDE.md lists exactly the video routes that exist', () => {
      const documented = [
        ...claudeMd.matchAll(/^\| `((?:GET|POST) \/videos\S*)` \|/gm),
      ].map(([, route]) => route);

      expect(documented.sort()).toEqual(
        videoRoutes(document as unknown as OpenApiFile),
      );
    });

    it('DOC-01 CLAUDE.md names the queues, jobs, services and buckets in use', () => {
      const compose = readFileSync(join(root, 'compose.yaml'), 'utf-8');
      for (const service of ['video-worker', 'minio', 'minio-init', 'redis']) {
        expect(compose).toContain(`\n  ${service}:\n`);
        expect(claudeMd).toContain(`- \`${service}\` —`);
      }
      for (const name of [
        VIDEO_PROCESSING_QUEUE,
        PROCESS_VIDEO_JOB,
        VIDEO_MAINTENANCE_QUEUE,
        RECOVER_VIDEOS_JOB,
        CLEAN_UP_UPLOADS_JOB,
        'videos',
        'thumbnails',
      ]) {
        expect(claudeMd).toContain(`\`${name}\``);
      }
    });
  });
});
