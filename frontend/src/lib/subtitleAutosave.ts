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

interface PendingSnapshot<TCue> {
  jobId: string;
  cues: TCue[];
  revision: number;
}

/**
 * Race-safe, debounced subtitle autosave coordinator.
 *
 * Guarantees:
 * - Debounces rapid keystrokes (default 500ms) to avoid unnecessary API calls.
 * - Assigns strictly monotonic revisions per edit and sends them to the backend.
 * - Protects against delayed / out-of-order HTTP responses and stale failures.
 * - Supports immediate flush (on blur, cue switch, or job switch) and manual retry.
 */
export class SubtitleAutosaveController<TCue = any> {
  private readonly debounceMs: number;
  private readonly saveFn: SaveCuesFn<TCue>;
  private readonly onStatusChange?: (status: AutosaveStatusSnapshot) => void;
  private readonly coalesceInFlight: boolean;

  private activeJobId: string | null = null;
  private latestRevision = 0;
  private acknowledgedRevision = 0;
  private state: AutosaveState = 'saved';
  private lastError: string | null = null;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pending: PendingSnapshot<TCue> | null = null;
  private failedSnapshot: PendingSnapshot<TCue> | null = null;
  private inFlightCount = 0;
  private flushWaiters: Array<() => void> = [];

  constructor(options: SubtitleAutosaveOptions<TCue>) {
    this.debounceMs = options.debounceMs ?? 500;
    this.saveFn = options.saveFn;
    this.onStatusChange = options.onStatusChange;
    this.coalesceInFlight = options.coalesceInFlight ?? true;
  }

  public getStatus(): AutosaveStatusSnapshot {
    return {
      state: this.state,
      error: this.lastError,
      latestRevision: this.latestRevision,
      acknowledgedRevision: this.acknowledgedRevision,
      hasUnsavedChanges: this.hasUnsavedChanges()
    };
  }

  public hasUnsavedChanges(): boolean {
    return (
      this.pending !== null ||
      this.failedSnapshot !== null ||
      this.inFlightCount > 0 ||
      this.acknowledgedRevision < this.latestRevision
    );
  }

  public hasPendingForJob(jobId: string | null | undefined): boolean {
    if (!jobId || this.activeJobId !== jobId) return false;
    return this.hasUnsavedChanges();
  }

  private emitStatus() {
    this.onStatusChange?.(this.getStatus());
  }

  private resolveWaitersIfIdle() {
    if (this.inFlightCount === 0 && this.pending === null && this.debounceTimer === null) {
      const waiters = this.flushWaiters.splice(0, this.flushWaiters.length);
      for (const resolve of waiters) resolve();
    }
  }

  private clearTimer() {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /**
   * Queue a debounced save for the latest cue array.
   * Returns the monotonic revision assigned to this edit.
   */
  public scheduleSave(jobId: string, cues: TCue[]): number {
    if (!jobId) return this.latestRevision;

    // If switching to a different job while old edits were pending, flush the old job first
    if (this.activeJobId && this.activeJobId !== jobId) {
      void this.flush();
      this.latestRevision = 0;
      this.acknowledgedRevision = 0;
      this.failedSnapshot = null;
    }

    this.activeJobId = jobId;
    this.latestRevision += 1;
    const rev = this.latestRevision;
    // Clone shallowly so later local array mutations never mutate the queued snapshot
    this.pending = {
      jobId,
      cues: cues.map((c) => (c && typeof c === 'object' ? { ...(c as any) } : c)),
      revision: rev
    };
    this.failedSnapshot = null;
    this.state = 'saving';
    this.lastError = null;
    this.emitStatus();

    this.clearTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.dispatchPending();
    }, this.debounceMs);

    return rev;
  }

  /**
   * Immediately persist any debounced or queued edit without waiting for the timer.
   */
  public flush(): Promise<void> {
    this.clearTimer();
    if (this.pending) {
      void this.dispatchPending(true);
    }
    if (this.inFlightCount === 0 && this.pending === null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.flushWaiters.push(resolve);
    });
  }

  /**
   * Manually retry the latest failed (or unsaved) edit snapshot.
   */
  public retry(): Promise<void> {
    if (this.pending) {
      return this.flush();
    }
    if (this.failedSnapshot) {
      this.pending = this.failedSnapshot;
      this.failedSnapshot = null;
      this.state = 'saving';
      this.lastError = null;
      this.emitStatus();
      return this.flush();
    }
    return Promise.resolve();
  }

  /**
   * Cancel pending timer and reset controller state (call flush() before reset if saving is desired).
   */
  public reset() {
    this.clearTimer();
    this.activeJobId = null;
    this.latestRevision = 0;
    this.acknowledgedRevision = 0;
    this.pending = null;
    this.failedSnapshot = null;
    this.state = 'saved';
    this.lastError = null;
    this.emitStatus();
    this.resolveWaitersIfIdle();
  }

  private async dispatchPending(forceImmediate = false): Promise<void> {
    if (!this.pending) {
      this.resolveWaitersIfIdle();
      return;
    }
    if (this.coalesceInFlight && !forceImmediate && this.inFlightCount > 0) {
      // Wait for the active in-flight save to finish; its finally block will dispatch the coalesced latest snapshot
      return;
    }

    const snapshot = this.pending;
    this.pending = null;
    this.inFlightCount += 1;

    if (snapshot.jobId === this.activeJobId) {
      this.state = 'saving';
      this.lastError = null;
      this.emitStatus();
    }

    try {
      await this.saveFn(snapshot.jobId, snapshot.cues, snapshot.revision);

      // Ignore responses for a previous job or superseded by a newer acknowledged revision
      if (snapshot.jobId === this.activeJobId) {
        if (snapshot.revision > this.acknowledgedRevision) {
          this.acknowledgedRevision = snapshot.revision;
        }
        // Only mark "saved" if this response satisfies the very latest user edit
        if (
          this.acknowledgedRevision >= this.latestRevision &&
          this.pending === null &&
          this.debounceTimer === null
        ) {
          this.failedSnapshot = null;
          this.state = 'saved';
          this.lastError = null;
          this.emitStatus();
        }
      }
    } catch (err: any) {
      // Only surface failure if no newer edit has already superseded or succeeded after this revision
      if (
        snapshot.jobId === this.activeJobId &&
        snapshot.revision >= this.latestRevision &&
        this.acknowledgedRevision < snapshot.revision &&
        this.pending === null
      ) {
        this.failedSnapshot = snapshot;
        this.state = 'error';
        this.lastError = err?.message || 'Failed to save subtitle changes';
        this.emitStatus();
      }
    } finally {
      this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      if (this.pending !== null && this.debounceTimer === null) {
        void this.dispatchPending();
      } else {
        this.resolveWaitersIfIdle();
      }
    }
  }
}
