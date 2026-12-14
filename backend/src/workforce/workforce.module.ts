import { Module } from '@nestjs/common';
import { BrowserModule } from '../browser/browser.module';
import { EventsModule } from '../events/events.module';
import { TranslationModule } from '../translation/translation.module';
import { WorkforceController } from './workforce.controller';
import { WorkforceService } from './workforce.service';

@Module({
  imports: [EventsModule, BrowserModule, TranslationModule],
  controllers: [WorkforceController],
  providers: [WorkforceService],
  exports: [WorkforceService]
})
export class WorkforceModule {}
