import { Global, Module } from '@nestjs/common';
import { BrowserController } from './browser.controller';
import { BrowserService } from './browser.service';

@Global()
@Module({
  controllers: [BrowserController],
  providers: [BrowserService],
  exports: [BrowserService]
})
export class BrowserModule {}

