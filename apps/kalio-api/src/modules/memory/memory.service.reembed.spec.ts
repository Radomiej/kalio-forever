import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as schema from '../../database/schema';
import { DrizzleService } from '../../database/drizzle.service';
import { AppSettingsService } from '../../database/app-settings.service';
import { EmbeddingCredentialsService } from './embedding-credentials.service';
import { EmbeddingService } from './embedding.service';
import { MemoryService } from './memory.service';
import { VectorStoreService } from './vector-store.service';
import type { WebSearchChunk } from './web-search-chunking';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeMemoryService() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS embedding_credentials (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      api_key TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      dimensions INTEGER NOT NULL DEFAULT 1536,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const db = drizzle(sqlite, { schema });
  const drizzleSvc = new DrizzleService(null as never);
  (drizzleSvc as unknown as { db: typeof db }).db = db;

  const appSettings = new AppSettingsService(drizzleSvc);
  const embeddingCredentials = new EmbeddingCredentialsService(drizzleSvc, appSettings);
  const memoryPath = fs.mkdtempSync(path.join(os.tmpdir(), 'kalio-memory-test-'));
  const config = { get: (key: string, def = '') => ({ MEMORY_DB_PATH: memoryPath }[key] ?? def) } as unknown as ConfigService;

  const embedBatch = vi.fn(async (texts: string[]) => texts.map((text) => Array<number>(384).fill(text.length)));
  const embedOne = vi.fn(async (text: string) => Array<number>(384).fill(text.length));
  const embeddingService = {
    getDimensions: () => 384,
    getStatus: vi.fn(() => ({ configured: true })),
    getProfileId: vi.fn(() => 'local-transformers-xenova-multilingual-e5-small-384-auto'),
    getModelName: vi.fn(async () => 'Xenova/multilingual-e5-small'),
    embedBatch,
    embedOne,
    captureSpace: () => ({ id: embeddingService.getProfileId(), provider: 'local-transformers', model: 'Xenova/multilingual-e5-small',
      modelRevision: '', dimensions: embeddingService.getDimensions(), promptVersion: 'raw-v1' }),
    embedPinned: (_space: unknown, texts: string[], purpose = 'document') => purpose === 'query'
      ? Promise.all(texts.map(text => embedOne(text))) : embedBatch(texts),
  } as unknown as EmbeddingService;

  const memoryService = new MemoryService(config, appSettings, embeddingService);
  return { memoryService, embeddingService, embedBatch, memoryPath };
}

function makeWebChunks(query = 'local embeddings'): WebSearchChunk[] {
  return [
    {
      content: 'Alpha paragraph cites [1].',
      citationUrls: ['https://example.com/alpha'],
      blockType: 'paragraph',
      headingPath: ['Overview'],
      webResultId: 'web-result-1',
      blockIndex: 0,
      query,
      provider: 'perplexity',
      model: 'sonar',
    },
    {
      content: '- Bullet one [2]\n- Bullet two [2]',
      citationUrls: ['https://example.com/beta'],
      blockType: 'list',
      headingPath: ['Overview'],
      webResultId: 'web-result-1',
      blockIndex: 1,
      query,
      provider: 'perplexity',
      model: 'sonar',
    },
  ];
}

describe('MemoryService reembedPersona', () => {
  it('partitions conversation and memory while aggregating FTS, and deletes from both', async () => {
    const { memoryService, embeddingService, memoryPath } = makeMemoryService();
    await memoryService.ingest('boron memory', 'partition');
    await memoryService.ingestConversation([{ role: 'user', content: 'boron conversation' }], 'partition');
    const profile = embeddingService.getProfileId();
    expect(fs.existsSync(path.join(memoryPath, `partition.${profile}.memory.db`))).toBe(true);
    expect(fs.existsSync(path.join(memoryPath, `partition.${profile}.conversation.db`))).toBe(true);
    expect(memoryService.count('partition')).toBe(2);
    expect(memoryService.searchFTS('boron', 'partition')).toHaveLength(2);
    expect(await memoryService.search('boron', 'partition')).toHaveLength(2);
    expect(await memoryService.hybridSearch('boron', 'partition')).toHaveLength(2);
    expect(memoryService.getSummary([{ id: 'partition', name: 'Partition' }]).totalCount).toBe(2);
    const conversation = memoryService.getAll('partition').find(entry => entry.metadata.source === 'conversation')!;
    expect(memoryService.delete(conversation.id, 'partition')).toBe(true);
    expect(memoryService.count('partition')).toBe(1);
    memoryService.deleteAll('partition');
    expect(memoryService.count('partition')).toBe(0);
    memoryService.onModuleDestroy();
  });
  it('deletes from the files of every embedding model, so a re-index brings nothing back', async () => {
    const { memoryService, memoryPath } = makeMemoryService();
    const other = path.join(memoryPath, 'p.ollama-other.memory.db');
    const stored = new VectorStoreService(other, 7);
    for (const id of ['gone', 'kept']) stored.insert(id, Array<number>(7).fill(1), `${id} text`, {}, 'other');
    stored.close();
    const legacy = new Database(path.join(memoryPath, 'p.db'));
    legacy.exec("CREATE TABLE memories (id TEXT, content TEXT, metadata TEXT, created_at INTEGER); INSERT INTO memories VALUES ('gone', 'legacy text', '{}', 1)");
    legacy.close();
    const neighbour = new VectorStoreService(path.join(memoryPath, 'p2.ollama-other.memory.db'), 7);
    neighbour.insert('gone', Array<number>(7).fill(1), 'of another persona', {}, 'other');
    neighbour.close();
    expect(await memoryService.reembedPersona('p')).toMatchObject({ count: 2 });

    expect(memoryService.delete('gone', 'p')).toBe(true);
    expect(memoryService.delete('gone', 'p')).toBe(false);
    expect(await memoryService.reembedPersona('p')).toMatchObject({ count: 1 });
    expect(memoryService.getAll('p').map(entry => entry.id)).toEqual(['kept']);
    expect(await memoryService.search('kept', 'p')).toHaveLength(1);

    memoryService.deleteAll('p');
    expect(await memoryService.reembedPersona('p')).toMatchObject({ count: 0 });
    expect(await memoryService.reembedPersona('p2')).toMatchObject({ count: 1 });
    memoryService.onModuleDestroy();
  });

  it('keeps an entry visible when a file of another model cannot be changed, so the delete can be repeated', async () => {
    const { memoryService, memoryPath } = makeMemoryService();
    await memoryService.ingest('still here', 'p');
    const [entry] = memoryService.getAll('p');
    const broken = path.join(memoryPath, 'p.ollama-other.memory.db');
    fs.writeFileSync(broken, 'not a database, but long enough to be read as a header of one');
    expect(() => memoryService.delete(entry!.id, 'p')).toThrow();
    expect(memoryService.getAll('p')).toHaveLength(1);
    fs.rmSync(broken);
    expect(memoryService.delete(entry!.id, 'p')).toBe(true);
    memoryService.onModuleDestroy();
  });

  it('reembeds old dimensions without modifying the mixed source and routes conversation metadata', async () => {
    const { memoryService, memoryPath, embeddingService } = makeMemoryService();
    const sourcePath = path.join(memoryPath, 'old.ollama-old-profile.db');
    const source = new VectorStoreService(sourcePath, 7);
    source.insert('m', Array<number>(7).fill(1), 'old memory', {}, 'old-model');
    source.insert('c', Array<number>(7).fill(2), 'old conversation', { source: 'conversation' }, 'old-model');
    source.close();
    const bytes = fs.readFileSync(sourcePath);
    expect(memoryService.count('old')).toBe(0);
    expect(await memoryService.reembedPersona('old')).toMatchObject({ count: 2 });
    expect(fs.readFileSync(sourcePath)).toEqual(bytes);
    const profile = embeddingService.getProfileId();
    for (const [kind, id] of [['memory', 'm'], ['conversation', 'c']]) {
      const target = new VectorStoreService(path.join(memoryPath, `old.${profile}.${kind}.db`), 384);
      expect(target.getAll().map(entry => entry.id)).toEqual([id]);
      target.close();
    }
    memoryService.onModuleDestroy();
  });

  it('does not create a target or write vectors after pinned embedding rejects a reload', async () => {
    const { memoryService, embeddingService, memoryPath } = makeMemoryService();
    vi.spyOn(embeddingService, 'embedPinned').mockRejectedValue(new Error('EMBEDDING_SPACE_CHANGED'));
    await expect(memoryService.ingest('memory', 'racing')).rejects.toThrow('EMBEDDING_SPACE_CHANGED');
    await expect(memoryService.ingestConversation([{ role: 'user', content: 'conversation' }], 'racing')).rejects.toThrow('EMBEDDING_SPACE_CHANGED');
    await expect(memoryService.ingestWebSearchResult(makeWebChunks())).rejects.toThrow('EMBEDDING_SPACE_CHANGED');
    expect(fs.readdirSync(memoryPath)).toEqual([]);
    memoryService.onModuleDestroy();
  });
  it('preserves partition kind rather than reclassifying new memory from source metadata', async () => {
    const { memoryService, embeddingService, memoryPath } = makeMemoryService();
    await memoryService.ingest('explicit memory kind', 'kind', { source: 'conversation' });
    vi.mocked(embeddingService.getProfileId).mockReturnValue('ollama-new-space');
    await memoryService.reembedPersona('kind');
    expect(memoryService.count('kind')).toBe(1);
    const target = new VectorStoreService(path.join(memoryPath, 'kind.ollama-new-space.memory.db'), 384);
    expect(target.count()).toBe(1);
    target.close();
    memoryService.onModuleDestroy();
  });

  it('keeps FTS and summary readable without invoking embeddings while provider is offline', async () => {
    const { memoryService, embeddingService } = makeMemoryService();
    await memoryService.ingest('offline keyword', 'offline');
    await memoryService.ingestConversation([{ role: 'user', content: 'offline conversation' }], 'offline');
    vi.mocked(embeddingService.getStatus).mockReturnValue({ configured: false } as ReturnType<EmbeddingService['getStatus']>);
    vi.spyOn(embeddingService, 'captureSpace').mockImplementation(() => { throw new Error('offline'); });
    expect(memoryService.searchFTS('offline', 'offline')).toHaveLength(2);
    expect(memoryService.getSummary([{ id: 'offline', name: 'Offline' }]).totalCount).toBe(2);
    memoryService.onModuleDestroy();
  });

  it('reembeds web metadata from a different vector dimension without changing its source', async () => {
    const { memoryService, memoryPath } = makeMemoryService();
    const sourcePath = path.join(memoryPath, 'ollama-old-web', 'web-results.db');
    const source = new VectorStoreService(sourcePath, 7);
    source.insert('web-old', Array<number>(7).fill(1), 'old web keyword', { namespace: 'web_search' }, 'old');
    source.close();
    const bytes = fs.readFileSync(sourcePath);
    expect(await memoryService.reembedAll()).toMatchObject({ personas: 0, count: 1 });
    expect(fs.readFileSync(sourcePath)).toEqual(bytes);
    expect(memoryService.getAllWebResults()).toHaveLength(1);
    memoryService.onModuleDestroy();
  });
  it('re-embeds stored chunks with the current model', async () => {
    const { memoryService, embeddingService, embedBatch } = makeMemoryService();

    await memoryService.ingest('First chunk. Second chunk.', 'persona-a');
    const before = memoryService.getAll('persona-a');

    const result = await memoryService.reembedPersona('persona-a');
    const after = memoryService.getAll('persona-a');

    expect(result.count).toBe(before.length);
    expect(result.model).toBe('Xenova/multilingual-e5-small');
    expect(embedBatch).toHaveBeenCalledTimes(2);
    expect(embedBatch.mock.calls[1]?.[0]).toEqual(before.map((entry) => entry.content));
    expect(after).toHaveLength(before.length);
  });

  it('returns zero count when persona has no memories', async () => {
    const { memoryService } = makeMemoryService();
    const result = await memoryService.reembedPersona('empty-persona');

    expect(result.count).toBe(0);
  });

  it('keeps memories isolated per active embedding profile', async () => {
    const { memoryService, embeddingService } = makeMemoryService();
    const getProfileId = vi.mocked(embeddingService.getProfileId);

    await memoryService.ingest('First model memory.', 'persona-profile');
    expect(memoryService.getAll('persona-profile')).toHaveLength(1);

    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-cpu');
    expect(memoryService.getAll('persona-profile')).toHaveLength(0);

    await memoryService.ingest('Second model memory.', 'persona-profile');
    expect(memoryService.getAll('persona-profile')).toHaveLength(1);

    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-auto');
    expect(memoryService.getAll('persona-profile')).toHaveLength(1);
  });

  it('rebuilds the active profile from memories stored in previous profiles', async () => {
    const { memoryService, embeddingService } = makeMemoryService();
    const getProfileId = vi.mocked(embeddingService.getProfileId);

    await memoryService.ingest('Old profile memory.', 'persona-profile');
    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-cpu');

    const result = await memoryService.reembedPersona('persona-profile');

    expect(result.count).toBe(1);
    expect(memoryService.getAll('persona-profile')).toHaveLength(1);
  });

  it('rebuilds the active profile from legacy persona databases', async () => {
    const { memoryService, memoryPath, embedBatch } = makeMemoryService();
    const legacyStore = new VectorStoreService(path.join(memoryPath, 'legacy-persona.db'), 384);
    legacyStore.insert('legacy-1', Array<number>(384).fill(1), 'Legacy memory.', { source: 'legacy' }, 'legacy-model');
    legacyStore.close();

    const result = await memoryService.reembedPersona('legacy-persona');

    expect(result.count).toBe(1);
    expect(embedBatch).toHaveBeenCalledWith(['Legacy memory.']);
    expect(memoryService.getAll('legacy-persona')).toHaveLength(1);
  });

  it('rebuilds all indexed personas into the active profile', async () => {
    const { memoryService, embeddingService } = makeMemoryService();
    const getProfileId = vi.mocked(embeddingService.getProfileId);

    await memoryService.ingest('Persona A memory.', 'persona-a');
    await memoryService.ingest('Persona B memory.', 'persona-b');
    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-cpu');

    const result = await memoryService.reembedAll();

    expect(result.personas).toBe(2);
    expect(result.count).toBe(2);
    expect(memoryService.getAll('persona-a')).toHaveLength(1);
    expect(memoryService.getAll('persona-b')).toHaveLength(1);
  });

  it('includes legacy persona databases when listing indexed personas for reindex all', async () => {
    const { memoryService, memoryPath } = makeMemoryService();
    const legacyStore = new VectorStoreService(path.join(memoryPath, 'legacy-all.db'), 384);
    legacyStore.insert('legacy-all-1', Array<number>(384).fill(1), 'Legacy all memory.', {}, 'legacy-model');
    legacyStore.close();

    const result = await memoryService.reembedAll();

    expect(result.personas).toBe(1);
    expect(result.count).toBe(1);
    expect(memoryService.getAll('legacy-all')).toHaveLength(1);
  });

  it('uses vector and FTS/BM25 when searching persona memory through hybrid search', async () => {
    const { memoryService } = makeMemoryService();
    const searchVector = vi.spyOn(VectorStoreService.prototype, 'search');
    const searchFts = vi.spyOn(VectorStoreService.prototype, 'searchFTS');

    await memoryService.ingest('Persona memory mentions boron carbide.', 'persona-a');
    await memoryService.hybridSearch('boron carbide', 'persona-a');

    expect(searchVector).toHaveBeenCalledWith(expect.any(Array), expect.any(Number));
    expect(searchFts).toHaveBeenCalledWith('boron carbide', expect.any(Number));
  });

  it('stores web search results in a dedicated web-results.db for the active profile', async () => {
    const { memoryService, memoryPath } = makeMemoryService();

    await memoryService.ingestWebSearchResult(makeWebChunks());

    const results = await memoryService.searchWebResults('local embeddings');

    expect(results).toHaveLength(2);
    expect(results[0]?.metadata).toMatchObject({
      namespace: 'web_search',
      chunk_version: 'v2',
      web_result_id: 'web-result-1',
    });
    expect(results[0]?.metadata['citation_urls_json']).toContain('https://example.com/');
    expect(fs.existsSync(path.join(
      memoryPath,
      'local-transformers-xenova-multilingual-e5-small-384-auto',
      'web-results.db',
    ))).toBe(true);
  });

  it('uses vector and FTS/BM25 when searching the dedicated web-results index', async () => {
    const { memoryService } = makeMemoryService();
    const searchVector = vi.spyOn(VectorStoreService.prototype, 'search');
    const searchFts = vi.spyOn(VectorStoreService.prototype, 'searchFTS');

    await memoryService.ingestWebSearchResult(makeWebChunks('tungsten carbide'));
    await memoryService.searchWebResults('tungsten carbide');

    expect(searchVector).toHaveBeenCalledWith(expect.any(Array), expect.any(Number));
    expect(searchFts).toHaveBeenCalledWith('tungsten carbide', expect.any(Number));
  });

  it('rebuilds web search results into the active profile dedicated DB', async () => {
    const { memoryService, embeddingService, memoryPath } = makeMemoryService();
    const getProfileId = vi.mocked(embeddingService.getProfileId);

    await memoryService.ingestWebSearchResult(makeWebChunks('old web result'));
    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-cpu');

    const result = await memoryService.reembedAll();
    const results = await memoryService.searchWebResults('old web result');

    expect(result.count).toBe(2);
    expect(results).toHaveLength(2);
    expect(fs.existsSync(path.join(
      memoryPath,
      'local-transformers-xenova-multilingual-e5-small-384-cpu',
      'web-results.db',
    ))).toBe(true);
  });

  it('does not ingest or search vectors when embeddings are disabled', async () => {
    const { memoryService, embeddingService } = makeMemoryService();
    vi.mocked(embeddingService.getStatus).mockReturnValue({ configured: false } as ReturnType<EmbeddingService['getStatus']>);

    await expect(memoryService.ingest('Disabled memory.', 'persona-disabled')).resolves.toEqual({ ids: [], count: 0 });
    await expect(memoryService.ingestWebSearchResult(makeWebChunks('disabled web result'))).resolves.toEqual({ ids: [], count: 0 });
    await expect(memoryService.search('anything', 'persona-disabled')).resolves.toEqual([]);
    await expect(memoryService.hybridSearch('anything', 'persona-disabled')).resolves.toEqual([]);
    await expect(memoryService.searchWebResults('anything')).resolves.toEqual([]);
  });

  it('deletes the active profile web-results.db file and recreates it on the next ingest', async () => {
    const { memoryService, memoryPath } = makeMemoryService();
    const dbPath = path.join(
      memoryPath,
      'local-transformers-xenova-multilingual-e5-small-384-auto',
      'web-results.db',
    );

    await memoryService.ingestWebSearchResult(makeWebChunks('wipe me'));
    expect(fs.existsSync(dbPath)).toBe(true);

    const removedPath = memoryService.deleteWebResultsDbFile();
    expect(removedPath).toBe(dbPath);
    expect(fs.existsSync(dbPath)).toBe(false);

    await memoryService.ingestWebSearchResult(makeWebChunks('after wipe'));
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(await memoryService.searchWebResults('after wipe')).toHaveLength(2);
  });

  it('clears the files of earlier profiles and the legacy file too', async () => {
    const { memoryService, embeddingService, memoryPath } = makeMemoryService();
    const getProfileId = vi.mocked(embeddingService.getProfileId);

    await memoryService.ingest('Auto profile memory.', 'persona-delete');
    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-cpu');
    await memoryService.ingest('CPU profile memory.', 'persona-delete');

    const legacyStore = new VectorStoreService(path.join(memoryPath, 'persona-delete.db'), 384);
    legacyStore.insert('legacy-delete-1', Array<number>(384).fill(1), 'Legacy delete memory.', {}, 'legacy-model');
    legacyStore.close();

    memoryService.deleteAll('persona-delete');

    expect(memoryService.getAll('persona-delete')).toHaveLength(0);
    getProfileId.mockReturnValue('local-transformers-xenova-multilingual-e5-small-384-auto');
    expect(memoryService.getAll('persona-delete')).toHaveLength(0);

    const legacyCheck = new VectorStoreService(path.join(memoryPath, 'persona-delete.db'), 384);
    expect(legacyCheck.count()).toBe(0);
    legacyCheck.close();
  });
});
