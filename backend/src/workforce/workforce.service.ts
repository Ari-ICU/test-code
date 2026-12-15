import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserService } from '../browser/browser.service';
import { WsHubService } from '../events/ws-hub.service';
import { TranslationService } from '../translation/translation.service';
import { auditCuesTimestampQa, validateTimestampProposal } from './timestamp-validator';
import {
  BatchRecord,
  DiscoveredModel,
  EmployeeId,
  EmployeeState,
  EmployeeStatus,
  JobWorkforceState,
  TimestampProposal,
  TranslationQaFinding,
  WorkforceActivityEntry,
  WorkforceModelConfig,
  WorkforceSnapshot
} from './workforce.types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { formatMsToSrtTime, parseBatchTranslationResponse } = require('../engine/subtitleParser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { cleanTranslatedSubtitleText, detectTranslationIssues } = require('../engine/khmerUtils');

export interface PromptExecutor {
  getAvailableModels: (refresh?: boolean) => Promise<{ models: any[]; currentModel: string | null; source: string }>;
  switchModel: (model: string) => Promise<{ success: boolean; model: string }>;
  enqueuePrompt: (prompt: string, options?: any) => Promise<string>;
}

function isProModelCandidate(m: { value?: string; name?: string; label?: string; badge?: string }): boolean {
  const badge = String(m?.badge || '').toUpperCase();
  const combined = `${m?.value || ''} ${m?.name || ''} ${m?.label || ''}`.toLowerCase();
  if (badge === 'PRO') return true;
  if (/\bpro\b|carbon|thinking|ultra/.test(combined)) return true;
  return false;
}

@Injectable()
export class WorkforceService {
  private readonly rootDir = path.resolve(__dirname, '..', '..', '..');
  private readonly configPath = path.join(this.rootDir, 'backend', 'data', 'workforce_config.json');
  private readonly jobsDataDir = path.join(this.rootDir, 'backend', 'data', 'jobs');

  private discoveredModels: DiscoveredModel[] = [];
  private modelDiscoverySource: 'live' | 'cache' | 'fallback' | 'none' = 'none';
  private modelConfig: WorkforceModelConfig = {
    translatorModel: '',
    reviewerModel: '',
    explicitFallbackModel: null
  };

  private employees: Record<EmployeeId, EmployeeState>;
  private jobStates = new Map<string, JobWorkforceState>();
  private activeJobId: string | null = null;
  private activityLog: WorkforceActivityEntry[] = [];
  private inFlightBatches = new Set<string>();
  private cancelledJobs = new Set<string>();
  private activeJobRuns = new Set<string>();

  constructor(
    private readonly browserService: BrowserService,
    private readonly wsHub: WsHubService,
    private readonly translationService: TranslationService
  ) {
    this.loadModelConfigFromDisk();
    this.employees = {
      gemini_translator: this.createInitialEmployee('gemini_translator'),
      gemini_pro_reviewer: this.createInitialEmployee('gemini_pro_reviewer')
    };
    this.loadPersistedJobStatesFromDisk();
    this.translationService.onJobProgressListeners.push((job: any) => this.syncFromTranslationJob(job));
  }

  /**
   * Keep the Gemini Translator employee card & batch queue live-synced when
   * translations are started via the main Studio Translate button (video/SRT pipeline).
   */
  public syncFromTranslationJob(job: any) {
    if (!job || !job.id || this.activeJobRuns.has(job.id)) return;
    const cues = Array.isArray(job.cues) ? job.cues : [];
    const translatedCount = cues.filter((c: any) => Boolean((c?.translatedText || '').trim())).length;
    const pct = Math.max(0, Math.min(100, Math.round(Number(job.percent) || 0)));
    const model = job.model || this.employees.gemini_translator.actualModel || this.modelConfig.translatorModel || null;
    this.activeJobId = job.id;

    if (job.status === 'running' || job.status === 'starting') {
      const prevPct = this.employees.gemini_translator.progress;
      const prevCount = this.employees.gemini_translator.completedCount;
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'WORKING',
          connectionStatus: 'connected',
          actualModel: model,
          currentJobId: job.id,
          currentTask: job.message || `Translating ${job.fileName || 'video'}...`,
          progress: pct,
          completedCount: translatedCount,
          lastError: null
        },
        job.message || `Gemini Translator working (${pct}%)`
      );
      if (pct !== prevPct || translatedCount !== prevCount) {
        this.emitEvent('employee_progress', 'gemini_translator', {
          jobId: job.id,
          status: 'WORKING',
          progress: pct,
          message: job.message || `Translated ${translatedCount} lines (${pct}%)`
        });
      }
      return;
    }

    if (job.status === 'completed') {
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'COMPLETED',
          connectionStatus: 'connected',
          actualModel: model,
          currentJobId: job.id,
          currentTask: `Completed ${translatedCount} lines — ready for Pro review`,
          progress: 100,
          completedCount: translatedCount,
          lastError: null
        },
        `Gemini Translator completed ${translatedCount} lines`
      );
      if (cues.length > 0 && !this.jobStates.has(job.id)) {
        const batches = this.buildBatches(cues, Number(job.batchSize) || 20).map((b) => ({
          ...b,
          stage: 'translation_completed' as const,
          translatedCount: b.endCueIndex - b.startCueIndex + 1
        }));
        const timingAudit = auditCuesTimestampQa(cues);
        const state: JobWorkforceState = {
          jobId: job.id,
          fileName: job.fileName || job.id,
          approvalStatus: 'pending',
          batches,
          translationFindings: [],
          timestampIssues: timingAudit.issues,
          timestampProposals: timingAudit.proposals,
          updatedAt: new Date().toISOString()
        };
        this.persistJobState(state);
        this.emitEvent('translation_batch_completed', 'gemini_translator', {
          jobId: job.id,
          status: 'COMPLETED',
          progress: 100,
          message: `${batches.length} batch(es) ready for Gemini Pro Reviewer`
        });
      }
      return;
    }

    if (job.status === 'error') {
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'ERROR',
          currentJobId: job.id,
          currentTask: 'Translation failed',
          lastError: job.message || 'Translation failed'
        },
        job.message || 'Translation failed'
      );
      return;
    }

    if (job.status === 'cancelled') {
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'PAUSED',
          currentJobId: job.id,
          currentTask: 'Stopped by user'
        },
        'Translation stopped by user'
      );
    }
  }

  private createInitialEmployee(id: EmployeeId): EmployeeState {
    const isReviewer = id === 'gemini_pro_reviewer';
    return {
      workerId: id,
      name: isReviewer ? 'Gemini Pro Reviewer' : 'Gemini Translator',
      role: isReviewer ? 'Senior QA Reviewer' : 'Translator',
      configuredModel: isReviewer ? this.modelConfig.reviewerModel : this.modelConfig.translatorModel,
      actualModel: null,
      connectionStatus: 'disconnected',
      status: 'IDLE',
      currentTask: null,
      currentJobId: null,
      currentBatchIndex: null,
      totalBatches: 0,
      progress: 0,
      completedCount: 0,
      failedCount: 0,
      approvedLines: 0,
      rejectedLines: 0,
      correctedLines: 0,
      timestampIssuesFound: 0,
      lastActivity: null,
      lastError: null,
      unavailableReason: null
    };
  }

  private loadModelConfigFromDisk() {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          this.modelConfig = {
            translatorModel: String(parsed.translatorModel || '').trim(),
            reviewerModel: String(parsed.reviewerModel || '').trim(),
            explicitFallbackModel: parsed.explicitFallbackModel ? String(parsed.explicitFallbackModel).trim() : null
          };
        }
      }
    } catch (_) {}
  }

  private saveModelConfigToDisk() {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.modelConfig, null, 2), 'utf8');
    } catch (_) {}
  }

  private getJobStatePath(jobId: string): string {
    const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.jobsDataDir, safeId, 'workforce_state.json');
  }

  private persistJobState(state: JobWorkforceState) {
    state.updatedAt = new Date().toISOString();
    this.jobStates.set(state.jobId, state);
    try {
      const p = this.getJobStatePath(state.jobId);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(state, null, 2), 'utf8');
    } catch (_) {}
  }

  private loadPersistedJobStatesFromDisk() {
    try {
      if (!fs.existsSync(this.jobsDataDir)) return;
      for (const entry of fs.readdirSync(this.jobsDataDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const p = path.join(this.jobsDataDir, entry.name, 'workforce_state.json');
        if (!fs.existsSync(p)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as JobWorkforceState;
          if (parsed && parsed.jobId) {
            this.jobStates.set(parsed.jobId, parsed);
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  private emitEvent(
    eventName:
      | 'employee_status_changed'
      | 'employee_task_started'
      | 'employee_progress'
      | 'employee_task_completed'
      | 'employee_task_failed'
      | 'translation_batch_completed'
      | 'review_batch_completed'
      | 'timestamp_issue_found'
      | 'qa_approval_updated',
    workerId: EmployeeId | 'system',
    details: {
      jobId?: string | null;
      batchIndex?: number | null;
      status?: EmployeeStatus | string;
      progress?: number;
      message: string;
      extra?: Record<string, any>;
    }
  ) {
    const emp = workerId === 'system' ? null : this.employees[workerId];
    const timestamp = new Date().toISOString();
    const payload = {
      workerId,
      role: emp ? emp.role : 'System',
      model: emp ? emp.actualModel || emp.configuredModel || null : null,
      jobId: details.jobId ?? emp?.currentJobId ?? this.activeJobId ?? null,
      batchIndex: details.batchIndex ?? emp?.currentBatchIndex ?? null,
      status: details.status ?? emp?.status ?? 'IDLE',
      progress: details.progress ?? emp?.progress ?? 0,
      timestamp,
      message: details.message,
      ...(details.extra || {})
    };

    const entry: WorkforceActivityEntry = {
      id: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp,
      event: eventName,
      workerId,
      role: payload.role as any,
      model: payload.model,
      jobId: payload.jobId,
      batchIndex: payload.batchIndex,
      status: payload.status,
      progress: payload.progress,
      message: payload.message
    };
    this.activityLog.push(entry);
    if (this.activityLog.length > 150) {
      this.activityLog.shift();
    }

    this.wsHub.broadcast(eventName, payload);
  }

  private updateEmployee(
    workerId: EmployeeId,
    patch: Partial<EmployeeState>,
    reasonMessage?: string
  ) {
    const prevStatus = this.employees[workerId].status;
    this.employees[workerId] = {
      ...this.employees[workerId],
      ...patch,
      lastActivity: new Date().toISOString()
    };
    if (patch.status && patch.status !== prevStatus) {
      this.emitEvent('employee_status_changed', workerId, {
        status: patch.status,
        message: reasonMessage || `${this.employees[workerId].name} status changed to ${patch.status}`,
        extra: { employee: this.employees[workerId] }
      });
    }
  }

  private getDefaultExecutor(): PromptExecutor {
    return {
      getAvailableModels: (refresh = false) => this.browserService.getAvailableModels(refresh),
      switchModel: (model: string) => this.browserService.switchModel(model),
      enqueuePrompt: (prompt: string, options?: any) => this.browserService.enqueuePrompt(prompt, options)
    };
  }

  public getSnapshot(): WorkforceSnapshot {
    const jobsObj: Record<string, JobWorkforceState> = {};
    for (const [k, v] of this.jobStates.entries()) {
      jobsObj[k] = v;
    }
    return {
      employees: {
        gemini_translator: { ...this.employees.gemini_translator },
        gemini_pro_reviewer: { ...this.employees.gemini_pro_reviewer }
      },
      modelConfig: { ...this.modelConfig },
      discoveredModels: [...this.discoveredModels],
      modelDiscoverySource: this.modelDiscoverySource,
      activeJobId: this.activeJobId,
      jobs: jobsObj,
      activityLog: this.activityLog.slice(-60)
    };
  }

  public updateModelConfig(input: Partial<WorkforceModelConfig>): WorkforceModelConfig {
    if (typeof input.translatorModel === 'string') {
      this.modelConfig.translatorModel = input.translatorModel.trim();
      this.employees.gemini_translator.configuredModel = this.modelConfig.translatorModel;
    }
    if (typeof input.reviewerModel === 'string') {
      this.modelConfig.reviewerModel = input.reviewerModel.trim();
      this.employees.gemini_pro_reviewer.configuredModel = this.modelConfig.reviewerModel;
    }
    if (input.explicitFallbackModel !== undefined) {
      this.modelConfig.explicitFallbackModel = input.explicitFallbackModel
        ? String(input.explicitFallbackModel).trim()
        : null;
    }
    this.saveModelConfigToDisk();
    return { ...this.modelConfig };
  }

  /**
   * Discover models from the connected Gemini browser session and honestly verify
   * availability for both Gemini Translator and Gemini Pro Reviewer.
   * Never silently substitutes a normal model while labeling it Gemini Pro.
   */
  public async verifyModels(
    refresh = true,
    executorOverride?: PromptExecutor
  ): Promise<{
    discoveredModels: DiscoveredModel[];
    source: string;
    translator: { available: boolean; model: string | null; reason?: string };
    reviewer: { available: boolean; model: string | null; isExplicitFallback: boolean; reason?: string };
  }> {
    const exec = executorOverride || this.getDefaultExecutor();
    this.updateEmployee('gemini_translator', { status: 'CONNECTING' }, 'Discovering Gemini models...');
    this.updateEmployee('gemini_pro_reviewer', { status: 'CONNECTING' }, 'Checking Gemini Pro availability...');

    let res: { models: any[]; currentModel: string | null; source: string };
    try {
      res = await exec.getAvailableModels(refresh);
    } catch (err: any) {
      const msg = err?.message || 'Could not query Gemini browser session';
      this.modelDiscoverySource = 'none';
      this.discoveredModels = [];
      this.updateEmployee('gemini_translator', {
        status: 'ERROR',
        connectionStatus: 'disconnected',
        actualModel: null,
        lastError: msg
      });
      this.updateEmployee('gemini_pro_reviewer', {
        status: 'UNAVAILABLE',
        connectionStatus: 'unavailable',
        actualModel: null,
        unavailableReason: msg
      });
      return {
        discoveredModels: [],
        source: 'none',
        translator: { available: false, model: null, reason: msg },
        reviewer: { available: false, model: null, isExplicitFallback: false, reason: msg }
      };
    }

    const isLive = res.source === 'live' || res.source === 'cache';
    this.modelDiscoverySource = (res.source as any) || 'none';
    this.discoveredModels = (Array.isArray(res.models) ? res.models : []).map((m: any) => ({
      value: String(m.value || m.name || '').trim(),
      label: String(m.label || m.name || m.value || '').trim(),
      name: String(m.name || m.label || m.value || '').trim(),
      description: m.description ? String(m.description) : undefined,
      badge: m.badge ? String(m.badge) : undefined,
      isPro: isProModelCandidate(m)
    }));

    if (!isLive || this.discoveredModels.length === 0) {
      const reason = 'Gemini browser session is not connected; live models could not be verified.';
      this.updateEmployee('gemini_translator', {
        status: 'IDLE',
        connectionStatus: 'disconnected',
        actualModel: null,
        unavailableReason: reason
      });
      this.updateEmployee('gemini_pro_reviewer', {
        status: 'UNAVAILABLE',
        connectionStatus: 'unavailable',
        actualModel: null,
        unavailableReason: reason
      });
      return {
        discoveredModels: this.discoveredModels,
        source: this.modelDiscoverySource,
        translator: { available: false, model: null, reason },
        reviewer: { available: false, model: null, isExplicitFallback: false, reason }
      };
    }

    // Resolve Translator model (explicitly configured if present in live session, otherwise first non-pro/default model)
    const configuredTrans = this.modelConfig.translatorModel;
    const foundTrans =
      (configuredTrans
        ? this.discoveredModels.find(
            (m) => m.value.toLowerCase() === configuredTrans.toLowerCase() || m.name.toLowerCase() === configuredTrans.toLowerCase()
          )
        : null) ||
      this.discoveredModels.find((m) => !m.isPro) ||
      this.discoveredModels[0];

    this.modelConfig.translatorModel = foundTrans.value;
    this.updateEmployee(
      'gemini_translator',
      {
        status: 'IDLE',
        connectionStatus: 'connected',
        configuredModel: foundTrans.value,
        actualModel: foundTrans.value,
        unavailableReason: null,
        lastError: null
      },
      `Gemini Translator verified with live model ${foundTrans.name}`
    );

    // Resolve Reviewer model STRICTLY from live Pro models (never silently substitute!)
    const proModels = this.discoveredModels.filter((m) => m.isPro);
    const configuredRev = this.modelConfig.reviewerModel;
    const foundPro =
      (configuredRev
        ? proModels.find(
            (m) => m.value.toLowerCase() === configuredRev.toLowerCase() || m.name.toLowerCase() === configuredRev.toLowerCase()
          )
        : null) || proModels[0] || null;

    if (foundPro) {
      this.modelConfig.reviewerModel = foundPro.value;
      this.saveModelConfigToDisk();
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: foundPro.value,
          actualModel: foundPro.value,
          unavailableReason: null,
          lastError: null
        },
        `Gemini Pro Reviewer verified with live Pro model ${foundPro.name}`
      );
      return {
        discoveredModels: this.discoveredModels,
        source: this.modelDiscoverySource,
        translator: { available: true, model: foundTrans.value },
        reviewer: { available: true, model: foundPro.value, isExplicitFallback: false }
      };
    }

    // Check if user EXPLICITLY configured a fallback model that exists in live models
    if (this.modelConfig.explicitFallbackModel) {
      const fb = this.discoveredModels.find(
        (m) =>
          m.value.toLowerCase() === this.modelConfig.explicitFallbackModel!.toLowerCase() ||
          m.name.toLowerCase() === this.modelConfig.explicitFallbackModel!.toLowerCase()
      );
      if (fb) {
        this.saveModelConfigToDisk();
        this.updateEmployee(
          'gemini_pro_reviewer',
          {
            status: 'IDLE',
            connectionStatus: 'connected',
            configuredModel: fb.value,
            actualModel: fb.value,
            unavailableReason: `Gemini Pro not exposed; using user-selected fallback (${fb.name})`,
            lastError: null
          },
          `Reviewer using explicit user fallback model ${fb.name}`
        );
        return {
          discoveredModels: this.discoveredModels,
          source: this.modelDiscoverySource,
          translator: { available: true, model: foundTrans.value },
          reviewer: {
            available: true,
            model: fb.value,
            isExplicitFallback: true,
            reason: `Using explicit user fallback (${fb.name})`
          }
        };
      }
    }

    const noProReason = `Gemini Pro model is not exposed in the connected Gemini session (discovered: ${this.discoveredModels
      .map((m) => m.name)
      .join(', ')}). Retry connection or explicitly select a fallback model.`;
    this.saveModelConfigToDisk();
    this.updateEmployee(
      'gemini_pro_reviewer',
      {
        status: 'UNAVAILABLE',
        connectionStatus: 'unavailable',
        actualModel: null,
        unavailableReason: noProReason
      },
      noProReason
    );
    return {
      discoveredModels: this.discoveredModels,
      source: this.modelDiscoverySource,
      translator: { available: true, model: foundTrans.value },
      reviewer: { available: false, model: null, isExplicitFallback: false, reason: noProReason }
    };
  }

  private buildBatches(cues: any[], batchSize: number): BatchRecord[] {
    const safeSize = Math.max(1, Math.min(50, Math.round(batchSize || 20)));
    const totalBatches = Math.max(1, Math.ceil(cues.length / safeSize));
    const nowIso = new Date().toISOString();
    const batches: BatchRecord[] = [];
    for (let b = 0; b < totalBatches; b++) {
      const start = b * safeSize;
      const end = Math.min(cues.length - 1, start + safeSize - 1);
      const cueIds: number[] = [];
      for (let i = start; i <= end; i++) {
        cueIds.push(cues[i]?.index ?? i + 1);
      }
      batches.push({
        batchIndex: b,
        totalBatches,
        startCueIndex: start,
        endCueIndex: end,
        cueIds,
        stage: 'waiting',
        translatedCount: 0,
        approvedCount: 0,
        rejectedCount: 0,
        correctedCount: 0,
        timestampIssuesCount: 0,
        lastError: null,
        updatedAt: nowIso
      });
    }
    return batches;
  }

  public cancelJobWorkforce(jobId: string) {
    this.cancelledJobs.add(jobId);
    const st = this.jobStates.get(jobId);
    if (st) {
      st.approvalStatus = 'cancelled';
      this.persistJobState(st);
    }
    if (this.employees.gemini_translator.currentJobId === jobId) {
      this.updateEmployee('gemini_translator', { status: 'PAUSED', currentTask: 'Cancelled by user' });
    }
    if (this.employees.gemini_pro_reviewer.currentJobId === jobId) {
      this.updateEmployee('gemini_pro_reviewer', { status: 'PAUSED', currentTask: 'Cancelled by user' });
    }
    return { ok: true, jobId, status: 'cancelled' };
  }

  /**
   * Run the two-employee AI workflow on a job:
   *   Employee 1 (Gemini Translator) -> Save Drafts -> Employee 2 (Gemini Pro Reviewer) -> Deterministic Timing QA -> Approval
   */
  public async runWorkforcePipeline(
    jobId: string,
    options: {
      batchSize?: number;
      skipTranslationIfPresent?: boolean;
      retryOnlyFailed?: boolean;
      executorOverride?: PromptExecutor;
    } = {}
  ): Promise<JobWorkforceState> {
    const job = this.translationService.getJob(jobId);
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    if (job.status === 'running' || job.status === 'starting') {
      throw new ConflictException(
        'Video subtitle extraction is currently running. Wait for cues to finish extracting before running AI Workforce review.'
      );
    }
    if (!Array.isArray(job.cues) || job.cues.length === 0) {
      throw new BadRequestException(
        'No subtitle cues yet. Run video translation or load an SRT file first so the AI Workforce has dialogue to translate and review.'
      );
    }
    if (this.activeJobRuns.has(jobId)) {
      throw new ConflictException('Workforce pipeline is already running for this job');
    }

    this.activeJobRuns.add(jobId);
    this.cancelledJobs.delete(jobId);
    this.activeJobId = jobId;

    const exec = options.executorOverride || this.getDefaultExecutor();

    try {
      const verification = await this.verifyModels(true, exec);
      if (!verification.translator.available || !verification.translator.model) {
        throw new BadRequestException(verification.translator.reason || 'Gemini Translator is not connected');
      }

      const existingState = this.jobStates.get(jobId);
      const batches =
        options.retryOnlyFailed && existingState && existingState.batches.length > 0
          ? existingState.batches
          : this.buildBatches(job.cues, options.batchSize || 20);

      const state: JobWorkforceState = {
        jobId,
        fileName: job.fileName || jobId,
        approvalStatus: 'in_progress',
        batches,
        translationFindings: options.retryOnlyFailed && existingState ? [...existingState.translationFindings] : [],
        timestampIssues: [],
        timestampProposals: options.retryOnlyFailed && existingState ? [...existingState.timestampProposals] : [],
        updatedAt: new Date().toISOString()
      };
      this.persistJobState(state);

      const translatorModel = verification.translator.model;
      let totalTranslated = 0;
      let totalFailedTrans = 0;

      // ---- STAGE 1: Employee 1 (Gemini Translator) ----
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'WORKING',
          currentJobId: jobId,
          totalBatches: batches.length,
          currentTask: `Translating ${job.fileName} (${batches.length} batch${batches.length === 1 ? '' : 'es'})`,
          progress: 0,
          completedCount: 0,
          failedCount: 0,
          lastError: null
        },
        `Gemini Translator started translating ${job.fileName}`
      );
      this.emitEvent('employee_task_started', 'gemini_translator', {
        jobId,
        batchIndex: 0,
        status: 'WORKING',
        progress: 0,
        message: `Started translating ${job.cues.length} subtitle lines in ${batches.length} batch(es)`
      });

      for (const batch of state.batches) {
        if (this.cancelledJobs.has(jobId)) break;

        // Skip already approved batches on retry
        if (options.retryOnlyFailed && batch.stage === 'approved') {
          totalTranslated += batch.translatedCount;
          continue;
        }

        const lockKey = `${jobId}:trans:${batch.batchIndex}`;
        if (this.inFlightBatches.has(lockKey)) continue;
        this.inFlightBatches.add(lockKey);

        try {
          const slice = job.cues.slice(batch.startCueIndex, batch.endCueIndex + 1);
          const allAlreadyTranslated =
            options.skipTranslationIfPresent && slice.every((c: any) => Boolean((c.translatedText || '').trim()));

          batch.stage = 'translating';
          batch.lastError = null;
          batch.updatedAt = new Date().toISOString();
          this.employees.gemini_translator.currentBatchIndex = batch.batchIndex;
          this.persistJobState(state);

          if (!allAlreadyTranslated) {
            const switchRes = await exec.switchModel(translatorModel);
            if (!switchRes.success) {
              throw new Error(`Failed to select translator model ${translatorModel}`);
            }

            const prevCtx = job.cues
              .slice(Math.max(0, batch.startCueIndex - 2), batch.startCueIndex)
              .map((c: any) => `${c.text} => ${c.translatedText || ''}`)
              .join('\n');
            const nextCtx = job.cues
              .slice(batch.endCueIndex + 1, batch.endCueIndex + 3)
              .map((c: any) => c.text)
              .join('\n');
            const numberedLines = slice.map((c: any, idx: number) => `[${idx + 1}] ${c.text || ''}`).join('\n');

            const prompt =
              `You are a professional Chinese-to-Khmer Donghua translator.\n` +
              `Translate each numbered Chinese line into natural spoken Khmer. Preserve exact IDs [1]..[${slice.length}], character names, and cultivation terms.\n` +
              (job.episodeGlossary ? `Glossary:\n${job.episodeGlossary}\n` : '') +
              (prevCtx ? `Previous context:\n${prevCtx}\n` : '') +
              (nextCtx ? `Upcoming context:\n${nextCtx}\n` : '') +
              `Lines to translate:\n${numberedLines}\n` +
              `Return ONLY numbered lines [1]..[${slice.length}] in clean Khmer Unicode.`;

            const rawReply = await exec.enqueuePrompt(prompt, {
              model: translatorModel,
              statusLabel: `Translator Batch ${batch.batchIndex + 1}/${batch.totalBatches}`
            });
            const parsedMap = parseBatchTranslationResponse(rawReply, slice.length);

            let batchOk = 0;
            for (let i = 0; i < slice.length; i++) {
              const translated = cleanTranslatedSubtitleText(parsedMap[i + 1] || '', 'km');
              if (translated) {
                job.cues[batch.startCueIndex + i].translatedText = translated;
                batchOk++;
              }
            }
            if (batchOk === 0) {
              throw new Error(`Translator returned 0 valid Khmer lines for batch #${batch.batchIndex + 1}`);
            }
            batch.translatedCount = batchOk;
            totalTranslated += batchOk;
          } else {
            batch.translatedCount = slice.length;
            totalTranslated += slice.length;
          }

          batch.stage = 'translation_completed';
          batch.updatedAt = new Date().toISOString();
          const pct = Math.round(((batch.batchIndex + 1) / batches.length) * 100);
          this.employees.gemini_translator.progress = pct;
          this.employees.gemini_translator.completedCount = totalTranslated;

          // Save draft immediately after each batch
          this.translationService.updateCues(jobId, job.cues);
          this.persistJobState(state);

          this.emitEvent('employee_progress', 'gemini_translator', {
            jobId,
            batchIndex: batch.batchIndex,
            status: 'WORKING',
            progress: pct,
            message: `Translated batch ${batch.batchIndex + 1}/${batches.length} (${batch.translatedCount} lines)`
          });
          this.emitEvent('translation_batch_completed', 'gemini_translator', {
            jobId,
            batchIndex: batch.batchIndex,
            status: 'WORKING',
            progress: pct,
            message: `Batch ${batch.batchIndex + 1} draft saved (${batch.translatedCount} lines)`
          });
        } catch (err: any) {
          const msg = err?.message || 'Batch translation failed';
          batch.stage = 'failed';
          batch.lastError = msg;
          batch.updatedAt = new Date().toISOString();
          totalFailedTrans += batch.cueIds.length;
          this.employees.gemini_translator.failedCount = totalFailedTrans;
          this.employees.gemini_translator.lastError = msg;
          this.persistJobState(state);
          this.emitEvent('employee_task_failed', 'gemini_translator', {
            jobId,
            batchIndex: batch.batchIndex,
            status: 'ERROR',
            message: `Batch ${batch.batchIndex + 1} failed: ${msg}`
          });
        } finally {
          this.inFlightBatches.delete(lockKey);
        }
      }

      if (this.cancelledJobs.has(jobId)) {
        state.approvalStatus = 'cancelled';
        this.persistJobState(state);
        return state;
      }

      if (totalFailedTrans > 0 && totalTranslated === 0) {
        this.updateEmployee('gemini_translator', { status: 'ERROR', currentTask: 'Translation failed' });
        state.approvalStatus = 'failed';
        this.persistJobState(state);
        return state;
      }

      this.updateEmployee(
        'gemini_translator',
        {
          status: 'COMPLETED',
          progress: 100,
          currentTask: `Completed ${totalTranslated} lines`
        },
        `Gemini Translator completed ${totalTranslated} lines`
      );
      this.emitEvent('employee_task_completed', 'gemini_translator', {
        jobId,
        status: 'COMPLETED',
        progress: 100,
        message: `Translation completed (${totalTranslated} lines, ${totalFailedTrans} failed)`
      });

      // ---- STAGE 2: Employee 2 (Gemini Pro Reviewer) ----
      await this.runReviewerStage(job, state, verification.reviewer, exec);

      // ---- STAGE 3: Deterministic Timing Validation ----
      const timingAudit = auditCuesTimestampQa(job.cues);
      state.timestampIssues = timingAudit.issues;
      // Merge new deterministic proposals without duplicating existing IDs
      const existingPropIds = new Set(state.timestampProposals.map((p) => p.id));
      for (const prop of timingAudit.proposals) {
        if (!existingPropIds.has(prop.id)) {
          state.timestampProposals.push(prop);
        }
      }
      if (timingAudit.issues.length > 0) {
        this.employees.gemini_pro_reviewer.timestampIssuesFound = Math.max(
          this.employees.gemini_pro_reviewer.timestampIssuesFound,
          timingAudit.issues.length
        );
        this.emitEvent('timestamp_issue_found', 'gemini_pro_reviewer', {
          jobId,
          status: this.employees.gemini_pro_reviewer.status,
          message: `Deterministic Timing QA found ${timingAudit.issues.length} timing issue(s)`
        });
      }

      const anyFailed = state.batches.some((b) => b.stage === 'failed');
      const allApproved =
        state.batches.length > 0 &&
        state.batches.every((b) => b.stage === 'approved') &&
        timingAudit.issues.filter((i) => i.severity === 'error').length === 0;

      if (this.cancelledJobs.has(jobId)) {
        state.approvalStatus = 'cancelled';
      } else if (anyFailed) {
        state.approvalStatus = 'failed';
      } else if (allApproved) {
        state.approvalStatus = 'approved';
      } else {
        state.approvalStatus = 'changes_requested';
      }

      this.persistJobState(state);
      this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
        jobId,
        status: state.approvalStatus,
        progress: 100,
        message: `Final QA approval status: ${state.approvalStatus}`
      });

      // Reset idle state cleanly after completing if not in ERROR/UNAVAILABLE/PAUSED
      if (this.employees.gemini_translator.status === 'WORKING') {
        this.updateEmployee('gemini_translator', { status: 'IDLE', currentTask: null });
      }
      return state;
    } finally {
      this.activeJobRuns.delete(jobId);
    }
  }

  private async runReviewerStage(
    job: any,
    state: JobWorkforceState,
    reviewerInfo: { available: boolean; model: string | null; isExplicitFallback: boolean; reason?: string },
    exec: PromptExecutor
  ) {
    if (!reviewerInfo.available || !reviewerInfo.model) {
      const reason = reviewerInfo.reason || 'Gemini Pro model is unavailable in the connected session';
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'UNAVAILABLE',
          connectionStatus: 'unavailable',
          actualModel: null,
          unavailableReason: reason,
          currentTask: null
        },
        reason
      );
      return;
    }

    const reviewerModel = reviewerInfo.model;
    const reviewableBatches = state.batches.filter(
      (b) => b.stage === 'translation_completed' || b.stage === 'changes_requested' || b.stage === 'rechecking'
    );
    if (reviewableBatches.length === 0) {
      return;
    }

    let approvedTotal = 0;
    let rejectedTotal = 0;
    let correctedTotal = 0;
    let tsIssuesTotal = 0;

    this.updateEmployee(
      'gemini_pro_reviewer',
      {
        status: 'REVIEWING',
        currentJobId: job.id,
        totalBatches: state.batches.length,
        currentTask: `Reviewing ${reviewableBatches.length} translated batch(es)`,
        progress: 0,
        approvedLines: 0,
        rejectedLines: 0,
        correctedLines: 0,
        timestampIssuesFound: 0,
        lastError: null
      },
      `Gemini Pro Reviewer started QA review on ${job.fileName}`
    );
    this.emitEvent('employee_task_started', 'gemini_pro_reviewer', {
      jobId: job.id,
      batchIndex: reviewableBatches[0].batchIndex,
      status: 'REVIEWING',
      progress: 0,
      message: `Reviewing ${reviewableBatches.length} completed translation batch(es) with ${reviewerModel}`
    });

    for (let rIdx = 0; rIdx < reviewableBatches.length; rIdx++) {
      const batch = reviewableBatches[rIdx];
      if (this.cancelledJobs.has(job.id)) break;

      // Guard: never review incomplete translation batch
      if (batch.stage !== 'translation_completed' && batch.stage !== 'changes_requested' && batch.stage !== 'rechecking') {
        continue;
      }

      const lockKey = `${job.id}:rev:${batch.batchIndex}`;
      if (this.inFlightBatches.has(lockKey)) continue;
      this.inFlightBatches.add(lockKey);

      try {
        batch.stage = batch.stage === 'changes_requested' ? 'rechecking' : 'reviewing';
        batch.updatedAt = new Date().toISOString();
        this.employees.gemini_pro_reviewer.currentBatchIndex = batch.batchIndex;
        this.persistJobState(state);

        const switchRes = await exec.switchModel(reviewerModel);
        if (!switchRes.success) {
          const reason = `Failed to switch browser to verified model "${reviewerModel}" — refusing to silently substitute another model.`;
          this.updateEmployee('gemini_pro_reviewer', {
            status: 'UNAVAILABLE',
            connectionStatus: 'unavailable',
            actualModel: null,
            unavailableReason: reason
          });
          batch.stage = 'changes_requested';
          batch.lastError = reason;
          this.persistJobState(state);
          return;
        }

        const slice = job.cues.slice(batch.startCueIndex, batch.endCueIndex + 1);
        const batchPayload = slice.map((c: any, idx: number) => ({
          id: batch.startCueIndex + idx + 1,
          startMs: c.startMs,
          endMs: c.endMs,
          chinese: c.text || '',
          khmer: c.translatedText || ''
        }));

        const reviewPrompt =
          `You are a Senior Chinese-to-Khmer Donghua QA Manager.\n` +
          `Review every item in this batch. NEVER change subtitle IDs or merge unrelated lines.\n` +
          `Return strictly valid JSON: {"reviews":[{"id":number,"approved":boolean,"correctedKhmer"?:string,"reason"?:string,"proposedStartMs"?:number,"proposedEndMs"?:number,"timestampEvidence"?:string}]}\n` +
          (job.episodeGlossary ? `Glossary:\n${job.episodeGlossary}\n` : '') +
          `Batch:\n${JSON.stringify(batchPayload)}`;

        const rawReview = await exec.enqueuePrompt(reviewPrompt, {
          model: reviewerModel,
          statusLabel: `Reviewer QA Batch ${batch.batchIndex + 1}/${batch.totalBatches}`
        });

        const parsedReviews = this.parseReviewerJson(rawReview, batchPayload.map((x: any) => x.id));
        let bApproved = 0;
        let bRejected = 0;
        let bCorrected = 0;
        let bTsIssues = 0;

        for (let i = 0; i < slice.length; i++) {
          const globalIdx = batch.startCueIndex + i;
          const cue = job.cues[globalIdx];
          const expectedId = globalIdx + 1;
          const rev = parsedReviews.get(expectedId);

          if (!rev) {
            // If reviewer omitted a line, run deterministic check instead of dropping it
            const det = detectTranslationIssues(cue.text, cue.translatedText, 'km');
            if (det.ok) bApproved++;
            else bRejected++;
            continue;
          }

          if (rev.correctedKhmer && rev.correctedKhmer.trim() && rev.correctedKhmer.trim() !== (cue.translatedText || '').trim()) {
            const cleanedSuggestion = cleanTranslatedSubtitleText(rev.correctedKhmer, 'km');
            const validation = detectTranslationIssues(cue.text, cleanedSuggestion, 'km');
            const finding: TranslationQaFinding = {
              id: `qa_${job.id}_${globalIdx}_${Date.now()}`,
              cueIndex: globalIdx,
              severity: validation.ok ? 'warning' : 'error',
              category: 'reviewer_correction',
              message: rev.reason || 'Senior QA Khmer phrasing correction',
              originalChinese: cue.text || '',
              originalKhmer: cue.translatedText || '',
              suggestedKhmer: cleanedSuggestion,
              applied: validation.ok,
              timestamp: new Date().toISOString()
            };
            state.translationFindings.push(finding);
            if (validation.ok) {
              cue.translatedText = cleanedSuggestion;
              bCorrected++;
              bApproved++;
            } else {
              bRejected++;
            }
          } else if (rev.approved) {
            const det = detectTranslationIssues(cue.text, cue.translatedText, 'km');
            if (det.ok) {
              bApproved++;
            } else {
              bRejected++;
              state.translationFindings.push({
                id: `qa_${job.id}_${globalIdx}_${Date.now()}`,
                cueIndex: globalIdx,
                severity: 'error',
                category: 'deterministic_guard',
                message: `Deterministic guard blocked approval: ${det.reasons.join(', ')}`,
                originalChinese: cue.text || '',
                originalKhmer: cue.translatedText || '',
                applied: false,
                timestamp: new Date().toISOString()
              });
            }
          } else {
            bRejected++;
            state.translationFindings.push({
              id: `qa_${job.id}_${globalIdx}_${Date.now()}`,
              cueIndex: globalIdx,
              severity: 'error',
              category: 'reviewer_rejected',
              message: rev.reason || 'Reviewer requested changes',
              originalChinese: cue.text || '',
              originalKhmer: cue.translatedText || '',
              applied: false,
              timestamp: new Date().toISOString()
            });
          }

          // Validate any AI-proposed timestamp correction deterministically (NEVER blindly apply!)
          if (rev.proposedStartMs !== undefined || rev.proposedEndMs !== undefined) {
            const pStart = rev.proposedStartMs !== undefined ? Number(rev.proposedStartMs) : Number(cue.startMs);
            const pEnd = rev.proposedEndMs !== undefined ? Number(rev.proposedEndMs) : Number(cue.endMs);
            const tsVal = validateTimestampProposal(job.cues, globalIdx, pStart, pEnd, {
              reason: rev.reason || 'Reviewer timestamp suggestion',
              evidence: rev.timestampEvidence || ''
            });
            const proposal: TimestampProposal = {
              id: `ts_ai_${job.id}_${globalIdx}_${Date.now()}`,
              cueIndex: globalIdx,
              originalStartMs: Number(cue.startMs),
              originalEndMs: Number(cue.endMs),
              proposedStartMs: pStart,
              proposedEndMs: pEnd,
              reason: rev.reason || 'Reviewer suggested timing adjustment',
              evidence: rev.timestampEvidence || '',
              source: 'reviewer_ai',
              status: tsVal.valid ? 'proposed' : 'rejected',
              validationError: tsVal.valid ? undefined : tsVal.error,
              createdAt: new Date().toISOString()
            };
            state.timestampProposals.push(proposal);
            bTsIssues++;
            this.emitEvent('timestamp_issue_found', 'gemini_pro_reviewer', {
              jobId: job.id,
              batchIndex: batch.batchIndex,
              status: 'REVIEWING',
              message: tsVal.valid
                ? `Cue #${globalIdx + 1}: proposed timing adjustment awaiting approval`
                : `Cue #${globalIdx + 1}: rejected invalid AI timestamp (${tsVal.error})`
            });
          }
        }

        batch.approvedCount = bApproved;
        batch.rejectedCount = bRejected;
        batch.correctedCount = bCorrected;
        batch.timestampIssuesCount = bTsIssues;
        batch.stage = bRejected > 0 ? 'changes_requested' : 'approved';
        batch.updatedAt = new Date().toISOString();

        approvedTotal += bApproved;
        rejectedTotal += bRejected;
        correctedTotal += bCorrected;
        tsIssuesTotal += bTsIssues;

        const pct = Math.round(((rIdx + 1) / reviewableBatches.length) * 100);
        this.employees.gemini_pro_reviewer.progress = pct;
        this.employees.gemini_pro_reviewer.approvedLines = approvedTotal;
        this.employees.gemini_pro_reviewer.rejectedLines = rejectedTotal;
        this.employees.gemini_pro_reviewer.correctedLines = correctedTotal;
        this.employees.gemini_pro_reviewer.timestampIssuesFound = tsIssuesTotal;

        if (bCorrected > 0) {
          this.translationService.updateCues(job.id, job.cues);
        }
        this.persistJobState(state);

        this.emitEvent('employee_progress', 'gemini_pro_reviewer', {
          jobId: job.id,
          batchIndex: batch.batchIndex,
          status: 'REVIEWING',
          progress: pct,
          message: `Reviewed batch ${batch.batchIndex + 1}/${batch.totalBatches}: ${bApproved} approved, ${bCorrected} corrected, ${bRejected} rejected`
        });
        this.emitEvent('review_batch_completed', 'gemini_pro_reviewer', {
          jobId: job.id,
          batchIndex: batch.batchIndex,
          status: batch.stage,
          progress: pct,
          message: `Batch ${batch.batchIndex + 1} review finished (${batch.stage})`
        });
      } catch (err: any) {
        const msg = err?.message || 'Reviewer batch failed';
        batch.stage = 'failed';
        batch.lastError = msg;
        batch.updatedAt = new Date().toISOString();
        this.employees.gemini_pro_reviewer.lastError = msg;
        this.persistJobState(state);
        this.emitEvent('employee_task_failed', 'gemini_pro_reviewer', {
          jobId: job.id,
          batchIndex: batch.batchIndex,
          status: 'ERROR',
          message: `Reviewer batch ${batch.batchIndex + 1} failed: ${msg}`
        });
      } finally {
        this.inFlightBatches.delete(lockKey);
      }
    }

    if (!this.cancelledJobs.has(job.id)) {
      const hasReviewError = reviewableBatches.some((b) => b.stage === 'failed');
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: hasReviewError ? 'ERROR' : 'COMPLETED',
          progress: 100,
          currentTask: hasReviewError
            ? 'Review completed with errors'
            : `Approved ${approvedTotal} lines (${correctedTotal} corrected)`
        },
        `Gemini Pro Reviewer finished QA pass`
      );
      if (!hasReviewError) {
        this.emitEvent('employee_task_completed', 'gemini_pro_reviewer', {
          jobId: job.id,
          status: 'COMPLETED',
          progress: 100,
          message: `QA review completed: ${approvedTotal} approved, ${correctedTotal} corrected, ${rejectedTotal} rejected`
        });
      }
    }
  }

  private parseReviewerJson(raw: string, allowedIds: number[]): Map<number, any> {
    const out = new Map<number, any>();
    const allowedSet = new Set(allowedIds);
    const str = String(raw || '').trim();
    const jsonMatch = str.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return out;
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const items = Array.isArray(parsed?.reviews) ? parsed.reviews : Array.isArray(parsed) ? parsed : [];
      for (const item of items) {
        const id = Number(item?.id);
        // Strictly ignore any unknown or altered subtitle IDs
        if (!Number.isInteger(id) || !allowedSet.has(id)) continue;
        out.set(id, item);
      }
    } catch (_) {}
    return out;
  }

  /**
   * Approve and apply a validated timestamp proposal to the job's cues.
   */
  public approveTimestampProposal(jobId: string, proposalId: string) {
    const job = this.translationService.getJob(jobId);
    const state = this.jobStates.get(jobId);
    if (!job || !state) throw new NotFoundException('Job workforce state not found');
    const prop = state.timestampProposals.find((p) => p.id === proposalId);
    if (!prop) throw new NotFoundException('Timestamp proposal not found');

    const check = validateTimestampProposal(job.cues, prop.cueIndex, prop.proposedStartMs, prop.proposedEndMs, {
      reason: prop.reason,
      evidence: prop.evidence
    });
    if (!check.valid) {
      prop.status = 'rejected';
      prop.validationError = check.error;
      prop.decidedAt = new Date().toISOString();
      this.persistJobState(state);
      throw new BadRequestException(check.error || 'Timestamp proposal failed deterministic validation');
    }

    const cue = job.cues[prop.cueIndex];
    cue.startMs = prop.proposedStartMs;
    cue.endMs = prop.proposedEndMs;
    cue.startTime = formatMsToSrtTime(prop.proposedStartMs);
    cue.endTime = formatMsToSrtTime(prop.proposedEndMs);
    this.translationService.updateCues(jobId, job.cues);

    prop.status = 'accepted';
    prop.decidedAt = new Date().toISOString();
    state.timestampIssues = auditCuesTimestampQa(job.cues).issues;
    this.persistJobState(state);

    this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
      jobId,
      message: `Approved timestamp correction for cue #${prop.cueIndex + 1}`
    });
    return { ok: true, proposal: prop, remainingTimestampIssues: state.timestampIssues.length };
  }

  public rejectTimestampProposal(jobId: string, proposalId: string) {
    const state = this.jobStates.get(jobId);
    if (!state) throw new NotFoundException('Job workforce state not found');
    const prop = state.timestampProposals.find((p) => p.id === proposalId);
    if (!prop) throw new NotFoundException('Timestamp proposal not found');
    prop.status = 'rejected';
    prop.decidedAt = new Date().toISOString();
    this.persistJobState(state);
    return { ok: true, proposal: prop };
  }
}
