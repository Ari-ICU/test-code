import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { validateJobId } from '../security/path-safety';
import { WorkforceService } from './workforce.service';

@Controller('api/workforce')
export class WorkforceController {
  constructor(private readonly workforceService: WorkforceService) {}

  @Get('state')
  getState() {
    return this.workforceService.getSnapshot();
  }

  @Get('detection')
  getDetection() {
    return this.workforceService.getLatestDetection();
  }

  @Post('detection/refresh')
  @HttpCode(200)
  async refreshDetection(@Body() body?: { verifySelection?: boolean; autoStandardFallback?: boolean }) {
    return await this.workforceService.detectAndApply({
      refresh: true,
      verifySelection: Boolean(body?.verifySelection),
      autoStandardFallback: body?.autoStandardFallback
    });
  }

  @Post('models/verify')
  @HttpCode(200)
  async verifyModels(@Body() body?: { refresh?: boolean }) {
    return await this.workforceService.verifyModels(body?.refresh !== false);
  }

  @Post('config')
  @HttpCode(200)
  updateConfig(
    @Body()
    body: {
      translatorModel?: string;
      reviewerModel?: string;
      explicitFallbackModel?: string | null;
    }
  ) {
    return {
      ok: true,
      modelConfig: this.workforceService.updateModelConfig(body || {})
    };
  }

  @Post('jobs/:jobId/start')
  @HttpCode(200)
  async startPipeline(
    @Param('jobId') jobId: string,
    @Body()
    body?: {
      batchSize?: number;
      skipTranslationIfPresent?: boolean;
      enableChatGptQa?: boolean;
      allowGeminiOnlyCompletion?: boolean;
    }
  ) {
    const safeId = validateJobId(jobId);
    const state = await this.workforceService.runWorkforcePipeline(safeId, {
      batchSize: body?.batchSize,
      skipTranslationIfPresent: Boolean(body?.skipTranslationIfPresent),
      enableChatGptQa: body?.enableChatGptQa,
      allowGeminiOnlyCompletion: body?.allowGeminiOnlyCompletion
    });
    return { ok: true, state };
  }

  @Post('jobs/:jobId/review')
  @HttpCode(200)
  async reviewOnly(
    @Param('jobId') jobId: string,
    @Body()
    body?: {
      batchSize?: number;
      enableChatGptQa?: boolean;
      allowGeminiOnlyCompletion?: boolean;
    }
  ) {
    const safeId = validateJobId(jobId);
    const state = await this.workforceService.runWorkforcePipeline(safeId, {
      batchSize: body?.batchSize,
      skipTranslationIfPresent: true,
      enableChatGptQa: body?.enableChatGptQa,
      allowGeminiOnlyCompletion: body?.allowGeminiOnlyCompletion
    });
    return { ok: true, state };
  }

  @Get('jobs/:jobId/export-check')
  exportCheck(@Param('jobId') jobId: string) {
    return this.workforceService.exportCheck(validateJobId(jobId));
  }

  @Post('jobs/:jobId/retry')
  @HttpCode(200)
  async retryFailed(
    @Param('jobId') jobId: string,
    @Body()
    body?: {
      batchSize?: number;
      recoverVersion?: number;
      enableChatGptQa?: boolean;
      allowGeminiOnlyCompletion?: boolean;
    }
  ) {
    const safeId = validateJobId(jobId);
    const state = await this.workforceService.runWorkforcePipeline(safeId, {
      batchSize: body?.batchSize,
      retryOnlyFailed: true,
      recoverVersion: body?.recoverVersion,
      enableChatGptQa: body?.enableChatGptQa,
      allowGeminiOnlyCompletion: body?.allowGeminiOnlyCompletion
    });
    return { ok: true, state };
  }

  @Post('jobs/:jobId/cancel')
  @HttpCode(200)
  cancelPipeline(@Param('jobId') jobId: string) {
    return this.workforceService.cancelJobWorkforce(validateJobId(jobId));
  }

  @Post('jobs/:jobId/proposals/:proposalId/approve')
  @HttpCode(200)
  approveProposal(@Param('jobId') jobId: string, @Param('proposalId') proposalId: string) {
    return this.workforceService.approveTimestampProposal(validateJobId(jobId), proposalId);
  }

  @Post('jobs/:jobId/proposals/:proposalId/reject')
  @HttpCode(200)
  rejectProposal(@Param('jobId') jobId: string, @Param('proposalId') proposalId: string) {
    return this.workforceService.rejectTimestampProposal(validateJobId(jobId), proposalId);
  }

  @Post('jobs/:jobId/findings/:findingId/approve')
  @HttpCode(200)
  approveFinding(@Param('jobId') jobId: string, @Param('findingId') findingId: string, @Body() body?: {edited?:string}) {
    return this.workforceService.approveTranslationFinding(validateJobId(jobId), findingId, body?.edited);
  }

  @Post('jobs/:jobId/findings/:findingId/revert')
  @HttpCode(200)
  revertFinding(@Param('jobId') jobId: string, @Param('findingId') findingId: string) {
    return this.workforceService.revertTranslationFinding(validateJobId(jobId), findingId);
  }
}
