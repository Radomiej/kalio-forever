/** Video containers `video_watch` accepts. The web upload keeps a copy of these rules (ConversationFilesBar). */
export const VIDEO_MIME_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

export function videoMimeType(filePath: string): string | undefined {
  const dot = filePath.lastIndexOf('.');
  return dot < 0 ? undefined : VIDEO_MIME_TYPES[filePath.slice(dot).toLowerCase()];
}
