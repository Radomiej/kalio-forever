import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RAAppGroup, RAAppSummary } from '@kalio/types';

const { axiosCreate, mockGet, mockPost, mockDelete } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  mockDelete: vi.fn(),
  axiosCreate: vi.fn(() => ({
    get: mockGet,
    post: mockPost,
    delete: mockDelete,
    defaults: {
      baseURL: '',
      headers: { 'Content-Type': 'application/json' },
    },
  })),
}));

vi.mock('axios', () => ({
  default: {
    create: axiosCreate,
  },
}));

import {
  apiClient,
  approveRAAppDraft,
  deleteRAAppGroup,
  discardRAAppDraft,
  getApiBaseUrl,
  getRAAppGroups,
  getRAApps,
  getRAAppGroupDownloadUrl,
  getSessionVfsServeUrl,
  resolveToolImageSrc,
  rollbackRAApp,
  uploadRAApp,
} from './apiClient';

type ApiClientWithDefaults = typeof apiClient & {
  defaults?: {
    baseURL?: string;
    headers?: unknown;
  };
};

function setApiClientDefaults(baseURL: string) {
  (apiClient as unknown as ApiClientWithDefaults).defaults = {
    baseURL,
    headers: { 'Content-Type': 'application/json' },
  } as ApiClientWithDefaults['defaults'];
}

describe('apiClient helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setApiClientDefaults('');
  });

  it('creates the shared axios client with JSON defaults', async () => {
    vi.resetModules();

    const module = await import('./apiClient');

    expect(axiosCreate).toHaveBeenCalledWith({
      baseURL: expect.any(String),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(module.apiClient).toBeDefined();
  });

  it('prefers the official fixed-port backend over stale build-time API env', async () => {
    vi.resetModules();
    axiosCreate.mockClear();
    vi.doMock('./backendOrigin', () => ({
      resolvePairedBackendOrigin: () => 'http://127.0.0.1:3316',
    }));

    try {
      await import('./apiClient');
    } finally {
      vi.doUnmock('./backendOrigin');
    }

    expect(axiosCreate).toHaveBeenCalledWith({
      baseURL: 'http://127.0.0.1:3316',
      headers: { 'Content-Type': 'application/json' },
    });
  });

  it('uses injected runtime config on random-port builds when no fixed port mapping exists', async () => {
    vi.resetModules();
    axiosCreate.mockClear();
    window.__KALIO_RUNTIME_CONFIG__ = {
      apiUrl: 'http://127.0.0.1:59756',
    };

    try {
      await import('./apiClient');
    } finally {
      delete window.__KALIO_RUNTIME_CONFIG__;
    }

    expect(axiosCreate).toHaveBeenCalledWith({
      baseURL: 'http://127.0.0.1:59756',
      headers: { 'Content-Type': 'application/json' },
    });
  });

  it('fetches RA-App summaries and groups through the shared client', async () => {
    const apps: RAAppSummary[] = [{
      id: 'app-1',
      name: 'App One',
      description: '',
      version: '1.0.0',
      tags: [],
      expose_as_tool: false,
      tool_description: '',
      source: 'core',
      createdAt: 1,
      updatedAt: 1,
    }];
    const groups: RAAppGroup[] = [{
      slug: 'app-1',
      name: 'App One',
      source: 'core',
      current: {
        version: '1.0.0',
        status: 'current',
        zipPath: '/tmp/app-1.zip',
        createdAt: 1,
        meta: { id: 'app-1', name: 'App One', version: '1.0.0' },
      },
      history: [],
    }];

    mockGet
      .mockResolvedValueOnce({ data: apps })
      .mockResolvedValueOnce({ data: groups });

    await expect(getRAApps()).resolves.toEqual(apps);
    await expect(getRAAppGroups()).resolves.toEqual(groups);

    expect(mockGet).toHaveBeenNthCalledWith(1, '/api/ra-apps');
    expect(mockGet).toHaveBeenNthCalledWith(2, '/api/ra-apps/groups');
  });

  it('uploads a RA-App as multipart form data', async () => {
    const summary: RAAppSummary = {
      id: 'uploaded-app',
      name: 'Uploaded App',
      description: '',
      version: '1.0.0',
      tags: [],
      expose_as_tool: false,
      tool_description: '',
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    };
    mockPost.mockResolvedValue({ data: summary });

    const file = new File(['zip'], 'app.zip', { type: 'application/zip' });
    const result = await uploadRAApp(file);

    expect(result).toEqual(summary);
    expect(mockPost).toHaveBeenCalledWith(
      '/api/ra-apps/upload',
      expect.any(FormData),
      { headers: { 'Content-Type': 'multipart/form-data' } },
    );

    const sentFormData = mockPost.mock.calls[0]?.[1];
    expect(sentFormData).toBeInstanceOf(FormData);
    expect((sentFormData as FormData).get('file')).toBe(file);
  });

  it('posts approve, discard, rollback, and delete requests to the correct endpoints', async () => {
    const group: RAAppGroup = {
      slug: 'cats-suite',
      name: 'Cats Suite',
      source: 'user',
      current: {
        version: '2.0.0',
        status: 'current',
        zipPath: '/tmp/cats-suite.zip',
        createdAt: 1,
        meta: { id: 'cats-suite', name: 'Cats Suite', version: '2.0.0' },
      },
      history: [],
    };
    mockPost.mockResolvedValue({ data: group });
    mockDelete.mockResolvedValue({});

    await expect(approveRAAppDraft('cats-suite', 'major')).resolves.toEqual(group);
    await expect(discardRAAppDraft('cats-suite')).resolves.toEqual(group);
    await expect(rollbackRAApp('cats-suite', '1.5.0')).resolves.toEqual(group);
    await expect(deleteRAAppGroup('cats-suite')).resolves.toBeUndefined();

    expect(mockPost).toHaveBeenNthCalledWith(1, '/api/ra-apps/groups/cats-suite/approve', { bumpType: 'major' });
    expect(mockPost).toHaveBeenNthCalledWith(2, '/api/ra-apps/groups/cats-suite/discard-draft');
    expect(mockPost).toHaveBeenNthCalledWith(3, '/api/ra-apps/groups/cats-suite/rollback/1.5.0');
    expect(mockDelete).toHaveBeenCalledWith('/api/ra-apps/groups/cats-suite');
  });

  it('exports the configured shared client instance', () => {
    expect(apiClient).toBeDefined();
  });

  it('resolves absolute helper urls against the current browser origin for relative api base urls', () => {
    expect(getApiBaseUrl()).toBe(window.location.origin);
    expect(getSessionVfsServeUrl('session-1', 'drafts/index.html')).toBe(
      `${window.location.origin}/api/sessions/session-1/vfs/serve-path/drafts/index.html`,
    );
    expect(getRAAppGroupDownloadUrl('cats-suite', '1.0.0')).toBe(
      `${window.location.origin}/api/ra-apps/groups/cats-suite/download/1.0.0`,
    );
  });

  it('resolves tool image sources: VFS serve references get the API base, legacy and absolute URLs pass, unsafe ones are refused (T-08)', () => {
    setApiClientDefaults('/backend');
    const serve = '/api/sessions/arch-run_1-frontend_2/vfs/serve?path=images%2Fm.png';
    expect(resolveToolImageSrc(serve)).toBe(`${window.location.origin}/backend${serve}`);
    expect(resolveToolImageSrc('data:image/png;base64,aGVsbG8=')).toBe('data:image/png;base64,aGVsbG8=');
    expect(resolveToolImageSrc('https://cdn.example/a.png')).toBe('https://cdn.example/a.png');
    for (const unsafe of ['//evil.example/a.png', '/api/sessions/../vfs/serve?path=x', 'javascript:alert(1)', 'data:text/html;base64,PGI+',
      '/api/sessions/a/vfs/download?path=x', '/\\evil.example/a.png', '[inline binary omitted; path=images/a.png]']) {
      expect(resolveToolImageSrc(unsafe)).toBeNull();
    }
  });

  it('preserves relative api base path prefixes in helper urls', () => {
    setApiClientDefaults('/backend');

    expect(getApiBaseUrl()).toBe(`${window.location.origin}/backend`);
    expect(getSessionVfsServeUrl('session-1', 'drafts/index.html')).toBe(
      `${window.location.origin}/backend/api/sessions/session-1/vfs/serve-path/drafts/index.html`,
    );
    expect(getRAAppGroupDownloadUrl('cats-suite', '1.0.0')).toBe(
      `${window.location.origin}/backend/api/ra-apps/groups/cats-suite/download/1.0.0`,
    );
  });
});
