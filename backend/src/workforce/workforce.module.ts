import { Module } from '@nestjs/common';
import { BrowserModule } from '../browser/browser.module';
import { EventsModule } from '../events/events.module';
import { TranslationModule } from '../translation/translation.module';
import { GeminiAccountDetectionService } from './gemini-account-detection.service';
import { WorkforceController } from './workforce.controller';
import { WorkforceService } from './workforce.service';

@Module({
  imports: [EventsModule, BrowserModule, TranslationModule],
  controllers: [WorkforceController],
  providers: [GeminiAccountDetectionService, WorkforceService],
  exports: [GeminiAccountDetectionService, WorkforceService]
})
export class WorkforceModule {}
