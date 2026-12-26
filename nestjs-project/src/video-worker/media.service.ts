import { execFile } from 'child_process';
import { promisify } from 'util';
import { Injectable } from '@nestjs/common';
import { VideoErrorReason } from '../videos/entities/video.entity';
import { MediaCommandError, RejectedMediaError } from './media.errors';
import {
  ACCEPTED_DEMUXERS,
  ACCEPTED_PROTOCOLS,
  MEDIA_COMMAND_MAX_OUTPUT_BYTES,
  MEDIA_COMMAND_TIMEOUT_MS,
  THUMBNAIL_WIDTH,
} from './worker.constants';

const run = promisify(execFile);

const INVALID_FILE_MESSAGES =
  /Invalid data found when processing input|Format not on whitelist|File ended prematurely|error reading header|End of file/;
/** A dropped connection also reads as a damaged file, but says so first. */
const NETWORK_MESSAGES =
  /Stream ends prematurely|Server returned|Connection|timed out/i;

export interface MediaInfo {
  videoStreamIndex: number;
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  container: string;
}

interface ProbeStream {
  index: number;
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  disposition: { attached_pic: number };
}

interface ProbeOutput {
  streams: ProbeStream[];
  format: { format_name: string; duration?: string };
}

/** Runs FFmpeg over a URL, so a 10 GiB file is never copied to the worker. */
@Injectable()
export class MediaService {
  async probe(url: string): Promise<MediaInfo> {
    const output = await this.runCommand('ffprobe', [
      ...['-v', 'error'],
      ...['-of', 'json'],
      ...[
        '-show_entries',
        'format=format_name,duration:stream=index,codec_type,codec_name,width,height:stream_disposition=attached_pic',
      ],
      ...inputFrom(url),
    ]);
    const { streams, format } = JSON.parse(output.toString()) as ProbeOutput;

    // Cover art is stored as a video stream with a single picture.
    const video = streams.find(
      (stream) =>
        stream.codec_type === 'video' && !stream.disposition.attached_pic,
    );
    if (!video) throw new RejectedMediaError(VideoErrorReason.NO_VIDEO_STREAM);

    const durationSeconds = Number(format.duration);
    if (!(durationSeconds > 0)) {
      throw new RejectedMediaError(VideoErrorReason.DURATION_UNKNOWN);
    }
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    return {
      videoStreamIndex: video.index,
      durationSeconds,
      width: video.width!,
      height: video.height!,
      videoCodec: video.codec_name,
      audioCodec: audio?.codec_name ?? null,
      container: format.format_name.includes('webm') ? 'webm' : 'mp4',
    };
  }

  /** Returns a JPEG, or an empty buffer when there is no frame at that time. */
  async extractFrame(
    url: string,
    streamIndex: number,
    atSeconds: number,
  ): Promise<Buffer> {
    return this.runCommand('ffmpeg', [
      ...['-v', 'error'],
      ...['-ss', atSeconds.toFixed(3)],
      ...inputFrom(url),
      ...['-map', `0:${streamIndex}`],
      ...['-frames:v', '1'],
      ...['-vf', `scale=${THUMBNAIL_WIDTH}:-2`],
      ...['-f', 'image2pipe', '-c:v', 'mjpeg'],
      'pipe:1',
    ]);
  }

  private async runCommand(command: string, args: string[]): Promise<Buffer> {
    try {
      const { stdout, stderr } = await run(command, args, {
        encoding: 'buffer',
        timeout: MEDIA_COMMAND_TIMEOUT_MS,
        maxBuffer: MEDIA_COMMAND_MAX_OUTPUT_BYTES,
      });
      // FFmpeg may count a dropped connection as the end of the file.
      if (stdout.length === 0 && NETWORK_MESSAGES.test(stderr.toString())) {
        throw Object.assign(new Error(), { stderr });
      }
      return stdout;
    } catch (error) {
      const failure = error as { stderr?: Buffer; killed?: boolean };
      const stderr = String(failure.stderr ?? '');
      if (
        !failure.killed &&
        INVALID_FILE_MESSAGES.test(stderr) &&
        !NETWORK_MESSAGES.test(stderr)
      ) {
        throw new RejectedMediaError(VideoErrorReason.INVALID_FILE);
      }
      // The original error holds the signed URL, which must not reach the logs.
      const details = stderr.replace(/https?:\/\/\S+/g, '<url>').trim();
      throw new MediaCommandError(
        `${command} failed: ${details || 'no output, or timed out'}`,
      );
    }
  }
}

/** The whitelists stop a playlist from making FFmpeg open other addresses. */
function inputFrom(url: string): string[] {
  return [
    ...['-protocol_whitelist', ACCEPTED_PROTOCOLS],
    ...['-format_whitelist', ACCEPTED_DEMUXERS],
    ...['-i', url],
  ];
}
