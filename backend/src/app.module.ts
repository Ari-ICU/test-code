import { Module } from '@nestjs/common';
import { BrowserModule } from './browser/browser.module';
import { EventsModule } from './events/events.module';
import { RouterModule } from './router/router.module';
import { TranslationModule } from './translation/translation.module';
import { AccountsModule } from './accounts/accounts.module';
import { SecurityModule } from './security/security.module';
import { WorkforceModule } from './workforce/workforce.module';

@Module({
  imports: [SecurityModule, EventsModule, BrowserModule, TranslationModule, RouterModule, AccountsModule, WorkforceModule]
})
export class AppModule {}
