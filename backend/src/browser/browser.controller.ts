import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { BrowserService } from './browser.service';

// Controller for Gemini Browser CDP automation
@Controller('api/browser')
export class BrowserController {
  constructor(private readonly browserService: BrowserService) {}

  @Get('status')
  async getStatus() {
    return this.browserService.refreshAuthStatus();
  }

  @Get('models')
  async getModels(@Query('refresh') refresh?: string) {
    return this.browserService.getAvailableModels(refresh === 'true');
  }

  @Post('launch')
  async launchBrowser() {
    return this.browserService.launchBrowser();
  }

  @Post('new-chat')
  async startNewChat() {
    return this.browserService.startNewChat();
  }

  @Post('model')
  async switchModel(@Body() body: { model: string }) {
    return this.browserService.switchModel(body?.model || 'flash');
  }

  @Get('screenshot')
  async getScreenshot() {
    const image = await this.browserService.captureScreenshotBase64();
    return { image };
  }
}

