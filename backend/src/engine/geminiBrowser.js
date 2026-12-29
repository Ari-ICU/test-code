const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const http = require('http');
const EventEmitter = require('events');
const { cleanPickerLabel, normalizeModelSlug, modelsExactlyMatch } = require('./geminiModel');

const GEMINI_URL = 'https://gemini.google.com/app';
const DEFAULT_DEBUG_PORT = 9223;

// V5.2 duplicate prompt protection: stable SHA-1 content hash per prompt text.
function computePromptHash(promptText) {
  return crypto.createHash('sha1').update(String(promptText || '')).digest('hex');
}

// Shared per-port focus mutex so multiple tabs in the same Chrome window never fight over
// active tab focus, file-chooser dialogs, or CDP input while still streaming responses in parallel.
const chromePortLocks = new Map();
async function withChromePortLock(debugPort, fn) {
  const key = String(debugPort || DEFAULT_DEBUG_PORT);
  const prev = chromePortLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((res) => {
    release = res;
  });
  const chained = prev.then(() => current);
  chromePortLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (chromePortLocks.get(key) === chained) {
      chromePortLocks.delete(key);
    }
  }
}

// Track CDP target IDs claimed by live controller instances so two tabs on the same port never collide.
const claimedTabTargets = new Map();

/**
 * Lightweight Chrome DevTools Protocol (CDP) Session over Node's built-in WebSocket.
 * Controls native Google Chrome directly without Playwright/Puppeteer overhead or Google login blocks!
 */
class CdpPageSession {
  constructor(wsUrl, targetInfo = {}) {
    this.wsUrl = wsUrl;
    this.targetInfo = targetInfo;
    this.ws = null;
    this.msgId = 0;
    this.pending = new Map();
    this.isClosedFlag = false;
    this.lastFileChooserBackendNodeId = null;
    this.currentPendingUploadFile = null;
    this.lastFileAttachedPath = null;
    this.lastFileChooserOpenedAt = 0;
    this.lastFileChooserError = null;
  }

  async connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        reject(new Error('Timed out connecting to Chrome CDP WebSocket'));
      }, 10000);

      ws.addEventListener('open', async () => {
        clearTimeout(timer);
        try {
          await this.send('Page.enable');
          await this.send('Runtime.enable');
          await this.send('DOM.enable');
          try {
            await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
          } catch (_) {}
          resolve();
        } catch (err) {
          reject(err);
        }
      });

      ws.addEventListener('message', (event) => {
        try {
          const data = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
          if (data.id && this.pending.has(data.id)) {
            const { resolve: res, reject: rej } = this.pending.get(data.id);
            this.pending.delete(data.id);
            if (data.error) {
              rej(new Error(data.error.message || JSON.stringify(data.error)));
            } else {
              res(data.result);
            }
          } else if (data.method === 'Page.fileChooserOpened') {
            const backendNodeId = data.params?.backendNodeId || null;
            const fileToUpload = this.currentPendingUploadFile;
            this.lastFileChooserBackendNodeId = backendNodeId;
            this.lastFileChooserOpenedAt = Date.now();
            this.lastFileChooserError = null;
            if (fileToUpload) {
              const absPath = path.resolve(fileToUpload);
              const attachViaNode = async () => {
                if (backendNodeId) {
                  try {
                    await this.send('DOM.setFileInputFiles', {
                      files: [absPath],
                      backendNodeId
                    });
                    this.lastFileAttachedPath = absPath;
                    await this.evaluate(() => {
                      const inputs = document.querySelectorAll('input[type="file"]');
                      for (const input of inputs) {
                        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
                        input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                      }
                    });
                    return;
                  } catch (err) {
                    this.lastFileChooserError = err?.message || String(err);
                    console.error('[CDP] DOM.setFileInputFiles(backendNodeId) failed, trying direct DOM lookup:', this.lastFileChooserError);
                  }
                }
                const ok = await this.setFileInputFilesDirect(absPath);
                if (ok) {
                  this.lastFileAttachedPath = absPath;
                } else {
                  this.lastFileChooserError = this.lastFileChooserError || 'No input[type="file"] found after fileChooserOpened';
                }
              };
              attachViaNode().catch((err) => {
                this.lastFileChooserError = err?.message || String(err);
                console.error('[CDP] fileChooserOpened attach failed:', this.lastFileChooserError);
              });
            }
          }
        } catch (_) {}
      });

      ws.addEventListener('close', () => {
        this.isClosedFlag = true;
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error('Chrome tab connection closed'));
        }
        this.pending.clear();
      });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(err.error || new Error('CDP WebSocket connection error'));
      });
    });
  }

  async reconnectSameTarget() {
    // Use a fresh session so late close events on the old socket cannot reject
    // commands on the replacement. Never open a new tab or navigate here.
    const replacement = new CdpPageSession(this.wsUrl, this.targetInfo);
    try {
      await replacement.connect();
      return replacement;
    } catch (error) {
      replacement.close();
      throw error;
    }
  }

  isClosed() {
    return this.isClosedFlag || !this.ws || this.ws.readyState !== 1;
  }

  send(method, params = {}, timeoutMs = 25000) {
    if (this.isClosed()) {
      return Promise.reject(new Error('CDP session is not open'));
    }
    const id = ++this.msgId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP command timed out after ${timeoutMs}ms (${method})`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(fnOrExpr, ...args) {
    let expression;
    if (typeof fnOrExpr === 'function') {
      const serializedArgs = args.map((a) => JSON.stringify(a)).join(', ');
      expression = `(${fnOrExpr.toString()})(${serializedArgs})`;
    } else {
      expression = String(fnOrExpr);
    }

    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });

    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime.evaluate exception'
      );
    }

    return res.result ? res.result.value : undefined;
  }

  async goto(url) {
    this.lastFileChooserBackendNodeId = null;
    await this.send('Page.navigate', { url });
    await this.waitForTimeout(2000);
  }

  async bringToFront() {
    try {
      await this.send('Page.bringToFront');
    } catch (_) {}
  }

  async getUrl() {
    try {
      return await this.evaluate(() => window.location.href);
    } catch (_) {
      return this.targetInfo.url || '';
    }
  }

  async pressEnter() {
    await this.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
  }

  async pressEscape() {
    try {
      await this.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27
      });
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27
      });
    } catch (_) {}
  }

  async clickAt(x, y) {
    try {
      const rx = Math.round(x);
      const ry = Math.round(y);
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: rx,
        y: ry
      });
      await this.waitForTimeout(60);
      await this.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: rx,
        y: ry,
        button: 'left',
        clickCount: 1
      });
      await this.waitForTimeout(80);
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: rx,
        y: ry,
        button: 'left',
        clickCount: 1
      });
    } catch (_) {}
  }

  async insertText(text) {
    await this.send('Input.insertText', { text });
  }

  async setFileInputFilesDirect(filePath) {
    try {
      const absPath = path.resolve(filePath);
      const doc = await this.send('DOM.getDocument', { depth: -1, pierce: true });
      const { nodeIds } = await this.send('DOM.querySelectorAll', {
        nodeId: doc.root.nodeId,
        selector: 'input[type="file"]'
      });

      if (nodeIds && nodeIds.length > 0) {
        const targetNodeId = nodeIds[nodeIds.length - 1];
        await this.send('DOM.setFileInputFiles', {
          nodeId: targetNodeId,
          files: [absPath]
        });
        await this.evaluate(() => {
          const inputs = document.querySelectorAll('input[type="file"]');
          for (const input of inputs) {
            input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          }
        });
        return true;
      }
      return false;
    } catch (err) {
      this.lastFileChooserError = err?.message || String(err);
      return false;
    }
  }

  async setFileInputFiles(filePath) {
    // 1. If a filechooser was intercepted with a backendNodeId, set files directly on it
    if (this.lastFileChooserBackendNodeId) {
      const backendNodeId = this.lastFileChooserBackendNodeId;
      this.lastFileChooserBackendNodeId = null;
      try {
        await this.send('DOM.setFileInputFiles', {
          files: [path.resolve(filePath)],
          backendNodeId
        });
        await this.evaluate(() => {
          const inputs = document.querySelectorAll('input[type="file"]');
          for (const input of inputs) {
            input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          }
        });
        return true;
      } catch (_) {}
    }

    // 2. Otherwise search DOM (piercing Shadow DOM) for <input type="file">
    return this.setFileInputFilesDirect(filePath);
  }

  async screenshotBase64() {
    const res = await this.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 65
    });
    return res?.data ? `data:image/jpeg;base64,${res.data}` : null;
  }

  waitForTimeout(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  close() {
    this.isClosedFlag = true;
    try {
      if (this.ws) this.ws.close();
    } catch (_) {}
  }
}

const THINKING_LEVEL_EXACT = new Set([
  'thinking level',
  'low',
  'medium',
  'high',
  'off',
  'minimal',
  'none',
  'standard',
  'deep'
]);

const KNOWN_BADGE_TOKENS = new Set([
  'PRO',
  'GEMINI PRO',
  'PRO ONLY',
  'NEW',
  'BETA',
  'EXPERIMENTAL',
  'PREVIEW',
  'DEFAULT',
  'AUTO',
  'STANDARD',
  'FREE',
  'FAST',
  'BASE',
  'UPGRADE'
]);

const NON_MODEL_MENU_ITEMS = new Set([
  'upgrade',
  'upgrade to gemini advanced',
  'not now',
  'learn more',
  'manage',
  'close',
  'settings',
  'help',
  'lock',
  'lock_outline',
  'check',
  'arrow_right'
]);

function maskEmailAddress(rawEmail) {
  const email = String(rawEmail || '').trim();
  const atIdx = email.indexOf('@');
  if (atIdx <= 0) return null;
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  if (!domain) return null;
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

/**
 * Pure classifier for Google account subscription from visible DOM signals ONLY.
 * Never infers subscription from email, avatar, model names, or browser profile.
 */
function classifyAccountPlanFromDom(signals) {
  if (!signals || !signals.signedIn) {
    return {
      plan: 'UNKNOWN',
      planVerified: false,
      verificationSource: 'none',
      visibleEvidence: signals?.sessionExpired ? 'Session expired / sign-in required' : 'Not signed in'
    };
  }

  const tierText = String(signals.tierLabel || '').normalize('NFKC')
    .replace(/[\u200b-\u200f\ufeff]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:your |current )?(?:plan|subscription|membership))\s*:\s*/i, '')
    .replace(/\s+(?:plan|subscription|membership)$/i, '');
  const tierLower = tierText.toLowerCase();
  const hasUpgradeBtn = Boolean(signals.hasUpgradeBtn);
  const workspaceText = String(signals.workspaceLabel || '').trim();

  // 1. Explicit visible Google AI Ultra label
  if (/^(google ai ultra|gemini ultra|ultra)$/i.test(tierLower)) {
    return {
      plan: 'GOOGLE_AI_ULTRA',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      visibleEvidence: `Visible account tier label: "${tierText}"`
    };
  }

  // 2. Explicit visible Workspace / Organization / Enterprise / Education label
  if (
    /^(?:google )?(?:workspace|enterprise|organization|business|education)(?: account)?$/i.test(workspaceText) ||
    /^(?:google )?(?:workspace|enterprise|organization|business|education)$/i.test(tierLower)
  ) {
    return {
      plan: 'WORKSPACE_OR_ORGANIZATION',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      visibleEvidence: `Visible organization tier label: "${workspaceText || tierText}"`
    };
  }

  // 3. Explicit visible Google AI Pro / Pro / Gemini Advanced label. A named subscription can coexist with a higher-tier offer.
  if (
    /^(google\s+ai\s+pro|gemini\s+pro|gemini\s+advanced|pro|advanced)$/i.test(tierLower) &&
    (!hasUpgradeBtn || /^google ai pro$/i.test(tierLower))
  ) {
    return {
      plan: 'GOOGLE_AI_PRO',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      visibleEvidence: `Visible account tier label: "${tierText}"`
    };
  }

  // 4. Explicit visible Google AI Plus / Plus label
  if (/^(google\s+ai\s+plus|gemini\s+plus|plus)$/i.test(tierLower)) {
    return {
      plan: 'GOOGLE_AI_PLUS',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      visibleEvidence: `Visible account tier label: "${tierText}"`
    };
  }

  // Upgrade offers can also be shown to paying accounts.
  if (/^(?:google ai |gemini )?free$/i.test(tierLower)) {
    return {
      plan: 'FREE',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      visibleEvidence: 'Visible free account label'
    };
  }

  // 6. Insufficient or ambiguous evidence -> UNKNOWN
  return {
    plan: 'UNKNOWN',
    planVerified: false,
    verificationSource: 'none',
    visibleEvidence: tierText ? `Ambiguous tier label: "${tierText}"` : 'No visible subscription indicator'
  };
}

function isThinkingLevelItem(item) {
  if (!item) return true;
  if (item.inThinkingGroup) return true;
  const lines = Array.isArray(item.lines) ? item.lines : [];
  if (lines.length === 0) return true;
  const firstLower = String(lines[0] || '').trim().toLowerCase();
  const joinedLower = lines.join(' ').trim().toLowerCase();
  if (THINKING_LEVEL_EXACT.has(firstLower) || THINKING_LEVEL_EXACT.has(joinedLower)) {
    return true;
  }
  if (/^thinking\s*level\b/i.test(joinedLower)) return true;
  if (/^(low|medium|high)\s*(thinking|reasoning)?$/i.test(joinedLower)) return true;
  if (/^thinking:\s*(low|medium|high|off)$/i.test(joinedLower)) return true;
  if (NON_MODEL_MENU_ITEMS.has(joinedLower) || NON_MODEL_MENU_ITEMS.has(firstLower)) {
    return true;
  }
  return false;
}

function looksLikeModelTitle(line) {
  const text = String(line || '').trim();
  if (!text) return false;
  if (/^auto$/i.test(text)) return true;
  if (/^gemini\b/i.test(text)) return true;
  if (/^\d+(\.\d+)?\s+[a-z]/i.test(text)) return true;
  if (/^(flash|pro|ultra|hydrogen|helium|neon|carbon|argon)\b/i.test(text)) return true;
  return false;
}

/**
 * Pure parser for raw Gemini picker menu items.
 * - Never assumes the last line is always a badge.
 * - Captures explicit badge elements separately or recognizes exact standalone badge tokens.
 * - Excludes thinking-level options (Low, Medium, High, Thinking level).
 * - Preserves exact displayed model name and description.
 */
function parsePickerMenuItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const models = [];
  const seen = new Set();

  for (const raw of rawItems) {
    const item = Array.isArray(raw)
      ? { lines: raw, explicitBadges: [], selected: false, inThinkingGroup: false }
      : raw;

    if (!item || !Array.isArray(item.lines)) continue;
    // Exclude locked / paywall-gated models (padlock icon in Gemini picker)
    if (item.locked) continue;
    const cleanedLines = item.lines.map(cleanPickerLabel).filter(Boolean);

    if (cleanedLines.length === 0) continue;
    if (isThinkingLevelItem({ ...item, lines: cleanedLines })) continue;

    // 1. Capture badge separately: prefer explicit badge DOM nodes; otherwise only recognize
    //    a standalone line if it matches a known badge token AND there are other lines for the name.
    const explicitBadges = Array.isArray(item.explicitBadges)
      ? item.explicitBadges.map((b) => String(b || '').trim()).filter(Boolean)
      : [];

    let badge = '';
    let coreLines = [...cleanedLines];

    if (explicitBadges.length > 0) {
      badge = explicitBadges[0];
      const badgeLower = badge.toLowerCase();
      // Remove exact badge text from coreLines if it appeared as its own line
      const filtered = coreLines.filter((l) => l.toLowerCase() !== badgeLower);
      if (filtered.length > 0) {
        coreLines = filtered;
      }
    } else if (coreLines.length >= 2) {
      // Check if any line (not necessarily the last, and never assuming last is always a badge)
      // is an exact standalone known badge token
      const badgeIdx = coreLines.findIndex(
        (l) => l.length <= 16 && KNOWN_BADGE_TOKENS.has(l.toUpperCase()) && !/^auto$/i.test(l)
      );
      if (badgeIdx !== -1 && coreLines.length > 1) {
        badge = coreLines[badgeIdx];
        coreLines = coreLines.filter((_, idx) => idx !== badgeIdx);
      }
    }

    if (coreLines.length === 0) continue;

    // 2. Preserve exact displayed model name and description
    let name = '';
    let description = '';

    if (coreLines.length === 1) {
      name = coreLines[0];
    } else {
      const firstIsModel = looksLikeModelTitle(coreLines[0]);
      const secondIsModel = looksLikeModelTitle(coreLines[1]);

      if (firstIsModel && !secondIsModel) {
        name = coreLines[0];
        description = coreLines.slice(1).join(' ');
      } else if (!firstIsModel && secondIsModel) {
        description = coreLines[0];
        name = coreLines[1];
        if (coreLines.length > 2) {
          description = `${description} ${coreLines.slice(2).join(' ')}`.trim();
        }
      } else {
        // Default: first line is name, remaining lines are description
        name = coreLines[0];
        description = coreLines.slice(1).join(' ');
      }
    }

    name = name.trim();
    description = description.trim();
    if (!name) continue;

    // Strip accidental inline badge suffix if it came from explicitBadges concatenated onto name
    if (badge && name.toLowerCase().endsWith(` ${badge.toLowerCase()}`)) {
      const stripped = name.slice(0, -(badge.length + 1)).trim();
      if (stripped) name = stripped;
    }

    const slug = normalizeModelSlug(name);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    models.push({
      value: slug,
      name,
      label: description ? `${name} (${description})` : name,
      description: description || undefined,
      badge: badge ? badge.toUpperCase() : undefined,
      selected: Boolean(item.selected) || item.lines.some(line => /(?:^|\s)check_small(?:\s|$)/i.test(line))
    });
  }

  return models;
}

class GeminiBrowserController extends EventEmitter {
  constructor(options = {}) {
    super();
    this.userDataDir =
      options.userDataDir || path.join(process.cwd(), 'data', 'chrome-profiles', 'acc_primary');
    this.debugPort = options.debugPort || DEFAULT_DEBUG_PORT;
    this.googleAccountIndex =
      typeof options.googleAccountIndex === 'number' && options.googleAccountIndex >= 0
        ? options.googleAccountIndex
        : 0;
    this.geminiUrl = `https://gemini.google.com/u/${this.googleAccountIndex}/app`;
    this.claimedTargetId = null;
    this.page = null;
    this.chromeProcess = null;
    this.isLaunching = false;
    this._launchPromise = null;
    this.hasEverConnected = false;
    this.status = 'disconnected'; // 'disconnected' | 'launching' | 'login_required' | 'ready' | 'busy'
    this.currentAction = 'Idle';
    this.lastUrl = null;
    this.lastError = null;
    this.queue = [];
    this.pendingRequestIds = new Set();
    // V5.2 duplicate prompt protection: identical prompts are blocked while
    // queued or in flight, and completed idempotency keys are never replayed
    // unless the caller explicitly allows a safe retry.
    this.queuedPromptHashes = new Set();
    this.inFlightPromptHashes = new Set();
    this.completedIdempotencyKeys = new Set();
    this.maxCompletedIdempotencyKeys = 500;
    // ChatGPT Web implements its own SHA-1 prompt-hash and idempotency dedup.
    this.ownsPromptDedup = false;
    this.isProcessingQueue = false;
    this.messageCountInCurrentChat = 0;
    this.maxMessagesPerChat = options.maxMessagesPerChat || 18;
  }

  ensureProfileDir() {
    if (!fs.existsSync(this.userDataDir)) {
      fs.mkdirSync(this.userDataDir, { recursive: true });
    }
  }

  findChromeExecutable() {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  fetchJson(url) {
    return new Promise((resolve, reject) => {
      const req = http.get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      });
      req.on('error', reject);
      req.setTimeout(1500, () => {
        req.destroy();
        reject(new Error('HTTP timeout'));
      });
    });
  }

  async isPortOccupied(port) {
    return new Promise((resolve) => {
      const net = require('net');
      const tester = net.createConnection({ port, host: '127.0.0.1' }, () => {
        tester.destroy();
        resolve(true);
      });
      tester.on('error', () => resolve(false));
      tester.setTimeout(500, () => {
        tester.destroy();
        resolve(false);
      });
    });
  }

  async checkCdpPortReady(port = this.debugPort) {
    try {
      const info = await this.fetchJson(`http://127.0.0.1:${port}/json/version`);
      return Boolean(info && info.webSocketDebuggerUrl);
    } catch (_) {
      return false;
    }
  }

  async findOrCreateGeminiTab() {
    const targets = await this.fetchJson(`http://127.0.0.1:${this.debugPort}/json/list`);
    const pages = (targets || []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);

    const isClaimedByOther = (targetId) => {
      const owner = claimedTabTargets.get(targetId);
      return Boolean(owner && owner !== this);
    };

    const idx = this.googleAccountIndex;
    const matchesAccountIndex = (url) => {
      const u = String(url || '');
      if (!u.includes('gemini.google.com')) return false;
      const m = u.match(/gemini\.google\.com\/u\/(\d+)(\/|$)/);
      if (m) return Number(m[1]) === idx;
      return idx === 0;
    };

    let geminiTarget =
      (this.claimedTargetId && pages.find((t) => t.id === this.claimedTargetId)) ||
      pages.find((t) => !isClaimedByOther(t.id) && matchesAccountIndex(t.url)) ||
      (idx === 0
        ? pages.find(
            (t) =>
              !isClaimedByOther(t.id) &&
              ((t.url || '').includes('accounts.google.com') ||
                (!(t.url || '').includes('chatgpt.com') &&
                  !(t.url || '').includes('openai.com') &&
                  !(t.url || '').includes('gemini.google.com/u/')))
          )
        : null);

    if (!geminiTarget) {
      // Create a new dedicated tab for this Google account inside the shared Chrome window
      geminiTarget = await new Promise((resolve, reject) => {
        const req = http.request(
          `http://127.0.0.1:${this.debugPort}/json/new?${encodeURIComponent(this.geminiUrl)}`,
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

    if (this.claimedTargetId && claimedTabTargets.get(this.claimedTargetId) === this) {
      claimedTabTargets.delete(this.claimedTargetId);
    }
    if (geminiTarget?.id) {
      this.claimedTargetId = geminiTarget.id;
      claimedTabTargets.set(geminiTarget.id, this);
    }

    const session = new CdpPageSession(geminiTarget.webSocketDebuggerUrl, geminiTarget);
    await session.connect();
    return session;
  }

  async closeTab() {
    const targetId = this.page?.targetInfo?.id || this.claimedTargetId;
    if (this.claimedTargetId && claimedTabTargets.get(this.claimedTargetId) === this) {
      claimedTabTargets.delete(this.claimedTargetId);
    }
    this.claimedTargetId = null;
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
        await this.refreshAuthStatus(true);
        return this.getStatus();
      } catch (_) {
        this.page = null;
      }
    }

    this.isLaunching = true;
    this.setStatus(
      'launching',
      `Initializing Shared Gemini Chrome :${this.debugPort} (tab /u/${this.googleAccountIndex})...`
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

          if (!isCdpUp) {
            // If Chrome is already binding this port, wait briefly for CDP to finish coming up before spawning
            if (await this.isPortOccupied(this.debugPort)) {
              for (let w = 0; w < 10; w++) {
                await new Promise((r) => setTimeout(r, 400));
                isCdpUp = await this.checkCdpPortReady(this.debugPort);
                if (isCdpUp) break;
              }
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
              this.geminiUrl
            ];

            this.chromeProcess = spawn(chromeExec, args, {
              detached: false,
              stdio: 'ignore'
            });

            this.chromeProcess.on('exit', () => {
              this.chromeProcess = null;
              this.page = null;
              this.setStatus('disconnected', 'Chrome window was closed');
            });

            for (let i = 0; i < 30; i++) {
              await new Promise((r) => setTimeout(r, 400));
              isCdpUp = await this.checkCdpPortReady(this.debugPort);
              if (isCdpUp) break;
            }
          }

          if (!isCdpUp) {
            throw new Error(`Could not connect to Chrome remote debugging port ${this.debugPort}`);
          }

          this.page = await this.findOrCreateGeminiTab();
          this.hasEverConnected = true;
          let currentUrl = await this.page.getUrl();
          if (
            !currentUrl.includes('gemini.google.com') &&
            !currentUrl.includes('accounts.google.com')
          ) {
            await this.page.goto(this.geminiUrl);
          }

          await this.page.bringToFront();
          await this.page.waitForTimeout(1500);

          // If this is a secondary Google account tab (/u/1, /u/2, ...) and Google redirected it back to /u/0 or /app,
          // open Google's AddSession sign-in page directly in this tab so the user can add that Google account.
          if (this.googleAccountIndex > 0) {
            currentUrl = await this.page.getUrl();
            const expectedSegment = `/u/${this.googleAccountIndex}`;
            if (currentUrl.includes('gemini.google.com') && !currentUrl.includes(expectedSegment)) {
              const addSessionUrl = `https://accounts.google.com/AddSession?continue=${encodeURIComponent(this.geminiUrl)}`;
              await this.page.goto(addSessionUrl);
              await this.page.waitForTimeout(1200);
            }
          }

          await this.refreshAuthStatus(true);
          return this.getStatus();
        });
      } catch (err) {
        // Chrome connection errors can have an empty top-level message.
        const failure = err?.message?.trim() ? err : new Error(
          err?.cause?.message || err?.errors?.[0]?.message ||
          `${err?.code || err?.name || 'Connection error'} while opening Gemini on Chrome port ${this.debugPort}`,
          { cause: err }
        );
        this.lastError = failure.message;
        this.setStatus('disconnected', `Failed to launch browser: ${failure.message}`);
        throw failure;
      } finally {
        this.isLaunching = false;
        this._launchPromise = null;
      }
    })();

    this._launchPromise = runLaunch;
    return await runLaunch;
  }

  pauseProvider(reason) {
    this.providerPause = reason;
    this.sessionHealth = reason;
    this.lastError = reason === 'rate_limited'
      ? 'Gemini rate limit reached. Wait for availability, then reopen the account manually.'
      : 'Gemini verification required. Complete it in Chrome, then reopen the account manually.';
    this.setStatus('login_required',this.lastError);
  }

  async refreshAuthStatus(manual = false) {
    // The response reader owns the tab until it finishes or exhausts recovery.
    if (this.readingReply) return Boolean(this.page && !this.page.isClosed() && !this.providerPause);
    if (this.providerPause && !manual) return false;
    if (!this.page || this.page.isClosed()) {
      if (this.isLaunching) {
        return false;
      }
      const isUp = await this.checkCdpPortReady(this.debugPort);
      if (isUp) {
        try {
          this.page = await this.findOrCreateGeminiTab();
          this.hasEverConnected = true;
        } catch (_) {
          this.setStatus('disconnected', this.hasEverConnected ? 'Browser tab unreachable' : 'Browser not started');
          return false;
        }
      } else {
        this.setStatus('disconnected', this.hasEverConnected ? 'Browser disconnected' : 'Browser not started');
        return false;
      }
    }

    try {
      this.hasEverConnected = true;
      const url = await this.page.getUrl();
      this.lastUrl = url;

      if (url.includes('accounts.google.com') || url.includes('/signin')) {
        this.setStatus(
          'login_required',
          'Please sign in to your Google account once in the opened Chrome window'
        );
        return false;
      }

      if (!url.includes('gemini.google.com')) {
        await this.page.goto(this.geminiUrl);
        await this.page.waitForTimeout(1500);
      }

      const state = await this.page.evaluate(() => {
        const textbox =
          document.querySelector('rich-textarea div[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('div[role="textbox"][contenteditable="true"]') ||
          document.querySelector('textarea');

        const signInLink = Array.from(document.querySelectorAll('a, button')).find((el) => {
          const text = (el.innerText || '').trim().toLowerCase();
          return (
            (text === 'sign in' || text === 'ចូល' || text.includes('sign in to gemini')) &&
            el.offsetParent !== null
          );
        });

        const accountAvatar =
          document.querySelector('a[aria-label*="Google Account"]') ||
          document.querySelector('img.gb_Q') ||
          document.querySelector('[data-ogsr-up]');

        const visible = selector => Array.from(document.querySelectorAll(selector))
          .filter(el => el.getClientRects().length);
        const notices = visible('[role="alert"], .error-message, .response-error, .toast-message, [role="dialog"]')
          .map(el => el.innerText || '').join(' ');
        const challenge = visible('iframe[src*="recaptcha"][title*="challenge" i]').length ||
          /verify (?:you are|you're) human|unusual traffic|complete the captcha/i.test(notices);
        const limited = /rate[ _-]?limit|too many requests|reached (?:your|the) (?:daily )?limit|quota exceeded/i.test(notices);
        return {
          blocked: challenge ? 'challenge_required' : limited ? 'rate_limited' : null,
          hasTextbox: Boolean(textbox),
          hasSignInButton: Boolean(signInLink && !accountAvatar),
          hasAccountAvatar: Boolean(accountAvatar)
        };
      });

      if (state.blocked) {
        this.pauseProvider(state.blocked);
        return false;
      }
      if (this.providerPause && manual && state.hasTextbox && !state.hasSignInButton) {
        this.providerPause = null;
        this.sessionHealth = 'healthy';
        this.lastError = null;
      }
      if (this.providerPause) return false;
      if (state.hasTextbox && !state.hasSignInButton) {
        if (!this.isProcessingQueue) {
          this.setStatus('ready', 'Connected to Gemini Web & ready for auto-chat');
        }
        return true;
      } else if (state.hasTextbox && state.hasAccountAvatar) {
        if (!this.isProcessingQueue) {
          this.setStatus('ready', 'Connected to Gemini Web (Signed in)');
        }
        return true;
      } else if (state.hasSignInButton) {
        this.setStatus(
          'login_required',
          'Please click "Sign in" in the Chrome window once to save your Google session'
        );
        return false;
      } else if (state.hasTextbox) {
        if (!this.isProcessingQueue) {
          this.setStatus('ready', 'Connected to Gemini Web');
        }
        return true;
      } else {
        this.setStatus(
          'login_required',
          'Waiting for Gemini chat box — please check the Chrome window'
        );
        return false;
      }
    } catch (err) {
      this.lastError = err.message;
      return false;
    }
  }

  async getActiveAccountInfo() {
    if (!this.page || this.page.isClosed()) {
      return null;
    }
    try {
      const info = await this.page.evaluate(() => {
        const el =
          document.querySelector('a[aria-label*="Google Account"]') ||
          document.querySelector('a[aria-label*="គណនី Google"]') ||
          document.querySelector('a[href*="SignOutOptions"]');
        const aria = el?.getAttribute('aria-label') || '';
        const match = aria.match(/\(([^)]+@gmail\.com|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\)/);
        const email = match ? match[1] : '';
        const nameMatch = aria.match(/Google Account:\s*([^(\n]+)/i);
        const name = nameMatch ? nameMatch[1].trim() : '';
        return { email, name, raw: aria };
      });
      return info;
    } catch (_) {
      return null;
    }
  }

  setStatus(status, action = '') {
    this.status = status;
    if (action) this.currentAction = action;
    this.emit('status', this.getStatus());
  }

  getStatus() {
    return {
      status: this.status,
      currentAction: this.currentAction,
      lastError: this.lastError,
      ...(this.providerPause ? { sessionHealth:this.providerPause } : {}),
      queueLength: this.queue.length,
      messageCountInCurrentChat: this.messageCountInCurrentChat,
      url: this.lastUrl,
      hasEverConnected: Boolean(this.hasEverConnected),
      isLaunching: Boolean(this.isLaunching)
    };
  }

  async captureScreenshotBase64() {
    if (!this.page || this.page.isClosed()) return null;
    try {
      return await this.page.screenshotBase64();
    } catch (_) {
      return null;
    }
  }

  async pressEscape() {
    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.pressEscape();
      } catch (_) {}
    }
  }

  async pressEnter() {
    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.pressEnter();
      } catch (_) {}
    }
  }

  async startNewChat(options = {}) {
    if (!this.page || this.page.isClosed()) {
      await this.launchBrowser();
    }

    const forceReload = Boolean(options && options.forceReload);
    this.setStatus('busy', forceReload ? 'Reloading clean Gemini chat session...' : 'Starting a new Gemini chat session...');
    try {
      await this.pressEscape();
      await this.page.waitForTimeout(200);

      let newChatPos = null;
      if (!forceReload) {
        newChatPos = await this.page.evaluate(() => {
          const selectors = [
            'a[aria-label*="New chat"]',
            'button[aria-label*="New chat"]',
            '[data-test-id="new-chat-button"]',
            'expandable-button[aria-label*="New chat"]'
          ];
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (el && el.offsetParent !== null) {
              el.click();
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              }
            }
          }
          const candidates = Array.from(document.querySelectorAll('a, button, span'));
          const target = candidates.find(
            (c) => (c.innerText || '').trim().toLowerCase() === 'new chat' && c.offsetParent !== null
          );
          if (target) {
            target.click();
            const r = target.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
          return null;
        });
      }

      if (newChatPos) {
        await this.page.clickAt(newChatPos.x, newChatPos.y);
        await this.page.waitForTimeout(300);
      }

      // Check if URL is reset and old conversation DOM is completely cleared (0 model-responses & 0 attachments)
      const isCleanNewChat = async () =>
        this.page.evaluate(() => {
          const url = window.location.href;
          const isBaseApp = url.endsWith('/app') || url.endsWith('/app/') || !/\/app\/[a-zA-Z0-9_-]{4,}/.test(url);
          const mrCount = document.querySelectorAll(
            'section[data-test-id="model-response"], [data-test-id="model-response"], model-response, [data-model-response-turn-id], [data-message-author-role="model"], message-content.model-response-text'
          ).length;
          const editor =
            document.querySelector('rich-textarea div[contenteditable="true"]') ||
            document.querySelector('[contenteditable="true"]');
          const plusBtn = Array.from(document.querySelectorAll('button')).find((b) => {
            const aria = (b.getAttribute('aria-label') || '').toLowerCase();
            return (
              aria.includes('upload') ||
              aria.includes('add file') ||
              aria.includes('add image') ||
              aria === 'add'
            );
          });
          const inputArea =
            document.querySelector('input-area-v2') ||
            document.querySelector('.input-area') ||
            document.querySelector('rich-textarea')?.closest('.input-area-container');
          const hasLeftoverAttachment = inputArea
            ? Boolean(inputArea.querySelector('file-card, uploader-file-card, attachment-card, .file-preview, .audio-preview, [data-test-id*="attachment"], .gem-attachment-close-button'))
            : false;
          return document.readyState === 'complete' && isBaseApp && mrCount === 0 && !hasLeftoverAttachment && Boolean(editor && plusBtn);
        });

      let cleanReady = forceReload ? false : await isCleanNewChat();
      if (!forceReload && !cleanReady) {
        await this.page.waitForTimeout(800);
        cleanReady = await isCleanNewChat();
      }
      if (!cleanReady) {
        await this.page.send('Page.navigate', { url: this.geminiUrl });
        // Give the navigation time to unload the previous SPA document before polling readiness.
        await this.page.waitForTimeout(1200);
        for (let w = 0; w < 25; w++) {
          await this.page.waitForTimeout(400);
          if (await isCleanNewChat()) {
            await this.page.waitForTimeout(400);
            cleanReady = true;
            break;
          }
        }
      }

      this.messageCountInCurrentChat = 0;
      this.page.currentPendingUploadFile = null;
      this.page.lastFileChooserBackendNodeId = null;
      this.page.lastFileAttachedPath = null;
      try {
        await this.page.send('Page.setInterceptFileChooserDialog', { enabled: true });
      } catch (_) {}
      this.status = 'ready';
      this.setStatus('ready', 'Connected to Gemini Web & ready for auto-chat');
      await this.refreshAuthStatus();
    } catch (err) {
      this.status = 'ready';
      this.lastError = err.message;
      await this.refreshAuthStatus();
    }
  }

  async getAccountSubscriptionInfo() {
    if (!this.page || this.page.isClosed()) {
      return {
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Browser page is not connected',
        lastCheckedAt: new Date().toISOString()
      };
    }

    try {
      const url = await this.page.getUrl();
      if (url.includes('accounts.google.com') || url.includes('/signin')) {
        return {
          signedIn: false,
          sessionExpired: true,
          emailMasked: null,
          accountKey: null,
          plan: 'UNKNOWN',
          planVerified: false,
          verificationSource: 'none',
          visibleEvidence: 'Redirected to Google sign-in page (session expired)',
          lastCheckedAt: new Date().toISOString()
        };
      }

      // Match the complete account segment, including primary and multi-digit indices.
      const location = new URL(url);
      const index = Number(location.pathname.match(/^\/u\/(\d+)(?:\/|$)/)?.[1] ?? 0);
      if (location.origin !== 'https://gemini.google.com' || index !== this.googleAccountIndex) {
        return {
          signedIn: false, sessionExpired: false, emailMasked: null, accountKey: null,
          plan: 'UNKNOWN', planVerified: false, verificationSource: 'none',
          visibleEvidence: 'Tab is not on expected /u/' + this.googleAccountIndex + ' route — sign in required for this Google account',
          lastCheckedAt: new Date().toISOString()
        };
      }

      const readSignals = () => this.page.evaluate(() => {
        const accountEl =
          document.querySelector('a[aria-label*="Google Account"]') ||
          document.querySelector('a[aria-label*="គណនី Google"]') ||
          document.querySelector('a[href*="SignOutOptions"]') ||
          document.querySelector('[data-ogsr-up] a');
        const aria = accountEl?.getAttribute('aria-label') || '';
        const emailMatch = aria.match(
          /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/
        );
        const email = emailMatch ? emailMatch[1] : '';

        const signInBtn = Array.from(document.querySelectorAll('a, button')).find((el) => {
          const text = (el.innerText || '').trim().toLowerCase();
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            (text === 'sign in' || text === 'ចូល' || text.includes('sign in to gemini'))
          );
        });

        const hasTextbox = Boolean(
          document.querySelector('rich-textarea div[contenteditable="true"]') ||
            document.querySelector('div.ql-editor[contenteditable="true"]') ||
            document.querySelector('div[role="textbox"][contenteditable="true"]')
        );

        const visibleLabels = selector => Array.from(document.querySelectorAll(selector))
          .filter(el => {
            const rect = el.getBoundingClientRect();
            const action = el.closest('button, a');
            if (action && /\b(upgrade|subscribe|try now)\b/i.test(action.innerText || '')) return false;
            return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden' &&
              !el.closest('[aria-hidden="true"], model-response, user-query, [contenteditable="true"]');
          })
          .flatMap(el => [el.innerText, el.getAttribute('aria-label'), el.getAttribute('title')])
          .map(text => (text || '').replace(/\s+/g,' ').trim()).filter(Boolean);
        const labels = visibleLabels([
          '.mavatar-tier-label', '.mavatar-tier-enterprise-labels', '[data-test-id*="tier-label"]',
          '[data-testid*="tier-label"]', '[data-test-id="subscription-badge"]',
          '[data-test-id="account-plan"]', '[data-testid="account-plan"]',
          'header [aria-label^="Google AI "]', 'header [title^="Google AI "]',
          // Gemini sidebar: account name is the first span, plan is on its own row below.
          'a[gem-open-account-menu][href^="https://accounts.google.com/SignOutOptions"] > div > span + div:last-child > span:only-child'
        ].join(','));
        const tierLabel = labels.find(label => /^(?:(?:current |your )?(?:subscription|plan|membership)\s*:\s*)?google ai (?:pro|plus|ultra|free)(?: plan| subscription| membership)?$/i.test(label))
          || labels[0] || '';
        const workspaceLabel = visibleLabels('.mavatar-enterprise-label, [data-test-id*="workspace-badge"], header [aria-label="Google Workspace"]')[0] || '';

        const upgradeBtn = Array.from(document.querySelectorAll('a, button')).find((e) => {
          const r = e.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          return /\bupgrade\b/i.test((e.innerText || '').trim());
        });

        const signedIn = Boolean((email || accountEl || hasTextbox) && !signInBtn);
        return {
          signedIn,
          sessionExpired: Boolean(signInBtn && !email),
          email,
          tierLabel,
          workspaceLabel,
          hasUpgradeBtn: Boolean(upgradeBtn),
          upgradeButtonText: upgradeBtn ? (upgradeBtn.innerText || '').trim() : ''
        };
      });

      let domSignals = await readSignals();
      let classified = classifyAccountPlanFromDom(domSignals);
      // Account badges can mount after the composer on initial navigation.
      if (domSignals.signedIn && !classified.planVerified && this.page.waitForTimeout) {
        await this.page.waitForTimeout(350);
        const next = await readSignals();
        if ((domSignals.email && next.email !== domSignals.email) || (await this.page.getUrl()) !== url)
          throw new Error('Account changed during plan check. Verify again.');
        domSignals = next;
        classified = classifyAccountPlanFromDom(next);
      }
      const accountKey = domSignals.email
        ? crypto.createHash('sha256').update(domSignals.email.toLowerCase()).digest('hex').slice(0, 16)
        : null;
      return {
        signedIn: Boolean(domSignals.signedIn),
        sessionExpired: Boolean(domSignals.sessionExpired),
        emailMasked: maskEmailAddress(domSignals.email),
        accountKey,
        plan: classified.plan,
        planVerified: classified.planVerified,
        verificationSource: classified.verificationSource,
        visibleEvidence: classified.visibleEvidence,
        lastCheckedAt: new Date().toISOString()
      };
    } catch (err) {
      return {
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: err?.message || 'Could not inspect visible account UI',
        lastCheckedAt: new Date().toISOString()
      };
    }
  }

  async getSelectedModel() {
    if (!this.page || this.page.isClosed()) {
      return { found: false, rawText: null, normalizedValue: null };
    }
    try {
      const info = await this.page.evaluate(() => {
        const btn =
          document.querySelector('button[aria-label*="mode picker"]') ||
          document.querySelector('button[aria-label*="model"]') ||
          document.querySelector('[data-test-id*="bard-mode-menu-button"] button, button[data-test-id*="bard-mode-menu-button"]') ||
          Array.from(document.querySelectorAll('button')).find((b) => {
            const r = b.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            return /\b(auto|hydrogen|neon|argon|carbon|flash|pro|thinking)\b/i.test(b.innerText || '');
          });
        if (!btn) return { found: false, rawText: null };
        const rawText = (btn.innerText || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' ')
          .trim();
        return { found: true, rawText: rawText || null };
      });
      const label = cleanPickerLabel(info?.rawText);
      return {
        found: Boolean(info?.found && label),
        rawText: label || null,
        normalizedValue: normalizeModelSlug(label) || null
      };
    } catch (_) {
      return { found: false, rawText: null, normalizedValue: null };
    }
  }

  async getAvailableModels() {
    if (!this.page || this.page.isClosed()) {
      return {
        models: [],
        currentModel: null,
        currentModelLabel: null,
        source: 'none',
        verifiedAt: null
      };
    }

    try {
      await this.pressEscape();
      await this.page.waitForTimeout(150);

      const pickerInfo = await this.page.evaluate(() => {
        const visible = el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"], model-response, user-query');
        };
        const candidates = Array.from(document.querySelectorAll('button')).filter(visible);
        const btn = candidates.find(b => b.matches('[data-test-id*="bard-mode-menu-button"], [data-test-id*="bard-mode-menu-button"] button, [data-test-id="model-picker"]'))
          || candidates.find(b => /(?:mode picker|model picker|select model|choose model|switch model)/i.test(b.getAttribute('aria-label') || ''))
          || candidates.find(b => /^(?:auto|(?:gemini\s+)?(?:[\d.]+\s+)?(?:hydrogen|neon|argon|carbon|flash|pro|thinking))$/i.test((b.innerText || '').split('\n')[0].trim()) && !b.closest('header, [role="menu"]'));
        if (!btn) return { found: false, currentText: null };
        const currentText = (btn.innerText || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' ')
          .trim();
        const hasVisibleOverlay = Array.from(
          document.querySelectorAll('.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane button')
        ).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (el.innerText || '').trim().length > 0;
        });
        if (!hasVisibleOverlay) {
          btn.click();
        }
        return { found: true, currentText };
      });

      if (!pickerInfo?.found) {
        return {
          models: [],
          currentModel: null,
          currentModelLabel: null,
          source: 'none',
          verifiedAt: null
        };
      }

      pickerInfo.currentText = cleanPickerLabel(pickerInfo.currentText);
      const readPickerMenuItems = () =>
        this.page.evaluate(() => {
          const els = Array.from(
            document.querySelectorAll(
              '[role="menu"] button, [role="menuitem"], [role="menuitemradio"], .mat-mdc-menu-panel button, .cdk-overlay-pane button, .cdk-overlay-pane [role="option"], [role="listbox"] [role="option"], [data-test-id*="bard-mode-option"]'
            )
          );
          const visibleEls = els.filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (el.innerText || '').trim().length > 0;
          });

          return visibleEls.map((el) => {
            const lines = (el.innerText || '')
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean);

            const badgeEls = Array.from(
              el.querySelectorAll(
                '[class*="badge"], [class*="pill"], [class*="chip"], [class*="tag"], [data-test-id*="badge"], .mdc-evolution-chip'
              )
            );
            const explicitBadges = badgeEls
              .map((b) => (b.innerText || '').trim())
              .filter((t) => t.length > 0 && t.length <= 24);

            const parentGroup = el.closest('[role="radiogroup"], [role="group"], .thinking-level-container, [data-test-id*="thinking"]');
            const groupLabel = (
              parentGroup?.getAttribute('aria-label') ||
              parentGroup?.querySelector('h1, h2, h3, h4, .section-title, .group-label')?.innerText ||
              ''
            ).toLowerCase();
            const inThinkingGroup = groupLabel.includes('thinking level');

            const locked = Boolean(
              el.disabled ||
                el.getAttribute('aria-disabled') === 'true' ||
                el.querySelector(
                  'mat-icon[fonticon*="lock"], mat-icon[data-mat-icon-name*="lock"], span.google-symbols[aria-label*="lock"]'
                )
            );

            const selected =
              !locked &&
              (el.getAttribute('aria-selected') === 'true' ||
                el.getAttribute('aria-checked') === 'true' ||
                el.classList.contains('selected') ||
                el.classList.contains('mdc-list-item--selected') ||
                Boolean(
                  el.querySelector(
                    'mat-icon[fonticon="check"], mat-icon[data-mat-icon-name="check"], span.google-symbols[aria-label*="selected"]'
                  )
                ));

            return {
              lines,
              explicitBadges,
              ariaLabel: el.getAttribute('aria-label') || '',
              selected,
              locked,
              inThinkingGroup
            };
          });
        });

      let rawItems = [];
      for (let waitTick = 0; waitTick < 6; waitTick++) {
        await this.page.waitForTimeout(200);
        rawItems = await readPickerMenuItems();
        if (parsePickerMenuItems(rawItems).length > 1) break;
      }

      // Close menu cleanly
      await this.pressEscape();
      await this.page.waitForTimeout(200);

      const models = parsePickerMenuItems(rawItems);
      // Also capture all visible models including locked ones so detection can report locked status honestly
      const allModels = parsePickerMenuItems(
        rawItems.map((it) => ({ ...it, locked: false }))
      ).map((m) => {
        const rawMatch = rawItems.find((it) => {
          const p = parsePickerMenuItems([{ ...it, locked: false }]);
          return p.length > 0 && p[0].value === m.value;
        });
        const isLocked = Boolean(rawMatch?.locked);
        return {
          ...m,
          visibleBadge: m.badge,
          availability: isLocked ? 'LOCKED' : 'AVAILABLE',
          locked: isLocked
        };
      });

      if (models.length === 0 && allModels.length === 0) {
        const activeLabel = String(pickerInfo.currentText || '').trim();
        const activeSlug = normalizeModelSlug(activeLabel);
        if (activeLabel && activeSlug) {
          const verifiedAt = new Date().toISOString();
          const activeModel = {
            value: activeSlug,
            name: activeLabel,
            label: activeLabel,
            selected: true,
            visibleBadge: undefined,
            availability: 'AVAILABLE',
            locked: false,
            selectionVerified: true
          };
          return {
            models: [activeModel],
            allModels: [activeModel],
            currentModel: activeSlug,
            currentModelLabel: activeLabel,
            source: 'live',
            verifiedAt
          };
        }
        return {
          models: [],
          allModels: [],
          currentModel: null,
          currentModelLabel: pickerInfo.currentText || null,
          source: 'none',
          verifiedAt: null
        };
      }

      const verifiedAt = new Date().toISOString();
      const currentSlug = normalizeModelSlug(pickerInfo.currentText || '');
      const selectedItem =
        models.find((m) => m.selected) ||
        models.find((m) => modelsExactlyMatch(m.value, currentSlug, pickerInfo.currentText));

      // Preserve exact visible model info without inferring subscription tiers from model names
      const enrichedUnlocked = models.map((m) => ({
        ...m,
        visibleBadge: m.badge,
        availability: 'AVAILABLE',
        locked: false,
        selectionVerified: Boolean(
          selectedItem && selectedItem.value === m.value
        )
      }));

      return {
        models: enrichedUnlocked,
        allModels,
        currentModel: selectedItem ? selectedItem.value : (currentSlug || null),
        currentModelLabel: pickerInfo.currentText || (selectedItem ? selectedItem.name : null),
        source: 'live',
        verifiedAt
      };
    } catch (_) {
      try {
        await this.pressEscape();
      } catch (_) {}
      return {
        models: [],
        currentModel: null,
        currentModelLabel: null,
        source: 'none',
        verifiedAt: null
      };
    }
  }

  async switchModel(targetModel = 'auto') {
    const rawTarget = String(targetModel || '').trim();
    const targetSlug = normalizeModelSlug(rawTarget);

    if (!this.page || this.page.isClosed()) {
      return {
        success: false,
        verified: false,
        requestedModel: rawTarget,
        observedModel: null,
        observedLabel: null,
        error: 'Gemini browser page is not connected'
      };
    }

    if (!rawTarget || targetSlug === 'default') {
      const current = await this.getSelectedModel();
      return {
        success: Boolean(current.found),
        verified: Boolean(current.found),
        requestedModel: rawTarget,
        observedModel: current.normalizedValue,
        observedLabel: current.rawText,
        error: current.found ? null : 'Model picker button not found'
      };
    }

    try {
      await this.pressEscape();
      await this.page.waitForTimeout(150);

      // 0. Check live picker button first — if already verified on the exact requested model, no menu toggle needed
      const currentBefore = await this.getSelectedModel();
      if (
        currentBefore.found &&
        modelsExactlyMatch(targetSlug, currentBefore.normalizedValue, currentBefore.rawText || '')
      ) {
        return {
          success: true,
          verified: true,
          requestedModel: rawTarget,
          observedModel: targetSlug,
          observedLabel: currentBefore.rawText,
          error: null
        };
      }

      // 1. Wait for and open the live Gemini model picker (after newChat navigation the bar can take 2-5s to mount)
      let openRes = { found: false, currentText: null, alreadyMatched: false };
      for (let attempt = 0; attempt < 12; attempt++) {
        // Re-check if already on requested model once button mounts (avoids unnecessary menu clicks)
        const cur = await this.getSelectedModel();
        if (cur.found && modelsExactlyMatch(targetSlug, cur.normalizedValue, cur.rawText || '')) {
          return {
            success: true,
            verified: true,
            requestedModel: rawTarget,
            observedModel: targetSlug,
            observedLabel: cur.rawText,
            error: null
          };
        }

        openRes = await this.page.evaluate(() => {
          const inputArea =
            document.querySelector('input-area-v2') ||
            document.querySelector('.input-area') ||
            document.querySelector('rich-textarea')?.closest('.input-area-container') ||
            document.body;

          const findModelButton = (root) =>
            Array.from(root.querySelectorAll('button')).find((btn) => {
              const r = btn.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return false;
              const text = (btn.innerText || '').trim().toLowerCase();
              const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
              return (
                aria.includes('mode') ||
                aria.includes('model') ||
                /\b(auto|hydrogen|neon|argon|carbon|flash|pro|thinking)\b/i.test(text)
              );
            });

          const modelBtn =
            document.querySelector('button[aria-label*="mode picker"]') ||
            document.querySelector('button[aria-label*="model"]') ||
            document.querySelector('[data-test-id*="bard-mode-menu-button"] button, button[data-test-id*="bard-mode-menu-button"]') ||
            findModelButton(inputArea) ||
            findModelButton(document);

          if (!modelBtn) return { found: false, currentText: null, alreadyMatched: false };

          const currentText = (modelBtn.innerText || '')
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
            .join(' ')
            .trim();

          const hasVisibleOverlay = Array.from(
            document.querySelectorAll('.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane button')
          ).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (el.innerText || '').trim().length > 0;
          });
          if (!hasVisibleOverlay) {
            modelBtn.click();
          }
          return { found: true, currentText, alreadyMatched: false };
        });

        if (openRes?.found) break;
        await this.page.waitForTimeout(500);
      }

      if (!openRes?.found) {
        return {
          success: false,
          verified: false,
          requestedModel: rawTarget,
          observedModel: null,
          observedLabel: null,
          error: 'Gemini model picker button not found on page'
        };
      }

      await this.page.waitForTimeout(450);

      // 2. Inspect visible menu items and find the EXACT matching model (never loose token fallback!)
      const rawItems = await this.page.evaluate(() => {
        const menuItems = Array.from(
          document.querySelectorAll(
            '[role="menu"] button, [role="menuitem"], [role="menuitemradio"], [role="option"], mat-option, .mat-mdc-menu-item, .cdk-overlay-pane button'
          )
        );
        const visibleItems = menuItems.filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && (el.innerText || '').trim().length > 0;
        });
        return visibleItems.map((el, idx) => {
          const lines = (el.innerText || '')
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean);
          const badgeEls = Array.from(
            el.querySelectorAll(
              '[class*="badge"], [class*="pill"], [class*="chip"], [class*="tag"], [data-test-id*="badge"], .mdc-evolution-chip'
            )
          );
          const explicitBadges = badgeEls
            .map((b) => (b.innerText || '').trim())
            .filter((t) => t.length > 0 && t.length <= 24);
          const locked = Boolean(
            el.disabled ||
              el.getAttribute('aria-disabled') === 'true' ||
              el.querySelector(
                'mat-icon[fonticon*="lock"], mat-icon[data-mat-icon-name*="lock"], span.google-symbols[aria-label*="lock"]'
              )
          );
          return {
            idx,
            lines,
            explicitBadges,
            locked,
            selected:
              !locked &&
              (el.getAttribute('aria-selected') === 'true' ||
                el.getAttribute('aria-checked') === 'true')
          };
        });
      });

      // Match each raw item using the exact same parser (skip locked items and report clearly if locked)
      let matchedIndex = -1;
      let matchedModel = null;
      let matchedLocked = false;
      for (const raw of rawItems) {
        if (raw.locked) {
          const parsedLocked = parsePickerMenuItems([{ ...raw, locked: false }]);
          if (parsedLocked.length > 0 && modelsExactlyMatch(targetSlug, parsedLocked[0].value, parsedLocked[0].name)) {
            matchedLocked = true;
          }
          continue;
        }
        const parsed = parsePickerMenuItems([raw]);
        if (parsed.length === 0) continue;
        const m = parsed[0];
        if (modelsExactlyMatch(targetSlug, m.value, m.name)) {
          matchedIndex = raw.idx;
          matchedModel = m;
          break;
        }
      }

      if (matchedIndex === -1 || !matchedModel) {
        await this.pressEscape();
        await this.page.waitForTimeout(200);
        const observed = await this.getSelectedModel();
        return {
          success: false,
          verified: false,
          requestedModel: rawTarget,
          observedModel: observed.normalizedValue,
          observedLabel: observed.rawText,
          error: matchedLocked
            ? `Requested model "${rawTarget}" is locked in this Gemini account (padlock icon — requires subscription)`
            : `Requested model "${rawTarget}" not found in live Gemini picker`
        };
      }

      // 3. Click the exact matched menu item
      const clicked = await this.page.evaluate((idxToClick) => {
        const menuItems = Array.from(
          document.querySelectorAll(
            '[role="menu"] button, [role="menuitem"], [role="menuitemradio"], [role="option"], mat-option, .mat-mdc-menu-item, .cdk-overlay-pane button'
          )
        ).filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && (el.innerText || '').trim().length > 0;
        });
        const target = menuItems[idxToClick];
        if (!target) return false;
        target.click();
        return true;
      }, matchedIndex);

      if (!clicked) {
        await this.pressEscape();
        await this.page.waitForTimeout(200);
        const observed = await this.getSelectedModel();
        return {
          success: false,
          verified: false,
          requestedModel: rawTarget,
          observedModel: observed.normalizedValue,
          observedLabel: observed.rawText,
          error: `Failed to click matched model "${matchedModel.name}" in picker`
        };
      }

      await this.page.waitForTimeout(450);

      // 4. Read the picker again to VERIFY the selected model actually matches the requested model
      const after = await this.getSelectedModel();
      const verified =
        after.found &&
        (modelsExactlyMatch(targetSlug, after.normalizedValue, after.rawText || '') ||
          modelsExactlyMatch(matchedModel.value, after.normalizedValue, after.rawText || ''));

      if (!verified) {
        // Dismiss any upgrade/upsell modal that may have opened when clicking an unavailable model
        await this.page.evaluate(() => {
          const btn = Array.from(document.querySelectorAll('.cdk-overlay-pane button, mat-dialog-container button, button')).find(
            (b) => /^(not now|no thanks|dismiss|close|cancel)$/i.test((b.innerText || '').trim())
          );
          if (btn) {
            btn.click();
            return;
          }
          const backdrop = document.querySelector('.cdk-overlay-backdrop');
          if (backdrop) backdrop.click();
        }).catch(() => {});
        await this.pressEscape();
        await this.page.waitForTimeout(200);
        return {
          success: false,
          verified: false,
          requestedModel: rawTarget,
          observedModel: after.normalizedValue,
          observedLabel: after.rawText,
          error: `Model switch verification failed: requested "${rawTarget}", observed "${after.rawText || after.normalizedValue || 'unknown'}"`
        };
      }

      return {
        success: true,
        verified: true,
        requestedModel: rawTarget,
        observedModel: matchedModel.value,
        observedLabel: after.rawText || matchedModel.name,
        error: null
      };
    } catch (err) {
      try {
        await this.pressEscape();
      } catch (_) {}
      const observed = await this.getSelectedModel().catch(() => ({ normalizedValue: null, rawText: null }));
      return {
        success: false,
        verified: false,
        requestedModel: rawTarget,
        observedModel: observed.normalizedValue,
        observedLabel: observed.rawText,
        error: err?.message || `Unexpected error switching to model "${rawTarget}"`
      };
    }
  }

  _computePromptHash(promptText) {
    return computePromptHash(promptText);
  }

  // Legacy queue path for subclasses with their own duplicate protection.
  _enqueuePromptLegacy(promptText, options = {}) {
    const key = options.idempotencyKey;
    if (key && this.pendingRequestIds.has(key))
      return Promise.reject(new Error('Duplicate Gemini request in progress'));
    if (key) this.pendingRequestIds.add(key);
    return new Promise((resolve, reject) => {
      const signal = options.signal;
      if (signal?.aborted) return reject(new Error('Operation cancelled'));
      const item = { promptText, options: {...options}, resolve, reject };
      const cancel = () => {
        const index = this.queue.indexOf(item);
        if (index < 0) return;
        this.queue.splice(index, 1);
        reject(new Error('Operation cancelled'));
      };
      item.dispose = () => signal?.removeEventListener('abort', cancel);
      signal?.addEventListener('abort', cancel, { once: true });
      this.queue.push(item);
      this.emit('status', this.getStatus());
      this.processQueue();
    }).finally(() => { if (key) this.pendingRequestIds.delete(key); });
  }

  enqueuePrompt(promptText, options = {}) {
    if (this.providerPause) return Promise.reject(new Error(this.lastError));
    // Subclasses that own their duplicate protection (ChatGPT Web) opt out of
    // the Gemini-level hash/key bookkeeping to avoid double-gating rechecks.
    if (this.ownsPromptDedup) {
      return this._enqueuePromptLegacy(promptText, options);
    }
    const key = options.idempotencyKey || null;
    const promptHash = this._computePromptHash(promptText);
    const keyLabel = key ? `key:${key}` : null;
    const duplicateReason =
      this.queuedPromptHashes.has(promptHash) || this.inFlightPromptHashes.has(promptHash)
        ? 'Duplicate Gemini prompt already queued or in progress'
        : keyLabel &&
          (this.queuedPromptHashes.has(keyLabel) || this.inFlightPromptHashes.has(keyLabel))
        ? 'Duplicate Gemini request in progress'
        : key && this.completedIdempotencyKeys.has(key) && !options.allowRetry
        ? 'Duplicate Gemini prompt already completed'
        : null;
    if (duplicateReason) return Promise.reject(new Error(duplicateReason));
    this.queuedPromptHashes.add(promptHash);
    if (keyLabel) this.queuedPromptHashes.add(keyLabel);
    return new Promise((resolve, reject) => {
      const signal = options.signal;
      if (signal?.aborted) return reject(new Error('Operation cancelled'));
      const item = { promptText, promptHash, options: {...options}, resolve, reject };
      const cancel = () => {
        const index = this.queue.indexOf(item);
        if (index < 0) return;
        this.queue.splice(index, 1);
        reject(new Error('Operation cancelled'));
      };
      item.dispose = () => signal?.removeEventListener('abort', cancel);
      signal?.addEventListener('abort', cancel, { once: true });
      this.queue.push(item);
      this.emit('status', this.getStatus());
      this.processQueue();
    })
      .then((result) => {
        if (key) {
          this.completedIdempotencyKeys.add(key);
          if (this.completedIdempotencyKeys.size > this.maxCompletedIdempotencyKeys) {
            const oldest = this.completedIdempotencyKeys.values().next().value;
            if (oldest !== undefined) this.completedIdempotencyKeys.delete(oldest);
          }
        }
        return result;
      })
      .finally(() => {
        this.queuedPromptHashes.delete(promptHash);
        this.inFlightPromptHashes.delete(promptHash);
        if (keyLabel) {
          this.queuedPromptHashes.delete(keyLabel);
          this.inFlightPromptHashes.delete(keyLabel);
        }
      });
  }

  clearQueue(reason = 'Queue cleared') {
    while (this.queue && this.queue.length > 0) {
      const item = this.queue.shift();
      item.dispose?.();
      try {
        item.reject(new Error(reason));
      } catch (_) {}
    }
    this.setStatus('ready', 'Idle');
  }

  async processQueue() {
    if (this.isProcessingQueue || !this.queue || this.queue.length === 0) return;
    this.isProcessingQueue = true;

    while (this.queue && this.queue.length > 0) {
      const item = this.queue.shift();
      item.dispose?.();
      const itemKeyLabel = this.ownsPromptDedup
        ? null
        : item.options?.idempotencyKey
        ? `key:${item.options.idempotencyKey}`
        : null;
      if (!this.ownsPromptDedup) {
        this.queuedPromptHashes.delete(item.promptHash);
        this.inFlightPromptHashes.add(item.promptHash);
        if (itemKeyLabel) {
          this.queuedPromptHashes.delete(itemKeyLabel);
          this.inFlightPromptHashes.add(itemKeyLabel);
        }
      }
      if (this.providerPause) {
        item.reject(new Error(this.lastError));
        if (!this.ownsPromptDedup) {
          this.inFlightPromptHashes.delete(item.promptHash);
          if (itemKeyLabel) this.inFlightPromptHashes.delete(itemKeyLabel);
        }
        continue;
      }
      if (item.options?.signal?.aborted) {
        item.reject(new Error('Operation cancelled by user'));
        if (!this.ownsPromptDedup) {
          this.inFlightPromptHashes.delete(item.promptHash);
          if (itemKeyLabel) this.inFlightPromptHashes.delete(itemKeyLabel);
        }
        continue;
      }
      try {
        const result = await this._executePromptInternal(item.promptText, item.options);
        item.resolve(result);
      } catch (err) {
        if (item.options.submissionAttempted && err instanceof Error) err.promptSubmitted = true;
        item.reject(err);
      } finally {
        if (!this.ownsPromptDedup) {
          this.inFlightPromptHashes.delete(item.promptHash);
          if (itemKeyLabel) this.inFlightPromptHashes.delete(itemKeyLabel);
        }
      }
    }

    this.isProcessingQueue = false;
    await this.refreshAuthStatus();
  }

  async _checkFileAttachedInDom(fileName) {
    return this.page.evaluate((targetFileName) => {
      const baseName = targetFileName.replace(/\.[^.]+$/, '');
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const inputArea =
        document.querySelector('input-area-v2') ||
        document.querySelector('.input-area') ||
        document.querySelector('rich-textarea')?.closest('.input-area-container');
      if (!inputArea) return false;

      // A. Filename or specific attachment chip inside inputArea only
      const areaText = inputArea.innerText || '';
      if (
        areaText.includes(targetFileName) ||
        areaText.includes(baseName) ||
        isVisible(inputArea.querySelector(`[aria-label*="${baseName}"]`)) ||
        isVisible(inputArea.querySelector(`[aria-label*="${targetFileName}"]`)) ||
        isVisible(inputArea.querySelector('.gem-attachment-close-button')) ||
        isVisible(inputArea.querySelector('[class*="attachment-pill"], [class*="gem-attachment"]')) ||
        isVisible(inputArea.querySelector('button[aria-label*="Remove file"], button[aria-label*="Remove attachment"]'))
      ) {
        return true;
      }

      // B. Check attachment card elements inside inputArea
      const cardSelectors = [
        'file-card',
        'uploader-file-card',
        'uploader-file-preview',
        'attachment-card',
        '.file-preview',
        '.file-preview-card',
        '.audio-preview',
        'mat-chip',
        '[data-test-id*="attachment"]',
        '[data-test-id*="uploader-file"]',
        '[data-test-id*="file-preview"]'
      ];
      for (const sel of cardSelectors) {
        const el = inputArea.querySelector(sel);
        if (isVisible(el)) return true;
      }

      // C. Check if any file input inside/near inputArea has files attached
      const inputs = inputArea.querySelectorAll('input[type="file"]');
      for (const inp of inputs) {
        if (inp.files && inp.files.length > 0) return true;
      }

      return false;
    }, fileName);
  }

  async _uploadFileViaDrop(absPath) {
    try {
      const stat = fs.statSync(absPath);
      if (stat.size > 25 * 1024 * 1024) {
        return false; // Skip base64 DataTransfer for very large files (>25MB)
      }
      const fileName = path.basename(absPath);
      const ext = path.extname(fileName).toLowerCase();
      const mimeMap = {
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.m4a': 'audio/mp4',
        '.ogg': 'audio/ogg',
        '.flac': 'audio/flac',
        '.mp4': 'video/mp4',
        '.mov': 'video/quicktime',
        '.webm': 'video/webm',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.pdf': 'application/pdf',
        '.txt': 'text/plain',
        '.srt': 'text/plain'
      };
      const mimeType = mimeMap[ext] || 'application/octet-stream';
      const base64Data = fs.readFileSync(absPath).toString('base64');

      return await this.page.evaluate(
        (b64, name, mime) => {
          try {
            const binary = atob(b64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            const file = new File([bytes], name, { type: mime });
            const dt = new DataTransfer();
            dt.items.add(file);

            const target =
              document.querySelector('xap-dropzone') ||
              document.querySelector('input-area-v2') ||
              document.querySelector('.input-area') ||
              document.querySelector('rich-textarea div[contenteditable="true"]') ||
              document.querySelector('rich-textarea') ||
              document.body;

            if (!target) return false;

            for (const eventName of ['dragenter', 'dragover', 'drop']) {
              const evt = new DragEvent(eventName, {
                bubbles: true,
                cancelable: true,
                dataTransfer: dt
              });
              target.dispatchEvent(evt);
            }
            return true;
          } catch (_) {
            return false;
          }
        },
        base64Data,
        fileName,
        mimeType
      );
    } catch (_) {
      return false;
    }
  }

  async _uploadFileToChat(filePath, options = {}) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`File to upload does not exist: ${filePath}`);
    }

    const fileName = path.basename(filePath);
    const absPath = path.resolve(filePath);
    this.setStatus('busy', `Uploading ${fileName} into Gemini chat...`);

    // Only skip upload if THIS exact file is already attached inside inputArea
    const alreadyAttached = await this.page.evaluate((targetFileName) => {
      const baseName = targetFileName.replace(/\.[^.]+$/, '');
      const inputArea =
        document.querySelector('input-area-v2') ||
        document.querySelector('.input-area') ||
        document.querySelector('rich-textarea')?.closest('.input-area-container');
      if (!inputArea) return false;
      const chip =
        inputArea.querySelector(`button[aria-label*="${baseName}"]`) ||
        inputArea.querySelector(`[aria-label*="${targetFileName}"]`);
      if (!chip) return false;
      const r = chip.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }, fileName);

    if (alreadyAttached) {
      this.page.currentPendingUploadFile = null;
      await this._waitForFileUploadReady();
      return true;
    }

    let lastDiag = {
      plusFound: false,
      menuItemFound: false,
      fileChooserFired: false,
      dropTried: false,
      cdpError: null
    };

    for (let attempt = 1; attempt <= 3; attempt++) {
      if (options.signal?.aborted) {
        throw new Error('Operation cancelled by user');
      }
      if (attempt > 1) {
        await this.page.bringToFront();
        await this.pressEscape();
        await this.page.waitForTimeout(400);
        this.page.lastFileChooserBackendNodeId = null;
        await this.page.send('Page.navigate', { url: GEMINI_URL });
        for (let w = 0; w < 25; w++) {
          await this.page.waitForTimeout(300);
          const ready = await this.page.evaluate(() => {
            const editor =
              document.querySelector('rich-textarea div[contenteditable="true"]') ||
              document.querySelector('[contenteditable="true"]');
            const plusBtn = Array.from(document.querySelectorAll('button')).find((b) => {
              const aria = (b.getAttribute('aria-label') || '').toLowerCase();
              return (
                aria.includes('upload') ||
                aria.includes('add file') ||
                aria.includes('add image') ||
                aria === 'add'
              );
            });
            return Boolean(editor && plusBtn);
          });
          if (ready) break;
        }
      }

      // Re-enable file chooser interception on each attempt
      try {
        await this.page.send('Page.setInterceptFileChooserDialog', { enabled: true });
      } catch (_) {}

      const attemptStart = Date.now();
      this.page.currentPendingUploadFile = absPath;
      this.page.lastFileAttachedPath = null;
      this.page.lastFileChooserBackendNodeId = null;
      this.page.lastFileChooserError = null;
      lastDiag = {
        plusFound: false,
        menuItemFound: false,
        fileChooserFired: false,
        dropTried: false,
        cdpError: null
      };

      // Dismiss any open menus or overlays first
      await this.pressEscape();
      await this.page.waitForTimeout(300);

      // Locate and click "Upload files" from the "+" tools menu with retry polling
      let uploadOption = null;
      for (let m = 0; m < 5; m++) {
        if (options.signal?.aborted) {
          throw new Error('Operation cancelled by user');
        }

        // 1. Check if "Upload files" menu item is visible inside an overlay/menu (never match the "+" trigger button itself!)
        uploadOption = await this.page.evaluate(() => {
          const isVisibleRect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? r : null;
          };

          // Prefer explicit Gemini local-file uploader button or items inside CDK overlay / menu
          const explicitLocal = document.querySelector(
            'button[data-test-id*="local-images-files-uploader"], [data-test-id*="local-images-files-uploader"] button, xap-deferred-trigger-button button'
          );
          if (explicitLocal) {
            const r = isVisibleRect(explicitLocal);
            if (r) {
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, isExplicitLocal: true };
            }
          }

          const menuContainers = Array.from(
            document.querySelectorAll('.cdk-overlay-pane, [role="menu"], .mat-mdc-menu-panel, mat-menu')
          );
          const menuItems = [];
          for (const c of menuContainers) {
            menuItems.push(...Array.from(c.querySelectorAll('button, [role="menuitem"], .mat-mdc-menu-item, li, a')));
          }
          // Also include any [role="menuitem"] anywhere in the DOM
          for (const el of document.querySelectorAll('[role="menuitem"]')) {
            if (!menuItems.includes(el)) menuItems.push(el);
          }

          const match = menuItems.find((el) => {
            const r = isVisibleRect(el);
            if (!r) return false;
            // Never match the "+" menu-opening trigger button itself
            if (el.getAttribute('aria-haspopup') === 'menu' || el.getAttribute('aria-expanded') === 'true') {
              return false;
            }
            const t = (el.innerText || '').trim().toLowerCase();
            const a = (el.getAttribute('aria-label') || '').toLowerCase();
            if (t.includes('drive') || a.includes('drive') || t.includes('github') || t.includes('import code')) {
              return false;
            }
            return (
              t === 'upload files' ||
              t.includes('upload file') ||
              t.includes('upload from computer') ||
              a.includes('upload files') ||
              a.includes('upload file')
            );
          });

          if (match) {
            const btn = match.closest('button, [role="menuitem"]') || match;
            const r = isVisibleRect(btn);
            if (r) {
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
          return null;
        });

        if (uploadOption) {
          lastDiag.menuItemFound = true;
          break;
        }

        // 2. Menu is not yet open: find and click the "+" button inside inputArea (case-insensitive)
        const plusInfo = await this.page.evaluate((useDomClick) => {
          const isVisibleRect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? r : null;
          };

          const inputArea =
            document.querySelector('input-area-v2') ||
            document.querySelector('.input-area') ||
            document.querySelector('rich-textarea')?.closest('.input-area-container') ||
            document.body;

          const allInputBtns = Array.from(inputArea.querySelectorAll('button')).filter((b) => {
            if (!isVisibleRect(b)) return false;
            const aria = (b.getAttribute('aria-label') || '').toLowerCase();
            if (
              aria.includes('mic') ||
              aria.includes('dictate') ||
              aria.includes('send') ||
              aria.includes('submit') ||
              aria.includes('stop') ||
              aria.includes('mode') ||
              aria.includes('model')
            ) {
              return false;
            }
            return true;
          });

          // Prefer explicit upload / add file trigger button
          let targetBtn = allInputBtns.find((b) => {
            const aria = (b.getAttribute('aria-label') || '').toLowerCase();
            return (
              aria.includes('upload & tools') ||
              aria.includes('open upload') ||
              aria.includes('upload files') ||
              aria.includes('upload file') ||
              aria === 'upload' ||
              aria.includes('add files') ||
              aria.includes('add file') ||
              aria === 'add'
            );
          });

          if (!targetBtn) {
            targetBtn = allInputBtns.find((b) => {
              const aria = (b.getAttribute('aria-label') || '').toLowerCase();
              const text = (b.innerText || '').trim();
              const icon = (
                b.querySelector('mat-icon, span.google-symbols')?.getAttribute('fonticon') ||
                b.querySelector('mat-icon, span.google-symbols')?.innerText ||
                ''
              ).toLowerCase();
              return (
                aria.includes('add') ||
                aria.includes('upload') ||
                aria.includes('insert') ||
                aria.includes('attach') ||
                text === '+' ||
                icon === 'add' ||
                icon === 'add_2' ||
                icon === 'attach_file'
              );
            });
          }

          if (targetBtn) {
            const r = targetBtn.getBoundingClientRect();
            if (useDomClick) {
              targetBtn.click();
            }
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
          return null;
        }, m % 2 === 1);

        if (plusInfo) {
          lastDiag.plusFound = true;
          if (m % 2 === 0) {
            await this.page.clickAt(plusInfo.x, plusInfo.y);
          }
        }

        await this.page.waitForTimeout(450);
      }

      if (uploadOption) {
        await this.page.clickAt(uploadOption.x, uploadOption.y);
        await this.page.waitForTimeout(600);
        // If fileChooser didn't fire from CDP mouse click (e.g. backgrounded window), also try DOM click
        if (this.page.lastFileChooserOpenedAt < attemptStart && this.page.lastFileAttachedPath !== absPath) {
          await this.page.evaluate(() => {
            const el =
              document.querySelector('button[data-test-id*="local-images-files-uploader"]') ||
              Array.from(
                document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"], [role="menu"] button, [role="menuitem"]')
              ).find((item) => {
                const r = item.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return false;
                const t = (item.innerText || '').trim().toLowerCase();
                const a = (item.getAttribute('aria-label') || '').toLowerCase();
                if (t.includes('drive') || a.includes('drive')) return false;
                return t.includes('upload file') || t === 'upload files' || a.includes('upload file');
              });
            if (el) el.click();
          });
        }
      }

      // 3. Strictly wait for the real file attachment card / chip to appear in the prompt area
      let isAttached = false;
      for (let w = 0; w < 24; w++) {
        if (options.signal?.aborted) {
          throw new Error('Operation cancelled by user');
        }
        await this.page.waitForTimeout(250);

        if (this.page.lastFileChooserOpenedAt >= attemptStart) {
          lastDiag.fileChooserFired = true;
        }
        if (this.page.lastFileAttachedPath === absPath) {
          isAttached = true;
          break;
        }

        // At 1.5s, if fileChooser still hasn't fired, try direct DOM.setFileInputFiles (piercing Shadow DOM)
        if (w === 6 && !lastDiag.fileChooserFired) {
          const directOk = await this.page.setFileInputFilesDirect(absPath);
          if (directOk) {
            this.page.lastFileAttachedPath = absPath;
            isAttached = true;
            break;
          }
        }

        isAttached = await this._checkFileAttachedInDom(fileName);
        if (isAttached) break;
      }

      // 4. Fallback: Drag-and-drop DataTransfer upload directly onto Gemini's input dropzone
      if (!isAttached) {
        await this.pressEscape();
        await this.page.waitForTimeout(250);
        const dropDispatched = await this._uploadFileViaDrop(absPath);
        if (dropDispatched) {
          lastDiag.dropTried = true;
          for (let w = 0; w < 16; w++) {
            if (options.signal?.aborted) {
              throw new Error('Operation cancelled by user');
            }
            await this.page.waitForTimeout(250);
            isAttached = await this._checkFileAttachedInDom(fileName);
            if (isAttached) break;
          }
        }
      }

      lastDiag.cdpError = this.page.lastFileChooserError || null;

      if (isAttached) {
        this.page.currentPendingUploadFile = null;
        await this._waitForFileUploadReady();
        return true;
      }

      // If not attached, dismiss popup and retry
      await this.pressEscape();
      await this.page.waitForTimeout(500);
    }

    const diagParts = [
      `plusFound=${lastDiag.plusFound}`,
      `menuFound=${lastDiag.menuItemFound}`,
      `fileChooser=${lastDiag.fileChooserFired}`,
      `dropTried=${lastDiag.dropTried}`
    ];
    if (lastDiag.cdpError) diagParts.push(`cdpError=${lastDiag.cdpError}`);
    throw new Error(
      `Failed to attach ${fileName} into Gemini Web Chat (${diagParts.join(', ')}). Please ensure Google Chrome is open and responsive.`
    );
  }

  async _waitForFileUploadReady() {
    this.setStatus('busy', 'Waiting for Gemini to process uploaded media...');
    await this.page.waitForTimeout(3000);

    const maxWaitMs = 60000;
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const isUploading = await this.page.evaluate(() => {
        const inputArea =
          document.querySelector('input-area-v2') ||
          document.querySelector('.input-area') ||
          document.body;
        const spinners = inputArea.querySelectorAll(
          'mat-progress-spinner, mat-spinner, [role="progressbar"], .loading, .spinner'
        );
        for (const s of spinners) {
          if (s.offsetParent !== null) return true;
        }
        return false;
      });
      if (!isUploading) break;
      await this.page.waitForTimeout(1000);
    }
    await this.page.waitForTimeout(1200);
  }

  async _executePromptInternal(promptText, options = {}) {
    if (!this.page || this.page.isClosed()) {
      await this.launchBrowser();
    }

    const isReady = await this.refreshAuthStatus();
    if (this.providerPause) throw new Error(this.lastError);
    if (!isReady) {
      this.setStatus(
        'login_required',
        'Please sign in to your Google account in the opened Chrome window (waiting up to 2 minutes)...'
      );
      let loggedIn = false;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        options.signal?.throwIfAborted();
        loggedIn = await this.refreshAuthStatus();
        if (loggedIn) break;
      }
      if (!loggedIn) {
        throw new Error(
          'Google account login required in Gemini Browser. Please sign in inside the Chrome window.'
        );
      }
    }

    const { initialResponseCount, preSendLastText } = await withChromePortLock(this.debugPort, async () => {
      try {
        await this.page.bringToFront();
      } catch (_) {}

      if (
        options.newChat ||
        (this.messageCountInCurrentChat >= this.maxMessagesPerChat && !options.keepChat)
      ) {
        await this.startNewChat({ forceReload: Boolean(options.forceReload) });
      } else {
        // If a stuck "Stop response" button is sitting in the input bar, reset cleanly before typing
        const hasStuckStop = await this.page.evaluate(() => {
          const stopBtn = document.querySelector(
            'button[aria-label*="Stop response"], button[aria-label*="Stop generating"], button.stop-button'
          );
          return Boolean(stopBtn && stopBtn.offsetParent !== null);
        });
        if (hasStuckStop) {
          await this.startNewChat();
        }
      }

      if (options.model && options.model !== 'auto') {
        const switchRes = await this.switchModel(options.model);
        if (!switchRes || !switchRes.success || !switchRes.verified) {
          const errMsg =
            switchRes?.error ||
            `Model switch verification failed: requested "${options.model}", observed "${switchRes?.observedModel || 'unknown'}"`;
          throw new Error(errMsg);
        }
      }

      const initCount = await this._getModelResponseCount();
      const preLast = await this.page.evaluate(() => {
        const pickContainers = () => {
          const newMr = Array.from(document.querySelectorAll('section[data-test-id="model-response"], [data-test-id="model-response"]'));
          if (newMr.length > 0) return newMr;
          const legacyMr = Array.from(document.querySelectorAll('model-response'));
          if (legacyMr.length > 0) return legacyMr;
          const turnDivs = Array.from(document.querySelectorAll('[data-model-response-turn-id]'));
          if (turnDivs.length > 0) return turnDivs;
          return Array.from(document.querySelectorAll('[data-message-author-role="model"], message-content.model-response-text'));
        };
        const containers = pickContainers();
        if (containers.length === 0) return '';
        const last = containers[containers.length - 1];
        return (last.innerText || '').trim();
      });

      if (options.filePath) {
        await this._uploadFileToChat(options.filePath, options);
      }

      this.setStatus('busy', options.statusLabel || 'Auto-typing prompt into Gemini chat...');

      // Focus and clear the Gemini input editor
      const focused = await this.page.evaluate(() => {
        const selectors = [
          'rich-textarea div.ql-editor[contenteditable="true"]',
          'div.ql-editor[contenteditable="true"]',
          'rich-textarea div[contenteditable="true"]',
          'div[role="textbox"][contenteditable="true"]',
          'textarea'
        ];

        let editor = null;
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el) {
            editor = el;
            break;
          }
        }

        if (!editor) return false;
        editor.focus();

        if (editor.tagName.toLowerCase() === 'textarea') {
          editor.value = '';
          return true;
        }

        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editor);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete', false, null);
        return true;
      });

      if (!focused) {
        throw new Error('Could not find Gemini chat input box on the page.');
      }

      await this.page.waitForTimeout(100);

      // Insert full multiline prompt via CDP Input.insertText (preserves newlines and avoids Trusted Types issues)
      await this.page.insertText(promptText);

      // Dispatch input events so Quill & Angular mark the form dirty and activate the Send button
      await this.page.evaluate(() => {
        const editor =
          document.querySelector('rich-textarea div.ql-editor[contenteditable="true"]') ||
          document.querySelector('div.ql-editor[contenteditable="true"]') ||
          document.querySelector('rich-textarea div[contenteditable="true"]') ||
          document.querySelector('div[role="textbox"][contenteditable="true"]') ||
          document.querySelector('textarea');
        if (editor) {
          editor.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          editor.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          editor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, composed: true, key: ' ' }));
        }
      });

      await this.page.waitForTimeout(300);

      // Locate the Send button (waiting briefly for Angular/React to enable it after inserting a large prompt)
      this.setStatus('busy', options.statusLabel || 'Sending prompt & streaming Gemini response...');

      const locateSendButton = async () =>
        this.page.evaluate(() => {
          const editor =
            document.querySelector('rich-textarea div.ql-editor[contenteditable="true"]') ||
            document.querySelector('div.ql-editor[contenteditable="true"]') ||
            document.querySelector('rich-textarea div[contenteditable="true"]') ||
            document.querySelector('div[role="textbox"][contenteditable="true"]') ||
            document.querySelector('textarea');

          if (editor) {
            editor.focus();
            editor.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          }

          const isNonSendButton = (btn) => {
            const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
            const html = (btn.innerHTML || '').toLowerCase();
            const icon = (
              btn.querySelector('mat-icon, span.google-symbols')?.getAttribute('fonticon') ||
              btn.querySelector('mat-icon, span.google-symbols')?.innerText ||
              ''
            ).toLowerCase();
            return (
              aria.includes('stop') ||
              aria.includes('mic') ||
              aria.includes('dictate') ||
              aria.includes('add') ||
              aria.includes('upload') ||
              aria.includes('menu') ||
              aria.includes('more') ||
              aria.includes('mode') ||
              aria.includes('tool') ||
              icon.includes('stop') ||
              icon.includes('mic') ||
              html.includes('stop_circle')
            );
          };

          const isBtnEnabled = (btn) =>
            !btn.disabled &&
            !btn.hasAttribute('disabled') &&
            btn.getAttribute('aria-disabled') !== 'true';

          const inputArea =
            document.querySelector('input-area-v2') ||
            document.querySelector('.input-area') ||
            document.querySelector('rich-textarea')?.closest('.input-area-container') ||
            document.body;

          const sendSelectors = [
            'button.send-button',
            'button[aria-label*="Send message"]',
            'button[aria-label*="Send prompt"]',
            'button[aria-label*="Send"]',
            'button[aria-label*="Submit"]',
            'button[data-test-id*="send"]',
            '.send-button-container button',
            'button:has(mat-icon[fonticon*="arrow_upward"])',
            'button:has(mat-icon[fonticon*="send"])'
          ];

          const roots = inputArea !== document.body ? [inputArea, document] : [document];
          for (const root of roots) {
            for (const sel of sendSelectors) {
              try {
                const btn = root.querySelector(sel);
                if (btn && btn.offsetParent !== null && !isNonSendButton(btn)) {
                  const enabled = isBtnEnabled(btn);
                  btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                  const rect = btn.getBoundingClientRect();
                  if (rect.width > 0 && rect.height > 0) {
                    return {
                      found: true,
                      enabled,
                      x: rect.left + rect.width / 2,
                      y: rect.top + rect.height / 2
                    };
                  }
                }
              } catch (_) {}
            }
          }

          return { found: false, enabled: false };
        });

      await submitOnce(this.page, locateSendButton, promptText, options);

      return { initialResponseCount: initCount, preSendLastText: preLast };
    });

    this.readingReply = true;
    let responseText;
    try {
      responseText = await this._waitForResponseComplete(
        initialResponseCount,
        options.timeoutMs || 240000,
        options.onStreamUpdate,
        { ...options, preSendLastText }
      );
    } finally {
      this.readingReply = false;
    }

    this.messageCountInCurrentChat++;
    return responseText;
  }

  async _getModelResponseCount() {
    return this.page.evaluate(() => {
      const newMr = document.querySelectorAll('section[data-test-id="model-response"], [data-test-id="model-response"]');
      if (newMr.length > 0) return newMr.length;
      const legacyMr = document.querySelectorAll('model-response');
      if (legacyMr.length > 0) return legacyMr.length;
      const turnDivs = document.querySelectorAll('[data-model-response-turn-id]');
      if (turnDivs.length > 0) return turnDivs.length;
      return document.querySelectorAll('[data-message-author-role="model"], message-content.model-response-text').length;
    });
  }

  async _waitForResponseComplete(initialCount, timeoutMs = 240000, onStreamUpdate = null, options = {}) {
    const startTime = Date.now();
    let lastText = '';
    let stableTicks = 0;
    let sawNewResponse = false;
    let lastReportedSec = 0;
    let firstTextSec = null;
    let lastChangeSec = 0;
    let lastThoughtsLength = 0;
    let lastThoughtsChangeMs = 0;
    let waitState = 'waiting for response';
    const hasSubtitleRow = text => /\[\d+\]\s*\S|"id"\s*:/.test(text || '');
    const isCompleteReviewJson = (text) => {
      if (!text) return false;
      let body = String(text).trim();
      const fence = body.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
      if (fence) body = fence[1].trim();
      if (!body.startsWith('{') && !body.startsWith('[')) return false;
      try {
        const parsed = JSON.parse(body);
        if (Array.isArray(parsed)) return parsed.length > 0 && parsed.every((r) => r && typeof r === 'object');
        return Boolean(parsed && Array.isArray(parsed.reviews) && parsed.reviews.length > 0);
      } catch (_) {
        return false;
      }
    };
    const firstRowBudget = Math.min(timeoutMs, Number(options.firstReviewRowTimeoutMs) || timeoutMs);
    const reportProgress = (snapshot) => {
      const seconds = Math.floor((Date.now() - startTime) / 1000);
      const length = snapshot.extractedText?.length || 0;
      const thoughtsLen = Number(snapshot.thoughtsLength) || 0;
      if (thoughtsLen > lastThoughtsLength) {
        lastThoughtsLength = thoughtsLen;
        lastThoughtsChangeMs = Date.now();
      }
      // A new turn can show static UI text or a code fence while Pro thinks.
      // Only a review row starts the shorter inactivity timer. Completion and
      // provider errors are still handled independently of this progress hint.
      const waitingForReview = options.expectReviewJson && firstTextSec === null &&
        !/(?:"reviews"\s*:|(?:^|```(?:json)?\s*)\s*)\s*\[\s*\{\s*"[^"]+"\s*:/.test(snapshot.extractedText || '');
      const waitingForRows = options.expectSubtitleRows && firstTextSec === null &&
        !hasSubtitleRow(snapshot.extractedText);
      if (!waitingForRows && !waitingForReview && length && snapshot.extractedText !== lastText) {
        firstTextSec ??= seconds;
        lastChangeSec = seconds;
      }
      const hasSubstantiveThoughts = lastThoughtsLength > 20;
      const isThinking = waitingForReview && hasSubstantiveThoughts &&
        (Date.now() - lastThoughtsChangeMs) < (Number(options.reviewIdleMs) || 90000);
      waitState = isThinking ? 'thinking before first review row' :
        waitingForReview ? 'waiting for first review row' :
        waitingForRows ? 'waiting for first subtitle row' :
        !length ? 'waiting for response text' :
        snapshot.isStopVisible ? 'generating' : 'checking completion';
      if (seconds - lastReportedSec < 10) return;
      lastReportedSec = seconds;
      const budgetSec = Math.round((isThinking ? timeoutMs : firstRowBudget) / 1000);
      const timing = waitingForReview
        ? `, ${isThinking ? `${lastThoughtsLength} thought chars, ` : ''}initial limit ${budgetSec}s`
        : firstTextSec === null ? '' : `, first text ${firstTextSec}s, unchanged ${seconds - lastChangeSec}s`;
      this.setStatus('busy', `${options.statusLabel || 'Gemini'} · ${waitState} · ${seconds}s, ${length} chars${timing}`);
    };

    let session = this.page;
    await session.waitForTimeout(1500);

    const marker = crypto.randomUUID();
    let reconnects = 0;
    let repairStartedAt = null;
    const readSnapshot = (page, reconnecting, stopIfUnchanged = null, stopIfNoReviewRow = false) =>
      page.evaluate((prevCount, token, verifyTurn, accountIndex, structured, stopText, stopWithoutReviewRow) => {
        const errSelectors = ['.error-message', 'error-message', '[data-test-id*="error"]', '.response-error', '.toast-message'];
        for (const sel of errSelectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetParent !== null) {
            const txt = (el.innerText || '').trim();
            if (txt && !txt.toLowerCase().includes('sign in to save activity')) {
              return { error: txt };
            }
          }
        }

        const pickContainers = () => {
          const newMr = Array.from(document.querySelectorAll('section[data-test-id="model-response"], [data-test-id="model-response"]'));
          if (newMr.length > 0) return newMr;
          const legacyMr = Array.from(document.querySelectorAll('model-response'));
          if (legacyMr.length > 0) return legacyMr;
          const turnDivs = Array.from(document.querySelectorAll('[data-model-response-turn-id]'));
          if (turnDivs.length > 0) return turnDivs;
          return Array.from(document.querySelectorAll('[data-message-author-role="model"], message-content.model-response-text'));
        };
        const containers = pickContainers();

        let targetContainer = null;
        if (containers.length > prevCount) {
          targetContainer = containers[containers.length - 1];
        } else if (containers.length > 0 && prevCount === 0) {
          targetContainer = containers[containers.length - 1];
        }

        // A reconnect must observe the very same response node in the same
        // document. A reload, switched account or new conversation fails closed.
        if (token) {
          const key = Symbol.for('studio.pendingResponse');
          if (verifyTurn) {
            const index = Number(location.pathname.match(/^\/u\/(\d+)(?:\/|$)/)?.[1] || 0);
            if (location.origin !== 'https://gemini.google.com' || index !== accountIndex ||
                !targetContainer || targetContainer[key] !== token) return {differentTurn:true};
          } else if (targetContainer) targetContainer[key] = token;
        }

        const stopSelector = 'button[aria-label="Stop response"], button[aria-label="Stop generating"], button[aria-label="Stop"], button.stop-button';
        const stopBtn = document.querySelector(stopSelector) ||
          document.querySelector('button[aria-label*="Stop response"], button[aria-label*="Stop generating"]');
        let isStopVisible = false;
        if (stopBtn && !stopBtn.disabled && !stopBtn.hasAttribute('disabled')) {
          const style = window.getComputedStyle(stopBtn);
          const rect = stopBtn.getBoundingClientRect();
          isStopVisible =
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            parseFloat(style.opacity || '1') > 0.05 &&
            rect.width > 0 &&
            rect.height > 0;
        }

        const turnStatus = (targetContainer?.getAttribute?.('data-turn-status') || '').toLowerCase();
        const turnSettled = turnStatus === 'settled' || turnStatus === 'complete';
        const stopVisible = isStopVisible;
        const cancelled = /^(?:stopped|cancelled|canceled)$/.test(turnStatus);
        if (turnStatus && !turnSettled && !cancelled) {
          isStopVisible = true;
        }

        let extractedText = '';
        let thoughtsLength = 0;
        if (targetContainer) {
          // Gemini Web renders ```json blocks in an interactive "Tree | Code" viewer by default,
          // leaving <pre>/<code> empty and exposing "Copy path" / "[ … ] 5 items" in innerText.
          // Switch any JSON Tree viewer inside the current turn to its "Code" view so raw JSON is readable.
          if (structured && typeof targetContainer.querySelectorAll === 'function') {
            const toggles = Array.from(targetContainer.querySelectorAll('button, [role="tab"], [role="button"], mat-button-toggle button'));
            const hasTreeTab = toggles.some((el) => /^tree$/i.test((el.innerText || el.textContent || '').trim()));
            if (hasTreeTab) {
              for (const el of toggles) {
                const label = (el.innerText || el.textContent || '').trim();
                const active = el.getAttribute?.('aria-selected') === 'true' || el.getAttribute?.('aria-pressed') === 'true';
                if (/^code$/i.test(label) && !active && typeof el.click === 'function') {
                  try { el.click(); } catch (_) {}
                }
              }
            }
          }

          // A status label and a structured response code block can be
          // siblings. Inspect the whole current turn after removing thoughts.
          const contentEl = structured ? targetContainer :
            targetContainer.querySelector('[data-model-response-turn-id]') ||
            targetContainer.querySelector('message-content') ||
            targetContainer.querySelector('.markdown') ||
            targetContainer.querySelector('.model-response-text') ||
            targetContainer;

          const clone = contentEl.cloneNode(true);
          const thoughtSelectors = [
            'model-thoughts',
            '.thoughts-container',
            '[data-testid="thinking-block"]',
            '[data-test-id="thoughts"]',
            '[data-test-id*="thought"]',
            '[data-testid*="thought"]'
          ];
          for (const sel of thoughtSelectors) {
            clone.querySelectorAll(sel).forEach((n) => {
              // Collapsed thought accordions show constant innerText ("Show thinking")
              // while textContent grows as Gemini Pro thinks — measure the larger of the two.
              const innerLen = (n.innerText || '').trim().length;
              const contentLen = (n.textContent || '').trim().length;
              thoughtsLength += Math.max(innerLen, contentLen);
              n.remove();
            });
          }
          const junkSelectors = [
            'button',
            'mat-icon',
            '.code-block-decoration',
            '.header-formatted-code',
            'source-footnote'
          ];
          for (const sel of junkSelectors) {
            clone.querySelectorAll(sel).forEach((n) => n.remove());
          }
          // Strip new-UI code-block header bars (e.g. "Plaintext / download / copy") so language labels don't glue to line [1]
          clone.querySelectorAll('[data-testid="code-block"]').forEach((cb) => {
            Array.from(cb.children).forEach((child) => {
              const content = 'pre, code, [data-testid="code-content"]';
              if (!child.matches(content) && !child.querySelector(content)) {
                child.remove();
              }
            });
          });

          extractedText = (clone.innerText || '').trim();
          if (structured && !/you stopped (?:this |the )?response/i.test(extractedText)) {
            const blocks = Array.from(clone.querySelectorAll('pre, code, [data-testid="code-content"]'))
              .filter(el => !el.parentElement?.closest('pre, code, [data-testid="code-content"]'))
              .map(el => (el.textContent || '').trim()).filter(text => text.startsWith('{') || text.startsWith('['));
            if (blocks.length === 1) extractedText = blocks[0];
          }
        }

        // Recheck the marked turn and its contents in the same DOM task as Stop.
        const hasReviewRowNow = /(?:"reviews"\s*:|(?:^|```(?:json)?\s*)\s*)\s*\[\s*\{\s*"[^"]+"\s*:/.test(extractedText || '');
        const canStopStalledReview = stopWithoutReviewRow && !hasReviewRowNow;
        if (
          (stopText !== null || canStopStalledReview) &&
          verifyTurn &&
          stopVisible &&
          !turnSettled &&
          !cancelled &&
          (canStopStalledReview || extractedText === stopText) &&
          stopBtn.matches(stopSelector)
        ) {
          stopBtn.click();
          return {stopRequested:true};
        }
        return {
          stopConfirmed: !stopVisible && (cancelled || /you stopped (?:this |the )?response/i.test(extractedText)),
          totalContainers: containers.length,
          isStopVisible,
          turnSettled,
          thoughtsLength,
          extractedText
        };
    }, initialCount, marker, reconnecting, this.googleAccountIndex, Boolean(options.expectReviewJson || options.expectSubtitleRows), stopIfUnchanged, stopIfNoReviewRow);

    const lostTurn = () => Object.assign(new Error(
      'Gemini disconnected. Could not verify the original response. Saved work retained.'
    ), {promptSubmitted:true});
    const captureSnapshot = async () => {
      if (this.page !== session) throw lostTurn();
      try {
        const snap = await readSnapshot(session, reconnects > 0 || repairStartedAt !== null);
        if (snap.differentTurn || this.page !== session) throw lostTurn();
        return snap;
      } catch (err) {
        if (!/CDP session is not open|Chrome tab connection closed/i.test(err?.message)) throw err;
        if (!sawNewResponse || !session.targetInfo?.id || !session.reconnectSameTarget) throw lostTurn();
      }
      const ownsTab = () => this.page === session && this.claimedTargetId === session.targetInfo.id &&
        claimedTabTargets.get(this.claimedTargetId) === this && !this.providerPause;
      while (reconnects < 3 && ownsTab()) {
        options.signal?.throwIfAborted();
        this.setStatus('busy', 'Reconnecting to original Gemini response (' + (++reconnects) + '/3)');
        let replacement;
        try {
          replacement = await session.reconnectSameTarget();
          options.signal?.throwIfAborted();
          if (!ownsTab()) throw lostTurn();
          const snap = await readSnapshot(replacement, true);
          options.signal?.throwIfAborted();
          if (!ownsTab() || snap.differentTurn) throw lostTurn();
          this.page = session = replacement;
          stableTicks = 0;
          this.setStatus('busy', 'Resumed Gemini response without resending prompt');
          return snap;
        } catch (error) {
          replacement?.close();
          options.signal?.throwIfAborted();
          if (error.promptSubmitted) throw error;
          if (reconnects < 3) await session.waitForTimeout(500 * reconnects);
        }
      }
      throw lostTurn();
    };

    // Keep polling with the same validation and cancellation rules during
    // overtime. Only recent changes may extend a non-review deadline.
    const idleMs = Number(options.reviewIdleMs) || 0;
    const shortStallMs = idleMs ? 0 : Math.max(0, Number(options.stallTimeoutMs) || 0);
    const longStallMs = shortStallMs ? Math.max(shortStallMs, 90000) : 0;
    const deadline = startTime + timeoutMs + (idleMs ? 0 : 90000);
    const hardDeadline = deadline + 90000;
    const idleFor = () => Date.now() - startTime - lastChangeSec * 1000;
    let stopRequestedAt = null;
    let stalledText = '';
    let lastSnapshot = null;
    let reviewTimedOutAtBudget = false;
    while (Date.now() < hardDeadline) {
      if (idleMs) {
        const hasSubstantiveThoughts = lastThoughtsLength > 20;
        const activelyThinking = hasSubstantiveThoughts && (Date.now() - lastThoughtsChangeMs) < idleMs;
        // If Gemini Web stays frozen on the static "Thinking..." label (<=20 thought chars, 0 output chars)
        // for 45s+, treat it as a zombie SPA stream so Stop + clean reload recovers quickly instead of waiting 180s+.
        const zombieThinkingStall =
          firstTextSec === null &&
          lastText.length === 0 &&
          !hasSubstantiveThoughts &&
          sawNewResponse &&
          Date.now() - startTime >= Math.min(firstRowBudget, 45000);
        const effectiveFirstRowBudget = activelyThinking ? timeoutMs : firstRowBudget;
        if (
          zombieThinkingStall ||
          (firstTextSec === null ? Date.now() >= startTime + effectiveFirstRowBudget : idleFor() >= idleMs)
        ) {
          reviewTimedOutAtBudget = firstTextSec === null;
          break;
        }
      } else if (Date.now() >= deadline &&
                 (!sawNewResponse || firstTextSec === null || idleFor() >= 30000)) {
        break;
      }
      if (options.signal?.aborted) {
        throw new Error('Operation cancelled by user');
      }
      const snapshot = await captureSnapshot();
      lastSnapshot = snapshot;
      if (shortStallMs && snapshot.totalContainers > initialCount) {
        repairStartedAt ??= Date.now();
      }
      if (snapshot.error) {
        if (/rate[ _-]?limit|too many requests|quota exceeded|reached (?:your|the) (?:daily )?limit/i.test(snapshot.error))
          this.pauseProvider('rate_limited');
        else if (/captcha|verify (?:you are|you're) human|unusual traffic/i.test(snapshot.error))
          this.pauseProvider('challenge_required');
        if (this.providerPause) throw new Error(this.lastError);
        throw new Error(`Gemini reported error: ${snapshot.error}`);
      }

      if (
        snapshot.totalContainers > initialCount ||
        (snapshot.extractedText && snapshot.extractedText !== lastText && snapshot.extractedText !== (options.preSendLastText || ''))
      ) {
        sawNewResponse = true;
      }

      reportProgress(sawNewResponse ? snapshot : {extractedText: ''});
      const waitingForStop = stopRequestedAt !== null &&
        (snapshot.isStopVisible || !hasSubtitleRow(snapshot.extractedText) || snapshot.extractedText === stalledText);
      if (stopRequestedAt !== null) {
        if (snapshot.stopConfirmed) {
          throw Object.assign(new Error('Gemini Web stream stalled, cancellation confirmed'), {
            stalled:true, stopConfirmed:true, retryable:true, promptSubmitted:true
          });
        }
        // A completed reply can win the race with Stop. Validate it as usual.
        if (waitingForStop && Date.now() - stopRequestedAt >= 5000) {
          throw Object.assign(new Error('Gemini Web stream stalled, cancellation uncertain'), {
            stalled:true, retryable:false, promptSubmitted:true
          });
        }
        if (waitingForStop) {
          await session.waitForTimeout(400);
          continue;
        }
      } else if (repairStartedAt !== null && snapshot.isStopVisible && !snapshot.turnSettled &&
                 (firstTextSec === null ? Date.now() - repairStartedAt >= shortStallMs : idleFor() >= longStallMs)) {
        options.signal?.throwIfAborted();
        const result = await readSnapshot(session, true, snapshot.extractedText);
        if (result.differentTurn || this.page !== session) throw lostTurn();
        if (result.error) throw Object.assign(new Error(result.error), {promptSubmitted:true});
        if (!result.stopRequested && result.extractedText === snapshot.extractedText && result.isStopVisible) {
          throw Object.assign(new Error('Gemini Web stream stalled, no verified Stop control'), {
            stalled:true, retryable:false, promptSubmitted:true
          });
        }
        if (result.stopRequested) {
          stopRequestedAt = Date.now();
          stalledText = snapshot.extractedText;
          this.setStatus('busy', 'Subtitle repair stalled, waiting for Gemini to confirm Stop');
        }
      }
      if (sawNewResponse && snapshot.extractedText) {
        if (onStreamUpdate && snapshot.extractedText !== lastText) {
          try {
            onStreamUpdate(snapshot.extractedText);
          } catch (_) {}
        }

        const incomplete = /\bTRANSLATION\s*:?\s*$/i.test(snapshot.extractedText) ||
          (snapshot.extractedText.match(/```/g) || []).length % 2 === 1;
        const stuckStopCompleteReview =
          Boolean(options.expectReviewJson) &&
          firstTextSec !== null &&
          snapshot.extractedText === lastText &&
          !incomplete &&
          idleFor() >= 15000 &&
          isCompleteReviewJson(snapshot.extractedText);
        if (snapshot.extractedText === lastText && (!snapshot.isStopVisible || stuckStopCompleteReview) && !incomplete) {
          stableTicks++;
          const lower = snapshot.extractedText.toLowerCase();
          const isKnownErrorText =
            lower.includes('i encountered an error') ||
            lower.includes('encountering an error') ||
            lower.includes('sorry, something went wrong') ||
            lower.includes('audio processing error') ||
            lower.includes("can't help with that") ||
            lower.includes('please try your request again') ||
            lower.includes('stopped this response') ||
            lower.includes('you stopped');
          const reviewStillUnsettled =
            Boolean(options.expectReviewJson) &&
            !isKnownErrorText &&
            !snapshot.turnSettled &&
            !isCompleteReviewJson(snapshot.extractedText);
          const requiredTicks = stuckStopCompleteReview
            ? 1
            : reviewStillUnsettled
            ? 6
            : snapshot.turnSettled
            ? 2
            : 3;
          if (stableTicks >= requiredTicks) {
            if (isKnownErrorText) {
              throw new Error(`Gemini returned error response: "${snapshot.extractedText.slice(0, 150)}"`);
            }
            return snapshot.extractedText;
          }
        } else {
          stableTicks = 0;
          lastText = snapshot.extractedText;
        }
      }

      await session.waitForTimeout(800);
    }

    // If complete review JSON actually arrived right before budget expiry, return it cleanly.
    if (
      options.expectReviewJson &&
      lastSnapshot &&
      lastSnapshot.extractedText &&
      isCompleteReviewJson(lastSnapshot.extractedText)
    ) {
      return lastSnapshot.extractedText;
    }

    // If a Gemini Pro review turn hung with zero review rows until budget expired and Stop is
    // still visible on the exact same turn, click Stop and confirm cancellation so the caller
    // can safely retry in a fresh chat instead of leaving a dead stream running.
    if (
      reviewTimedOutAtBudget &&
      options.expectReviewJson &&
      lastSnapshot &&
      lastSnapshot.isStopVisible &&
      !lastSnapshot.turnSettled &&
      !options.signal?.aborted
    ) {
      try {
        const stopRes = await readSnapshot(session, true, lastSnapshot.extractedText, true);
        if (stopRes && stopRes.stopRequested) {
          const stopWaitStart = Date.now();
          this.setStatus('busy', `${options.statusLabel || 'Gemini'} · stalled before first review row, confirming Stop`);
          while (Date.now() - stopWaitStart < 5000) {
            await session.waitForTimeout(400);
            const confirmSnap = await captureSnapshot();
            if (confirmSnap.stopConfirmed) {
              throw Object.assign(new Error('Gemini Web stream stalled, cancellation confirmed'), {
                stalled: true,
                stopConfirmed: true,
                retryable: true,
                promptSubmitted: true
              });
            }
          }
        }
      } catch (stopErr) {
        if (stopErr?.stalled && stopErr?.stopConfirmed) throw stopErr;
      }
    }

    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    const activity = firstTextSec === null ? 'no response data yet' : `last change ${elapsed - lastChangeSec}s ago`;
    throw new Error(`Timed out waiting for complete Gemini Web response (${waitState}, ${elapsed}s, ${lastText.length} chars, ${activity})`);
  }
}

// A disabled Send button is a pre-dispatch failure. Once a click or Enter
// reaches CDP, a slow UI is not proof that the server missed the request.
async function submitOnce(page, locate, prompt, options) {
  const draftMatches = focus => page.evaluate(({expected,focus}) => {
    const editor = document.querySelector('rich-textarea div.ql-editor[contenteditable="true"]') ||
      document.querySelector('div.ql-editor[contenteditable="true"],rich-textarea div[contenteditable="true"],div[role="textbox"][contenteditable="true"],textarea');
    const normalize = s => String(s || '').replace(/[\s\u200b]+/g,'');
    if (!editor || normalize(editor.value ?? editor.innerText) !== normalize(expected)) return false;
    if (focus) editor.focus();
    return true;
  }, {expected:prompt,focus});
  let button;
  for (let tick=0; tick<=30; tick++) {
    options.signal?.throwIfAborted();
    button = await locate();
    if (button.enabled || (!button.found && tick>=10)) break;
    if (tick<30) await page.waitForTimeout(400);
  }
  if ((button.found && !button.enabled) || !await draftMatches(!button.found))
    throw new Error('Gemini prompt remained unsent in editor. Send was disabled or the draft was incomplete.');
  options.signal?.throwIfAborted();
  options.submissionAttempted = true;
  if (button.enabled) await page.clickAt(button.x,button.y);
  else await page.pressEnter();
  for (let tick=0; tick<10; tick++) {
    await page.waitForTimeout(500);
    options.signal?.throwIfAborted();
    if (!await draftMatches(false)) return;
  }
  throw Object.assign(new Error('Gemini submission uncertain. Check the last chat before retrying.'),
    {promptSubmitted:true});
}

module.exports = {
  submitOnce,
  CdpPageSession,
  GeminiBrowserController,
  withChromePortLock,
  computePromptHash,
  maskEmailAddress,
  classifyAccountPlanFromDom,
  normalizeModelSlug,
  modelsExactlyMatch,
  isThinkingLevelItem,
  parsePickerMenuItems
};
