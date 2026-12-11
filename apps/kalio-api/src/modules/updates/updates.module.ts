import { Module } from '@nestjs/common';
import { UpdatesController } from './updates.controller';
import { UpdatesService } from './updates.service';

@Module({
  controllers: [UpdatesController],
  providers: [{ provide: UpdatesService, useFactory: () => new UpdatesService() }],
})
export class UpdatesModule {}
