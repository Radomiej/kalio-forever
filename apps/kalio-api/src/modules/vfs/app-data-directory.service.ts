import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AppDataDirectoryPort } from '@kalio/types';

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Private app-data directories next to the database (DATABASE_PATH), never under a workspace. */
@Injectable()
export class AppDataDirectoryService implements AppDataDirectoryPort {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = dirname(resolve(config.get<string>('DATABASE_PATH', './data/kalio.db')));
  }

  async ensure(name: string): Promise<string> {
    if (!SAFE_SEGMENT.test(name) || name === '.' || name === '..') {
      throw new Error(`Invalid app-data directory name: ${JSON.stringify(name)}`);
    }
    const path = join(this.root, name);
    await mkdir(path, { recursive: true });
    return path;
  }
}
