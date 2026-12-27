import { atomicWrite } from '../jobs/checkpoints';
import { ConflictException, Injectable, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserService } from '../browser/browser.service';
import {
  formatSubscriptionPlanLabel,
  GoogleSubscriptionPlan
} from '../workforce/gemini-account-detection.service';

export type AccountProvider = 'gemini' | 'chatgpt';

export interface PoolAccount {
  id: string;
  provider?: AccountProvider;
  email: string;
  name?: string;
  agentName?: string;
  maskedEmail: string;
  status: 'ready' | 'in_flight' | 'cooldown' | 'error' | 'login_required' | 'disconnected';
  requestsServed: number;
  inFlight: number;
  model: string;
  tier: 'FREE' | 'PLUS' | 'PRO' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
  plan?: GoogleSubscriptionPlan;
  planLabel?: string;
  planLastSeen?: boolean;
  planVerified?: boolean;
  availableModels?: string[];
  lastDetectedAt?: string;
  latencyMs: number;
  successRate: number;
  lastActive: string;
  isPrimary?: boolean;
  sharedChrome?: boolean;
  switchPending?: boolean;
  switchRevision?: number;
  connected?: boolean;
  busy?: boolean;
  googleAccountIndex?: number;
  debugPort: number;
  profileDir: string;
}

function updateIdentity(account: PoolAccount, email: string) {
  if (account.email.toLowerCase() !== email.toLowerCase()) {
    account.plan = account.tier = 'UNKNOWN';
    account.planVerified = false;
    account.planLabel = 'Unknown';
    account.availableModels = [];
    account.model = 'Detecting...';
    delete account.lastDetectedAt;
    delete account.planLastSeen;
    delete account.name;
  }
  account.email = account.maskedEmail = email;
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

function normalizeProfilePathKey(profileDir: string | undefined | null): string {
  const trimmed = String(profileDir || '').trim();
  if (!trimmed) return '';
  return path.resolve(trimmed);
}

function isValidDebugPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export function normalizePoolAccounts(
  existing: PoolAccount[],
  profilesRootDir: string
): { accounts: PoolAccount[]; changed: boolean } {
  const samplePrefixes = ['boo.', 'rar.', 'pa.', 'nit.', 'rab.', 'moo.', 'roon.', 'qpa.', 'pis.', 'roo.'];
  const realAccounts = (existing || []).filter(
    (a) =>
      a &&
      a.id &&
      !samplePrefixes.some((p) => String(a.email || '').toLowerCase().startsWith(p)) &&
      !String(a.maskedEmail || '').includes('@***')
  );

  let changed = realAccounts.length !== (existing || []).length;
  const primary = realAccounts.find(
    (a) => (a.provider || 'gemini') !== 'chatgpt' && (a.isPrimary || a.id === 'acc_primary')
  );
  const geminiPrimaryPort = isValidDebugPort(primary?.debugPort) ? primary.debugPort : 9223;
  const geminiPrimaryProfile =
    String(primary?.profileDir || '').trim() || path.resolve(profilesRootDir, 'acc_primary');

  const usedPorts = new Set<number>();
  const usedGeminiProfiles = new Set<string>([normalizeProfilePathKey(geminiPrimaryProfile)]);
  const usedChatGptProfiles = new Set<string>();

  // Pass 1: Normalize Gemini accounts (preserve existing Gemini multi-account workflow safely)
  let nextGeminiIdx = 0;
  for (const acc of realAccounts) {
    if ((acc.provider || 'gemini') === 'chatgpt') continue;

    if (!isValidDebugPort(acc.debugPort)) {
      acc.debugPort = geminiPrimaryPort;
      changed = true;
    }
    if (!String(acc.profileDir || '').trim()) {
      acc.profileDir =
        acc.isPrimary || acc.id === 'acc_primary'
          ? geminiPrimaryProfile
          : path.resolve(profilesRootDir, acc.id);
      changed = true;
    }
    const desiredIdx = acc.isPrimary || acc.id === 'acc_primary' ? 0 : Math.max(1, nextGeminiIdx);
    if (acc.googleAccountIndex !== desiredIdx) {
      acc.googleAccountIndex = desiredIdx;
      changed = true;
    }
    nextGeminiIdx = Math.max(nextGeminiIdx, desiredIdx + 1);
    usedPorts.add(acc.debugPort);
    usedGeminiProfiles.add(normalizeProfilePathKey(acc.profileDir));
  }

  // Pass 2: Strictly isolate every ChatGPT Chrome account onto its own persistent profile & unique debug port.
  // Never collide with ANY Gemini account (primary or secondary) or another ChatGPT account.
  // Preserve existing valid non-colliding profile paths and never delete profile directories.
  let nextIsolatedPort = Math.max(9225, ...Array.from(usedPorts)) + 1;
  for (const acc of realAccounts) {
    if (acc.provider !== 'chatgpt') continue;

    const existingProfileKey = normalizeProfilePathKey(acc.profileDir);
    if (
      !existingProfileKey ||
      usedGeminiProfiles.has(existingProfileKey) ||
      usedChatGptProfiles.has(existingProfileKey)
    ) {
      const safeId = String(acc.id).replace(/[^a-zA-Z0-9._-]/g, '_') || 'acc_chatgpt';
      let candidate = path.resolve(profilesRootDir, safeId);
      let suffix = 1;
      while (
        usedGeminiProfiles.has(normalizeProfilePathKey(candidate)) ||
        usedChatGptProfiles.has(normalizeProfilePathKey(candidate))
      ) {
        candidate = path.resolve(
          profilesRootDir,
          suffix === 1 ? `${safeId}_isolated` : `${safeId}_isolated_${suffix}`
        );
        suffix++;
      }
      acc.profileDir = candidate;
      changed = true;
    }
    usedChatGptProfiles.add(normalizeProfilePathKey(acc.profileDir));

    if (!isValidDebugPort(acc.debugPort) || usedPorts.has(acc.debugPort)) {
      while (usedPorts.has(nextIsolatedPort)) nextIsolatedPort++;
      acc.debugPort = nextIsolatedPort++;
      changed = true;
    }
    usedPorts.add(acc.debugPort);

    if (acc.sharedChrome) {
      acc.sharedChrome = false;
      changed = true;
    }
    if (acc.googleAccountIndex !== undefined) {
      delete acc.googleAccountIndex;
      changed = true;
    }
  }

  return { accounts: realAccounts, changed };
}

@Injectable()
export class AccountsService {
  private readonly rootDir = path.resolve(__dirname, '..', '..');
  private readonly storagePath = path.join(this.rootDir, 'data', 'accounts.json');

  // Unverified placeholder used only when no accounts.json exists yet — never fabricates a real email or Pro plan.
  private readonly defaultUnverifiedPrimary: PoolAccount = {
    id: 'acc_primary',
    email: 'Primary Account (Not connected)',
    name: '',
    maskedEmail: 'Not connected',
    status: 'disconnected',
    requestsServed: 0,
    inFlight: 0,
    model: 'Unavailable',
    tier: 'UNKNOWN',
    plan: 'UNKNOWN',
    planLabel: 'Unknown',
    planVerified: false,
    availableModels: [],
    latencyMs: 0,
    successRate: 100,
    lastActive: 'Never',
    isPrimary: true,
    debugPort: 9223,
    profileDir: path.resolve(this.rootDir, 'data', 'chrome-profiles', 'acc_primary')
  };

  /**
   * Preserve every subscription category strictly — never map Plus or Workspace to Pro.
   */
  public mapPlanToShortTier(plan: GoogleSubscriptionPlan): PoolAccount['tier'] {
    switch (plan) {
      case 'GOOGLE_AI_ULTRA':
        return 'ULTRA';
      case 'GOOGLE_AI_PRO':
        return 'PRO';
      case 'GOOGLE_AI_PLUS':
        return 'PLUS';
      case 'WORKSPACE_OR_ORGANIZATION':
        return 'WORKSPACE';
      case 'FREE':
        return 'FREE';
      case 'UNKNOWN':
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
        fs.writeFileSync(this.storagePath, JSON.stringify([], null, 2), 'utf8');
      } else {
        let existing: PoolAccount[] = [];
        try {
          existing = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
        } catch (_) {}

        const profilesRoot = path.resolve(this.rootDir, 'data', 'chrome-profiles');
        const { accounts: normalized, changed } = normalizePoolAccounts(existing, profilesRoot);
        if (changed) {
          fs.writeFileSync(this.storagePath, JSON.stringify(normalized, null, 2), 'utf8');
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

    // Try to dynamically detect the live active Google account from primary Chrome CDP (never fabricate!)
    let activeDetectedEmail: string | null = null;
    if (this.browserService) {
      try {
        const info = await this.browserService.getActiveAccountInfo('acc_primary');
        if (info && info.email) {
          activeDetectedEmail = info.email;
        }
      } catch (_) {}
    }

    let primaryAcc = accounts.find((a) => a.isPrimary);
    if (!primaryAcc && activeDetectedEmail) {
      primaryAcc = {
        ...this.defaultUnverifiedPrimary,
        email: activeDetectedEmail,
        maskedEmail: activeDetectedEmail,
        status: 'ready',
        model: 'Detecting...',
        lastActive: 'Active now'
      };
      accounts.unshift(primaryAcc);
      this.saveAccounts(accounts);
    } else if (primaryAcc && activeDetectedEmail && primaryAcc.email !== activeDetectedEmail) {
      updateIdentity(primaryAcc, activeDetectedEmail);
      this.saveAccounts(accounts);
    }

    // Connection data is transient. Never report a closed saved profile as online.
    for (const account of accounts) {
      if (!this.browserService?.isBrowserConnected) continue;
      account.connected = this.browserService.isBrowserConnected(account.id);
      account.busy = this.browserService.isAccountBusy?.(account.id) ?? false;
    }
    const readyCount = accounts.filter((a) => a.status === 'ready' && a.connected !== false && !a.switchPending).length;
    const activeRequests = accounts.reduce((acc, a) => acc + (a.inFlight || 0), 0);
    const totalServed = accounts.reduce((acc, a) => acc + (a.requestsServed || 0), 0);
    const cooldownCount = accounts.filter((a) => a.status === 'cooldown').length;
    const errorCount = accounts.filter((a) => a.status === 'error').length;

    return {
      core: {
        name: 'Core',
        status: readyCount > 0 ? 'ready' : 'disconnected',
        message: readyCount > 0 ? `${readyCount} verified session(s) ready` : 'No connected accounts',
        activeRequests,
        totalServed,
        readyCount,
        poolCount: accounts.length,
        cooldownCount,
        errorCount,
        mode: 'Verified Model-Aware Routing'
      },
      accounts
    };
  }

  async launchNewAccount(params?: {
    email?: string;
    provider?: AccountProvider;
    tier?: PoolAccount['tier'];
    model?: string;
  }) {
    const summary = await this.getPoolSummary();
    const existingPorts = summary.accounts.map((a) => a.debugPort || 9222);
    const maxPort = existingPorts.length > 0 ? Math.max(...existingPorts) : 9222;
    const nextPort = maxPort + 1;

    const provider: AccountProvider = params?.provider === 'chatgpt' ? 'chatgpt' : 'gemini';
    const newId = provider === 'chatgpt' ? `acc_chatgpt_${Date.now()}` : `acc_${Date.now()}`;

    const primaryAcc = summary.accounts.find(
      (a) => (a.provider || 'gemini') !== 'chatgpt' && (a.isPrimary || a.id === 'acc_primary')
    );
    const usedPorts = new Set(summary.accounts.map((a) => a.debugPort).filter((p) => isValidDebugPort(p)));
    const usedProfiles = new Set(
      summary.accounts.map((a) => normalizeProfilePathKey(a.profileDir)).filter(Boolean)
    );
    let targetPort: number;
    let profileDir: string;
    let sharedChrome: boolean;

    if (provider === 'chatgpt') {
      // Every ChatGPT Chrome account gets its own isolated persistent profile and unique debug port
      let candidatePort = Math.max(9225, ...Array.from(usedPorts)) + 1;
      while (usedPorts.has(candidatePort)) candidatePort++;
      targetPort = candidatePort;
      const profilesRoot = path.resolve(this.rootDir, 'data', 'chrome-profiles');
      let candidateProfile = path.resolve(profilesRoot, newId);
      let suffix = 1;
      while (usedProfiles.has(normalizeProfilePathKey(candidateProfile))) {
        candidateProfile = path.resolve(profilesRoot, `${newId}_isolated_${suffix++}`);
      }
      profileDir = candidateProfile;
      sharedChrome = false;
    } else {
      // Preserve Gemini multi-account workflow on primary Chrome (:9223) with /u/N tab index
      targetPort = primaryAcc?.debugPort || 9223;
      profileDir =
        primaryAcc?.profileDir || path.resolve(this.rootDir, 'data', 'chrome-profiles', 'acc_primary');
      sharedChrome = true;
    }

    let googleAccountIndex: number | undefined;
    if (provider === 'gemini') {
      const usedIndices = new Set(
        summary.accounts
          .filter((a) => (a.provider || 'gemini') !== 'chatgpt')
          .map((a, idx) => (typeof a.googleAccountIndex === 'number' ? a.googleAccountIndex : idx))
      );
      let candidate = 0;
      while (usedIndices.has(candidate)) candidate++;
      googleAccountIndex = candidate;
    }

    if (!fs.existsSync(profileDir)) {
      fs.mkdirSync(profileDir, { recursive: true });
    }

    const defaultLabel =
      provider === 'chatgpt'
        ? `ChatGPT Account (Port ${targetPort})`
        : `Google Account /u/${googleAccountIndex} (Tab on :${targetPort})`;
    const email = params?.email?.trim() || defaultLabel;

    const newAcc: PoolAccount = {
      id: newId,
      provider,
      email,
      maskedEmail: email,
      status: 'login_required',
      requestsServed: 0,
      inFlight: 0,
      model: params?.model || 'Unavailable',
      tier: 'UNKNOWN',
      plan: 'UNKNOWN',
      planLabel: provider === 'chatgpt' ? 'Unknown · Reviewer QA' : 'Unknown',
      planVerified: false,
      availableModels: [],
      latencyMs: 750,
      successRate: 100,
      lastActive:
        provider === 'chatgpt'
          ? `Opening isolated ChatGPT Chrome on :${targetPort}...`
          : `Opening Gemini /u/${googleAccountIndex} tab in Chrome :${targetPort}...`,
      sharedChrome,
      googleAccountIndex,
      debugPort: targetPort,
      profileDir
    };

    summary.accounts.push(newAcc);
    this.saveAccounts(summary.accounts);

    // Open a new tab inside the shared Chrome window for this account
    if (this.browserService) {
      try {
        await this.browserService.launchBrowserForAccount(newAcc);
      } catch (err: any) {
        newAcc.status = 'error';
        newAcc.lastActive = `Launch error: ${err.message}`;
        this.saveAccounts(summary.accounts);
      }

      // Start background poll to detect login
      this.pollForAccountLogin(newAcc.id, targetPort, profileDir, provider, googleAccountIndex);
    }

    return newAcc;
  }

  private pollForAccountLogin(
    accountId: string,
    debugPort: number,
    profileDir: string,
    provider: AccountProvider = 'gemini',
    googleAccountIndex = 0
  ) {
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
          profileDir,
          provider,
          googleAccountIndex
        );

        if ((info && info.email) || (provider === 'chatgpt' && status?.status === 'ready')) {
          const summary = await this.getPoolSummary();
          const target = summary.accounts.find((a) => a.id === accountId);
          if (target?.switchPending) { clearInterval(interval); return; }
          if (target) {
            const duplicateGeminiOwner =
              provider !== 'chatgpt' && info?.email
                ? summary.accounts.find(
                    (a) =>
                      a.id !== accountId &&
                      (a.provider || 'gemini') !== 'chatgpt' &&
                      a.email.toLowerCase() === info.email.toLowerCase()
                  )
                : null;
            if (duplicateGeminiOwner) {
              target.status = 'login_required';
              target.lastActive = `Add another Google account in Chrome :${target.debugPort}`;
              this.saveAccounts(summary.accounts);
              return;
            }
            if (info?.email) {
              updateIdentity(target, info.email);
            }
            if (info?.name) target.name = info.name;
            target.status = 'ready';
            target.lastActive = 'Active now';
            if (provider === 'chatgpt') {
              await this.detectAccountLive(target);
            }
            this.saveAccounts(summary.accounts);
            clearInterval(interval);
          }
        }
      } catch (_) {}
    }, 4000);
  }

  private readonly openingTabs = new Set<string>();

  async openChatGptTab(id: string) {
    if (!this.browserService || this.openingTabs.has(id)) throw new ConflictException('Chrome is unavailable or opening a tab.');
    this.openingTabs.add(id);
    try {
      const { accounts } = await this.getPoolSummary();
      const target = accounts.find(a => a.id === id && a.provider === 'chatgpt');
      if (!target) throw new ConflictException('Choose an existing ChatGPT profile.');
      const ctrl = this.browserService.getController(id);
      if (!ctrl || ctrl.provider !== 'chatgpt' || !target.connected)
        throw new ConflictException('Open this ChatGPT profile first.');
      if (target.busy || ctrl.queue?.length || ctrl.isLaunching)
        throw new ConflictException('Wait for the current QA task to finish.');
      // Exclude this profile from routing before the active identity can change.
      target.status = 'cooldown';
      target.switchPending = true;
      target.switchRevision = (target.switchRevision || 0) + 1;
      target.lastActive = 'Verify the active ChatGPT account';
      target.plan = target.tier = 'UNKNOWN';
      target.planLabel = 'Awaiting verification';
      target.planVerified = false;
      target.availableModels = [];
      target.model = 'Unavailable';
      this.saveAccounts(accounts, id);
      this.browserService.invalidateAccountCache(id);
      try {
        await ctrl.openAccountTab();
      } catch {
        throw new ConflictException('Could not open the new tab. Check Chrome and verify the active account to resume QA.');
      }
      return { id, switchPending: true };
    } finally {
      this.openingTabs.delete(id);
    }
  }

  async launchAccountBrowser(id: string) {
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    if (!target) return null;

    if (this.browserService) {
      target.lastActive = 'Opening Chrome...';
      const res = await this.browserService.launchBrowserForAccount(target);
      if (target.switchPending) return target;
      target.status = res.status === 'ready' ? 'ready' : 'login_required';
      target.lastActive = res.status === 'ready' ? 'Active now' : 'Waiting for sign-in';
      if (res.status === 'ready') {
        await this.detectAccountLive(target);
      }
      this.saveAccounts(summary.accounts);
      this.pollForAccountLogin(
        target.id,
        target.debugPort,
        target.profileDir,
        target.provider || 'gemini',
        target.googleAccountIndex || 0
      );
    }
    return target;
  }

  /**
   * Automatically detect live subscription plan & unlocked models for a specific account's Chrome session.
   */
  async detectAccountLive(target: PoolAccount): Promise<void> {
    if (!this.browserService || target.switchPending) return;
    const ctrl = this.browserService.getOrCreateController(
      target.id,
      target.debugPort || 9223,
      target.profileDir,
      target.provider || 'gemini',
      target.googleAccountIndex || 0
    );
    if (!ctrl || ctrl.isProcessingQueue) return;

    try {
      const sub = await this.browserService.getAccountSubscriptionInfo(target.id);
      if (sub.sessionExpired) {
        target.status = 'login_required';
        target.plan = 'UNKNOWN';
        target.planLabel = target.provider === 'chatgpt' ? 'ChatGPT · Sign-in required' : 'Unknown';
        target.planVerified = false;
        target.tier = 'UNKNOWN';
        target.availableModels = [];
        target.model = 'Sign-in required';
        target.lastDetectedAt = sub.lastCheckedAt;
        this.browserService.notifyAccountDetected({
          accountId: target.id,
          provider: target.provider || 'gemini',
          debugPort: target.debugPort,
          googleAccountIndex: target.googleAccountIndex,
          subscription: sub,
          availableModels: []
        });
        return;
      }

      if (!sub.signedIn) {
        const isBrowserOpen = this.browserService.isBrowserConnected(target.id);
        if (target.status !== 'cooldown') {
          target.status = isBrowserOpen ? 'login_required' : 'disconnected';
        }
        target.lastDetectedAt = sub.lastCheckedAt;
        this.browserService.notifyAccountDetected({
          accountId: target.id,
          provider: target.provider || 'gemini',
          debugPort: target.debugPort,
          googleAccountIndex: target.googleAccountIndex,
          subscription: sub,
          availableModels: []
        });
        return;
      }

      // Do not overwrite previously verified plan with transient UNKNOWN while signed in
      const incomingPlanVerified = Boolean(sub.planVerified && sub.plan && sub.plan !== 'UNKNOWN');
      target.planLastSeen = !incomingPlanVerified && Boolean(target.planVerified);
      if (incomingPlanVerified || !target.planVerified || target.plan === 'UNKNOWN') {
        target.plan = sub.plan;
        target.planLabel =
          target.provider === 'chatgpt'
            ? (sub as any).planLabel || (sub.planVerified ? formatSubscriptionPlanLabel(sub.plan) : 'Unknown')
            : formatSubscriptionPlanLabel(sub.plan);
        target.planVerified = sub.planVerified;
        target.tier = this.mapPlanToShortTier(sub.plan);
      }
      target.lastDetectedAt = sub.lastCheckedAt;

      if (target.status !== 'cooldown') {
        target.status = 'ready';
      }

      // Discover unlocked live models directly from this account's own browser picker
      if (typeof ctrl.getAvailableModels === 'function' && ctrl.page && !ctrl.page.isClosed()) {
        const modelsRes = await ctrl.getAvailableModels();
        if (modelsRes && Array.isArray(modelsRes.models) && modelsRes.models.length > 0) {
          target.availableModels = modelsRes.models.map((m: any) => String(m.name || m.value));
          const activeModelObj = modelsRes.models.find((m: any) => m.selected) || modelsRes.models[0];
          target.model = activeModelObj ? String(activeModelObj.name || activeModelObj.value) : target.availableModels[0];
        } else if (target.provider === 'chatgpt') {
          const detectedModel =
            (sub as any).selectedModel ||
            ((sub as any).modelDetectionStatus === 'WEB_SESSION_DEFAULT' ? 'WEB_SESSION_DEFAULT' : null);
          if (detectedModel) {
            target.model = detectedModel;
          } else if (!target.model || target.model === 'Unavailable' || target.model === 'Detecting...') {
            target.model = 'UNKNOWN';
          }
          if (!Array.isArray(target.availableModels)) {
            target.availableModels = [];
          }
        }
      }

      this.browserService.notifyAccountDetected({
        accountId: target.id,
        provider: target.provider || 'gemini',
        debugPort: target.debugPort,
        googleAccountIndex: target.googleAccountIndex,
        subscription: sub,
        availableModels: target.availableModels || []
      });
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

  async connectAllAccounts(): Promise<{
    summary: PoolSummary;
    results: {
      launched: string[];
      alreadyConnected: string[];
      skipped: string[];
      failed: Array<{ id: string; error: string }>;
    };
  }> {
    const summary = await this.getPoolSummary();
    const launched: string[] = [];
    const alreadyConnected: string[] = [];
    const skipped: string[] = [];
    const failed: Array<{ id: string; error: string }> = [];

    // Launch primary Gemini first so shared Chrome profiles attach cleanly before secondary tabs.
    const ordered = [...summary.accounts].sort((a, b) => {
      const rank = (acc: PoolAccount) => {
        if ((acc.provider || 'gemini') !== 'chatgpt' && acc.isPrimary) return 0;
        if ((acc.provider || 'gemini') !== 'chatgpt') return 1;
        return 2;
      };
      return rank(a) - rank(b);
    });

    for (const acc of ordered) {
      if (acc.switchPending || acc.busy) {
        skipped.push(acc.id);
        continue;
      }
      if (acc.connected && acc.status === 'ready') {
        alreadyConnected.push(acc.id);
        continue;
      }
      try {
        await this.launchAccountBrowser(acc.id);
        launched.push(acc.id);
      } catch (err: any) {
        failed.push({
          id: acc.id,
          error: err instanceof Error ? err.message : String(err || 'Failed to launch browser')
        });
      }
    }

    return {
      summary: await this.getPoolSummary(),
      results: { launched, alreadyConnected, skipped, failed }
    };
  }

  async checkAccountAuth(id: string) {
    if (this.openingTabs.has(id)) throw new ConflictException('Wait for the new tab to open.');
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    if (!target) return null;

    if (this.browserService) {
      const { status, info } = await this.browserService.checkAccountAuth(
        target.id,
        target.debugPort,
        target.profileDir,
        target.provider || 'gemini',
        target.googleAccountIndex || 0
      );

      const switching = target.switchPending;
      if (switching) {
        if (status?.status !== 'ready' || !info?.email)
          throw new ConflictException('Sign in and open your ChatGPT profile menu, then verify again.');
        if (summary.accounts.some(a => a.id !== id && a.provider === 'chatgpt' && a.email.toLowerCase() === info.email.toLowerCase()))
          throw new ConflictException('That ChatGPT account already has a QA profile. Select a different account.');
        delete target.switchPending;
        delete target.name;
      }
      const duplicateGeminiOwner =
        (target.provider || 'gemini') !== 'chatgpt' && info?.email
          ? summary.accounts.find(
              (a) =>
                a.id !== target.id &&
                (a.provider || 'gemini') !== 'chatgpt' &&
                a.email.toLowerCase() === info.email.toLowerCase()
            )
          : null;

      if (duplicateGeminiOwner) {
        target.status = 'login_required';
        target.lastActive = `Click Open to sign in a separate Google account for /u/${target.googleAccountIndex ?? 1}`;
        this.saveAccounts(summary.accounts);
        return {
          account: target,
          status: { status: 'login_required', currentAction: target.lastActive },
          info: null
        };
      }

      if (info && info.email) {
        updateIdentity(target, info.email);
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
      if (switching) {
        if (target.status !== 'ready') throw new ConflictException('Sign in and verify the account again.');
        target.switchRevision++;
        this.saveAccounts(summary.accounts, id);
        this.browserService.clearAccountFailed(id);
      } else this.saveAccounts(summary.accounts);
      return { account: target, status, info };
    }

    return { account: target };
  }

  async toggleAccount(id: string) {
    const summary = await this.getPoolSummary();
    const target = summary.accounts.find((a) => a.id === id);
    if (!target) return null;
    if (target.switchPending) throw new ConflictException('Verify the new ChatGPT tab before resuming.');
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
    // Never delete existing Chrome profile data on disk — preserve user sessions for safe recovery.
    this.saveAccounts(filtered, undefined, id);
    return { ok: true, remaining: filtered.length };
  }

  private saveAccounts(accounts: PoolAccount[], switchingId?: string, deletedId?: string) {
    // Ignore stale detection results from before a profile switch.
    const saved: PoolAccount[] = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
    const rows = accounts.map(({connected, busy, ...row}) => {
      const prior = saved.find(a => a.id === row.id);
      if (row.id === switchingId) {
        if (!prior || (prior.switchRevision || 0) + 1 !== row.switchRevision)
          throw new ConflictException('Profile changed. Refresh accounts and try again.');
      } else if (prior && (prior.switchPending || prior.switchRevision !== row.switchRevision)) return prior;
      return row;
    });
    for (const previous of saved) {
      if (previous.id !== deletedId && !rows.some(a => a.id === previous.id)) rows.push(previous);
    }
    atomicWrite(this.storagePath, JSON.stringify(rows, null, 2));
  }
}
