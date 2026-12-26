import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { validateAccountId } from '../security/path-safety';

@Controller('api/accounts')
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @Get()
  async getPool() {
    return await this.accountsService.getPoolSummary();
  }

  @Post('detect-all')
  async detectAllAccounts() {
    return await this.accountsService.detectAllAccounts();
  }

  @Post('connect-all')
  async connectAllAccounts() {
    return await this.accountsService.connectAllAccounts();
  }

  @Post('launch-new')
  async launchNewAccount(
    @Body()
    body: {
      email?: string;
      provider?: 'gemini' | 'chatgpt';
      tier?: 'FREE' | 'PLUS' | 'PRO' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
      model?: string;
    }
  ) {
    return await this.accountsService.launchNewAccount(body);
  }

  @Post(':id/chatgpt-tab')
  openChatGptTab(@Param('id') id: string) {
    return this.accountsService.openChatGptTab(validateAccountId(id));
  }

  @Post(':id/launch')
  async launchAccountBrowser(@Param('id') id: string) {
    return await this.accountsService.launchAccountBrowser(validateAccountId(id));
  }

  @Post(':id/check-auth')
  async checkAccountAuth(@Param('id') id: string) {
    return await this.accountsService.checkAccountAuth(validateAccountId(id));
  }

  @Post(':id/toggle')
  async toggleAccount(@Param('id') id: string) {
    return await this.accountsService.toggleAccount(validateAccountId(id));
  }

  @Delete(':id')
  async deleteAccount(@Param('id') id: string) {
    return await this.accountsService.deleteAccount(validateAccountId(id));
  }
}
