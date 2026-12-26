export const MAX_VIDEO_SIZE_BYTES = 10_737_418_240;
export const PART_SIZE_BYTES = 67_108_864;
export const MAX_PART_COUNT = MAX_VIDEO_SIZE_BYTES / PART_SIZE_BYTES;

export const MAX_TITLE_LENGTH = 100;
export const MAX_FILENAME_LENGTH = 255;
export const ACCEPTED_CONTENT_TYPES = ['video/mp4', 'video/webm'] as const;

export const PUBLIC_ID_BYTES = 8;
export const MAX_PUBLIC_ID_ATTEMPTS = 5;

export const MAX_PROCESSING_ATTEMPTS = 3;
export const FIRST_RETRY_DELAY_MS = 30_000;
export const ENQUEUE_TIMEOUT_MS = 5_000;
/** Longer than any run, so an older claim belongs to a worker that died. */
export const CLAIM_LEASE_MINUTES = 6;

/** Time a video in `processing` may be without a job before it counts as lost. */
export const STALLED_AFTER_SECONDS = 60;

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';
