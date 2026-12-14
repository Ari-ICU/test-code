import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { AccountsService } from './accounts.service';

@Controller('api/accounts')
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @Get()
  async getPool() {
    return await this.accountsService.getPoolSummary();
  }

  @Post('launch-new')
  async launchNewAccount(@Body() body: { email?: string; tier?: 'PRO' | 'FLASH' | 'ULTRA'; model?: string }) {
    return await this.accountsService.launchNewAccount(body);
  }

  @Post(':id/launch')
  async launchAccountBrowser(@Param('id') id: string) {
    return await this.accountsService.launchAccountBrowser(id);
  }

  @Post(':id/check-auth')
  async checkAccountAuth(@Param('id') id: string) {
    return await this.accountsService.checkAccountAuth(id);
  }

  @Post(':id/toggle')
  async toggleAccount(@Param('id') id: string) {
    return await this.accountsService.toggleAccount(id);
  }

  @Delete(':id')
  async deleteAccount(@Param('id') id: string) {
    return await this.accountsService.deleteAccount(id);
  }
}
