import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import extractZip from 'extract-zip';
import yaml from 'js-yaml';
import type { RAAppBlock, RAAppResult } from '@kalio/types';
import { RA_APPS_DIRECTORY, openRuntimeDataDirectory } from '../../common/runtime-data-directory';
import { compileGui } from './gui/guiDslExpand';
import { GuiParseError } from './gui/guiDslParser';
import { validateInteractiveQA } from './qa-interactive-validation';
import {
  type LoadedRAApp,
  getRenderableScore,
  isDirectoryOrigin,
  isUnchangedLegacyShippedQA,
  keepPackagedQAPatch,
} from './raapp.service.helpers';
import {
  inspectRAAppZip,
  parseRAAppMeta,
  RAAPP_ZIP_LIMITS,
  RAAppPackageError,
} from './raapp-package-validation';

export {
  type LoadedRAApp,
  type RAAppMeta,
  type SaveGeneratedAppInput,
  deriveGeneratedAppName,
} from './raapp.service.helpers';

function getPackagedRAAppsPath(): string {
  return path.resolve(__dirname, '../../assets/ra-apps');
}

@Injectable()
export class RAAppService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RAAppService.name);
  private readonly loaded = new Map<string, LoadedRAApp>();
  private readonly coreDir: string;
  private readonly packagedCoreDir: string | null;
  private readonly userDir: string;

  constructor(private readonly config: ConfigService) {
    const configuredBase = this.config.get<string | undefined>('RA_APPS_PATH', undefined);
    const runtimeBase = openRuntimeDataDirectory(this.config, RA_APPS_DIRECTORY);

    if (configuredBase) {
      this.coreDir = path.resolve(runtimeBase, 'core');
      this.packagedCoreDir = null;
    } else {
      this.coreDir = path.resolve(runtimeBase, 'core');
      this.packagedCoreDir = path.resolve(getPackagedRAAppsPath(), 'core');
    }

    this.userDir = path.resolve(runtimeBase, 'user');
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.init();
  }

  async init(): Promise<void> {
    this.loaded.clear();
    await fs.mkdir(this.coreDir, { recursive: true });
    await fs.mkdir(this.userDir, { recursive: true });
    if (this.packagedCoreDir && path.resolve(this.packagedCoreDir) !== path.resolve(this.coreDir)) {
      await this.loadFromDir(this.packagedCoreDir, 'core');
    }
    await this.loadFromDir(this.coreDir, 'core');
    await this.loadFromDir(this.userDir, 'user');
  }

  private storeLoadedApp(app: LoadedRAApp): LoadedRAApp {
    const existing = this.loaded.get(app.id);
    if (!existing) {
      this.loaded.set(app.id, app);
      return app;
    }

    if (keepPackagedQAPatch(existing, app, this.packagedCoreDir)) {
      this.logger.log(`[RAAppService] Using packaged qa-interactive 1.1.1 over unchanged legacy core ${app.zipPath}; files preserved`);
      return existing;
    }

    const existingScore = getRenderableScore(existing);
    const incomingScore = getRenderableScore(app);

    if (incomingScore < existingScore) {
      this.logger.warn(
        `[RAAppService] Keeping existing RA-App ${app.id}; duplicate ${app.zipPath} is less renderable (${incomingScore} < ${existingScore})`,
      );
      return existing;
    }

    if (incomingScore === existingScore && isDirectoryOrigin(existing) && !isDirectoryOrigin(app)) {
      this.logger.warn(
        `[RAAppService] Keeping unpacked RA-App ${app.id}; duplicate archive ${app.zipPath} would overwrite equivalent content`,
      );
      return existing;
    }

    if (incomingScore > existingScore || !isDirectoryOrigin(existing) && isDirectoryOrigin(app)) {
      this.logger.warn(
        `[RAAppService] Replacing duplicate RA-App ${app.id} with ${app.zipPath}`,
      );
    } else if (incomingScore === existingScore) {
      this.logger.warn(
        `[RAAppService] Replacing duplicate RA-App ${app.id} with ${app.zipPath} (equivalent renderable content)` ,
      );
    }

    this.loaded.set(app.id, app);
    return app;
  }

  private async loadFromDir(dir: string, source: 'core' | 'user'): Promise<void> {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      let count = 0;
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith('.zip')) {
          await this.loadZip(path.join(dir, entry.name), source).catch((err) =>
            this.logger.warn(`Failed to load RA-App ${entry.name}: ${String(err)}`),
          );
          count++;
        } else if (entry.isDirectory()) {
          const appDir = path.join(dir, entry.name);
          const metaPath = path.join(appDir, 'meta.yml');

          try {
            await fs.access(metaPath);
            await this.loadDirectory(appDir, source).catch((err) =>
              this.logger.warn(`Failed to load unpacked RA-App ${entry.name}: ${String(err)}`),
            );
            count++;
            continue;
          } catch (err) {
            this.logger.debug(`No unpacked RA-App meta.yml in ${appDir}; trying current.zip: ${err instanceof Error ? err.message : String(err)}`);
          }

          // versioned user apps live in {slug}/current.zip after migration
          const currentZip = path.join(appDir, 'current.zip');
          try {
            await fs.access(currentZip);
            await this.loadZip(currentZip, source).catch((err) =>
              this.logger.warn(`Failed to load versioned RA-App ${entry.name}/current.zip: ${String(err)}`),
            );
            count++;
          } catch (err) {
            this.logger.debug(`No versioned RA-App current.zip in ${appDir}; skipping: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      this.logger.log(`Loaded ${source} RA-Apps (${count})`);
    } catch {
      this.logger.log(`${source} RA-Apps dir empty or not found: ${dir}`);
    }
  }

  private async loadDirectory(appDir: string, source: 'core' | 'user'): Promise<LoadedRAApp> {
    return this.loadExtractedApp(appDir, appDir, source);
  }

  private async loadExtractedApp(
    appDir: string,
    originPath: string,
    source: 'core' | 'user',
  ): Promise<LoadedRAApp> {
    const metaRaw = await fs.readFile(path.join(appDir, 'meta.yml'), 'utf-8');
    const meta = parseRAAppMeta(metaRaw);
    const stats = await fs.stat(originPath);
    const createdAt = stats.birthtimeMs > 0 ? Math.min(stats.birthtimeMs, stats.mtimeMs) : stats.mtimeMs;

    let htmlContent: string | null = null;
    for (const candidate of ['main.html', 'index.html']) {
      try {
        htmlContent = await fs.readFile(path.join(appDir, candidate), 'utf-8');
        break;
      } catch (err) {
        this.logger.debug(`Optional RA-App HTML candidate ${candidate} not found in ${appDir}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let guiContent: string | null = null;
    try {
      guiContent = await fs.readFile(path.join(appDir, 'ui.gui'), 'utf-8');
    } catch (err) {
      this.logger.debug(`Optional RA-App ui.gui not found in ${appDir}: ${err instanceof Error ? err.message : String(err)}`);
    }

    let systemsContent: string | null = null;
    try {
      systemsContent = await fs.readFile(path.join(appDir, 'systems.yml'), 'utf-8');
    } catch (err) {
      this.logger.debug(`Optional RA-App systems.yml not found in ${appDir}: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!htmlContent && !guiContent) {
      throw new RAAppPackageError('Every RA-App must contain main.html, index.html, or ui.gui');
    }
    if (guiContent) {
      try {
        compileGui(guiContent);
      } catch (error) {
        throw new RAAppPackageError(`Invalid ui.gui: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (systemsContent) {
      try {
        yaml.load(systemsContent, { schema: yaml.JSON_SCHEMA });
      } catch (error) {
        throw new RAAppPackageError(`Invalid systems.yml: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const renderAs = (meta.execution?.render_as as string | undefined) ?? (meta as { ui?: { render_as?: string } }).ui?.render_as;
    const appMode: 'display' | 'interactive' = renderAs === 'interactive' ? 'interactive' : 'display';

    const app: LoadedRAApp = {
      id: meta.id,
      zipPath: originPath,
      meta,
      source,
      htmlContent,
      guiContent,
      systemsContent,
      appMode,
      createdAt,
      updatedAt: stats.mtimeMs,
    };
    if (source === 'core' && meta.id === 'qa-interactive' && meta.version === '1.1.0') {
      const entries = await fs.readdir(appDir, { withFileTypes: true });
      app.unchangedLegacyShippedQA = entries.every((entry) => entry.isFile())
        && isUnchangedLegacyShippedQA(entries.map((entry) => entry.name), [metaRaw, guiContent, systemsContent]);
    }

    const storedApp = this.storeLoadedApp(app);
    this.logger.log(
      `RA-App loaded: ${storedApp.id} v${storedApp.meta.version ?? '?'} (${source}) html=${storedApp.htmlContent != null} gui=${storedApp.guiContent != null}`,
    );
    return storedApp;
  }

  private async loadZip(zipPath: string, source: 'core' | 'user'): Promise<LoadedRAApp> {
    const tmpDir = path.resolve(this.coreDir, '..', 'tmp', randomUUID());
    try {
      await inspectRAAppZip(zipPath);
      await extractZip(zipPath, { dir: tmpDir });
      return await this.loadExtractedApp(tmpDir, zipPath, source);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  getAll(): LoadedRAApp[] {
    return Array.from(this.loaded.values());
  }

  getById(id: string): LoadedRAApp | undefined {
    return this.loaded.get(id);
  }

  async saveUpload(buffer: Buffer, originalName: string): Promise<LoadedRAApp> {
    if (path.extname(originalName).toLowerCase() !== '.zip') {
      throw new RAAppPackageError('RA-App upload must be a .zip file', 422);
    }
    if (buffer.length > RAAPP_ZIP_LIMITS.maxCompressedBytes) {
      throw new RAAppPackageError(
        `RA-App ZIP exceeds the ${RAAPP_ZIP_LIMITS.maxCompressedBytes} byte limit`,
        413,
      );
    }

    await fs.mkdir(this.userDir, { recursive: true });
    const tempZipPath = path.join(this.userDir, `.raapp-upload-${randomUUID()}.zip`);
    await fs.writeFile(tempZipPath, buffer, { flag: 'wx' });
    let installedZipPath: string | null = null;
    try {
      const inspection = await inspectRAAppZip(tempZipPath);
      const zipPath = path.join(this.userDir, `${inspection.meta.id}.zip`);
      if (this.loaded.has(inspection.meta.id)) {
        throw new RAAppPackageError(`RA-App id is already installed: ${inspection.meta.id}`, 409);
      }
      try {
        await fs.access(zipPath);
        throw new RAAppPackageError(`RA-App id is already installed: ${inspection.meta.id}`, 409);
      } catch (error) {
        if (error instanceof RAAppPackageError) throw error;
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }

      await fs.rename(tempZipPath, zipPath);
      installedZipPath = zipPath;
      return await this.loadZip(zipPath, 'user');
    } catch (error) {
      if (installedZipPath) {
        await fs.rm(installedZipPath, { force: true });
      }
      throw error;
    } finally {
      await fs.rm(tempZipPath, { force: true });
    }
  }

  async delete(id: string): Promise<void> {
    const app = this.loaded.get(id);
    if (!app) return;
    if (app.source === 'core') throw new Error(`Cannot delete core RA-App: ${id}`);
    await fs.rm(app.zipPath, { recursive: true, force: true });
    this.loaded.delete(id);
  }

  /**
   * Extract the source files from a stored RA-App ZIP and return them as
   * a string record.  Only the well-known text files are included.
   */
  async getSourceFiles(id: string): Promise<Record<string, string>> {
    const app = this.loaded.get(id);
    if (!app) throw new Error(`RA-App not found: ${id}`);

    const tmpDir = path.resolve(this.coreDir, '..', 'tmp', randomUUID());
    try {
      if (app.zipPath.endsWith('.zip')) {
        await extractZip(app.zipPath, { dir: tmpDir });
      } else {
        // Directory-based app — copy directly
        await fs.cp(app.zipPath, tmpDir, { recursive: true });
      }
      const candidates = ['meta.yml', 'systems.yml', 'ui.gui', 'ui.yml', 'tests.yml', 'components.yml'];
      const result: Record<string, string> = {};
      for (const name of candidates) {
        try {
          result[name] = await fs.readFile(path.join(tmpDir, name), 'utf-8');
        } catch (err) {
          this.logger.debug(`Optional RA-App file ${name} absent in extracted archive: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return result;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  async execute(block: RAAppBlock, data: Record<string, unknown> = {}): Promise<RAAppResult> {
    if (block.type === 'html') {
      return { status: 'ready', renderedContent: block.content };
    }
    // gui type: parse with GUI DSL and return nodes+data as JSON string
    try {
      const nodes = compileGui(block.content);
      const validationError = validateInteractiveQA(nodes, data);
      if (validationError) {
        return { status: 'error', error: { code: 'DSL_EXEC_ERROR', message: validationError } };
      }
      const renderedContent = JSON.stringify({ nodes, data });
      return { status: 'ready', renderedContent };
    } catch (err) {
      this.logger.error('[RAAppService] GUI DSL parse error', err);
      return {
        status: 'error',
        error: {
          code: err instanceof GuiParseError ? 'DSL_PARSE_ERROR' : 'DSL_EXEC_ERROR',
          message: err instanceof Error ? err.message : 'Unknown error',
        },
      };
    }
  }

  parse(content: string): RAAppResult {
    if (!content || typeof content !== 'string') {
      return { status: 'error', error: { code: 'DSL_PARSE_ERROR', message: 'Empty or invalid DSL content' } };
    }
    return { status: 'ready', renderedContent: content };
  }
}

