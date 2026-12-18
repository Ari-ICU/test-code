import { Project, digest, check } from './store';
import { prepare } from './prompts';

export function startAttempt(p: Project, first: string, provider: string) {
  const batch = prepare(p, first);
  const list = (p.attempts ??= []);
  const attempt = 1 + list.filter((a) => a.ids[0] === first && a.stage === batch.stage).length;
  check(!list.some((a) => a.batchId === batch.batchId), 'Duplicate batch');
  list.push({
    batchId: batch.batchId,
    stage: batch.stage,
    room: batch.stage === 'recheck' ? '102' : batch.stage,
    inputHash: digest(batch.prompt),
    contextHash: batch.contextHash,
    evidence: batch.evidence,
    ids: batch.ids,
    provider,
    version: batch.version,
    attempt,
    started: Date.now(),
    result: 'running',
    model: provider === 'browser' ? 'unobserved' : provider
  });
  return batch;
}
export function finishAttempt(p: Project, result: string, output?: string, model?: string) {
  const a = p.attempts?.at(-1);
  if (!a || a.result !== 'running') return;
  a.durationMs = Date.now() - a.started;
  if (model) a.model = model;
  if (typeof output === 'string') a.outputHash = digest(output);
  if (result === 'valid') {
    a.result = result;
    if (p.retry?.first === a.ids[0]) delete p.retry;
  } else {
    a.result = 'paused';
    a.category = result;
    if (['INVALID_OUTPUT', 'INVALID_IDS', 'WRONG_BATCH'].includes(result)) {
      p.retry = { first: a.ids[0], failures: (p.retry?.first === a.ids[0] ? p.retry.failures : 0) + 1 };
    }
  }
}
export function failure(message: string, validation: boolean) {
  const rules = [
    [/timeout|timed out/i, 'TIMEOUT', 'Check whether the previous request completed before retrying.'],
    [
      /quota|usage limit|rate.limit|cooldown|429/i,
      'RATE_LIMITED',
      'Wait for the provider to become available.'
    ],
    [
      /captcha|challenge|login|sign.in|authenticat/i,
      'AUTH_REQUIRED',
      'Complete sign-in or the challenge in Chrome.'
    ],
    [/disconnect|socket|target closed|tab closed/i, 'DISCONNECTED', 'Reconnect the browser before resuming.'],
    [/batch identity/i, 'WRONG_BATCH', 'Response belongs to a different batch.'],
    [/changed id|missing or unexpected/i, 'INVALID_IDS', 'Verify all requested IDs and their order.'],
    [/GGUF|local inference/i, 'LOCAL_UNAVAILABLE', 'Verify the local model configuration.'],
    [/ENOSPC|EACCES|EIO|snapshot|project changed/i, 'STORAGE', 'Check disk space and reload the project.']
  ] as const;
  for (const [pattern, category, reason] of rules) if (pattern.test(message)) return { category, reason };
  return validation
    ? { category: 'INVALID_OUTPUT', reason: 'Invalid response. Check the JSON and Khmer text.' }
    : { category: 'UNAVAILABLE', reason: 'Verify the selected model and account in Workforce.' };
}
