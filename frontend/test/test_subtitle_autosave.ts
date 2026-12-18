import assert from 'assert';
import { SubtitleAutosaveController, AutosaveStatusSnapshot } from '../src/lib/subtitleAutosave';

interface MockCue {
  subtitleId: number;
  startMs: number;
  endMs: number;
  text: string;
  translatedText: string;
}

function makeDeferred<T = void>() {
  let resolve!: (val?: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res as (val?: T) => void;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function runSubtitleAutosaveTests() {
  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  console.log('\n[Frontend Autosave Reliability Tests: M-02]');

  {
    let revision=0;
    const ctrl=new SubtitleAutosaveController<MockCue>({saveFn:async (_id,_cues,rev)=>{revision=rev}});
    ctrl.resumeRevision('restored',27);
    ctrl.scheduleSave('restored',[]);
    await ctrl.flush();
    assert.strictEqual(revision,28);
    pass('Restored revisions advance after a browser reload');
  }

  {
    const gate = makeDeferred();
    const ctrl = new SubtitleAutosaveController<MockCue>({ saveFn: () => gate.promise });
    ctrl.scheduleSave('reload', []);
    assert.strictEqual(ctrl.unsavedSnapshots()[0].revision, 1);
    const flushed = ctrl.flush();
    assert.strictEqual(ctrl.unsavedSnapshots()[0].revision, 1);
    gate.resolve();
    await flushed;
    assert.deepStrictEqual(ctrl.unsavedSnapshots(), []);
    pass('Navigation backup covers queued and in-flight edits until acknowledged');
  }

  // 1. Debouncing rapid keystrokes avoids unnecessary API calls and persists only the latest edit
  {
    const calls: Array<{ jobId: string; text: string; revision: number }> = [];
    const statuses: string[] = [];
    const ctrl = new SubtitleAutosaveController<MockCue>({
      debounceMs: 40,
      saveFn: async (jobId, cues, revision) => {
        calls.push({ jobId, text: cues[0].translatedText, revision });
      },
      onStatusChange: (s) => statuses.push(s.state)
    });

    const base: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: '你好', translatedText: '' };
    ctrl.scheduleSave('job_1', [{ ...base, translatedText: 'ស' }]);
    ctrl.scheduleSave('job_1', [{ ...base, translatedText: 'សួ' }]);
    ctrl.scheduleSave('job_1', [{ ...base, translatedText: 'សួស្តី' }]);

    assert.strictEqual(calls.length, 0, 'Should not fire immediately during debounce window');
    assert.strictEqual(ctrl.getStatus().state, 'saving');
    assert.strictEqual(ctrl.hasPendingForJob('job_1'), true);

    await new Promise((r) => setTimeout(r, 70));
    assert.strictEqual(calls.length, 1, 'Rapid edits should collapse into a single API call');
    assert.strictEqual(calls[0].text, 'សួស្តី', 'Only the latest edit should be sent');
    assert.strictEqual(calls[0].revision, 3);
    assert.strictEqual(ctrl.getStatus().state, 'saved');
    assert.strictEqual(ctrl.hasPendingForJob('job_1'), false);
    pass('1. Debounces rapid edits into one request and transitions saving -> saved');
  }

  // 2. Out-of-order delayed responses: older response finishing AFTER newer response never overwrites newer state
  {
    const deferreds: Array<{ rev: number; text: string; def: ReturnType<typeof makeDeferred> }> = [];
    const serverState = { lastRevision: 0, text: '' };
    let latestStatus: AutosaveStatusSnapshot | null = null;

    const ctrl = new SubtitleAutosaveController<MockCue>({
      debounceMs: 20,
      coalesceInFlight: false,
      saveFn: async (_jobId, cues, revision) => {
        const def = makeDeferred();
        deferreds.push({ rev: revision, text: cues[0].translatedText, def });
        await def.promise;
        // Simulate server monotonic revision guard
        if (revision >= serverState.lastRevision) {
          serverState.lastRevision = revision;
          serverState.text = cues[0].translatedText;
        }
      },
      onStatusChange: (s) => {
        latestStatus = s;
      }
    });

    const base: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: '你好', translatedText: '' };
    ctrl.scheduleSave('job_2', [{ ...base, translatedText: 'OLD_EDIT_1' }]);
    const flush1 = ctrl.flush();
    ctrl.scheduleSave('job_2', [{ ...base, translatedText: 'NEW_EDIT_2' }]);
    const flush2 = ctrl.flush();

    assert.strictEqual(deferreds.length, 2, 'Two overlapping requests dispatched');
    // Resolve NEWER request #2 FIRST
    deferreds[1].def.resolve();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(serverState.text, 'NEW_EDIT_2');
    assert.strictEqual(ctrl.getStatus().state, 'saved');
    assert.strictEqual(ctrl.getStatus().acknowledgedRevision, 2);

    // Now delay & resolve OLDER request #1 AFTER #2
    deferreds[0].def.resolve();
    await Promise.all([flush1, flush2]);
    assert.strictEqual(serverState.text, 'NEW_EDIT_2', 'Older response must not overwrite newer persisted edit');
    assert.strictEqual(ctrl.getStatus().state, 'saved');
    assert.strictEqual(latestStatus!.acknowledgedRevision, 2);
    pass('2. Delayed older response finishing after newer edit never overwrites newer edit or regresses state');
  }

  // 3. Delayed older request REJECTING after newer edit succeeded must NOT regress state to error
  {
    const deferreds: Array<{ rev: number; def: ReturnType<typeof makeDeferred> }> = [];
    const ctrl = new SubtitleAutosaveController<MockCue>({
      debounceMs: 20,
      coalesceInFlight: false,
      saveFn: async (_jobId, _cues, revision) => {
        const def = makeDeferred();
        deferreds.push({ rev: revision, def });
        return def.promise;
      }
    });

    const base: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: '你好', translatedText: '' };
    ctrl.scheduleSave('job_3', [{ ...base, translatedText: 'FIRST' }]);
    const p1 = ctrl.flush();
    ctrl.scheduleSave('job_3', [{ ...base, translatedText: 'SECOND' }]);
    const p2 = ctrl.flush();

    deferreds[1].def.resolve();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(ctrl.getStatus().state, 'saved');

    // Older request now fails with network error
    deferreds[0].def.reject(new Error('Stale timeout'));
    await Promise.all([p1, p2]);
    assert.strictEqual(ctrl.getStatus().state, 'saved', 'Stale rejection must NOT turn newer saved state into error');
    assert.strictEqual(ctrl.getStatus().error, null);
    pass('3. Stale failure from an older superseded request does not regress saved state');
  }

  // 4. Coalescing edits during an in-flight save + switching cues without losing edits
  {
    const dispatched: Array<{ rev: number; cue1: string; cue2: string }> = [];
    const firstDef = makeDeferred();
    let callNum = 0;

    const ctrl = new SubtitleAutosaveController<MockCue>({
      debounceMs: 20,
      coalesceInFlight: true,
      saveFn: async (_jobId, cues, revision) => {
        callNum++;
        dispatched.push({
          rev: revision,
          cue1: cues[0].translatedText,
          cue2: cues[1].translatedText
        });
        if (callNum === 1) {
          await firstDef.promise;
        }
      }
    });

    const c1: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: 'A', translatedText: 'a1' };
    const c2: MockCue = { subtitleId: 2, startMs: 1100, endMs: 2000, text: 'B', translatedText: 'b0' };

    ctrl.scheduleSave('job_4', [c1, c2]);
    await new Promise((r) => setTimeout(r, 35));
    assert.strictEqual(dispatched.length, 1, 'First edit dispatched and currently in flight');

    // While first save is in flight, user edits cue #1 again AND switches to cue #2 and edits it
    ctrl.scheduleSave('job_4', [{ ...c1, translatedText: 'a2' }, c2]);
    ctrl.scheduleSave('job_4', [{ ...c1, translatedText: 'a2' }, { ...c2, translatedText: 'b1' }]);
    await new Promise((r) => setTimeout(r, 35));
    assert.strictEqual(dispatched.length, 1, 'Coalesced follow-up waits while first request is in flight');

    // Finish first request -> coalesced latest edit across BOTH cues dispatches automatically
    firstDef.resolve();
    await ctrl.flush();
    assert.strictEqual(dispatched.length, 2, 'Exactly one coalesced follow-up request dispatched');
    assert.strictEqual(dispatched[1].cue1, 'a2');
    assert.strictEqual(dispatched[1].cue2, 'b1');
    assert.strictEqual(ctrl.getStatus().state, 'saved');
    pass('4. Coalesces edits during slow in-flight saves and preserves edits across cue switches');
  }

  // 5. Save failure rejects flush(), surfaces error state, keeps failedSnapshot recoverable, and retry() recovers cleanly
  {
    let shouldFail = true;
    let savedText = '';
    const ctrl = new SubtitleAutosaveController<MockCue>({
      debounceMs: 20,
      saveFn: async (_jobId, cues) => {
        if (shouldFail) throw new Error('Network offline');
        savedText = cues[0].translatedText;
      }
    });

    const base: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: '你好', translatedText: 'សួស្តី' };
    ctrl.scheduleSave('job_5', [base]);
    await assert.rejects(() => ctrl.flush(), /Network offline/, 'Failed autosave must NOT resolve flush() as successful');

    assert.strictEqual(ctrl.getStatus().state, 'error');
    assert.strictEqual(ctrl.getStatus().error, 'Network offline');
    assert.strictEqual(ctrl.hasUnsavedChanges(), true);
    assert.ok(ctrl.getFailedSnapshot('job_5'), 'Failed snapshot must remain recoverable');

    // Calling flush() again while failedSnapshot still exists must NOT report success
    await assert.rejects(() => ctrl.flush(), /Network offline/, 'Subsequent flush() while failedSnapshot remains must still reject');
    assert.ok(ctrl.getFailedSnapshot('job_5'), 'Failed snapshot must remain intact after failed flush()');

    shouldFail = false;
    await ctrl.retry();
    assert.strictEqual(ctrl.getStatus().state, 'saved');
    assert.strictEqual(ctrl.getStatus().error, null);
    assert.strictEqual(savedText, 'សួស្តី');
    assert.strictEqual(ctrl.hasUnsavedChanges(), false);
    assert.strictEqual(ctrl.getFailedSnapshot('job_5'), null);
    pass('5. Failed save rejects flush(), preserves failedSnapshot, and manual retry() recovers cleanly');
  }

  // 6. Job switching does NOT silently discard failed or pending edits from previous job
  {
    const savedByJob = new Map<string, string>();
    const failJobs = new Set<string>(['job_A']);

    const ctrl = new SubtitleAutosaveController<MockCue>({
      debounceMs: 30,
      saveFn: async (jobId, cues) => {
        if (failJobs.has(jobId)) {
          throw new Error(`Save failed for ${jobId}`);
        }
        savedByJob.set(jobId, cues[0].translatedText);
      }
    });

    const cueA: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: 'A', translatedText: 'កែប្រែ A' };
    const cueB: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: 'B', translatedText: 'កែប្រែ B' };

    // Edit job_A and fail
    ctrl.scheduleSave('job_A', [cueA]);
    await assert.rejects(() => ctrl.flush(), /Save failed for job_A/);
    assert.ok(ctrl.getFailedSnapshot('job_A'), 'job_A failed snapshot must be preserved');

    // Explicit switchJob must reject rather than silently discarding job_A edits
    await assert.rejects(() => ctrl.switchJob('job_B'), /Save failed for job_A/);
    assert.ok(ctrl.getFailedSnapshot('job_A'), 'switchJob failure must preserve job_A failed snapshot');

    // Even if caller schedules an edit directly on job_B, job_A's failed snapshot must NOT be cleared
    ctrl.scheduleSave('job_B', [cueB]);
    await assert.rejects(() => ctrl.flush(), /Save failed for job_A/, 'Global flush() must report job_A unsaved failure');
    assert.strictEqual(savedByJob.get('job_B'), 'កែប្រែ B', 'job_B edit still saves cleanly');
    assert.strictEqual(ctrl.hasPendingForJob('job_B'), false);
    assert.strictEqual(ctrl.hasPendingForJob('job_A'), true, 'job_A must still report unsaved edits');
    assert.ok(ctrl.getFailedSnapshot('job_A'), 'job_A failed snapshot must still be recoverable after job_B edit');
    assert.strictEqual(ctrl.getStatus().state, 'error', 'UI status must continue surfacing unsaved job_A failure');

    // Recover job_A once network returns
    failJobs.delete('job_A');
    await ctrl.retry();
    assert.strictEqual(savedByJob.get('job_A'), 'កែប្រែ A', 'job_A edits must be recovered on retry()');
    assert.strictEqual(ctrl.getStatus().state, 'saved');
    assert.strictEqual(ctrl.hasUnsavedChanges(), false);
    pass('6. Job switching preserves previous job failed snapshots and recovers them cleanly via retry()');
  }

  // 7. Multiple concurrent calls to flush() all settle together accurately (success and failure)
  {
    const defSuccess = makeDeferred();
    let saveCalls = 0;
    const ctrlOk = new SubtitleAutosaveController<MockCue>({
      debounceMs: 50,
      saveFn: async () => {
        saveCalls++;
        await defSuccess.promise;
      }
    });

    const base: MockCue = { subtitleId: 1, startMs: 0, endMs: 1000, text: 'X', translatedText: 'Y' };
    ctrlOk.scheduleSave('job_7a', [base]);
    const f1 = ctrlOk.flush();
    const f2 = ctrlOk.flush();
    const f3 = ctrlOk.flush();
    assert.strictEqual(saveCalls, 1, 'Multiple flush() calls must not trigger duplicate saves');
    defSuccess.resolve();
    await Promise.all([f1, f2, f3]);
    assert.strictEqual(ctrlOk.getStatus().state, 'saved');

    const defFail = makeDeferred();
    const ctrlErr = new SubtitleAutosaveController<MockCue>({
      debounceMs: 50,
      saveFn: async () => {
        await defFail.promise;
      }
    });
    ctrlErr.scheduleSave('job_7b', [base]);
    const e1 = ctrlErr.flush();
    const e2 = ctrlErr.flush();
    defFail.reject(new Error('Disk full'));
    const results = await Promise.allSettled([e1, e2]);
    assert.strictEqual(results[0].status, 'rejected');
    assert.strictEqual(results[1].status, 'rejected');
    pass('7. Multiple concurrent flush() calls share one save and all settle accurately on success or failure');
  }

  console.log(`\n✅ ALL ${passed} FRONTEND AUTOSAVE RELIABILITY TESTS PASSED!\n`);
}
