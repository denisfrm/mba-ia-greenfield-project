import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export function runFfmpeg(args: string[], extension: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'streamtube-media-'));
  try {
    const output = join(dir, `output.${extension}`);
    execFileSync('ffmpeg', ['-v', 'error', ...args, output]);
    return readFileSync(output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const testVideo = (seconds: number) =>
  `-f lavfi -i testsrc2=s=640x360:d=${seconds}`.split(' ');
const testAudio = (seconds: number) =>
  `-f lavfi -i sine=d=${seconds}`.split(' ');

/** H.264 and AAC, 640x360. */
export function createMp4(seconds = 2): Buffer {
  return runFfmpeg(
    [
      ...testVideo(seconds),
      ...testAudio(seconds),
      ...'-c:v libx264 -pix_fmt yuv420p -c:a aac -shortest'.split(' '),
    ],
    'mp4',
  );
}

/** Audio only. */
export function createAudio(): Buffer {
  return runFfmpeg([...testAudio(1), '-c:a', 'aac'], 'mp4');
}

/** Audio whose only video stream is a cover picture. */
export function createAudioWithCover(): Buffer {
  return runFfmpeg(
    [
      ...testAudio(2),
      ...testVideo(1),
      ...'-map 0:a -map 1:v -frames:v 1 -c:v mjpeg -c:a aac'.split(' '),
      ...'-pix_fmt yuvj420p -disposition:v:0 attached_pic'.split(' '),
    ],
    'mp4',
  );
}

/** As browsers record it: the header has no duration. */
export function createLiveWebm(): Buffer {
  return runFfmpeg(
    [...testVideo(1), '-c:v', 'libvpx', '-live', '1', '-f', 'webm'],
    'webm',
  );
}

export function createAvi(): Buffer {
  return runFfmpeg([...testVideo(1), '-c:v', 'mpeg4'], 'avi');
}

/** VP8 with no audio, 640x360. */
export function createWebm(seconds = 2): Buffer {
  return runFfmpeg([...testVideo(seconds), '-c:v', 'libvpx'], 'webm');
}
