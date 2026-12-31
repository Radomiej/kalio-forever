import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { VFSService } from '../vfs/vfs.service';
import type { OpenAiVideoKeyService } from './openai-video-key.service';
import { NO_OPENAI_KEY_MESSAGE, VideoService } from './video.service';

const KEY = 'sk-test-secret';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const completed = {
  status: 'completed',
  output: [
    { type: 'video_read_call' },
    { type: 'message', content: [{ type: 'output_text', text: 'A red flash and a buzz.' }] },
  ],
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
};

describe('VideoService', () => {
  const bytes = Buffer.from('film-bytes');
  const vfs = { fileSize: vi.fn(), readBinary: vi.fn() };
  const keys = { resolve: vi.fn() };
  const fetchMock = vi.fn<typeof fetch>();
  let responses: () => Promise<Response>;
  let deletion: () => Promise<Response>;
  let service: VideoService;

  const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`);
  const watch = (over: { path?: string; abortSignal?: AbortSignal } = {}) =>
    service.watch({ vfsSessionId: 'vfs-1', path: 'videos/film.mp4', question: 'What happens?', ...over });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vfs.fileSize.mockReset().mockReturnValue(bytes.length);
    vfs.readBinary.mockReset().mockReturnValue(bytes);
    keys.resolve.mockReset().mockResolvedValue(KEY);
    responses = async () => json(completed);
    deletion = async () => json({ deleted: true });
    fetchMock.mockReset().mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE') return deletion();
      if (String(url).endsWith('/files')) return json({ id: 'file-1' });
      return responses();
    });
    vi.stubGlobal('fetch', fetchMock);
    service = new VideoService(vfs as unknown as VFSService, keys as unknown as OpenAiVideoKeyService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const expectDeleted = () => expect(calls().at(-1)).toBe('DELETE https://api.openai.com/v1/files/file-1');

  it('uploads, asks with the video_read tool, deletes and returns only text and usage', async () => {
    const result = await watch();

    expect(result).toEqual({
      answer: 'A red flash and a buzz.',
      path: 'videos/film.mp4',
      model: 'gpt-6.3-astra',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
    expect(calls()).toEqual([
      'POST https://api.openai.com/v1/files',
      'POST https://api.openai.com/v1/responses',
      'DELETE https://api.openai.com/v1/files/file-1',
    ]);
    const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(form.get('purpose')).toBe('user_data');
    expect(form.get('expires_after[seconds]')).toBe('3600');
    expect((form.get('file') as File).name).toBe('film.mp4');
    expect((form.get('file') as File).type).toBe('video/mp4');
    expect(await (form.get('file') as File).text()).toBe('film-bytes');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      model: 'gpt-6.3-astra',
      reasoning: { effort: 'low' },
      max_output_tokens: 6000,
      store: false,
      tools: [{ type: 'video_read', execution: 'server' }],
      input: [{ role: 'user', content: [
        { type: 'input_video_reference', execution: 'server', file_id: 'file-1' },
        { type: 'input_text', text: 'What happens?' },
      ] }],
    });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('fails on an incomplete response and still deletes the upload', async () => {
    responses = async () => json({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });
    await expect(watch()).rejects.toThrow('status "incomplete": max_output_tokens');
    expectDeleted();
  });

  it('fails on an empty answer and still deletes the upload', async () => {
    responses = async () => json({ status: 'completed', output: [] });
    await expect(watch()).rejects.toThrow('no answer text');
    expectDeleted();
  });

  it('reports HTTP errors without echoing a key and deletes the upload', async () => {
    responses = async () => json({ error: { message: 'Incorrect API key provided: sk-abc***xyz' } }, 401);
    await expect(watch()).rejects.toThrow('video request failed (HTTP 401): Incorrect API key provided: sk-[redacted]');
    expectDeleted();
  });

  it('deletes the upload after the request is aborted', async () => {
    const controller = new AbortController();
    responses = async () => {
      controller.abort(new Error('stopped by user'));
      throw controller.signal.reason;
    };
    await expect(watch({ abortSignal: controller.signal })).rejects.toThrow('stopped by user');
    expectDeleted();
    expect(fetchMock.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(false);
  });

  it('does not ask the model when aborted during the upload, but deletes the file', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE') return deletion();
      controller.abort(new Error('stopped by user'));
      return json({ id: 'file-1' });
    });
    await expect(watch({ abortSignal: controller.signal })).rejects.toThrow('stopped by user');
    expect(calls()).toEqual(['POST https://api.openai.com/v1/files', 'DELETE https://api.openai.com/v1/files/file-1']);
  });

  it('says so in the result when the upload cannot be deleted', async () => {
    deletion = async () => json({ error: { message: 'boom' } }, 500);
    await expect(watch()).resolves.toMatchObject({ warning: expect.stringContaining('could not be deleted') });
  });

  it('says so in the error when both the request and the deletion fail', async () => {
    responses = async () => json({ status: 'failed', error: { message: 'bad video' } });
    deletion = async () => json({ deleted: false });
    await expect(watch()).rejects.toThrow(/status "failed": bad video\. The uploaded video could not be deleted/);
  });

  it('does not ask or delete when the upload itself fails', async () => {
    fetchMock.mockImplementation(async () => new Response('too big', { status: 413 }));
    await expect(watch()).rejects.toThrow('video upload failed (HTTP 413): too big');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('explains what to add when there is no OpenAI key', async () => {
    keys.resolve.mockResolvedValue(null);
    await expect(watch()).rejects.toThrow(NO_OPENAI_KEY_MESSAGE);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['videos/film.avi', 10, 'not a supported video'],
    ['videos/film.mp4', 0, 'empty'],
    ['videos/film.mp4', 101 * 1024 * 1024, 'too large: 101.0 MB, the limit is 100 MB'],
  ])('rejects %s of %i bytes before reading or uploading it', async (path, size, message) => {
    vfs.fileSize.mockReturnValue(size);
    await expect(watch({ path })).rejects.toThrow(message);
    expect(vfs.readBinary).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
