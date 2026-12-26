#!/usr/bin/env bash
# Sends one real 10 GiB video to the running stack, as a client would, while
# polling the API. Proves UP-02 at its upper bound and that the API stays free.
# Run on the host, with the API up. Deletes the account and the video it created.
set -euo pipefail
cd "$(dirname "$0")/.."

API=http://localhost:3000
SIZE=10737418240
PART=67108864
EMAIL="large-upload-$$@example.com"
PASSWORD=large-upload-check
WORK=$(mktemp -d)

fail() { echo "FAIL UP-02 $1"; exit 1; }
field() { sed -n "s/.*\"$1\":\"\\{0,1\\}\\([^\",}]*\\).*/\\1/p"; }
sql() { docker compose exec -T db psql -U streamtube -d streamtube -qAtc "$1"; }

cleanup() {
  [ -z "${POLL_PID:-}" ] || kill "$POLL_PID" 2>/dev/null || true
  local owned="channel_id IN (SELECT c.id FROM channels c JOIN users u ON u.id = c.user_id WHERE u.email = '$EMAIL')"
  local id
  id=$(sql "SELECT id FROM videos WHERE $owned" || true)
  if [ -n "$id" ]; then
    docker compose exec -T minio sh -c "
      mc alias set storage http://localhost:9000 streamtube streamtube &&
      mc rm --incomplete --recursive --force storage/videos/$id;
      mc rm --recursive --force storage/videos/$id;
      mc rm --force storage/thumbnails/$id.jpg" >/dev/null 2>&1 || true
  fi
  sql "DELETE FROM videos WHERE $owned;
       DELETE FROM channels WHERE user_id IN (SELECT id FROM users WHERE email = '$EMAIL');
       DELETE FROM verification_tokens WHERE user_id IN (SELECT id FROM users WHERE email = '$EMAIL');
       DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE email = '$EMAIL');
       DELETE FROM users WHERE email = '$EMAIL';" || true
  rm -rf "$WORK"
}
trap cleanup EXIT

curl -sf "$API" >/dev/null || fail "the API is not answering at $API"

# --- account
json=(-H 'Content-Type: application/json')
credentials="{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
curl -sf "${json[@]}" -d "$credentials" "$API/auth/register" >/dev/null || fail 'could not register'
sql "UPDATE users SET is_confirmed = true WHERE email = '$EMAIL'"
token=$(curl -sf "${json[@]}" -d "$credentials" "$API/auth/login" | field access_token)
[ -n "$token" ] || fail 'could not sign in'
auth=(-H "Authorization: Bearer $token")

# --- file: a short MP4 followed by one "free" box that fills it up to 10 GiB
docker compose exec -T nestjs-api sh -c '
  f=$(mktemp -u).mp4
  ffmpeg -v error -f lavfi -i testsrc2=s=640x360:d=5 -f lavfi -i sine=d=5 \
    -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest "$f" && cat "$f"; rm -f "$f"' >"$WORK/first"
video_size=$(stat -c %s "$WORK/first")
{
  printf '\x00\x00\x00\x01free'
  printf "$(printf '%016x' $((SIZE - video_size)) | sed 's/../\\x&/g')"
} >>"$WORK/first"
truncate -s $PART "$WORK/first" "$WORK/rest"

# --- poll the API during the whole upload and processing
(while :; do
  curl -s -o /dev/null -m 5 -w '%{http_code} %{time_total}\n' "$API" || true
  sleep 0.2
done) >"$WORK/poll" &
POLL_PID=$!

# --- upload
started=$SECONDS
id=$(curl -sf "${auth[@]}" "${json[@]}" "$API/videos" \
  -d "{\"filename\":\"large.mp4\",\"size_bytes\":$SIZE,\"content_type\":\"video/mp4\"}" | field id)
[ -n "$id" ] || fail 'could not start the upload'

curl -sf "${auth[@]}" "${json[@]}" "$API/videos/$id/upload/part-urls" \
  -d "{\"part_numbers\":[$(seq -s, 160)]}" | grep -o '"url":"[^"]*"' | cut -d'"' -f4 >"$WORK/urls"
[ "$(wc -l <"$WORK/urls")" = 160 ] || fail 'did not receive 160 part URLs'

curl -sf -o /dev/null -T "$WORK/first" "$(head -1 "$WORK/urls")" || fail 'part 1 was refused'
tail -n +2 "$WORK/urls" | xargs -P 4 -I{} curl -sf --retry 2 -o /dev/null -T "$WORK/rest" {} ||
  fail 'a part was refused'
uploaded=$((SECONDS - started))

curl -sf -m 60 -X POST "${auth[@]}" "$API/videos/$id/upload/complete" >/dev/null || fail 'could not complete the upload'

# --- processing
status=processing
for _ in $(seq 120); do
  video=$(curl -sf "${auth[@]}" "$API/videos/$id")
  status=$(field status <<<"$video")
  [ "$status" = processing ] || break
  sleep 1
done
[ "$status" = ready ] || fail "the video ended as $status: $video"
finished=$((SECONDS - started))
kill "$POLL_PID"; wait "$POLL_PID" 2>/dev/null || true; POLL_PID=

# --- the last bytes of the stored file come back as a range
location=$(curl -sf -o /dev/null -w '%{redirect_url}' "${auth[@]}" "$API/videos/$id/stream")
range=$(curl -s -o /dev/null -w '%{http_code} %{size_download}' -H "Range: bytes=$((SIZE - 1000))-" "$location")
[ "$range" = '206 1000' ] || fail "the range request answered: $range"

polls=$(wc -l <"$WORK/poll")
failed=$(grep -vc '^200 ' "$WORK/poll" || true)
slowest=$(cut -d' ' -f2 "$WORK/poll" | sort -n | tail -1)
[ "$polls" -gt 0 ] && [ "$failed" = 0 ] || fail "the API missed $failed of $polls requests"

echo "ok UP-02 10 GiB sent in ${uploaded}s and ready after ${finished}s; the API answered $polls of $polls requests, the slowest in ${slowest}s"
