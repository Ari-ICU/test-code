import { BadgeCheck, RefreshCw, UserRound } from 'lucide-react';
import type { DetectionSnapshotData, EmployeeCardData } from './StudioWorkforcePanel';

interface Props {
  account?: DetectionSnapshotData['account'];
  reviewer?: EmployeeCardData;
  checking: boolean;
  disabled: boolean;
  checkedAt: string;
  refresh: () => void;
}

export default function GeminiAccountCard({
  account,
  reviewer,
  checking,
  disabled,
  checkedAt,
  refresh
}: Props) {
  const browser = reviewer?.browserStatus || 'DISCONNECTED';
  const connected = browser === 'CONNECTED';
  const signedIn =
    connected &&
    account?.signedIn &&
    !account.sessionExpired &&
    !['SIGNED_OUT', 'SESSION_EXPIRED'].includes(reviewer?.authStatus || '');
  const verified =
    signedIn &&
    account.planVerified &&
    account.plan !== 'UNKNOWN' &&
    account.verificationSource === 'visible_account_subscription';
  const saved = signedIn && !verified && account.savedPlanLabel;
  const plan = verified ? account.planLabel : saved || (signedIn ? 'Plan not visible' : '—');
  const state = checking
    ? 'Checking…'
    : !connected
      ? 'Offline'
      : !account
        ? 'Awaiting check'
        : !signedIn
          ? 'Sign in required'
          : verified
            ? 'Verified live'
            : saved
              ? 'Last seen'
              : 'Needs verification';
  return (
    <section aria-label="Google account" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-zinc-100">Google account</h2>
        <button
          type="button"
          onClick={refresh}
          disabled={disabled || checking}
          className="inline-flex items-center gap-1.5 rounded-md border border-teal-400/25 bg-teal-400/10 px-2.5 py-1.5 text-xs text-teal-200 hover:bg-teal-400/20 disabled:opacity-50"
        >
          <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
          {checking ? 'Checking…' : 'Recheck plan'}
        </button>
      </div>
      <div className="rounded-xl bg-[#161b23] border border-white/[.08] p-3 text-xs space-y-3">
        <div className="flex items-center gap-2.5">
          <span className="p-2 rounded-full bg-white/5 text-zinc-300">
            <UserRound size={16} />
          </span>
          <div className="min-w-0">
            <p className="font-medium text-zinc-100 break-all">
              {signedIn ? account.emailMasked || 'Signed in' : connected ? 'Check Google sign-in' : 'Gemini'}
            </p>
            <p className="text-zinc-400 mt-0.5">
              <span className={connected ? 'text-teal-300' : 'text-zinc-500'}>●</span> Browser{' '}
              {browser.toLowerCase()}
            </p>
          </div>
        </div>
        <div className="border-t border-white/[.08] pt-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <span className="text-zinc-400">{saved ? 'Last known plan' : 'Detected plan'}</span>
              <p className="text-sm text-white font-semibold mt-0.5">{plan}</p>
            </div>
            <span
              aria-live="polite"
              className={
                'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium ' +
                (verified ? 'bg-teal-400/10 text-teal-200' : 'bg-amber-400/10 text-amber-200')
              }
            >
              {verified && <BadgeCheck size={13} />}
              {state}
            </span>
          </div>
          {!verified && !checking && (
            <p className="mt-2 text-zinc-400 leading-5">
              {!connected
                ? 'Open Gemini from Accounts, then recheck.'
                : !signedIn
                  ? 'Sign in to the primary Google account and recheck.'
                  : 'Gemini did not show a plan badge. Open the account menu in the primary Gemini tab, then recheck. Only detected models are used.'}
            </p>
          )}
        </div>
        {disabled && !checking && (
          <p className="text-[11px] text-zinc-400">Recheck is available when the current task finishes.</p>
        )}
        <div className="flex justify-between text-[11px] text-zinc-400">
          <span>Last check</span>
          <time className="tabular-nums">{checkedAt}</time>
        </div>
      </div>
    </section>
  );
}
