import { Module } from '@nestjs/common';
import { TranslationController } from './translation.controller';
import { TtsController } from './tts.controller';
import { TranslationService } from './translation.service';

@Module({
  controllers: [TranslationController, TtsController],
  providers: [TranslationService],
  exports: [TranslationService]
})
export class TranslationModule {}

