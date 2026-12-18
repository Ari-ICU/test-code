export function getBatchBadge(stage: string): { label: string; cls: string } {
  switch (stage) {
    case 'translating':
      return { label: 'Translating', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/35' };
    case 'translation_completed':
      return { label: 'Draft Ready', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
    case 'reviewing':
      return { label: 'Reviewing', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' };
    case 'ai_corrected':
      return { label: 'AI Corrected', cls: 'bg-teal-500/15 text-teal-300 border-teal-500/35' };
    case 'changes_requested':
      return { label: 'Needs Human Review', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' };
    case 'rechecking':
      return { label: 'Rechecking', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' };
    case 'approved':
      return { label: 'Approved', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
    case 'failed':
      return { label: 'Failed', cls: 'bg-red-500/15 text-red-300 border-red-500/35' };
    default:
      return { label: 'Waiting', cls: 'bg-zinc-700/30 text-zinc-400 border-zinc-600/40' };
  }
}

export type ReviewResult = {
  status: 'running' | 'completed' | 'failed' | 'skipped';
  retries: number;
  approved?: number;
  corrected?: number;
  rejected?: number;
  suggested?: number;
  missing?: number;
  error?: string;
};

type Batch = {
  stage: string;
  correctedCount: number;
  reviewedByChatGpt?: boolean;
  geminiReview?: ReviewResult;
  chatgptReview?: ReviewResult;
};

export function batchStatus(batch: Batch) {
  const reviews = [batch.geminiReview, batch.chatgptReview];
  if (batch.stage === 'failed' || reviews.some(r => r?.status === 'failed')) return 'failed';
  if (reviews.some(r => r?.status === 'running')) return 'reviewing';
  if (batch.stage === 'approved' && batch.correctedCount > 0) return 'ai_corrected';
  return batch.stage;
}

function Result({ name, result }: { name: string; result?: ReviewResult }) {
  if (!result) return null;
  const failed = result.status === 'failed';
  const details = result.status === 'completed'
    ? [result.approved + ' approved', result.corrected + ' corrected',
       result.suggested && result.suggested + ' suggested', result.rejected && result.rejected + ' rejected',
       result.missing && result.missing + ' missing'].filter(Boolean).join(' · ')
    : { running: 'Reviewing…', failed: 'Failed', skipped: 'Skipped' }[result.status];
  return (
    <div className="break-words">
      <span className="inline-block w-16 font-medium text-zinc-200">{name}</span>
      <span className={failed ? 'text-red-400' : 'text-zinc-400'}>{details}</span>
      {result.retries > 0 && <span className="text-sky-300"> · {result.retries} retry {result.retries === 1 ? 'request' : 'requests'}</span>}
      {failed && name === 'ChatGPT' && <div className="text-red-400">{result.error}</div>}
    </div>
  );
}

export function BatchReviewResults({ batch }: { batch: Batch }) {
  return (
    <div className="mt-1.5 text-[11px] leading-5">
      <Result name="Gemini" result={batch.geminiReview} />
      <Result name="ChatGPT" result={batch.chatgptReview} />
      {!batch.chatgptReview && batch.reviewedByChatGpt && <span>ChatGPT reviewed</span>}
    </div>
  );
}
