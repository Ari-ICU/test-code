import { ProjectsService } from '../projects/projects.service';
import { ProjectsController } from '../projects/projects.controller';
import { Module } from '@nestjs/common';
import { BrowserModule } from '../browser/browser.module';
import { EventsModule } from '../events/events.module';
import { TranslationModule } from '../translation/translation.module';
import { GeminiAccountDetectionService } from './gemini-account-detection.service';
import { WorkforceController } from './workforce.controller';
import { WorkforceService } from './workforce.service';

@Module({
  imports: [EventsModule, BrowserModule, TranslationModule],
  controllers: [WorkforceController, ProjectsController],
  providers: [GeminiAccountDetectionService, WorkforceService, ProjectsService],
  exports: [GeminiAccountDetectionService, WorkforceService]
})
export class WorkforceModule {}
