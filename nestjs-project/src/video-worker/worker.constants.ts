export const MEDIA_COMMAND_TIMEOUT_MS = 60_000;
export const MEDIA_COMMAND_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
export const ACCEPTED_DEMUXERS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm';
export const ACCEPTED_PROTOCOLS = 'http,https,tcp,tls';

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_POSITION = 0.1;

/** Outlives the longest run, so a URL never expires halfway. */
export const INTERNAL_URL_TTL_SECONDS = 600;
export const PROCESSING_CONCURRENCY = 2;

export const VIDEO_MAINTENANCE_QUEUE = 'video-maintenance';
export const RECOVER_VIDEOS_JOB = 'recover-videos';
export const RECOVER_VIDEOS_INTERVAL_MS = 60_000;
export const CLEAN_UP_UPLOADS_JOB = 'clean-up-uploads';
export const CLEAN_UP_UPLOADS_INTERVAL_MS = 60 * 60_000;
/** Below the 10 days storage keeps unfinished uploads, set in compose.yaml. */
export const DRAFT_LIFETIME_DAYS = 7;
