import './setup-env';
import 'dotenv/config';
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  DeleteObjectsCommand,
  paginateListObjectsV2,
  S3Client,
} from '@aws-sdk/client-s3';
import { DataSource } from 'typeorm';
import storageConfig from '../config/storage.config';
import { CreateUsersAndChannels1775687773260 } from '../database/migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from '../database/migrations/1777579850478-CreateAuthTokens';
import { CreateVideos1798312476731 } from '../database/migrations/1798312476731-CreateVideos';
import { createTestDataSource } from './create-test-data-source';

export const MIGRATIONS = [
  CreateUsersAndChannels1775687773260,
  CreateAuthTokens1777579850478,
  CreateVideos1798312476731,
];

/** Rebuilds the test database from the migrations and empties its buckets. */
export default async function globalSetup(): Promise<void> {
  await createDatabase();

  const dataSource = createTestDataSource([], {
    synchronize: false,
    migrations: MIGRATIONS,
  });
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE');
  await dataSource.query('CREATE SCHEMA public');
  // TypeORM installs it when connecting, and the drop above removed it.
  await dataSource.query('CREATE EXTENSION "uuid-ossp"');
  await dataSource.runMigrations();
  await dataSource.destroy();

  await prepareBuckets();
}

async function createDatabase(): Promise<void> {
  const name = process.env.DB_NAME!;
  const admin = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST ?? 'db',
    port: Number(process.env.DB_PORT ?? 5432),
    username: process.env.DB_USERNAME ?? 'streamtube',
    password: process.env.DB_PASSWORD ?? 'streamtube',
    database: 'postgres',
  });
  await admin.initialize();
  const existing = await admin.query<unknown[]>(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [name],
  );
  if (existing.length === 0) await admin.query(`CREATE DATABASE "${name}"`);
  await admin.destroy();
}

async function prepareBuckets(): Promise<void> {
  const config = storageConfig();
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: {
      accessKeyId: config.accessKey,
      secretAccessKey: config.secretKey,
    },
    forcePathStyle: true,
  });
  for (const Bucket of [config.videosBucket, config.thumbnailsBucket]) {
    try {
      await client.send(new CreateBucketCommand({ Bucket }));
    } catch (error) {
      if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
    }
    for await (const page of paginateListObjectsV2({ client }, { Bucket })) {
      const Objects = page.Contents?.map(({ Key }) => ({ Key }));
      if (Objects) {
        await client.send(
          new DeleteObjectsCommand({ Bucket, Delete: { Objects } }),
        );
      }
    }
  }
  client.destroy();
}
