import GeminiAccountCard from '../src/components/studio/GeminiAccountCard';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccountGroup, displayStatus, PoolAccount } from '../src/components/AccountPoolVisualizer';

const row = {
  id: 'qa',
  provider: 'chatgpt',
  status: 'ready',
  connected: true,
  email: 'qa@example.test',
  debugPort: 9226
} as PoolAccount;
const render = (a: PoolAccount) =>
  renderToStaticMarkup(<AccountGroup accounts={[a]} provider={a.provider!} pending={false} run={() => {}} />);
assert.doesNotMatch(render(row), /Add in new tab/);
assert.match(render(row), /New QA profile/);
assert(!render({ ...row, provider: 'gemini' }).includes('Add in new tab'));
const pending = render({ ...row, switchPending: true, status: 'cooldown' });
assert.match(pending, /QA paused/);
assert.match(pending, />Verify<\/button>/);
assert(!pending.includes(row.email));
assert(!pending.includes('title="Resume"'));
assert.equal(displayStatus({ ...row, connected: false }), 'Offline');
console.log('Account switching, paused and offline displays passed');

const account = {
  accountId: 'acc_primary',
  signedIn: true,
  sessionExpired: false,
  emailMasked: 'ex***@test.invalid',
  plan: 'UNKNOWN' as const,
  planVerified: false,
  planLabel: 'Unknown',
  verificationSource: 'none' as const,
  lastCheckedAt: '',
  savedPlanLabel: 'Google AI Pro'
};
const view = (changes: any = {}, connected = true) =>
  renderToStaticMarkup(
    <GeminiAccountCard
      account={{ ...account, ...changes }}
      reviewer={{ browserStatus: connected ? 'CONNECTED' : 'DISCONNECTED', authStatus: 'SIGNED_IN' } as any}
      checking={false}
      disabled={false}
      refresh={() => {}}
      checkedAt="10:12:30"
    />
  );
assert.match(view(), /Last known plan/);
assert.match(view(), /Google AI Pro/);
assert.doesNotMatch(view(), /Verified live/);
assert.match(
  view({
    plan: 'GOOGLE_AI_PRO',
    planVerified: true,
    planLabel: 'Google AI Pro',
    verificationSource: 'visible_account_subscription'
  }),
  /Verified live/
);
assert.doesNotMatch(view({}, false), /Google AI Pro/);
assert.match(view({ savedPlanLabel: undefined }), /Plan not visible/);
