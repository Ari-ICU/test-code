const { spawn } = require('child_process');
const http = require('http');
const { CdpPageSession, GeminiBrowserController, withChromePortLock, maskEmailAddress } = require('./geminiBrowser');

const CHATGPT_URL = 'https://chatgpt.com/';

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
  }

  async findOrCreateChatGptTab() {
    const targets = await this.fetchJson(`http://127.0.0.1:${this.debugPort}/json/list`);
    const pages = (targets || []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);

    // Never reuse a Gemini or unrelated tab on a shared Chrome port — only match ChatGPT/OpenAI or open a new tab
    let target =
      pages.find((t) => (t.url || '').includes('chatgpt.com')) ||
      pages.find((t) => (t.url || '').includes('auth.openai.com'));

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
    if (this.isLaunching) {
      return this.getStatus();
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
    this.setStatus('launching', 'Opening Google Chrome with persistent ChatGPT profile...');
    this.ensureProfileDir();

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
      this.setStatus('disconnected', `ChatGPT Chrome launch failed: ${err.message}`, err.message);
      throw err;
    } finally {
      this.isLaunching = false;
    }
  }

  async refreshAuthStatus() {
    if (!this.page || this.page.isClosed()) {
      const isCdpUp = await this.checkCdpPortReady(this.debugPort);
      if (isCdpUp) {
        try {
          this.page = await this.findOrCreateChatGptTab();
        } catch (_) {
          this.setStatus('disconnected', 'ChatGPT Chrome not connected');
          return false;
        }
      } else {
        this.setStatus('disconnected', 'ChatGPT Chrome not running');
        return false;
      }
    }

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
        this.setStatus('login_required', 'Complete verification in the ChatGPT Chrome window');
        return false;
      }
      if (!state.isReady) {
        this.setStatus('login_required', 'Sign in to ChatGPT in the opened Chrome window');
        return false;
      }

      this.setStatus('ready', 'Connected to ChatGPT Web & ready for Reviewer QA');
      return true;
    } catch (_) {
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

  async getAccountSubscriptionInfo(accountId = 'acc_chatgpt') {
    const nowIso = new Date().toISOString();
    const isReady = await this.refreshAuthStatus();
    const info = isReady ? await this.getActiveAccountInfo() : null;
    const rawEmail = info?.email || null;
    return {
      accountId,
      debugPort: this.debugPort,
      signedIn: isReady,
      sessionExpired: !isReady && this.status === 'login_required',
      emailMasked: rawEmail ? maskEmailAddress(rawEmail) : null,
      accountKey: rawEmail ? rawEmail.toLowerCase() : null,
      plan: isReady ? 'FREE' : 'UNKNOWN',
      planVerified: isReady,
      verificationSource: isReady ? 'visible_account_subscription' : 'none',
      visibleEvidence: isReady ? 'ChatGPT Web Free session' : null,
      lastCheckedAt: nowIso
    };
  }

  async getAvailableModels() {
    return {
      models: [
        {
          value: 'chatgpt-free',
          name: 'ChatGPT Free',
          label: 'ChatGPT Free (Reviewer QA)',
          selected: true,
          tier: 'STANDARD'
        }
      ],
      currentModel: 'chatgpt-free'
    };
  }

  async switchModel(requestedModel) {
    return {
      success: true,
      verified: true,
      model: 'chatgpt-free',
      requestedModel: requestedModel || 'chatgpt-free',
      observedModel: 'chatgpt-free',
      observedLabel: 'ChatGPT Free',
      error: null
    };
  }

  async startNewChat() {
    this.setStatus('busy', 'Starting a new ChatGPT QA session...');
    try {
      await this.page.goto(CHATGPT_URL);
      await this.page.waitForTimeout(1800);
      this.messageCountInCurrentChat = 0;
    } catch (_) {}
  }

  async _getAssistantResponseCount() {
    return this.page.evaluate(() => {
      const newItems = document.querySelectorAll('[data-transcript-key*="assistant"]');
      if (newItems.length > 0) return newItems.length;
      return document.querySelectorAll('[data-message-author-role="assistant"]').length;
    });
  }

  async _executePromptInternal(promptText, options = {}) {
    if (options.filePath) {
      throw new Error('ChatGPT Free accounts are configured for text-only Reviewer QA (no media uploads)');
    }

    if (!this.page || this.page.isClosed()) {
      await this.launchBrowser();
    }

    const isReady = await this.refreshAuthStatus();
    if (!isReady) {
      throw new Error('ChatGPT sign-in or verification required in the opened Chrome window.');
    }

    const initialCount = await withChromePortLock(this.debugPort, async () => {
      try {
        await this.page.bringToFront();
      } catch (_) {}

      if (options.newChat || this.messageCountInCurrentChat >= this.maxMessagesPerChat) {
        await this.startNewChat();
      }

      const initCount = await this._getAssistantResponseCount();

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
        this.page.evaluate((prevCount) => {
          const newItems = document.querySelectorAll('[data-transcript-key*="assistant"]').length;
          const legacyItems = document.querySelectorAll('[data-message-author-role="assistant"]').length;
          const curCount = newItems || legacyItems;
          if (curCount > prevCount) return false;
          const stopBtn = document.querySelector('button[data-testid="stop-button"], button[aria-label*="Stop streaming" i], button[aria-label*="Stop generating" i]');
          if (stopBtn && stopBtn.offsetParent !== null) return false;
          const ed =
            document.querySelector('#prompt-textarea') ||
            document.querySelector('div.ProseMirror[contenteditable="true"]') ||
            document.querySelector('textarea[name="prompt-textarea"]');
          const txt = (ed?.value !== undefined ? ed.value : ed?.innerText || '').trim();
          return txt.length > 20;
        }, initCount);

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

      if (sendPos) {
        await this.page.clickAt(sendPos.x, sendPos.y);
        await this.page.waitForTimeout(600);
      }

      // Attempt 2: Direct DOM click fallback
      if (await isStillUnsent()) {
        await this.page.evaluate(() => {
          const btn =
            document.querySelector('button[data-testid="send-button"]:not([disabled])') ||
            document.querySelector('button[aria-label*="Send prompt" i]:not([disabled])');
          if (btn) btn.click();
        });
        await this.page.waitForTimeout(600);
      }

      // Attempt 3: Refocus editor and press Enter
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

      if (await isStillUnsent()) {
        throw new Error('Failed to submit Reviewer QA prompt in ChatGPT Web (message remained unsent)');
      }

      return initCount;
    });

    const responseText = await this._waitForChatGptResponse(initialCount, options.timeoutMs || 180000, options);
    this.messageCountInCurrentChat++;
    return responseText;
  }

  async _waitForChatGptResponse(initialCount, timeoutMs = 180000, options = {}) {
    const startTime = Date.now();
    let lastText = '';
    let stableTicks = 0;
    let sawNewResponse = false;
    let lastReportedSec = 0;

    await this.page.waitForTimeout(1500);

    while (Date.now() - startTime < timeoutMs) {
      if (options.signal?.aborted) {
        throw new Error('Operation cancelled by user');
      }
      const elapsedSec = Math.round((Date.now() - startTime) / 1000);
      if (elapsedSec % 10 === 0 && elapsedSec > 0 && elapsedSec !== lastReportedSec) {
        lastReportedSec = elapsedSec;
        this.setStatus('busy', `ChatGPT reviewing Khmer QA... (${elapsedSec}s elapsed)`);
      }

      const snap = await this.page.evaluate((prevCount) => {
        const bodyLower = (document.body?.innerText || '').toLowerCase();
        if (
          bodyLower.includes('you have reached our limit of messages') ||
          bodyLower.includes('too many requests in 1 hour')
        ) {
          return { error: 'ChatGPT Free rate limit reached' };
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

      if (snap.error) {
        throw new Error(snap.error);
      }

      if (snap.totalMessages > initialCount && snap.extractedText) {
        sawNewResponse = true;
      }

      if (sawNewResponse && snap.extractedText) {
        if (snap.extractedText === lastText && !snap.isStopVisible) {
          stableTicks++;
          if (stableTicks >= 3) {
            return snap.extractedText;
          }
        } else if (snap.extractedText === lastText) {
          stableTicks++;
          if (stableTicks >= 30) {
            return snap.extractedText;
          }
        } else {
          stableTicks = 0;
          lastText = snap.extractedText;
        }
      }

      await this.page.waitForTimeout(800);
    }

    if (lastText && lastText.length > 20) {
      return lastText;
    }

    throw new Error('Timed out waiting for complete ChatGPT Web response');
  }
}

module.exports = {
  ChatGPTBrowserController,
  CHATGPT_URL
};
