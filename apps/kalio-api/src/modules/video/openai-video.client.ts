/** Minimal client for the two OpenAI endpoints video watching needs: Files and Responses (`video_read`). */

export const OPENAI_VIDEO_MODEL = 'gpt-6.3-astra';
const OPENAI_API = 'https://api.openai.com/v1';
const MAX_OUTPUT_TOKENS = 6000;
/** Safety net for a file we could not delete ourselves (the API minimum). */
const FILE_TTL_SECONDS = 3600;

export interface VideoUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

interface ResponsesPayload {
  status?: string;
  error?: { message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string; refusal?: string }> }>;
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
}

function redact(message: string): string {
  return message.replace(/sk-[A-Za-z0-9_*.-]+/g, 'sk-[redacted]').slice(0, 500);
}

function errorDetail(body: string): string {
  try {
    return (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? body;
  } catch {
    // Not JSON (for example a proxy error page): the raw text is the best description there is.
    return body;
  }
}

async function request<T>(apiKey: string, path: string, init: RequestInit, step: string): Promise<T> {
  const response = await fetch(`${OPENAI_API}${path}`, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI ${step} failed (HTTP ${response.status}): ${redact(errorDetail(body) || response.statusText)}`);
  }
  return await response.json() as T;
}

export async function uploadVideo(
  apiKey: string, bytes: Buffer, fileName: string, mimeType: string, signal: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.append('purpose', 'user_data');
  form.append('expires_after[anchor]', 'created_at');
  form.append('expires_after[seconds]', String(FILE_TTL_SECONDS));
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeType }), fileName);
  const file = await request<{ id?: string }>(apiKey, '/files', { method: 'POST', body: form, signal }, 'video upload');
  if (!file.id) throw new Error('OpenAI video upload returned no file id');
  return file.id;
}

export async function deleteVideo(apiKey: string, fileId: string, signal: AbortSignal): Promise<void> {
  const result = await request<{ deleted?: boolean }>(
    apiKey, `/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', signal }, 'file deletion',
  );
  if (!result.deleted) throw new Error('OpenAI did not confirm the file deletion');
}

export async function askAboutVideo(
  apiKey: string, fileId: string, question: string, signal: AbortSignal,
): Promise<{ answer: string; usage: VideoUsage }> {
  const payload = await request<ResponsesPayload>(apiKey, '/responses', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OPENAI_VIDEO_MODEL,
      reasoning: { effort: 'low' },
      max_output_tokens: MAX_OUTPUT_TOKENS,
      store: false,
      tools: [{ type: 'video_read', execution: 'server' }],
      input: [{
        role: 'user',
        content: [
          { type: 'input_video_reference', execution: 'server', file_id: fileId },
          { type: 'input_text', text: question },
        ],
      }],
    }),
  }, 'video request');

  if (payload.status !== 'completed') {
    const reason = payload.incomplete_details?.reason ?? payload.error?.message;
    throw new Error(`OpenAI video request ended with status "${payload.status ?? 'unknown'}"${reason ? `: ${redact(reason)}` : ''}`);
  }

  const parts = (payload.output ?? []).filter((item) => item.type === 'message').flatMap((item) => item.content ?? []);
  const answer = parts.filter((part) => part.type === 'output_text').map((part) => part.text ?? '').join('').trim();
  if (!answer) {
    const refusal = parts.find((part) => part.type === 'refusal')?.refusal;
    throw new Error(refusal ? `OpenAI refused the video request: ${redact(refusal)}` : 'OpenAI returned no answer text for the video');
  }

  return {
    answer,
    usage: {
      inputTokens: payload.usage?.input_tokens ?? 0,
      outputTokens: payload.usage?.output_tokens ?? 0,
      totalTokens: payload.usage?.total_tokens ?? 0,
    },
  };
}
