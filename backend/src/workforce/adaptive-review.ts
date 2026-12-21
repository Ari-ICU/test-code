import {createHash} from 'node:crypto';

// Keep the original stable IDs and scene boundaries. Long dialogue needs more
// output tokens for corrections, so give it smaller review batches.
export function reviewSize(cues: any[], requested: number) {
  const chars = cues.reduce((sum, c) => sum + (c.text || '').length + (c.translatedText || '').length, 0);
  const average = chars / Math.max(1, cues.length);
  return Math.max(1, Math.min(Number(requested) || 25, average > 90 ? 10 : average > 55 ? 12 : 15));
}

export function reviewDeadline(count: number) {
  return {
    timeoutMs: Math.max(180000, Math.min(360000, 120000 + 12000 * count)),
    firstReviewRowTimeoutMs: 180000,
    expectReviewJson: true,
    reviewIdleMs: 90000
  };
}

export function reviewAccounts(workers: any[], model: string, fallback: string) {
  const slug = model.toLowerCase().trim().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');
  const eligible = workers.filter(w => w.provider !== 'chatgpt' && w.availableModels?.includes(slug)
    && (!w.controller?.status || w.controller.status === 'ready')
    && w.controller?.page !== null && !w.controller?.isProcessingQueue && !w.controller?.page?.isClosed?.());
  eligible.sort((a,b) => Number(b.id === fallback) - Number(a.id === fallback));
  const selected: string[] = [];
  const tabs = new Set();
  for (const worker of eligible) {
    const tab = worker.controller?.page || worker.controller || worker.id;
    if (tabs.has(tab) || selected.includes(worker.id)) continue;
    tabs.add(tab);
    selected.push(worker.id);
    if (selected.length === 2) break;
  }
  return selected.length ? selected : [fallback];
}

// A cache hit must cover the same draft, context and review policy.
export function reviewKey(job: any, model: string, finalQa: boolean) {
  return createHash('sha256').update(JSON.stringify([
    'v8', job.id, job.cuesVersion, job.seriesId, job.seriesRevision, job.glossaryVersion,
    job.episodeGlossary, job.movieContext, job.translationStyle, job.targetLanguage,
    job.allowedEnglishTerms, job.allowedChineseTerms, model, finalQa, job.cues
  ])).digest('hex');
}
