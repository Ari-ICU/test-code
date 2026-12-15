import { Injectable, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserService } from '../browser/browser.service';
import {
  formatSubscriptionPlanLabel,
  GoogleSubscriptionPlan
} from '../workforce/gemini-account-detection.service';

export interface PoolAccount {
  id: string;
  email: string;
  name?: string;
  maskedEmail: string;
  status: 'ready' | 'in_flight' | 'cooldown' | 'error' | 'login_required' | 'disconnected';
  requestsServed: number;
  inFlight: number;
  model: string;
  tier: 'PRO' | 'FLASH' | 'ULTRA' | 'FREE' | 'UNKNOWN';
  plan?: GoogleSubscriptionPlan;
  planLabel?: string;
  planVerified?: boolean;
  availableModels?: string[];
  lastDetectedAt?: string;
  latencyMs: number;
  successRate: number;
  lastActive: string;
  isPrimary?: boolean;
  debugPort: number;
  profileDir: string;
}

export interface PoolSummary {
  core: {
    name: string;
    status: string;
    message: string;
    activeRequests: number;
    totalServed: number;
    readyCount: number;
    poolCount: number;
    cooldownCount: number;
    errorCount: number;
    mode: string;
  };
  accounts: PoolAccount[];
}

@Injectable()
export class AccountsService {
  private readonly storagePath = path.join(process.cwd(), 'data', 'accounts.json');

  // Real primary Google account detected from Chrome browser
  private readonly defaultRealAccount: PoolAccount = {
    id: 'acc_primary',
    email: 'thoeurn.ratha.kh@gmail.com',
    name: 'thoeurn ratha',
    maskedEmail: 'thoeurn.ratha.kh@gmail.com',
    status: 'ready',
    requestsServed: 1,
    inFlight: 0,
    model: 'Detecting...',
    tier: 'UNKNOWN',
    plan: 'UNKNOWN',
    planLabel: 'Unknown',
    planVerified: false,
    availableModels: [],
    latencyMs: 720,
    successRate: 100,
    lastActive: 'Active now',
    isPrimary: true,
    debugPort: 9223,
    profileDir: path.resolve(process.cwd(), 'data', 'chrome-profiles', 'acc_primary')
  };

  private mapPlanToShortTier(plan: GoogleSubscriptionPlan): PoolAccount['tier'] {
    switch (plan) {
      case 'GOOGLE_AI_ULTRA':
        return 'ULTRA';
      case 'GOOGLE_AI_PRO':
      case 'GOOGLE_AI_PLUS':
      case 'WORKSPACE_OR_ORGANIZATION':
        return 'PRO';
      case 'FREE':
        return 'FREE';
      default:
        return 'UNKNOWN';
    }
  }

  constructor(@Optional() private readonly browserService?: BrowserService) {
    this.ensureInitialized();
  }

  private ensureInitialized() {
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      if (!fs.existsSync(this.storagePath)) {
        fs.writeFileSync(this.storagePath, JSON.stringify([this.defaultRealAccount], null, 2), 'utf8');
      } else {
        // Clean out any leftover sample/dummy accounts from previous runs
        let existing: PoolAccount[] = [];
        try {
          existing = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
        } catch (_) {}

        const samplePrefixes = ['boo.', 'rar.', 'pa.', 'nit.', 'rab.', 'moo.', 'roon.', 'qpa.', 'pis.', 'roo.'];
        const realAccounts = existing.filter(
          (a) =>
            !samplePrefixes.some((p) => a.email.toLowerCase().startsWith(p)) &&
            !a.maskedEmail.includes('@***')
        );

        if (realAccounts.length === 0) {
          fs.writeFileSync(this.storagePath, JSON.stringify([this.defaultRealAccount], null, 2), 'utf8');
        } else {
          // Ensure all accounts have debugPort and profileDir
          let updated = false;
          realAccounts.forEach((acc, idx) => {
            if (!acc.debugPort) {
              acc.debugPort = 9222 + idx;
              updated = true;
            }
            if (!acc.profileDir) {
              acc.profileDir =
                acc.id === 'acc_primary'
                  ? path.resolve(process.cwd(), 'data', 'chrome-profiles', 'acc_primary')
                  : path.resolve(process.cwd(), 'data', 'chrome-profiles', acc.id);
              updated = true;
            }
          });
          if (updated) {
            fs.writeFileSync(this.storagePath, JSON.stringify(realAccounts, null, 2), 'utf8');
          }
        }
      }
    } catch (_) {}
  }

  async getPoolSummary(): Promise<PoolSummary> {
    let accounts: PoolAccount[] = [];
    try {
      if (fs.existsSync(this.storagePath)) {
        accounts = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      }
    } catch (_) {}

    // Filter out any mock/sample accounts
    const samplePrefixes = ['boo.', 'rar.', 'pa.', 'nit.', 'rab.', 'moo.', 'roon.', 'qpa.', 'pis.', 'roo.'];
    accounts = (accounts || []).filter(
      (a) =>
        !samplePrefixes.some((p) => a.email.toLowerCase().startsWith(p)) &&
        !a.maskedEmail.includes('@***')
    );

    // Try to dynamically detect the live active Google account from primary Chrome CDP
    let activeDetectedEmail = this.defaultRealAccount.email;
    if (this.browserService) {
      try {
        const info = await this.browserService.getActiveAccountInfo('acc_primary');
        if (info && info.email) {
          activeDetectedEmail = info.email;
        }
      } catch (_) {}
    }

    // Ensure the real connected account exists as primary
    let primaryAcc = accounts.find((a) => a.isPrimary);
    if (!primaryAcc) {
      primaryAcc = {
        id: 'acc_primary',
        email: activeDetectedEmail,
        maskedEmail: activeDetectedEmail,
        status: 'ready',
        requestsServed: 1,
        inFlight: 0,
        model: '3.8 Flash',
        tier: 'PRO',
        latencyMs: 720,
        successRate: 100,
        lastActive: 'Active now',
        isPrimary: true,
        debugPort: 9222,
        profileDir: path.resolve(process.cwd(), 'data', 'chrome-profiles', 'acc_primary')
      };
      accounts.unshift(primaryAcc);
      this.saveAccounts(accounts);
    } else if (activeDetectedEmail && primaryAcc.email !== activeDetectedEmail) {
      primaryAcc.email = activeDetectedEmail;
      primaryAcc.maskedEmail = activeDetectedEmail;
      this.saveAccounts(accounts);
    }

    const readyCount = accounts.filter((a) => a.status === 'ready').length;
    const activeRequests = accounts.reduce((acc, a) => acc + (a.inFlight || 0), 0);
    const totalServed = accounts.reduce((acc, a) => acc + (a.requestsServed || 0), 0);
    const cooldownCount = accounts.filter((a) => a.status === 'cooldown').length;
    const errorCount = accounts.filter((a) => a.status === 'error').length;

    return {
      core: {
        name: 'Core',
        status: 'ready',
        message: 'all real accounts ready',
        activeRequests,
        totalServed,
        readyCount,
        poolCount: accounts.length,
        cooldownCount,
        errorCount,
        mode: 'Auto-RoundRobin (PRO)'
      },
      accounts
    };
  }

  async launchNewAccount(params?: { email?: string; tier?: 'PRO' | 'FLASH' | 'ULTRA'; model?: string }) {
    const summary = await this.getPoolSummary();
    const existingPorts = summary.accounts.map((a) => a.debugPort || 9222);
    const maxPort = existingPorts.length > 0 ? Math.max(...existingPorts) : 9222;
    const nextPort = maxPort + 1;

    const newId = `acc_${Date.now()}`;
    const profileDir = path.resolve(process.cwd(), 'data', 'chrome-profiles', newId);
    if (!fs.existsSync(profileDir)) {
      fs.mkdirSync(profileDir, { recursive: true });
    }

    const email = params?.email?.trim() || `New Google Account (Port ${nextPort})`;

    const newAcc: PoolAccount = {
      id: newId,
      email,
      maskedEmail: email,
      status: 'login_required',
      requestsServed: 0,
      inFlight: 0,
      model: params?.model || 'Detecting...',
      tier: params?.tier || 'UNKNOWN',
      plan: 'UNKNOWN',
      planLabel: 'Unknown',
      planVerified: false,
      availableModels: [],
      latencyMs: 750,
      successRate: 100,
      lastActive: 'Chrome window opening...',
      debugPort: nextPort,
      profileDir
    };

    summary.accounts.push(newAcc);
    this.saveAccounts(summary.accounts);

    // Launch Chrome in background for this account
    if (this.browserService) {
      try {
        await this.browserService.launchBrowserForAccount(newAcc);
      } catch (err: any) {
        newAcc.status = 'error';
        newAcc.lastActive = `Launch error: ${err.message}`;
        this.saveAccounts(summary.accounts);
      }

      // Start background poll to detect login
      this.pollForAccountLogin(newAcc.id, nextPort, profileDir);
    }

    return newAcc;
  }

  private pollForAccountLogin(accountId: string, debugPort: number, profileDir: string) {
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts++;
      if (attempts > 30) {
        clearInterval(interval);
        return;
      }

      if (!this.browserService) {
        clearInterval(interval);
        return;
      }

      try {
        const { status, info } = await this.browserService.checkAccountAuth(
          accountId,
          debugPort,
          profileDir
        );

        if (info && info.email) {
          // Detected real Google account login!
          const summary = await this.getPoolSummary();
          const target = summary.accounts.find((a) => a.id === accountId);
          if (target) {
            target.email = info.email;
            target.maskedEmail = info.email;
            if (info.name) target.name = info.name;
            target.status = 'ready';
            target.lastActive = 'Active now';
            this.saveAccounts(summary.accounts);
            clearInterval(interval);
          }
        }
      } catch (_) {}
    }, 4000);
  }

  async launchAccountBrowser(id: string) {
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    if (!target) return null;

    if (this.browserService) {
      target.lastActive = 'Opening Chrome...';
      const res = await this.browserService.launchBrowserForAccount(target);
      target.status = res.status === 'ready' ? 'ready' : 'login_required';
      target.lastActive = 'Active now';
      this.saveAccounts(summary.accounts);
      this.pollForAccountLogin(target.id, target.debugPort, target.profileDir);
    }
    return target;
  }

  /**
   * Automatically detect live subscription plan & unlocked models for a specific account's Chrome session.
   */
  async detectAccountLive(target: PoolAccount): Promise<void> {
    if (!this.browserService) return;
    const ctrl = this.browserService.getOrCreateController(
      target.id,
      target.debugPort || 9223,
      target.profileDir
    );
    if (!ctrl || ctrl.isProcessingQueue) return;

    try {
      const sub = await this.browserService.getAccountSubscriptionInfo(target.id);
      if (sub.sessionExpired) {
        target.status = 'login_required';
        target.plan = 'UNKNOWN';
        target.planLabel = 'Unknown';
        target.planVerified = false;
        target.tier = 'UNKNOWN';
        target.availableModels = [];
        target.model = 'Sign-in required';
        target.lastDetectedAt = sub.lastCheckedAt;
        return;
      }

      if (!sub.signedIn) {
        if (target.status !== 'cooldown') {
          target.status = 'disconnected';
        }
        target.lastDetectedAt = sub.lastCheckedAt;
        return;
      }

      target.plan = sub.plan;
      target.planLabel = formatSubscriptionPlanLabel(sub.plan);
      target.planVerified = sub.planVerified;
      target.tier = this.mapPlanToShortTier(sub.plan);
      target.lastDetectedAt = sub.lastCheckedAt;

      if (target.status !== 'cooldown') {
        target.status = 'ready';
      }

      // Discover unlocked live models directly from this account's own Gemini picker
      if (typeof ctrl.getAvailableModels === 'function' && ctrl.page && !ctrl.page.isClosed()) {
        const modelsRes = await ctrl.getAvailableModels();
        if (modelsRes && Array.isArray(modelsRes.models) && modelsRes.models.length > 0) {
          target.availableModels = modelsRes.models.map((m: any) => String(m.name || m.value));
          const activeModelObj = modelsRes.models.find((m: any) => m.selected) || modelsRes.models[0];
          target.model = activeModelObj ? String(activeModelObj.name || activeModelObj.value) : target.availableModels[0];
        }
      }
    } catch (_) {}
  }

  async detectAllAccounts(): Promise<PoolSummary> {
    const summary = await this.getPoolSummary();
    if (this.browserService) {
      for (const acc of summary.accounts) {
        await this.detectAccountLive(acc);
      }
      this.saveAccounts(summary.accounts);
    }
    return await this.getPoolSummary();
  }

  async checkAccountAuth(id: string) {
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    if (!target) return null;

    if (this.browserService) {
      const { status, info } = await this.browserService.checkAccountAuth(
        target.id,
        target.debugPort,
        target.profileDir
      );

      if (info && info.email) {
        target.email = info.email;
        target.maskedEmail = info.email;
        if (info.name) target.name = info.name;
      }

      if (status && status.status === 'ready') {
        target.status = 'ready';
        target.lastActive = 'Active now';
        await this.detectAccountLive(target);
      } else if (status && status.status === 'login_required') {
        target.status = 'login_required';
        target.lastActive = 'Sign-in required';
      } else if (status && status.status === 'disconnected') {
        target.status = 'disconnected';
        target.lastActive = 'Chrome closed';
      }
      this.saveAccounts(summary.accounts);
      return { account: target, status, info };
    }

    return { account: target };
  }

  async toggleAccount(id: string) {
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    if (!target) return null;
    target.status = target.status === 'ready' ? 'cooldown' : 'ready';
    this.saveAccounts(summary.accounts);
    return target;
  }

  async deleteAccount(id: string) {
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    const filtered = summary.accounts.filter((a) => a.id !== id);
    if (this.browserService) {
      await this.browserService.closeBrowserForAccount(id);
    }
    // Clean up chrome profile directory on disk if it is not the primary profile
    if (target?.profileDir && id !== 'acc_primary') {
      try {
        if (fs.existsSync(target.profileDir)) {
          fs.rmSync(target.profileDir, { recursive: true, force: true });
        }
      } catch (_) {}
    }
    this.saveAccounts(filtered);
    return { ok: true, remaining: filtered.length };
  }

  private saveAccounts(accounts: PoolAccount[]) {
    try {
      fs.writeFileSync(this.storagePath, JSON.stringify(accounts, null, 2), 'utf8');
    } catch (_) {}
  }
}
