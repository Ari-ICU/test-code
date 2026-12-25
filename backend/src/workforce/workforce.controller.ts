import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sanitizeErrorMessage, validateJobId } from '../security/path-safety';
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

  // The existing synchronous endpoints remain available to API clients.
  // Browser clients poll this small receipt instead of holding an HTTP
  // connection across a queue wait and multiple long model requests.
  private readonly runs = new Map<string, {
    jobId: string; status: 'running' | 'finished' | 'error'; message?: string;
  }>();

  @Post('jobs/:jobId/runs/:action')
  @HttpCode(202)
  submit(@Param('jobId') jobId: string, @Param('action') action: string, @Body() body: any) {
    const id = validateJobId(jobId);
    if (![ 'start', 'review', 'retry' ].includes(action)) throw new BadRequestException('Unknown review action');
    if ([...this.runs.values()].some(r => r.jobId === id && r.status === 'running'))
      throw new ConflictException('Review is already queued or running');
    const runId = randomUUID();
    this.runs.set(runId, { jobId: id, status: 'running' });
    const task = action === 'start' ? this.startPipeline(id, body)
      : action === 'review' ? this.reviewOnly(id, body) : this.retryFailed(id, body);
    void task.then(
      () => this.runs.set(runId, {jobId: id, status: 'finished'}),
      error => this.runs.set(runId, {jobId: id, status: 'error', message: sanitizeErrorMessage(error)})
    ).finally(() => {
      setTimeout(() => this.runs.delete(runId), 15 * 60_000).unref();
    });
    return {runId};
  }

  @Get('jobs/:jobId/runs/:runId')
  runStatus(@Param('jobId') jobId: string, @Param('runId') runId: string) {
    const run = this.runs.get(runId);
    if (!run || run.jobId !== validateJobId(jobId))
      throw new NotFoundException('Run expired or server restarted. Refresh to resume saved batches.');
    return run;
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

  @Post('jobs/:jobId/findings/approve-all')
  @HttpCode(200)
  approveAllFindings(@Param('jobId') jobId: string) {
    return this.workforceService.approveAllTranslationFindings(validateJobId(jobId));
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
