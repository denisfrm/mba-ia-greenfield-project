// Runs before dotenv, which never overrides a variable that is already set.
// Tests must not share data with the development API and worker.
process.env.DB_NAME = 'streamtube_test';
process.env.QUEUE_PREFIX = 'test';
process.env.S3_VIDEOS_BUCKET = 'videos-test';
process.env.S3_THUMBNAILS_BUCKET = 'thumbnails-test';
// Tests follow signed URLs from inside a container, where the address
// published on the host does not reach storage.
process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';
