import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LocalEmbeddingConfig } from './embedding-credentials.service';
import { LocalEmbeddingInstallService } from './local-embedding-install.service';

/** Runs the real library offline: it answers a missing model with a raw TypeError about `tokenizer_class`. */
describe('LocalEmbeddingInstallService with the real library', () => {
  let cacheDir: string;
  const config = (model: string): LocalEmbeddingConfig => ({ enabled: true, model, dimensions: 384, backend: 'cpu', cacheDir });

  beforeEach(() => { cacheDir = mkdtempSync(join(tmpdir(), 'kalio-embedding-')); });
  afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

  it.each(['onnx-community/embeddinggemma-2-ONNX', 'Xenova/multilingual-e5-small', 'Xenova/multilingual-e5-base'])(
    'reports %s as not installed when it was never downloaded', async (model) => {
      expect(await new LocalEmbeddingInstallService().getAvailability(config(model)))
        .toMatchObject({ status: 'missing', installed: false, message: 'Model not installed yet.' });
    });

  it('still reports a damaged download as an error', async () => {
    const model = 'onnx-community/embeddinggemma-2-ONNX';
    mkdirSync(join(cacheDir, model), { recursive: true });
    writeFileSync(join(cacheDir, model, 'config.json'), '{}');
    expect(await new LocalEmbeddingInstallService().getAvailability(config(model))).toMatchObject({ status: 'error', installed: false });
  });
});
