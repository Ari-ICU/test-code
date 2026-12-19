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
  lastError?: string | null;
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

export function ReviewError({message}: {message: string}) {
  const batch = message.match(/Strict JSON validation rejected (?:Gemini Pro )?batch (\d+)/i);
  const issue = /Unexpected review field "corrections?"/.test(message)
    ? 'The reviewer used an unsupported correction format.'
    : /malformed_json/.test(message) ? 'The reviewer returned unreadable JSON.' : null;
  if (!batch || !issue) return <div className="break-words">{message}</div>;
  return (
    <details className="min-w-0 break-words">
      <summary className="cursor-pointer">
        Batch #{batch[1]} · {issue} Draft retained. Use Resume unfinished.
      </summary>
      <div className="mt-1 select-text text-zinc-400">{message}</div>
    </details>
  );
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
      {failed && name === 'ChatGPT' && result.error && <div className="text-red-400"><ReviewError message={result.error}/></div>}
    </div>
  );
}

export function BatchReviewResults({ batch }: { batch: Batch }) {
  return (
    <div className="mt-1.5 text-[11px] leading-5">
      <Result name="Gemini" result={batch.geminiReview} />
      <Result name="ChatGPT" result={batch.chatgptReview} />
      {batch.lastError && batch.lastError !== batch.chatgptReview?.error && (
        <div className="mt-1 text-red-400"><ReviewError message={batch.lastError}/></div>
      )}
      {!batch.chatgptReview && batch.reviewedByChatGpt && <span>ChatGPT reviewed</span>}
    </div>
  );
}

export function canResumeBatch(batch: Batch & {pendingRecheck?:boolean}) {
  return !!batch.pendingRecheck || ['waiting','translating','translation_completed','reviewing','rechecking','failed'].includes(batchStatus(batch));
}

// A restart just after the last provider response can leave only local QA pending.
export function canResumeReview(state?: {
  approvalStatus: string;
  workflowStage?: string;
  batches: Array<Batch & {pendingRecheck?: boolean}>;
}) {
  if (!state?.batches.length) return false;
  return state.batches.some(canResumeBatch) ||
    (state.approvalStatus === 'pending' && state.workflowStage === 'PARTIAL' &&
     state.batches.every(batch => batch.geminiReview?.status === 'completed'));
}
