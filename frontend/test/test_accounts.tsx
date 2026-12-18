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
