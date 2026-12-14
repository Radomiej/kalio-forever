const MAX_DATA_URL_LENGTH = 7 * 1024 * 1024;

export function readImageDataUrl(url: string): { mimeType: string; data: string } | undefined {
  if (url.length > MAX_DATA_URL_LENGTH) return;
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (match) return { mimeType: match[1]!, data: match[2]! };
}

export function readToolImage(toolName: string, value: unknown) {
  if (!['image_view', 'image_generate', 'image_edit'].includes(toolName)) return;
  if (!value || typeof value !== 'object' || !('output_type' in value) || value.output_type !== 'image') return;
  const { image_url: imageUrl, ...metadata } = value as Record<string, unknown>;
  if (typeof imageUrl !== 'string') return;
  const image = readImageDataUrl(imageUrl);
  return { image, imageUrl, text: JSON.stringify({ ...metadata, ...(!image && {
    image_status: 'Image bytes are unavailable to the model. Use the saved file reference.',
  }) }) };
}

const NATIVE_IMAGE_TOOLS = new Set(['image_view', 'image_generate', 'image_edit']);
const SESSION_ID = '[A-Za-z0-9_-]+';
const SERVE_REFERENCE = new RegExp(`^/api/sessions/${SESSION_ID}/vfs/serve\\?path=[^#\\\\]*$`);
const LEGACY_DOWNLOAD = new RegExp(`^/api/sessions/(${SESSION_ID})/vfs/download\\?`);

export function isToolImageServeReference(url: string): boolean {
  return SERVE_REFERENCE.test(url);
}

/**
 * Bytes live only in the session VFS: before a native image tool result is persisted or emitted,
 * its data URL becomes a server-built `/vfs/serve` reference. Returns a clone; the live result
 * (read by MCP/Codex via readToolImage) keeps its bytes. See docs/spec/tool-image-references.md.
 */
export function toStoredToolImageData(toolName: string, data: unknown): unknown {
  if (!NATIVE_IMAGE_TOOLS.has(toolName) || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const record = data as Record<string, unknown>;
  const imageUrl = record['image_url'];
  if (record['output_type'] !== 'image' || typeof imageUrl !== 'string' || !imageUrl.startsWith('data:')) return data;
  const path = typeof record['path'] === 'string' ? record['path'] : '';
  const ownSession = typeof record['vfs_session_id'] === 'string' && new RegExp(`^${SESSION_ID}$`).test(record['vfs_session_id'])
    ? record['vfs_session_id'] : undefined;
  const downloadUrl = typeof record['download_url'] === 'string' ? record['download_url'] : '';
  const vfsSessionId = ownSession ?? LEGACY_DOWNLOAD.exec(downloadUrl)?.[1];
  const rest = { ...record };
  delete rest['serve_url'];
  return {
    ...rest,
    image_url: vfsSessionId && path
      ? `/api/sessions/${encodeURIComponent(vfsSessionId)}/vfs/serve?path=${encodeURIComponent(path)}`
      : `[inline binary omitted${path ? `; path=${path}` : ''}]`,
  };
}
