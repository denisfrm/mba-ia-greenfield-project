import { DataSource } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Video } from '../videos/entities/video.entity';
import { MIGRATIONS } from '../test/global-setup';
import { createTestDataSource } from '../test/create-test-data-source';

const MANAGED_TABLES = [
  'users',
  'channels',
  'refresh_tokens',
  'verification_tokens',
  'videos',
];

describe('Database migrations (integration)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video],
      { synchronize: false, migrations: MIGRATIONS },
    );

    await dataSource.initialize();

    // One statement: concurrent CASCADE drops of related tables deadlock.
    const tables = [...MANAGED_TABLES, 'migrations'].map((t) => `"${t}"`);
    await dataSource.query(`DROP TABLE IF EXISTS ${tables.join(', ')} CASCADE`);
    // Dropping the tables leaves their enum types, which the migrations recreate.
    await dataSource.query(
      `DROP TYPE IF EXISTS "verification_tokens_type_enum", "videos_status_enum", "videos_error_reason_enum"`,
    );
  });

  afterAll(async () => {
    // The tests undo migrations, leaving tables missing.
    // Re-apply so the shared DB is fully migrated when subsequent suites run.
    await dataSource.runMigrations();
    await dataSource.destroy();
  });

  it('should apply all migrations and create all tables', async () => {
    const ranMigrations = await dataSource.runMigrations();

    expect(ranMigrations).toHaveLength(3);

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    const tableNames = result.map((r) => r.table_name);
    expect(tableNames).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
      'videos',
    ]);
  });

  it('INF-02 creates the videos table linked to channels', async () => {
    const result = await dataSource.query<
      { column_name: string; foreign_table: string }[]
    >(
      `SELECT kcu.column_name, ccu.table_name AS foreign_table
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu USING (constraint_name)
       JOIN information_schema.constraint_column_usage ccu USING (constraint_name)
       WHERE tc.table_name = 'videos' AND tc.constraint_type = 'FOREIGN KEY'`,
    );
    expect(result).toEqual([
      { column_name: 'channel_id', foreign_table: 'channels' },
    ]);
  });

  it('INF-03 reverting removes the videos table and keeps the others', async () => {
    await dataSource.undoLastMigration();

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    expect(result.map((r) => r.table_name)).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
    ]);
  });

  it('should revert the previous migration and remove token tables', async () => {
    await dataSource.undoLastMigration();

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [['refresh_tokens', 'verification_tokens']],
    );
    expect(result).toHaveLength(0);
  });
});
