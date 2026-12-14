import { Global, Module } from '@nestjs/common';
import { WsHubService } from './ws-hub.service';

@Global()
@Module({
  providers: [WsHubService],
  exports: [WsHubService]
})
export class EventsModule {}

