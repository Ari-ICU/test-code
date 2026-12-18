import './assert-isolated';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AccountsService } from '../src/accounts/accounts.service';
import { BrowserService } from '../src/browser/browser.service';
const { ChatGPTBrowserController } = require('../src/engine/chatgptBrowser');
const { CdpPageSession } = require('../src/engine/geminiBrowser');
const http = require('node:http');

async function verify() {
  const id = 'acc_chatgpt_test';
  const rootDir = fs.mkdtempSync(path.resolve('data', 'tabtest-'));
  fs.mkdirSync(path.join(rootDir, 'data'));
  const file = path.join(rootDir, 'data', 'accounts.json');
  const command = new ChatGPTBrowserController({ debugPort: 9235, userDataDir: rootDir });
  const old = {
    ws: {
      close() {
        detached = true;
      }
    },
    isClosed: () => false
  };
  let detached = false,
    front = false;
  command.page = old;
  const request = http.request;
  const connect = CdpPageSession.prototype.connect;
  const focus = CdpPageSession.prototype.bringToFront;
  let requested = '';
  try {
    http.request = (url, opts, callback) => {
      requested = opts.method + ' ' + url;
      return Object.assign(new EventEmitter(), {
        setTimeout() {},
        end() {
          const res = new EventEmitter();
          callback(res);
          res.emit('data', JSON.stringify({ id: 'new', webSocketDebuggerUrl: 'mock' }));
          res.emit('end');
        }
      });
    };
    CdpPageSession.prototype.connect = async () => {};
    CdpPageSession.prototype.bringToFront = async () => {
      front = true;
    };
    await command.openAccountTab();
    assert.equal(
      requested,
      'PUT http://127.0.0.1:9235/json/new?' + encodeURIComponent('https://chatgpt.com/')
    );
    assert.equal(command.page.targetInfo.id, 'new');
    assert(front && detached);
  } finally {
    http.request = request;
    CdpPageSession.prototype.connect = connect;
    CdpPageSession.prototype.bringToFront = focus;
  }
  const profile = {
    id,
    provider: 'chatgpt',
    email: 'one@example.test',
    maskedEmail: 'one@example.test',
    status: 'ready',
    plan: 'PLUS',
    planVerified: true,
    debugPort: 9235,
    profileDir: rootDir
  };
  fs.writeFileSync(file, JSON.stringify([profile]));
  let busy = true,
    connected = true,
    email = '',
    tabs = 0;
  const ctrl = {
    provider: 'chatgpt',
    queue: [],
    openAccountTab: async () => {
      tabs++;
    }
  };
  const browser: any = {
    rootDir,
    loadAllAccountsFromDisk() {},
    controllers: new Map([[id, ctrl]]),
    accountModelCaches: new Map(),
    failedAccounts: new Set(),
    getController: () => ctrl,
    getOrCreateController: () => ctrl,
    getActiveAccountInfo: async () => null,
    isAccountBusy: () => busy,
    isBrowserConnected: () => connected,
    invalidateAccountCache() {},
    clearAccountFailed() {},
    checkAccountAuth: async () => ({ status: { status: 'ready' }, info: { email } }),
    getAccountSubscriptionInfo: async () => ({ signedIn: true, planVerified: false, plan: 'UNKNOWN' }),
    notifyAccountDetected() {}
  };
  const ready = () => BrowserService.prototype.getReadyWorkers.call(browser).length;
  const service = new AccountsService(browser);
  (service as any).storagePath = file;
  const snapshot = await service.getPoolSummary();
  await assert.rejects(service.openChatGptTab(id), /finish/);
  assert.equal(tabs, 0);
  busy = false;
  connected = false;
  assert.equal((await service.getPoolSummary()).core.readyCount, 0);
  await assert.rejects(service.openChatGptTab(id), /Open/);
  connected = true;
  assert.equal(ready(), 1);
  await service.openChatGptTab(id);
  assert.equal(ready(), 0);
  assert.equal(tabs, 1);
  await service.detectAllAccounts();
  (service as any).saveAccounts(snapshot.accounts);
  await assert.rejects(service.toggleAccount(id), /Verify/);
  await assert.rejects(service.checkAccountAuth(id), /Sign in/);
  assert.equal(ready(), 0);
  email = 'two@example.test';
  await service.checkAccountAuth(id);
  (service as any).saveAccounts(snapshot.accounts);
  const updated = await service.getPoolSummary();
  assert.equal(updated.accounts.length, 1);
  assert.equal(updated.accounts[0].email, email);
  assert.equal(updated.accounts[0].debugPort, 9235);
  assert.equal(updated.accounts[0].planVerified, false);
  assert.equal(ready(), 1);
  console.log(
    'Mocked same-profile ChatGPT tab, busy guard, stale detection, verification and QA routing passed'
  );
}
verify().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
