const { spawn } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const { CdpPageSession, GeminiBrowserController, withChromePortLock, maskEmailAddress } = require('./geminiBrowser');

const CHATGPT_URL = 'https://chatgpt.com/';

/**
 * Explicit alias table mapping normalized ChatGPT model slugs to canonical model IDs.
 * Prevents unsafe substring matching (e.g. "gpt-4o" NEVER matches "gpt-4o-mini").
 */
const CHATGPT_MODEL_ALIASES = Object.freeze({
  'gpt-4': 'gpt-4',
  'chatgpt-4': 'gpt-4',
  'gpt-4-turbo': 'gpt-4-turbo',
  'gpt-4o': 'gpt-4o',
  '4o': 'gpt-4o',
  'chatgpt-4o': 'gpt-4o',
  'gpt-4o-latest': 'gpt-4o',
  'chatgpt-4o-latest': 'gpt-4o',
  'gpt-4o-mini': 'gpt-4o-mini',
  '4o-mini': 'gpt-4o-mini',
  'chatgpt-4o-mini': 'gpt-4o-mini',
  'gpt-4.1': 'gpt-4.1',
  '4.1': 'gpt-4.1',
  'chatgpt-4.1': 'gpt-4.1',
  'gpt-4.1-mini': 'gpt-4.1-mini',
  '4.1-mini': 'gpt-4.1-mini',
  'chatgpt-4.1-mini': 'gpt-4.1-mini',
  'gpt-4.1-nano': 'gpt-4.1-nano',
  '4.1-nano': 'gpt-4.1-nano',
  'gpt-4.5': 'gpt-4.5',
  '4.5': 'gpt-4.5',
  'chatgpt-4.5': 'gpt-4.5',
  'gpt-5': 'gpt-5',
  '5': 'gpt-5',
  'chatgpt-5': 'gpt-5',
  'gpt-5-mini': 'gpt-5-mini',
  '5-mini': 'gpt-5-mini',
  'chatgpt-5-mini': 'gpt-5-mini',
  'gpt-5-instant': 'gpt-5-instant',
  '5-instant': 'gpt-5-instant',
  'chatgpt-5-instant': 'gpt-5-instant',
  'gpt-5-thinking': 'gpt-5-thinking',
  '5-thinking': 'gpt-5-thinking',
  'chatgpt-5-thinking': 'gpt-5-thinking',
  'gpt-5-thinking-mini': 'gpt-5-thinking-mini',
  '5-thinking-mini': 'gpt-5-thinking-mini',
  'gpt-5-pro': 'gpt-5-pro',
  '5-pro': 'gpt-5-pro',
  'chatgpt-5-pro': 'gpt-5-pro',
  o1: 'o1',
  'openai-o1': 'o1',
  'o1-mini': 'o1-mini',
  'openai-o1-mini': 'o1-mini',
  'o1-pro': 'o1-pro',
  'openai-o1-pro': 'o1-pro',
  o3: 'o3',
  'openai-o3': 'o3',
  'o3-mini': 'o3-mini',
  'openai-o3-mini': 'o3-mini',
  'o3-mini-high': 'o3-mini-high',
  'openai-o3-mini-high': 'o3-mini-high',
  'o3-pro': 'o3-pro',
  'openai-o3-pro': 'o3-pro',
  'o4-mini': 'o4-mini',
  'openai-o4-mini': 'o4-mini',
  'o4-mini-high': 'o4-mini-high',
  'openai-o4-mini-high': 'o4-mini-high'
});

const GENERIC_CHATGPT_LABELS_RE =
  /^(chatgpt|chatgpt\s+web|auto|default|web\s+session\s+default|web-session-default|model|unknown|choose\s+a?\s*model|select\s+a?\s*model)$/i;

/**
 * Returns true only when a visible ChatGPT model label names a specific model
 * (e.g. "GPT-4o", "4o mini", "o3-mini", "GPT-5", "ChatGPT 4.1") rather than
 * a generic brand/menu label like "ChatGPT" or "Model".
 */
function isSpecificChatGptModelLabel(label) {
  const text = String(label || '').replace(/\s+/g, ' ').trim();
  if (!text) return false;
  if (GENERIC_CHATGPT_LABELS_RE.test(text)) {
    return false;
  }
  return /\b(gpt[\s-]?\d[\w.-]*|4o[\w-]*|4\.1[\w-]*|4\.5[\w-]*|5(?:\.\d+)?[\w-]*|o1[\w-]*|o3[\w-]*|o4[\w-]*|mini|thinking|instant|turbo)\b/i.test(
    text
  );
}

/**
 * Normalize a ChatGPT model name/label into a canonical model ID using explicit aliases.
 * Returns null if the input is empty, generic ("ChatGPT", "Auto", "Unknown"), or unidentifiable.
 */
function normalizeChatGptModelId(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text || GENERIC_CHATGPT_LABELS_RE.test(text)) {
    return null;
  }
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) return null;
  if (Object.prototype.hasOwnProperty.call(CHATGPT_MODEL_ALIASES, slug)) {
    return CHATGPT_MODEL_ALIASES[slug];
  }
  // Strip optional leading "chatgpt-" brand prefix if followed by a known alias (e.g. "ChatGPT o3-mini")
  if (slug.startsWith('chatgpt-')) {
    const withoutBrand = slug.slice('chatgpt-'.length);
    if (Object.prototype.hasOwnProperty.call(CHATGPT_MODEL_ALIASES, withoutBrand)) {
      return CHATGPT_MODEL_ALIASES[withoutBrand];
    }
  }
  if (!isSpecificChatGptModelLabel(text)) {
    return null;
  }
  return slug;
}

/**
 * Strict canonical ChatGPT model match (with explicit alias normalization).
 * Never uses substring matching: "gpt-4o" != "gpt-4o-mini", "o3" != "o3-mini", etc.
 */
function chatGptModelsMatch(requested, observed) {
  const reqCanonical = normalizeChatGptModelId(requested);
  const obsCanonical = normalizeChatGptModelId(observed);
  if (!reqCanonical || !obsCanonical) return false;
  return reqCanonical === obsCanonical;
}

/**
 * Pure classifier for ChatGPT subscription plan & model from visible DOM signals ONLY.
 * Strictly separates signed-in status, session health, subscription plan,
 * selected model label, model detection, and model selection verification.
 * Never fabricates Free/Plus/Pro or verified=true without explicit DOM evidence.
 */
function classifyChatGptDomSignals(signals) {
  if (!signals || !signals.signedIn) {
    return {
      signedIn: false,
      sessionHealth: signals?.isChallenge
        ? 'challenge_required'
        : signals?.isAuthUrl || signals?.hasLoginButton
        ? 'login_required'
        : 'disconnected',
      plan: 'UNKNOWN',
      planLabel: 'Unknown',
      planVerified: false,
      selectedModelLabel: null,
      selectedModel: null,
      modelVerified: false,
      modelSelectionVerified: false,
      modelDetectionStatus: 'UNKNOWN',
      verificationSource: 'none',
      visibleEvidence: signals?.isChallenge
        ? 'Human verification / Cloudflare challenge visible'
        : 'Not signed in'
    };
  }

  const bodyLower = String(signals.bodySnippet || '').toLowerCase();
  const upgradeText = String(signals.upgradeText || '').toLowerCase();
  const planBadge = String(signals.planBadge || '').trim();
  const planBadgeLower = planBadge.toLowerCase();
  const modelText = String(signals.modelButtonText || '').replace(/\s+/g, ' ').trim();

  let plan = 'UNKNOWN';
  let planLabel = 'Unknown';
  let planVerified = false;
  let visibleEvidence = null;

  if (/\bpro\b/.test(planBadgeLower) || bodyLower.includes('chatgpt pro')) {
    plan = 'PRO';
    planLabel = 'ChatGPT Pro';
    planVerified = true;
    visibleEvidence = planBadge || 'Visible ChatGPT Pro indicator';
  } else if (/\bteam\b|\benterprise\b/.test(planBadgeLower)) {
    plan = 'WORKSPACE';
    planLabel = 'ChatGPT Team/Enterprise';
    planVerified = true;
    visibleEvidence = planBadge;
  } else if (/\bplus\b/.test(planBadgeLower) || bodyLower.includes('chatgpt plus')) {
    plan = 'PLUS';
    planLabel = 'ChatGPT Plus';
    planVerified = true;
    visibleEvidence = planBadge || 'Visible ChatGPT Plus indicator';
  } else if (
    bodyLower.includes("you're using the free version of chatgpt") ||
    bodyLower.includes('free plan') ||
    upgradeText.includes('upgrade plan') ||
    upgradeText.includes('upgrade your plan') ||
    upgradeText.includes('upgrade to plus') ||
    upgradeText.includes('upgrade to go') ||
    upgradeText.includes('get plus') ||
    /^upgrade$/i.test(upgradeText.trim()) ||
    /^free$/i.test(planBadgeLower)
  ) {
    plan = 'FREE';
    planLabel = 'ChatGPT Free';
    planVerified = true;
    visibleEvidence = upgradeText || planBadge || "Visible 'free version of ChatGPT' indicator";
  }

  // A generic "ChatGPT" label is NOT proof of a specific model.
  const hasSpecificModel = isSpecificChatGptModelLabel(modelText);
  const selectedModelLabel = modelText || null;
  const selectedModel = hasSpecificModel ? modelText : null;
  const modelVerified = hasSpecificModel;
  const modelDetectionStatus = hasSpecificModel
    ? 'VERIFIED'
    : selectedModelLabel
    ? 'WEB_SESSION_DEFAULT'
    : 'UNKNOWN';

  const isRateLimited =
    bodyLower.includes('you have reached our limit of messages') ||
    bodyLower.includes('too many requests in 1 hour');

  return {
    signedIn: true,
    sessionHealth: isRateLimited ? 'rate_limited' : 'healthy',
    plan,
    planLabel,
    planVerified,
    selectedModelLabel,
    selectedModel,
    modelVerified,
    modelSelectionVerified: modelVerified,
    modelDetectionStatus,
    verificationSource: planVerified || modelVerified ? 'visible_chatgpt_dom' : 'none',
    visibleEvidence
  };
}

/**
 * Automated ChatGPT Web Controller over native Chrome DevTools Protocol (CDP).
 * Scoped strictly to text-only Reviewer QA tasks (no audio/video uploads).
 */
class ChatGPTBrowserController extends GeminiBrowserController {
  constructor(options = {}) {
    super(options);
    this.provider = 'chatgpt';
    this.capabilities = {
      audioUpload: false,
      textOnly: true,
      reviewerQaOnly: true
    };
    this.maxMessagesPerChat = options.maxMessagesPerChat || 1;
    this.sessionHealth = 'disconnected';
    this.observedModel = null;
    this.observedPlan = 'UNKNOWN';
    this.observedPlanLabel = 'Unknown';
    this.observedPlanVerified = false;
    this.observedModelDetectionStatus = 'UNKNOWN';
    this.observedAccountKey = null;
    this.inFlightPromptHashes = new Set();
    this.queuedPromptHashes = new Set();
    this.submittedInCurrentChat = new Set();
    this.completedIdempotencyKeys = new Set();
    // The Gemini base queue must not double-gate prompts this controller already dedups.
    this.ownsPromptDedup = true;
  }

  _computePromptHash(promptText) {
    return crypto.createHash('sha1').update(String(promptText || '')).digest('hex');
  }

  enqueuePrompt(promptText, options = {}) {
    const promptHash = this._computePromptHash(promptText);
    const dedupKey = options?.idempotencyKey ? `key:${String(options.idempotencyKey)}` : promptHash;

    if (
      this.inFlightPromptHashes.has(promptHash) ||
      this.inFlightPromptHashes.has(dedupKey) ||
      this.queuedPromptHashes.has(promptHash) ||
      this.queuedPromptHashes.has(dedupKey)
    ) {
      return Promise.reject(
        new Error('Duplicate ChatGPT prompt submission blocked while identical prompt is already queued or in flight')
      );
    }

    if (options?.idempotencyKey && this.completedIdempotencyKeys.has(dedupKey) && !options?.allowRetry) {
      return Promise.reject(
        new Error('Duplicate ChatGPT prompt submission blocked (prompt already submitted for this batch)')
      );
    }

    this.queuedPromptHashes.add(promptHash);
    this.queuedPromptHashes.add(dedupKey);

    return super.enqueuePrompt(promptText, options).finally(() => {
      this.queuedPromptHashes.delete(promptHash);
      this.queuedPromptHashes.delete(dedupKey);
    });
  }

  clearQueue(reason = 'Queue cleared') {
    this.queuedPromptHashes.clear();
    return super.clearQueue(reason);
  }

  async openAccountTab() {
    if (this.isProcessingQueue || this.queue.length || this.status === 'busy' || this.isLaunching)
      throw new Error('Wait for the current ChatGPT task to finish.');
    const previous = this.page;
    const page = await this.findOrCreateChatGptTab(true);
    this.page = page;
    // Detach the old controller without closing the user's previous conversation.
    previous?.ws?.close();
    this.observedModel = null;
    this.observedPlan = 'UNKNOWN';
    this.observedPlanLabel = 'Unknown';
    this.observedPlanVerified = false;
    this.observedModelDetectionStatus = 'UNKNOWN';
    this.observedAccountKey = null;
    this.setStatus('login_required', 'Verify the active ChatGPT account in Accounts');
    await page.bringToFront();
  }

  async findOrCreateChatGptTab(fresh = false) {
    const targets = fresh ? [] : await this.fetchJson(`http://127.0.0.1:${this.debugPort}/json/list`);
    const pages = (targets || []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);

    // Never reuse a Gemini or unrelated tab on a shared Chrome port — only match ChatGPT/OpenAI or open a new tab
    const matchesSite = (tab, origin) => {
      try { return new URL(tab.url).origin === origin; } catch { return false; }
    };
    let target = pages.find(t => matchesSite(t, 'https://chatgpt.com')) ||
      pages.find(t => matchesSite(t, 'https://auth.openai.com'));

    if (!target) {
      target = await new Promise((resolve, reject) => {
        const req = http.request(
          `http://127.0.0.1:${this.debugPort}/json/new?${encodeURIComponent(CHATGPT_URL)}`,
          { method: 'PUT' },
          (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              try {
                resolve(JSON.parse(data));
              } catch (e) {
                reject(e);
              }
            });
          }
        );
        req.setTimeout(8000, () => req.destroy(new Error('Chrome tab creation timed out')));
        req.on('error', reject);
        req.end();
      });
    }

    const session = new CdpPageSession(target.webSocketDebuggerUrl, target);
    await session.connect();
    return session;
  }

  async closeTab() {
    const targetId = this.page?.targetInfo?.id;
    if (this.page?.ws) {
      try {
        this.page.ws.close();
      } catch (_) {}
    }
    this.page = null;
    if (!targetId) return;
    await new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${this.debugPort}/json/close/${targetId}`, () => resolve());
      req.on('error', () => resolve());
      req.setTimeout(2000, () => {
        req.destroy();
        resolve();
      });
    });
  }

  async launchBrowser() {
    if (this._launchPromise) {
      return await this._launchPromise;
    }

    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.bringToFront();
        await this.refreshAuthStatus();
        return this.getStatus();
      } catch (_) {
        this.page = null;
      }
    }

    this.isLaunching = true;
    this.setStatus(
      'launching',
      `Initializing Isolated ChatGPT Chrome :${this.debugPort}...`
    );
    this.ensureProfileDir();

    const runLaunch = (async () => {
      try {
        return await withChromePortLock(this.debugPort, async () => {
          const chromeExec = this.findChromeExecutable();
          if (!chromeExec) {
            throw new Error('Google Chrome was not found at /Applications/Google Chrome.app');
          }

          let isCdpUp = await this.checkCdpPortReady(this.debugPort);
          if (!isCdpUp && (await this.isPortOccupied(this.debugPort))) {
            for (let w = 0; w < 10; w++) {
              await new Promise((r) => setTimeout(r, 400));
              isCdpUp = await this.checkCdpPortReady(this.debugPort);
              if (isCdpUp) break;
            }
          }

          if (!isCdpUp) {
            const args = [
              '--remote-debugging-address=127.0.0.1',
              `--remote-debugging-port=${this.debugPort}`,
              `--user-data-dir=${this.userDataDir}`,
              '--no-first-run',
              '--no-default-browser-check',
              '--disable-blink-features=AutomationControlled',
              '--window-size=1280,900',
              CHATGPT_URL
            ];

            this.chromeProcess = spawn(chromeExec, args, {
              detached: false,
              stdio: 'ignore'
            });

            this.chromeProcess.on('exit', () => {
              this.chromeProcess = null;
              this.page = null;
              this.sessionHealth = 'disconnected';
              this.setStatus('disconnected', 'ChatGPT Chrome window was closed');
            });

            for (let i = 0; i < 30; i++) {
              await new Promise((r) => setTimeout(r, 500));
              isCdpUp = await this.checkCdpPortReady(this.debugPort);
              if (isCdpUp) break;
            }
          }

          if (!isCdpUp) {
            throw new Error(`Chrome started but CDP port ${this.debugPort} did not become ready.`);
          }

          this.page = await this.findOrCreateChatGptTab();
          this.hasEverConnected = true;
          const currentUrl = await this.page.getUrl();
          if (!currentUrl.includes('chatgpt.com') && !currentUrl.includes('openai.com')) {
            await this.page.goto(CHATGPT_URL);
            await this.page.waitForTimeout(2000);
          }
          await this.page.bringToFront();

          await this.refreshAuthStatus();
          return this.getStatus();
        });
      } catch (err) {
        this.lastError = err.message;
        this.setStatus('disconnected', `ChatGPT Chrome launch failed: ${err.message}`);
        throw err;
      } finally {
        this.isLaunching = false;
        this._launchPromise = null;
      }
    })();

    this._launchPromise = runLaunch;
    return await runLaunch;
  }

  async refreshAuthStatus() {
    if (!this.page || this.page.isClosed()) {
      if (this.isLaunching) {
        return false;
      }
      const isCdpUp = await this.checkCdpPortReady(this.debugPort);
      if (isCdpUp) {
        try {
          this.page = await this.findOrCreateChatGptTab();
          this.hasEverConnected = true;
        } catch (_) {
          this.sessionHealth = 'disconnected';
          this.setStatus('disconnected', this.hasEverConnected ? 'ChatGPT Chrome tab unreachable' : 'ChatGPT Chrome not started');
          return false;
        }
      } else {
        this.sessionHealth = 'disconnected';
        this.setStatus('disconnected', this.hasEverConnected ? 'ChatGPT Chrome disconnected' : 'ChatGPT Chrome not started');
        return false;
      }
    }

    this.hasEverConnected = true;

    try {
      const state = await this.page.evaluate(() => {
        const href = window.location.href || '';
        const bodyText = (document.body?.innerText || '').toLowerCase();
        const isChallenge =
          bodyText.includes('verify you are human') ||
          bodyText.includes('checking your browser') ||
          Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"]'));

        const editor =
          document.querySelector('#prompt-textarea') ||
          document.querySelector('div.ProseMirror[contenteditable="true"]') ||
          document.querySelector('textarea[name="prompt-textarea"]');

        const hasLoginButton = Array.from(document.querySelectorAll('button, a')).some((el) => {
          if (el.offsetParent === null) return false;
          const txt = (el.innerText || '').trim().toLowerCase();
          return txt === 'log in' || txt === 'sign up' || txt === 'sign up for free';
        });

        const hasProfileMenu = Boolean(
          document.querySelector('[data-testid="profile-button"]') ||
            document.querySelector('button[aria-label*="Open profile menu" i]') ||
            document.querySelector('img[alt*="User" i]')
        );

        const isAuthUrl = href.includes('auth.openai.com') || href.includes('/auth/login');
        const isReady =
          !isChallenge &&
          !isAuthUrl &&
          Boolean(editor) &&
          (hasProfileMenu || !hasLoginButton);

        return { href, isChallenge, isAuthUrl, isReady, hasEditor: Boolean(editor), hasLoginButton, hasProfileMenu };
      });

      if (state.isChallenge) {
        this.sessionHealth = 'challenge_required';
        this.setStatus('login_required', 'Complete verification in the ChatGPT Chrome window');
        return false;
      }
      if (!state.isReady) {
        this.sessionHealth = 'login_required';
        this.setStatus('login_required', 'Sign in to ChatGPT in the opened Chrome window');
        return false;
      }

      this.sessionHealth = 'healthy';
      this.setStatus('ready', 'Connected to ChatGPT Web & ready for Reviewer QA');
      return true;
    } catch (_) {
      this.sessionHealth = 'disconnected';
      this.setStatus('disconnected', 'ChatGPT Chrome tab closed or unreachable');
      return false;
    }
  }

  async getActiveAccountInfo() {
    if (!this.page || this.page.isClosed()) return null;
    try {
      const info = await this.page.evaluate(() => {
        const textCandidates = [];
        const profileBtn =
          document.querySelector('[data-testid="profile-button"]') ||
          document.querySelector('button[aria-label*="profile" i]');
        if (profileBtn) {
          textCandidates.push(profileBtn.getAttribute('aria-label') || '');
          textCandidates.push(profileBtn.innerText || '');
        }
        const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
        for (const t of textCandidates) {
          const m = t.match(emailRegex);
          if (m) return { email: m[0], name: t.replace(m[0], '').trim() || undefined };
        }
        // Check inline Next/Remix bootstrap JSON if present
        const scripts = Array.from(document.querySelectorAll('script'));
        for (const s of scripts) {
          const txt = s.textContent || '';
          if (txt.includes('@') && txt.includes('email')) {
            const m = txt.match(/"email"\s*:\s*"([^"]+@[^"]+)"/);
            if (m && m[1]) return { email: m[1] };
          }
        }
        return null;
      });
      return info;
    } catch (_) {
      return null;
    }
  }

  async inspectLiveDomSignals() {
    if (!this.page || this.page.isClosed()) {
      return { signedIn: false, isChallenge: false, isAuthUrl: false, hasLoginButton: false };
    }
    try {
      return await this.page.evaluate(() => {
        const href = window.location.href || '';
        const bodyText = document.body?.innerText || '';
        const bodyLower = bodyText.toLowerCase();
        const isChallenge =
          bodyLower.includes('verify you are human') ||
          bodyLower.includes('checking your browser') ||
          Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"]'));

        const editor =
          document.querySelector('#prompt-textarea') ||
          document.querySelector('div.ProseMirror[contenteditable="true"]') ||
          document.querySelector('textarea[name="prompt-textarea"]');

        const hasLoginButton = Array.from(document.querySelectorAll('button, a')).some((el) => {
          if (el.offsetParent === null) return false;
          const txt = (el.innerText || '').trim().toLowerCase();
          return txt === 'log in' || txt === 'sign up' || txt === 'sign up for free';
        });

        const isAuthUrl = href.includes('auth.openai.com') || href.includes('/auth/login');
        const signedIn = !isChallenge && !isAuthUrl && Boolean(editor) && !hasLoginButton;

        const modelBtn =
          document.querySelector('button[data-testid="model-switcher-dropdown-button"]') ||
          document.querySelector('button[data-testid*="model-switcher"]') ||
          document.querySelector('button[aria-label*="Model selector" i]') ||
          Array.from(document.querySelectorAll('header button, main button')).find((b) => {
            if (b.offsetParent === null) return false;
            const txt = (b.innerText || '').replace(/\s+/g, ' ').trim();
            return txt.length > 0 && txt.length <= 36 && /^(chatgpt|gpt|o[134])\b/i.test(txt);
          });
        const modelButtonText = modelBtn ? (modelBtn.innerText || '').replace(/\s+/g, ' ').trim() : '';

        const upgradeEl = Array.from(document.querySelectorAll('button, a, div')).find((el) => {
          if (el.offsetParent === null) return false;
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return (
            t.length > 0 &&
            t.length <= 44 &&
            (t.includes('upgrade plan') ||
              t.includes('upgrade your plan') ||
              t.includes('upgrade to plus') ||
              t.includes('upgrade to go') ||
              t === 'get plus' ||
              t === 'upgrade')
          );
        });
        const upgradeText = upgradeEl ? (upgradeEl.innerText || '').replace(/\s+/g, ' ').trim() : '';

        const badgeEl = Array.from(document.querySelectorAll('span, div')).find((el) => {
          if (el.offsetParent === null) return false;
          const t = (el.innerText || '').trim();
          return /^(Free|Plus|Pro|Team|Enterprise)$/i.test(t);
        });
        const planBadge = badgeEl ? (badgeEl.innerText || '').trim() : '';

        return {
          signedIn,
          isChallenge,
          isAuthUrl,
          hasLoginButton,
          modelButtonText,
          upgradeText,
          planBadge,
          bodySnippet: bodyText.slice(-1200)
        };
      });
    } catch (_) {
      return { signedIn: false, isChallenge: false, isAuthUrl: false, hasLoginButton: false };
    }
  }

  async getAccountSubscriptionInfo(accountId = 'acc_chatgpt') {
    const nowIso = new Date().toISOString();
    const isReady = await this.refreshAuthStatus();
    const signals = isReady ? await this.inspectLiveDomSignals() : { signedIn: false, isChallenge: this.sessionHealth === 'challenge_required' };
    const classified = classifyChatGptDomSignals(signals);
    const info = isReady ? await this.getActiveAccountInfo() : null;
    const rawEmail = info?.email || null;

    this.sessionHealth = classified.sessionHealth;
    const nextAccountKey = rawEmail ? rawEmail.toLowerCase() : null;
    const accountChanged = Boolean(
      nextAccountKey && this.observedAccountKey && nextAccountKey !== this.observedAccountKey
    );

    if (!classified.signedIn || accountChanged) {
      this.observedModel = classified.selectedModel;
      this.observedPlan = classified.plan;
      this.observedPlanLabel = classified.planLabel;
      this.observedPlanVerified = classified.planVerified;
      this.observedModelDetectionStatus = classified.modelDetectionStatus;
      this.observedAccountKey = nextAccountKey;
    } else {
      // Do not overwrite previously verified model/plan with transient UNKNOWN while same signed-in session is active
      if (classified.selectedModel) {
        this.observedModel = classified.selectedModel;
        this.observedModelDetectionStatus = classified.modelDetectionStatus;
      } else if (!this.observedModel) {
        this.observedModelDetectionStatus = classified.modelDetectionStatus;
      }
      if (classified.planVerified && classified.plan !== 'UNKNOWN') {
        this.observedPlan = classified.plan;
        this.observedPlanLabel = classified.planLabel;
        this.observedPlanVerified = true;
      }
      if (nextAccountKey) {
        this.observedAccountKey = nextAccountKey;
      }
    }

    return {
      accountId,
      debugPort: this.debugPort,
      signedIn: classified.signedIn,
      sessionExpired: !classified.signedIn && (classified.sessionHealth === 'login_required' || classified.sessionHealth === 'challenge_required'),
      sessionHealth: classified.sessionHealth,
      emailMasked: rawEmail ? maskEmailAddress(rawEmail) : null,
      accountKey: rawEmail ? rawEmail.toLowerCase() : null,
      plan: classified.plan,
      planLabel: classified.planLabel,
      planVerified: classified.planVerified,
      selectedModelLabel: classified.selectedModelLabel,
      selectedModel: classified.selectedModel,
      modelVerified: classified.modelVerified,
      modelSelectionVerified: classified.modelSelectionVerified,
      modelDetectionStatus: classified.modelDetectionStatus,
      verificationSource: classified.verificationSource === 'visible_chatgpt_dom' ? 'visible_account_subscription' : 'none',
      visibleEvidence: classified.visibleEvidence,
      lastCheckedAt: nowIso
    };
  }

  async getAvailableModels() {
    const signals = await this.inspectLiveDomSignals();
    const classified = classifyChatGptDomSignals(signals);
    if (!classified.signedIn || !classified.selectedModel) {
      return {
        models: [],
        currentModel: null,
        subscriptionPlan: classified.plan,
        verified: false
      };
    }
    const canonicalId = normalizeChatGptModelId(classified.selectedModel);
    if (!canonicalId) {
      return {
        models: [],
        currentModel: null,
        subscriptionPlan: classified.plan,
        verified: false
      };
    }
    // Keep subscription plan (FREE/PLUS/PRO/WORKSPACE) strictly separate from model capability tier
    return {
      models: [
        {
          value: canonicalId,
          canonicalId,
          name: classified.selectedModel,
          label: `${classified.selectedModel} (Live Chrome)`,
          selected: true,
          tier: 'UNKNOWN',
          subscriptionPlan: classified.plan,
          capabilities: { ...this.capabilities }
        }
      ],
      currentModel: canonicalId,
      subscriptionPlan: classified.plan,
      verified: true
    };
  }

  async switchModel(requestedModel) {
    const signals = await this.inspectLiveDomSignals();
    const classified = classifyChatGptDomSignals(signals);
    if (!classified.signedIn) {
      return {
        success: false,
        verified: false,
        verificationStatus: 'SESSION_NOT_READY',
        model: null,
        requestedModel: requestedModel || null,
        observedModel: null,
        observedCanonicalModel: null,
        observedLabel: classified.selectedModelLabel,
        subscriptionPlan: classified.plan,
        modelDetectionStatus: classified.modelDetectionStatus,
        error: `ChatGPT browser session is not ready (${classified.sessionHealth})`
      };
    }

    const reqText = String(requestedModel || '').trim();
    const isDefaultRequest = !reqText || GENERIC_CHATGPT_LABELS_RE.test(reqText);
    const observedCanonical = normalizeChatGptModelId(classified.selectedModel);
    const requestedCanonical = isDefaultRequest ? null : normalizeChatGptModelId(reqText);

    if (isDefaultRequest) {
      const verified = Boolean(classified.modelVerified && observedCanonical);
      return {
        success: true,
        verified,
        verificationStatus: verified ? 'VERIFIED' : 'UNKNOWN',
        model: observedCanonical || classified.selectedModel || classified.modelDetectionStatus,
        requestedModel: reqText || observedCanonical || classified.modelDetectionStatus,
        observedModel: classified.selectedModel,
        observedCanonicalModel: observedCanonical,
        observedLabel: classified.selectedModelLabel,
        subscriptionPlan: classified.plan,
        modelDetectionStatus: classified.modelDetectionStatus,
        error: null
      };
    }

    if (!requestedCanonical) {
      return {
        success: false,
        verified: false,
        verificationStatus: 'UNKNOWN',
        model: null,
        requestedModel: reqText,
        observedModel: classified.selectedModel,
        observedCanonicalModel: observedCanonical,
        observedLabel: classified.selectedModelLabel,
        subscriptionPlan: classified.plan,
        modelDetectionStatus: 'UNKNOWN',
        error: `Requested ChatGPT model "${reqText}" is not a recognized canonical model ID`
      };
    }

    if (!classified.modelVerified || !observedCanonical) {
      return {
        success: false,
        verified: false,
        verificationStatus: 'UNKNOWN',
        model: null,
        requestedModel: requestedCanonical,
        observedModel: classified.selectedModel,
        observedCanonicalModel: null,
        observedLabel: classified.selectedModelLabel,
        subscriptionPlan: classified.plan,
        modelDetectionStatus: 'UNKNOWN',
        error: `Cannot verify requested ChatGPT model "${requestedCanonical}" (DOM model indicator is unavailable or generic)`
      };
    }

    const exactMatch = chatGptModelsMatch(requestedCanonical, observedCanonical);
    if (!exactMatch) {
      return {
        success: false,
        verified: false,
        verificationStatus: 'VERIFICATION_FAILED',
        model: observedCanonical,
        requestedModel: requestedCanonical,
        observedModel: classified.selectedModel,
        observedCanonicalModel: observedCanonical,
        observedLabel: classified.selectedModelLabel,
        subscriptionPlan: classified.plan,
        modelDetectionStatus: 'VERIFICATION_FAILED',
        error: `ChatGPT model verification failed: requested "${requestedCanonical}", observed "${observedCanonical}" (${classified.selectedModel})`
      };
    }

    return {
      success: true,
      verified: true,
      verificationStatus: 'VERIFIED',
      model: observedCanonical,
      requestedModel: requestedCanonical,
      observedModel: classified.selectedModel,
      observedCanonicalModel: observedCanonical,
      observedLabel: classified.selectedModelLabel,
      subscriptionPlan: classified.plan,
      modelDetectionStatus: 'VERIFIED',
      error: null
    };
  }

  async startNewChat() {
    this.setStatus('busy', 'Starting a new ChatGPT QA session...');
    try {
      await this.page.goto(CHATGPT_URL);
      await this.page.waitForTimeout(1800);
      this.messageCountInCurrentChat = 0;
      this.submittedInCurrentChat.clear();
    } catch (_) {}
  }

  async _getAssistantResponseCount() {
    return this.page.evaluate(() => {
      const newItems = document.querySelectorAll('[data-transcript-key*="assistant"]');
      if (newItems.length > 0) return newItems.length;
      return document.querySelectorAll('[data-message-author-role="assistant"]').length;
    });
  }

  async _getUserMessageCount() {
    return this.page.evaluate(() => {
      const newItems = document.querySelectorAll('[data-transcript-key*="user"]');
      if (newItems.length > 0) return newItems.length;
      return document.querySelectorAll('[data-message-author-role="user"]').length;
    });
  }

  async _executePromptInternal(promptText, options = {}) {
    if (options.filePath) {
      throw new Error('ChatGPT Chrome accounts are configured for text-only Reviewer QA (no media uploads)');
    }

    const promptHash = this._computePromptHash(promptText);
    const dedupKey = options?.idempotencyKey ? `key:${String(options.idempotencyKey)}` : promptHash;
    if (this.inFlightPromptHashes.has(promptHash) || this.inFlightPromptHashes.has(dedupKey)) {
      throw new Error('Duplicate ChatGPT prompt submission blocked while identical prompt is already in flight');
    }
    if (options?.idempotencyKey && this.completedIdempotencyKeys.has(dedupKey) && !options?.allowRetry) {
      throw new Error('Duplicate ChatGPT prompt submission blocked (prompt already submitted for this batch)');
    }
    if (!options.newChat && this.submittedInCurrentChat.has(promptHash)) {
      throw new Error('Duplicate ChatGPT prompt submission blocked in current chat session');
    }

    this.inFlightPromptHashes.add(promptHash);
    this.inFlightPromptHashes.add(dedupKey);
    options.signal?.throwIfAborted();
    let promptSubmitted = false;

    try {
      if (!this.page || this.page.isClosed()) {
        if (options.autoLaunch === false) {
          this.sessionHealth = 'disconnected';
          this.setStatus('disconnected', 'ChatGPT Chrome browser disconnected');
          throw new Error('ChatGPT Chrome browser disconnected');
        }
        try {
          await this.launchBrowser();
        } catch (launchErr) {
          this.sessionHealth = 'disconnected';
          this.setStatus('disconnected', `ChatGPT Chrome disconnected: ${launchErr.message}`);
          throw new Error(`ChatGPT Chrome browser disconnected: ${launchErr.message}`);
        }
      }

      const isReady = await this.refreshAuthStatus();
      if (!isReady) {
        if (this.sessionHealth === 'challenge_required') {
          throw new Error(
            'Human verification / Cloudflare challenge required in ChatGPT Chrome window — manual user action required.'
          );
        }
        if (this.sessionHealth === 'disconnected') {
          throw new Error('ChatGPT Chrome browser disconnected — reconnect Chrome to continue.');
        }
        throw new Error('ChatGPT sign-in required in the opened Chrome window — manual user action required.');
      }

      const initialCount = await withChromePortLock(this.debugPort, async () => {
        try {
          await this.page.bringToFront();
        } catch (_) {}

        if (options.newChat || this.messageCountInCurrentChat >= this.maxMessagesPerChat) {
          await this.startNewChat();
        }

        const initCount = await this._getAssistantResponseCount();
        const initUserCount = await this._getUserMessageCount();

        this.setStatus('busy', options.statusLabel || 'Typing Reviewer QA prompt into ChatGPT...');

        const focused = await this.page.evaluate(() => {
          const ed =
            document.querySelector('#prompt-textarea') ||
            document.querySelector('div.ProseMirror[contenteditable="true"]') ||
            document.querySelector('textarea[name="prompt-textarea"]');
          if (!ed) return false;
          ed.focus();
          if (ed.tagName.toLowerCase() === 'textarea') {
            ed.value = '';
            return true;
          }
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(ed);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('delete', false, null);
          return true;
        });

        if (!focused) {
          throw new Error('Could not find ChatGPT prompt input box on the page.');
        }

        await this.page.waitForTimeout(120);
        await this.page.insertText(promptText);

        await this.page.evaluate(() => {
          const ed =
            document.querySelector('#prompt-textarea') ||
            document.querySelector('div.ProseMirror[contenteditable="true"]') ||
            document.querySelector('textarea[name="prompt-textarea"]');
          if (ed) {
            ed.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          }
        });

        await this.page.waitForTimeout(350);

        const isStillUnsent = async () =>
          this.page.evaluate((counts) => {
            const newAssistant = document.querySelectorAll('[data-transcript-key*="assistant"]').length;
            const legacyAssistant = document.querySelectorAll('[data-message-author-role="assistant"]').length;
            const curAssistant = newAssistant || legacyAssistant;
            if (curAssistant > counts.prevAssistant) return false;

            const newUser = document.querySelectorAll('[data-transcript-key*="user"]').length;
            const legacyUser = document.querySelectorAll('[data-message-author-role="user"]').length;
            const curUser = newUser || legacyUser;
            if (curUser > counts.prevUser) return false;

            const stopBtn = document.querySelector(
              'button[data-testid="stop-button"], button[aria-label*="Stop streaming" i], button[aria-label*="Stop generating" i]'
            );
            if (stopBtn && stopBtn.offsetParent !== null) return false;

            const ed =
              document.querySelector('#prompt-textarea') ||
              document.querySelector('div.ProseMirror[contenteditable="true"]') ||
              document.querySelector('textarea[name="prompt-textarea"]');
            const txt = (ed?.value !== undefined ? ed.value : ed?.innerText || '').trim();
            return txt.length > 0;
          }, { prevAssistant: initCount, prevUser: initUserCount });

        // Wait up to 2.5s for ChatGPT's Send button to finish enabling after inserting prompt text
        let sendPos = null;
        for (let waitIdx = 0; waitIdx < 8; waitIdx++) {
          sendPos = await this.page.evaluate(() => {
            const btn =
              document.querySelector('button[data-testid="send-button"]:not([disabled])') ||
              document.querySelector('button[aria-label*="Send prompt" i]:not([disabled])') ||
              document.querySelector('button[aria-label*="Send message" i]:not([disabled])');
            if (!btn || btn.offsetParent === null) return null;
            const r = btn.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
          });
          if (sendPos) break;
          await this.page.waitForTimeout(300);
        }

        options.signal?.throwIfAborted();
        options.submissionAttempted = true;
        if (sendPos) {
          await this.page.clickAt(sendPos.x, sendPos.y);
          await this.page.waitForTimeout(600);
        }

        // Attempt 2: Direct DOM click fallback (only if still demonstrably unsent)
        options.signal?.throwIfAborted();
        if (await isStillUnsent()) {
          await this.page.evaluate(() => {
            const btn =
              document.querySelector('button[data-testid="send-button"]:not([disabled])') ||
              document.querySelector('button[aria-label*="Send prompt" i]:not([disabled])');
            if (btn) btn.click();
          });
          await this.page.waitForTimeout(600);
        }

        // Attempt 3: Refocus editor and press Enter (only if still demonstrably unsent)
        options.signal?.throwIfAborted();
        if (await isStillUnsent()) {
          await this.page.evaluate(() => {
            const ed =
              document.querySelector('#prompt-textarea') ||
              document.querySelector('div.ProseMirror[contenteditable="true"]');
            if (ed) ed.focus();
          });
          await this.page.waitForTimeout(100);
          await this.page.pressEnter();
          await this.page.waitForTimeout(700);
        }

        options.signal?.throwIfAborted();
        if (await isStillUnsent()) {
          throw new Error('Failed to submit Reviewer QA prompt in ChatGPT Web (message remained unsent)');
        }

        promptSubmitted = true;
        this.submittedInCurrentChat.add(promptHash);
        if (options?.idempotencyKey) {
          this.completedIdempotencyKeys.add(dedupKey);
          if (this.completedIdempotencyKeys.size > 500) {
            const oldest = this.completedIdempotencyKeys.values().next().value;
            if (oldest !== undefined) this.completedIdempotencyKeys.delete(oldest);
          }
        }

        return initCount;
      });

      const responseText = await this._waitForChatGptResponse(initialCount, options.timeoutMs || 180000, options);
      this.messageCountInCurrentChat++;
      return responseText;
    } catch (err) {
      if (promptSubmitted && err && typeof err === 'object') {
        err.promptSubmitted = true;
      }
      throw err;
    } finally {
      this.inFlightPromptHashes.delete(promptHash);
      this.inFlightPromptHashes.delete(dedupKey);
    }
  }

  async _waitForChatGptResponse(initialCount, timeoutMs = 180000, options = {}) {
    const startTime = Date.now();
    const initialDelayMs = options.initialDelayMs !== undefined ? Number(options.initialDelayMs) : 1500;
    const pollIntervalMs = options.pollIntervalMs !== undefined ? Number(options.pollIntervalMs) : 800;
    const requiredStableTicks = options.requiredStableTicks !== undefined ? Number(options.requiredStableTicks) : 3;
    const maxStalledStreamingTicks =
      options.maxStalledStreamingTicks !== undefined ? Number(options.maxStalledStreamingTicks) : 40;

    let lastText = '';
    let stableTicks = 0;
    let stalledStreamingTicks = 0;
    let sawNewResponse = false;
    let lastReportedSec = 0;

    if (initialDelayMs > 0) {
      await this.page.waitForTimeout(initialDelayMs);
    }

    while (Date.now() - startTime < timeoutMs) {
      if (options.signal?.aborted) {
        throw new Error('Operation cancelled by user');
      }
      if (!this.page || this.page.isClosed()) {
        this.sessionHealth = 'disconnected';
        this.setStatus('disconnected', 'ChatGPT Chrome browser disconnected while waiting for response');
        throw new Error('ChatGPT Chrome browser disconnected while waiting for response');
      }

      const elapsedSec = Math.round((Date.now() - startTime) / 1000);
      if (elapsedSec % 10 === 0 && elapsedSec > 0 && elapsedSec !== lastReportedSec) {
        lastReportedSec = elapsedSec;
        this.setStatus('busy', `ChatGPT reviewing Khmer QA... (${elapsedSec}s elapsed)`);
      }

      let snap;
      try {
        snap = await this.page.evaluate((prevCount) => {
          const href = window.location.href || '';
          const bodyLower = (document.body?.innerText || '').toLowerCase();
          const isChallenge =
            bodyLower.includes('verify you are human') ||
            bodyLower.includes('checking your browser') ||
            Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"]'));
          if (isChallenge) {
            return { challengeRequired: true };
          }
          const isAuthRedirect = href.includes('auth.openai.com') || href.includes('/auth/login');
          if (isAuthRedirect) {
            return { loginRequired: true };
          }
          if (
            bodyLower.includes('you have reached our limit of messages') ||
            bodyLower.includes('too many requests in 1 hour')
          ) {
            return { rateLimited: true, error: 'ChatGPT Web rate limit reached' };
          }

          const newMsgs = Array.from(document.querySelectorAll('[data-transcript-key*="assistant"]'));
          const msgs =
            newMsgs.length > 0
              ? newMsgs
              : Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));

          const stopBtn = document.querySelector(
            'button[data-testid="stop-button"], button[aria-label*="Stop streaming" i], button[aria-label*="Stop generating" i]'
          );
          let isStopVisible = Boolean(stopBtn && stopBtn.offsetParent !== null && !stopBtn.disabled);

          let extractedText = '';
          if (msgs.length > prevCount) {
            const target = msgs[msgs.length - 1];
            const turnEl = target.closest('[data-talvt-turn-state]');
            const turnState = (turnEl?.getAttribute('data-talvt-turn-state') || '').toLowerCase();
            if (turnState && turnState !== 'complete') {
              isStopVisible = true;
            }
            if (target.classList?.contains('result-streaming') || target.querySelector?.('.result-streaming')) {
              isStopVisible = true;
            }
            const content = target.querySelector('.markdown') || target;
            const clone = content.cloneNode(true);
            clone.querySelectorAll('button, svg, .sr-only').forEach((n) => n.remove());
            extractedText = (clone.innerText || '')
              .replace(/^\s*ChatGPT\s+said\s*:\s*/i, '')
              .trim();
          }

          return {
            totalMessages: msgs.length,
            isStopVisible,
            extractedText
          };
        }, initialCount);
      } catch (evalErr) {
        this.sessionHealth = 'disconnected';
        this.setStatus('disconnected', 'ChatGPT Chrome browser disconnected while waiting for response');
        throw new Error(
          `ChatGPT Chrome browser disconnected while waiting for response: ${evalErr?.message || 'connection lost'}`
        );
      }

      if (snap.challengeRequired) {
        this.sessionHealth = 'challenge_required';
        this.setStatus('login_required', 'Complete human verification in the ChatGPT Chrome window');
        throw new Error(
          'Human verification / Cloudflare challenge required in ChatGPT Chrome window — manual user action required.'
        );
      }
      if (snap.loginRequired) {
        this.sessionHealth = 'login_required';
        this.setStatus('login_required', 'Sign in to ChatGPT in the opened Chrome window');
        throw new Error('ChatGPT sign-in required in the opened Chrome window — manual user action required.');
      }
      if (snap.rateLimited || snap.error) {
        if (snap.rateLimited) {
          this.sessionHealth = 'rate_limited';
        }
        throw new Error(snap.error || 'ChatGPT Web rate limit reached');
      }

      if (snap.totalMessages > initialCount && snap.extractedText) {
        sawNewResponse = true;
      }

      if (sawNewResponse && snap.extractedText) {
        if (snap.extractedText === lastText && !snap.isStopVisible) {
          stableTicks++;
          stalledStreamingTicks = 0;
          if (stableTicks >= requiredStableTicks) {
            return snap.extractedText;
          }
        } else if (snap.extractedText === lastText && snap.isStopVisible) {
          // NEVER treat a still-streaming response as completed
          stableTicks = 0;
          stalledStreamingTicks++;
          if (stalledStreamingTicks >= maxStalledStreamingTicks) {
            throw new Error('ChatGPT Web response remained partial/incomplete while still generating (rejected)');
          }
        } else {
          stableTicks = 0;
          stalledStreamingTicks = 0;
          lastText = snap.extractedText;
        }
      }

      if (pollIntervalMs > 0) {
        await this.page.waitForTimeout(pollIntervalMs);
      }
    }

    if (lastText) {
      throw new Error('Timed out with partial/incomplete ChatGPT Web response (rejected)');
    }

    throw new Error('Timed out waiting for complete ChatGPT Web response');
  }
}

module.exports = {
  ChatGPTBrowserController,
  classifyChatGptDomSignals,
  isSpecificChatGptModelLabel,
  normalizeChatGptModelId,
  chatGptModelsMatch,
  CHATGPT_MODEL_ALIASES,
  CHATGPT_URL
};
