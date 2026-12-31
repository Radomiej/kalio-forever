/** Mirrors apps/kalio-api/src/common/utils/video-files.util.ts; keep both in step. */
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const VIDEO_ACCEPT = '.mp4,.webm,.mov,video/mp4,video/webm,video/quicktime';

export const isVideoPath = (path: string) => /\.(mp4|webm|mov)$/i.test(path);
