export type AutosaveState = 'saved' | 'saving' | 'error';

export interface AutosaveStatusSnapshot {
  state: AutosaveState;
  error: string | null;
  latestRevision: number;
  acknowledgedRevision: number;
  hasUnsavedChanges: boolean;
}

export interface SaveCuesResult {
  ok?: boolean;
  stale?: boolean;
  revision?: number | null;
}

export type SaveCuesFn<TCue = any> = (
  jobId: string,
  cues: TCue[],
  revision: number
) => Promise<SaveCuesResult | void>;

export interface SubtitleAutosaveOptions<TCue = any> {
  debounceMs?: number;
  saveFn: SaveCuesFn<TCue>;
  onStatusChange?: (status: AutosaveStatusSnapshot) => void;
  /**
   * When true (default), rapid edits arriving while a request is in flight are
   * coalesced into one follow-up save rather than flooding the network.
   * Even when false (concurrent requests allowed), monotonic revisions guarantee
   * older responses never overwrite newer state.
   */
  coalesceInFlight?: boolean;
}

export interface PendingSnapshot<TCue> {
  jobId: string;
  cues: TCue[];
  revision: number;
}

interface JobAutosaveState<TCue> {
  jobId: string;
  latestRevision: number;
  acknowledgedRevision: number;
  latestSnapshot?: PendingSnapshot<TCue>;
  pending: PendingSnapshot<TCue> | null;
  failedSnapshot: PendingSnapshot<TCue> | null;
  inFlightCount: number;
  lastError: string | null;
}

interface FlushWaiter {
  jobId?: string;
  resolve: () => void;
  reject: (err: Error) => void;
}

/**
 * Race-safe, debounced subtitle autosave coordinator.
 *
 * Guarantees:
 * - Debounces rapid keystrokes (default 500ms) to avoid unnecessary API calls.
 * - Assigns strictly monotonic revisions per job and sends them to the backend.
 * - Protects against delayed / out-of-order HTTP responses and stale failures.
 * - Rejects `flush()` whenever unsaved or failed snapshots remain (never reports false success).
 * - Preserves pending and failed snapshots across job switches so edits are never silently discarded.
 */
export class SubtitleAutosaveController<TCue = any> {
  private readonly debounceMs: number;
  private readonly saveFn: SaveCuesFn<TCue>;
  private readonly onStatusChange?: (status: AutosaveStatusSnapshot) => void;
  private readonly coalesceInFlight: boolean;

  private activeJobId: string | null = null;
  private readonly jobs = new Map<string, JobAutosaveState<TCue>>();
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly flushWaiters: FlushWaiter[] = [];

  constructor(options: SubtitleAutosaveOptions<TCue>) {
    this.debounceMs = options.debounceMs ?? 500;
    this.saveFn = options.saveFn;
    this.onStatusChange = options.onStatusChange;
    this.coalesceInFlight = options.coalesceInFlight ?? true;
  }

  private getOrCreateJob(jobId: string): JobAutosaveState<TCue> {
    let job = this.jobs.get(jobId);
    if (!job) {
      job = {
        jobId,
        latestRevision: 0,
        acknowledgedRevision: 0,
        pending: null,
        failedSnapshot: null,
        inFlightCount: 0,
        lastError: null
      };
      this.jobs.set(jobId, job);
    }
    return job;
  }

  resumeRevision(id: string, revision: number) {
    if (!Number.isSafeInteger(revision) || revision <= 0) return;
    const job = this.getOrCreateJob(id);
    if (this.isJobSaving(job) || job.failedSnapshot) return;
    job.latestRevision = Math.max(job.latestRevision,revision);
    job.acknowledgedRevision = Math.max(job.acknowledgedRevision,revision);
  }

  private isJobSaving(job: JobAutosaveState<TCue>): boolean {
    return (
      job.pending !== null ||
      this.debounceTimers.has(job.jobId) ||
      (job.inFlightCount > 0 && job.acknowledgedRevision < job.latestRevision)
    );
  }

  private isJobIdle(job: JobAutosaveState<TCue>): boolean {
    return job.inFlightCount === 0 && job.pending === null && !this.debounceTimers.has(job.jobId);
  }

  private hasJobUnsavedData(job: JobAutosaveState<TCue>): boolean {
    return (
      job.pending !== null ||
      job.failedSnapshot !== null ||
      this.debounceTimers.has(job.jobId) ||
      job.acknowledgedRevision < job.latestRevision
    );
  }

  public getStatus(): AutosaveStatusSnapshot {
    const activeJob = this.activeJobId ? this.jobs.get(this.activeJobId) : undefined;
    let anySaving = false;
    let failedJob: JobAutosaveState<TCue> | null = null;

    if (activeJob?.failedSnapshot) {
      failedJob = activeJob;
    }

    for (const job of this.jobs.values()) {
      if (this.isJobSaving(job)) {
        anySaving = true;
      }
      if (!failedJob && job.failedSnapshot) {
        failedJob = job;
      }
    }

    const state: AutosaveState = anySaving ? 'saving' : failedJob ? 'error' : 'saved';
    const error = state === 'error' ? failedJob?.lastError || 'Failed to save subtitle changes' : null;

    return {
      state,
      error,
      latestRevision: activeJob?.latestRevision ?? 0,
      acknowledgedRevision: activeJob?.acknowledgedRevision ?? 0,
      hasUnsavedChanges: this.hasUnsavedChanges()
    };
  }

  public hasUnsavedChanges(jobId?: string): boolean {
    if (jobId) {
      const job = this.jobs.get(jobId);
      return job ? this.hasJobUnsavedData(job) : false;
    }
    for (const job of this.jobs.values()) {
      if (this.hasJobUnsavedData(job)) return true;
    }
    return false;
  }

  public hasPendingForJob(jobId: string | null | undefined): boolean {
    if (!jobId) return false;
    return this.hasUnsavedChanges(jobId);
  }

  public getFailedSnapshot(jobId?: string): PendingSnapshot<TCue> | null {
    if (jobId) {
      return this.jobs.get(jobId)?.failedSnapshot ?? null;
    }
    if (this.activeJobId) {
      const activeFailed = this.jobs.get(this.activeJobId)?.failedSnapshot;
      if (activeFailed) return activeFailed;
    }
    for (const job of this.jobs.values()) {
      if (job.failedSnapshot) return job.failedSnapshot;
    }
    return null;
  }

  // Include requests already dispatched but still awaiting acknowledgement.
  public unsavedSnapshots(): PendingSnapshot<TCue>[] {
    const result: PendingSnapshot<TCue>[] = [];
    for (const job of this.jobs.values()) {
      if (job.latestSnapshot && this.hasJobUnsavedData(job)) result.push(job.latestSnapshot);
    }
    return result;
  }

  public getFailedSnapshots(): Array<PendingSnapshot<TCue>> {
    const out: Array<PendingSnapshot<TCue>> = [];
    for (const job of this.jobs.values()) {
      if (job.failedSnapshot) out.push(job.failedSnapshot);
    }
    return out;
  }

  private emitStatus() {
    this.onStatusChange?.(this.getStatus());
  }

  private clearTimerForJob(jobId: string) {
    const timer = this.debounceTimers.get(jobId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.debounceTimers.delete(jobId);
    }
  }

  private getTargetJobs(jobId?: string): Array<JobAutosaveState<TCue>> {
    if (jobId) {
      const job = this.jobs.get(jobId);
      return job ? [job] : [];
    }
    return Array.from(this.jobs.values());
  }

  private findUnsavedFailure(targets: Array<JobAutosaveState<TCue>>): Error | null {
    for (const job of targets) {
      if (job.failedSnapshot !== null) {
        return new Error(job.lastError || `Failed to save subtitle changes for job ${job.jobId}`);
      }
      if (job.acknowledgedRevision < job.latestRevision) {
        return new Error(job.lastError || `Unsaved subtitle changes remain for job ${job.jobId}`);
      }
    }
    return null;
  }

  private settleWaitersIfIdle() {
    if (this.flushWaiters.length === 0) return;
    let i = 0;
    while (i < this.flushWaiters.length) {
      const waiter = this.flushWaiters[i];
      const targets = this.getTargetJobs(waiter.jobId);
      const allIdle = targets.every((job) => this.isJobIdle(job));
      if (!allIdle) {
        i++;
        continue;
      }
      this.flushWaiters.splice(i, 1);
      const failure = this.findUnsavedFailure(targets);
      if (failure) {
        waiter.reject(failure);
      } else {
        waiter.resolve();
      }
    }
  }

  /**
   * Queue a debounced save for the latest cue array.
   * Returns the monotonic revision assigned to this edit.
   * When switching to a different job, pending edits for the previous job are
   * flushed immediately and any failed snapshots for the previous job are preserved.
   */
  public scheduleSave(jobId: string, cues: TCue[]): number {
    if (!jobId) return this.getStatus().latestRevision;

    // When switching jobs, flush pending edits for the previous job without discarding failed snapshots
    if (this.activeJobId && this.activeJobId !== jobId) {
      const previousJobId = this.activeJobId;
      this.clearTimerForJob(previousJobId);
      const prevJob = this.jobs.get(previousJobId);
      if (prevJob?.pending) {
        void this.dispatchPendingForJob(previousJobId, true);
      }
    }

    this.activeJobId = jobId;
    const job = this.getOrCreateJob(jobId);
    job.latestRevision += 1;
    const rev = job.latestRevision;

    // Clone shallowly so later local array mutations never mutate the queued snapshot
    job.pending = {
      jobId,
      cues: cues.map((c) => (c && typeof c === 'object' ? { ...(c as any) } : c)),
      revision: rev
    };
    job.latestSnapshot = job.pending;
    // Newer edit for THIS job supersedes its own earlier failed snapshot (other jobs stay preserved)
    job.failedSnapshot = null;
    job.lastError = null;
    this.emitStatus();

    this.clearTimerForJob(jobId);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(jobId);
      void this.dispatchPendingForJob(jobId, false);
    }, this.debounceMs);
    this.debounceTimers.set(jobId, timer);

    return rev;
  }

  /**
   * Immediately persist any debounced or queued edit without waiting for the timer.
   * Rejects if unsaved/failed data remains after in-flight saves settle.
   */
  public flush(jobId?: string): Promise<void> {
    const targets = this.getTargetJobs(jobId);
    for (const job of targets) {
      this.clearTimerForJob(job.jobId);
      if (job.pending) {
        void this.dispatchPendingForJob(job.jobId, true);
      }
    }

    const updatedTargets = this.getTargetJobs(jobId);
    const allIdle = updatedTargets.every((job) => this.isJobIdle(job));
    if (allIdle) {
      const failure = this.findUnsavedFailure(updatedTargets);
      return failure ? Promise.reject(failure) : Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      this.flushWaiters.push({ jobId, resolve, reject });
    });
  }

  /**
   * Flush pending edits for the current job before switching to another job.
   * Rejects without discarding edits if the current job has failed/unsaved snapshots.
   */
  public async switchJob(nextJobId: string | null): Promise<void> {
    if (this.activeJobId && this.activeJobId !== nextJobId) {
      await this.flush(this.activeJobId);
    }
    this.activeJobId = nextJobId;
    this.emitStatus();
  }

  /**
   * Manually retry the latest failed (or unsaved) edit snapshot(s).
   */
  public retry(jobId?: string): Promise<void> {
    const targets = this.getTargetJobs(jobId);
    let queuedAny = false;
    for (const job of targets) {
      if (!job.pending && job.failedSnapshot) {
        job.pending = job.failedSnapshot;
        job.failedSnapshot = null;
        job.lastError = null;
        queuedAny = true;
      }
    }
    if (queuedAny) {
      this.emitStatus();
    }
    return this.flush(jobId);
  }

  /**
   * Cancel pending timers and explicitly clear controller state (call flush() first if saving is desired).
   */
  public reset() {
    for (const jobId of Array.from(this.debounceTimers.keys())) {
      this.clearTimerForJob(jobId);
    }
    this.activeJobId = null;
    this.jobs.clear();
    this.emitStatus();
    const waiters = this.flushWaiters.splice(0, this.flushWaiters.length);
    for (const waiter of waiters) {
      waiter.resolve();
    }
  }

  private async dispatchPendingForJob(jobId: string, forceImmediate = false): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || !job.pending) {
      this.settleWaitersIfIdle();
      return;
    }
    if (this.coalesceInFlight && !forceImmediate && job.inFlightCount > 0) {
      // Wait for the active in-flight save to finish; its finally block will dispatch the coalesced latest snapshot
      return;
    }

    const snapshot = job.pending;
    job.pending = null;
    job.inFlightCount += 1;
    job.lastError = null;
    this.emitStatus();

    try {
      await this.saveFn(snapshot.jobId, snapshot.cues, snapshot.revision);

      // Ignore responses if controller was reset while request was in flight
      if (this.jobs.get(jobId) !== job) return;

      if (snapshot.revision > job.acknowledgedRevision) {
        job.acknowledgedRevision = snapshot.revision;
        if (job.latestSnapshot?.revision === snapshot.revision) job.latestSnapshot = undefined;
      }
      if (
        job.acknowledgedRevision >= job.latestRevision &&
        job.pending === null &&
        !this.debounceTimers.has(jobId)
      ) {
        job.failedSnapshot = null;
        job.lastError = null;
      }
      this.emitStatus();
    } catch (err: any) {
      // Ignore failures if controller was reset while request was in flight
      if (this.jobs.get(jobId) !== job) return;

      // Only preserve & surface failure if no newer edit has already superseded or succeeded after this revision
      if (
        snapshot.revision >= job.latestRevision &&
        job.acknowledgedRevision < snapshot.revision &&
        job.pending === null
      ) {
        job.failedSnapshot = snapshot;
        job.lastError = err?.message || 'Failed to save subtitle changes';
        this.emitStatus();
      }
    } finally {
      if (this.jobs.get(jobId) === job) {
        job.inFlightCount = Math.max(0, job.inFlightCount - 1);
        if (job.pending !== null && !this.debounceTimers.has(jobId)) {
          void this.dispatchPendingForJob(jobId, false);
        } else {
          this.settleWaitersIfIdle();
        }
      } else {
        this.settleWaitersIfIdle();
      }
    }
  }
}
