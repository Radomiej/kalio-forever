import { Module } from '@nestjs/common';
import { CredentialsModule } from '../credentials/credentials.module';
import { ImageModule } from '../image/image.module';
import { VFSModule } from '../vfs/vfs.module';
import { OpenAiVideoKeyService } from './openai-video-key.service';
import { VideoService } from './video.service';

@Module({
  imports: [CredentialsModule, ImageModule, VFSModule],
  providers: [OpenAiVideoKeyService, VideoService],
  exports: [VideoService],
})
export class VideoModule {}
