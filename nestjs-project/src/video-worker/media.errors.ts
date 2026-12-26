import type { VideoErrorReason } from '../videos/entities/video.entity';

/** The file itself is the problem, so another attempt would end the same way. */
export class RejectedMediaError extends Error {
  constructor(readonly reason: VideoErrorReason) {
    super(`Media rejected: ${reason}`);
  }
}

/** FFmpeg failed for a cause that may not repeat. */
export class MediaCommandError extends Error {}
