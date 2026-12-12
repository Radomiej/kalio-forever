import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VFSService } from './vfs.service';
import { SessionVfsController } from './session-vfs.controller';
import { APP_DATA_DIRECTORY, PROJECT_RESOURCE_READER, PROJECT_RESOURCE_INDEX_STORAGE } from '@kalio/types';
import { ProjectResourceReaderService } from './project-resource-reader.service';
import { ProjectResourceIndexStorage } from './project-resource-index-storage';
import { SpeechRuntimeStorageService } from './speech-runtime-storage.service';
import { AppDataDirectoryService } from './app-data-directory.service';

@Module({
  controllers: [SessionVfsController],
  providers: [VFSService, SpeechRuntimeStorageService, AppDataDirectoryService, { provide: APP_DATA_DIRECTORY, useExisting: AppDataDirectoryService }, ProjectResourceReaderService, { provide: PROJECT_RESOURCE_READER, useExisting: ProjectResourceReaderService },
    { provide: PROJECT_RESOURCE_INDEX_STORAGE, inject: [ConfigService],
      useFactory: (config: ConfigService) => new ProjectResourceIndexStorage(config.get<string>('MEMORY_DB_PATH', './data/memory')) }],
  exports: [VFSService, SpeechRuntimeStorageService, APP_DATA_DIRECTORY, PROJECT_RESOURCE_READER, PROJECT_RESOURCE_INDEX_STORAGE],
})
export class VFSModule {}
