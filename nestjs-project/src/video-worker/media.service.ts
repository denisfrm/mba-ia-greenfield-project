import { execFile } from 'child_process';
import { promisify } from 'util';
import { Injectable } from '@nestjs/common';
import { MEDIA_COMMAND_TIMEOUT_MS, THUMBNAIL_WIDTH } from './worker.constants';

const run = promisify(execFile);
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export interface MediaInfo {
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  container: string;
}

interface ProbeOutput {
  streams: {
    codec_type: string;
    codec_name: string;
    width?: number;
    height?: number;
  }[];
  format: { format_name: string; duration?: string };
}

/** Runs FFmpeg over a URL, so a 10 GiB file is never copied to the worker. */
@Injectable()
export class MediaService {
  async probe(url: string): Promise<MediaInfo> {
    const { stdout } = await run(
      'ffprobe',
      [
        ...['-v', 'error'],
        ...['-of', 'json'],
        ...[
          '-show_entries',
          'format=format_name,duration:stream=codec_type,codec_name,width,height',
        ],
        url,
      ],
      { timeout: MEDIA_COMMAND_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES },
    );
    const { streams, format } = JSON.parse(stdout) as ProbeOutput;
    const video = streams.find((s) => s.codec_type === 'video')!;
    const audio = streams.find((s) => s.codec_type === 'audio');
    return {
      durationSeconds: Number(format.duration),
      width: video.width!,
      height: video.height!,
      videoCodec: video.codec_name,
      audioCodec: audio?.codec_name ?? null,
      container: format.format_name.includes('webm') ? 'webm' : 'mp4',
    };
  }

  /** Returns a JPEG, or an empty buffer when there is no frame at that time. */
  async extractFrame(url: string, atSeconds: number): Promise<Buffer> {
    const { stdout } = await run(
      'ffmpeg',
      [
        ...['-v', 'error'],
        ...['-ss', atSeconds.toFixed(3)],
        ...['-i', url],
        ...['-frames:v', '1'],
        ...['-vf', `scale=${THUMBNAIL_WIDTH}:-2`],
        ...['-f', 'image2pipe', '-c:v', 'mjpeg'],
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: MEDIA_COMMAND_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
      },
    );
    return stdout;
  }
}
