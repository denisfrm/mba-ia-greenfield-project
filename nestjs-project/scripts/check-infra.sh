#!/usr/bin/env bash
# Starts the stack and proves INF-01: storage, queue and worker run beside the
# API, and both buckets exist and are private.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "FAIL INF-01 $1"; exit 1; }

docker compose up -d

running=$(docker compose ps --services --status running)
for service in nestjs-api db mailpit minio redis video-worker; do
  grep -qx "$service" <<<"$running" || fail "$service is not running"
done

[ "$(docker inspect -f '{{.State.ExitCode}}' "$(docker compose ps -aq minio-init)")" = 0 ] ||
  fail 'the buckets were not created'

for bucket in videos thumbnails; do
  # 403 means the bucket exists and refuses anonymous access; 404 means it is absent.
  status=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:9000/$bucket/")
  [ "$status" = 403 ] || fail "bucket $bucket answered $status to an anonymous request"
done

workers=0
for _ in $(seq 30); do
  workers=$(docker compose exec -T nestjs-api node -r dotenv/config -e '
    const { Queue } = require("bullmq");
    const { REDIS_HOST: host, REDIS_PORT: port, QUEUE_PREFIX: prefix } = process.env;
    const queue = new Queue("video-processing", { connection: { host, port }, prefix });
    queue.getWorkersCount().then((count) => { console.log(count); return queue.close(); });
  ' | tail -1)
  [ "$workers" -ge 1 ] && break
  sleep 2
done
[ "$workers" -ge 1 ] || fail 'no worker is consuming the queue'

echo "ok INF-01 storage, queue and worker start with the API, and both buckets are private"
