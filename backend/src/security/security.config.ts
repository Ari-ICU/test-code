import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const DEFAULT_LOCAL_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3456',
  'http://127.0.0.1:3456'
];

export const SESSION_COOKIE_NAME = 'studio_session';
const SESSION_TOKEN_PREFIX = 'v2';

let cachedToken: string | null = null;
let cachedSessionSecret: string | null = null;

interface PersistedSessionState {
  version: number;
  revoked: Record<string, number>;
}

let sessionVersion = 1;
let sessionStateLoaded = false;
const activeSessions = new Map<string, { exp: number; createdAt: number }>();
const revokedSessions = new Map<string, number>();

function getTokenFilePath(): string {
  const rootDir = path.resolve(__dirname, '..', '..', '..');
  return path.join(rootDir, 'backend', 'data', '.studio_token');
}

function getSessionStatePath(): string {
  const rootDir = path.resolve(__dirname, '..', '..', '..');
  return path.join(rootDir, 'backend', 'data', '.session_state.json');
}

function pruneExpiredSessions(now = Date.now()): void {
  for (const [sid, meta] of activeSessions.entries()) {
    if (meta.exp <= now) activeSessions.delete(sid);
  }
  for (const [sid, exp] of revokedSessions.entries()) {
    if (exp <= now) revokedSessions.delete(sid);
  }
}

function ensureSessionStateLoaded(): void {
  if (sessionStateLoaded) return;
  sessionStateLoaded = true;
  if (process.env.STUDIO_PERSIST_SESSIONS === 'false') return;
  const statePath = getSessionStatePath();
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<PersistedSessionState>;
      if (Number.isInteger(parsed.version) && (parsed.version as number) >= 1) {
        sessionVersion = parsed.version as number;
      }
      if (parsed.revoked && typeof parsed.revoked === 'object') {
        const now = Date.now();
        for (const [sid, exp] of Object.entries(parsed.revoked)) {
          if (typeof exp === 'number' && Number.isFinite(exp) && exp > now) {
            revokedSessions.set(sid, exp);
          }
        }
      }
    }
  } catch (_) {}
}

function persistSessionState(): void {
  if (process.env.STUDIO_PERSIST_SESSIONS === 'false') return;
  pruneExpiredSessions();
  const statePath = getSessionStatePath();
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const payload: PersistedSessionState = {
      version: sessionVersion,
      revoked: Object.fromEntries(revokedSessions.entries())
    };
    const tmpPath = `${statePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, statePath);
  } catch (_) {}
}

/**
 * Resolve or generate the Studio API authentication token.
 * Priority:
 *  1. process.env.STUDIO_AUTH_TOKEN or process.env.API_AUTH_TOKEN
 *  2. Persisted token in backend/data/.studio_token (0600 permissions)
 *  3. Newly generated 32-byte random hex token
 */
export function getStudioAuthToken(): string {
  const envToken = (process.env.STUDIO_AUTH_TOKEN || process.env.API_AUTH_TOKEN || '').trim();
  if (envToken) {
    return envToken;
  }
  if (cachedToken) {
    return cachedToken;
  }
  const tokenPath = getTokenFilePath();
  try {
    if (fs.existsSync(tokenPath)) {
      const saved = fs.readFileSync(tokenPath, 'utf8').trim();
      if (saved.length >= 16) {
        cachedToken = saved;
        return cachedToken;
      }
    }
  } catch (_) {}

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (_) {}
  cachedToken = generated;
  return cachedToken;
}

export function resetCachedAuthConfig(): void {
  cachedToken = null;
  cachedSessionSecret = null;
  sessionVersion = 1;
  sessionStateLoaded = true;
  activeSessions.clear();
  revokedSessions.clear();
}

function getSessionSecret(): string {
  if (!cachedSessionSecret) {
    cachedSessionSecret = crypto
      .createHash('sha256')
      .update(`donghua-studio-session:${getStudioAuthToken()}`)
      .digest('hex');
  }
  return cachedSessionSecret;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

interface ParsedSessionToken {
  sid: string;
  version: number;
  exp: number;
  payload: string;
  sig: string;
}

function parseSignedSessionToken(cookieVal: string | undefined | null): ParsedSessionToken | null {
  if (!cookieVal || typeof cookieVal !== 'string') return null;
  const parts = cookieVal.split('.');
  if (parts.length !== 5 || parts[0] !== SESSION_TOKEN_PREFIX) return null;
  const [, sid, verStr, expStr, sig] = parts;
  if (!/^[a-f0-9]{16,64}$/i.test(sid)) return null;
  if (!/^[a-f0-9]{64}$/i.test(sig)) return null;
  const version = Number(verStr);
  const exp = Number(expStr);
  if (!Number.isInteger(version) || version < 1) return null;
  if (!Number.isFinite(exp) || exp <= 0) return null;
  return {
    sid,
    version,
    exp,
    payload: `${SESSION_TOKEN_PREFIX}.${sid}.${version}.${exp}`,
    sig
  };
}

/**
 * Create a signed, revocable, time-limited session cookie value:
 * `v2.<sid>.<version>.<expMs>.<hmacHex>`
 */
export function createSignedSessionValue(ttlMs = 7 * 24 * 60 * 60 * 1000): string {
  ensureSessionStateLoaded();
  pruneExpiredSessions();
  const sid = crypto.randomBytes(16).toString('hex');
  const exp = Date.now() + ttlMs;
  const payload = `${SESSION_TOKEN_PREFIX}.${sid}.${sessionVersion}.${exp}`;
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
  activeSessions.set(sid, { exp, createdAt: Date.now() });
  return `${payload}.${sig}`;
}

export function verifySignedSessionValue(cookieVal: string | undefined | null): boolean {
  ensureSessionStateLoaded();
  const parsed = parseSignedSessionToken(cookieVal);
  if (!parsed) return false;
  const now = Date.now();
  if (parsed.exp <= now) return false;
  if (parsed.version !== sessionVersion) return false;
  if (revokedSessions.has(parsed.sid)) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(parsed.payload)
    .digest('hex');
  if (!timingSafeEqualStr(parsed.sig, expectedSig)) return false;

  return true;
}

/**
 * Revoke a specific session token on the server so it can never be reused after logout.
 */
export function revokeSessionValue(cookieVal: string | undefined | null): boolean {
  ensureSessionStateLoaded();
  const parsed = parseSignedSessionToken(cookieVal);
  if (!parsed) return false;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(parsed.payload)
    .digest('hex');
  if (!timingSafeEqualStr(parsed.sig, expectedSig)) return false;

  activeSessions.delete(parsed.sid);
  revokedSessions.set(parsed.sid, Math.max(parsed.exp, Date.now() + 60_000));
  persistSessionState();
  return true;
}

/**
 * Invalidate all currently active sessions globally by incrementing the server session version.
 */
export function revokeAllSessions(): number {
  ensureSessionStateLoaded();
  sessionVersion += 1;
  activeSessions.clear();
  revokedSessions.clear();
  persistSessionState();
  return sessionVersion;
}

export function getCurrentSessionVersion(): number {
  ensureSessionStateLoaded();
  return sessionVersion;
}

export function isSecureRequest(req: any): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (req?.secure) return true;
  const xfp = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (xfp === 'https') return true;
  const cfVisitor = String(req?.headers?.['cf-visitor'] || '').toLowerCase();
  if (cfVisitor.includes('"scheme":"https"') || cfVisitor.includes('https')) return true;
  return false;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch (_) {
        out[key] = val;
      }
    }
  }
  return out;
}

export function getAllowedOrigins(): string[] {
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const combined = new Set([...DEFAULT_LOCAL_ORIGINS, ...extra]);
  return Array.from(combined);
}

export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // Non-browser / same-origin requests without Origin header
  const normalized = String(origin).trim().replace(/\/+$/, '');
  if (!normalized || normalized === 'null') return false;
  return getAllowedOrigins().includes(normalized);
}

function isLoopbackIp(ip: string): boolean {
  const cleaned = String(ip || '').trim().toLowerCase();
  return cleaned === '127.0.0.1' || cleaned === '::1' || cleaned === '::ffff:127.0.0.1';
}

/**
 * Check whether the immediate TCP peer is an explicitly trusted reverse proxy
 * (e.g., local cloudflared daemon when TRUST_PROXY=true, or TRUSTED_PROXY_IPS).
 */
export function isTrustedProxyConnection(req: any): boolean {
  const remoteAddr = String(req?.socket?.remoteAddress || req?.ip || '').trim();
  const extraProxies = (process.env.TRUSTED_PROXY_IPS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (extraProxies.includes(remoteAddr)) {
    return true;
  }
  if (process.env.TRUST_PROXY === 'true' && isLoopbackIp(remoteAddr)) {
    return true;
  }
  return false;
}

/**
 * Determine whether a request came directly from the local machine (loopback)
 * and NOT through Cloudflare Tunnel or another remote proxy.
 */
export function isDirectLoopbackRequest(req: any): boolean {
  if (!req) return false;
  const headers = req.headers || {};
  // Any Cloudflare Tunnel header immediately marks the request as remote
  if (headers['cf-connecting-ip'] || headers['cf-ray'] || headers['cf-visitor']) {
    return false;
  }
  const remoteAddr = String(req.socket?.remoteAddress || req.ip || '').trim();
  if (!isLoopbackIp(remoteAddr)) return false;

  // Allow Next.js local dev rewrite proxy (loopback -> loopback), but reject any non-loopback forwarded IP
  if (headers['x-forwarded-for']) {
    const hops = String(headers['x-forwarded-for'])
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.length === 0 || hops.some((ip) => !isLoopbackIp(ip))) {
      return false;
    }
  }
  if (headers['x-real-ip'] && !isLoopbackIp(String(headers['x-real-ip']))) {
    return false;
  }
  if (headers['forwarded']) {
    return false;
  }

  const host = String(headers.host || '').split(':')[0].toLowerCase();
  if (host && host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') {
    return false;
  }
  return true;
}

export function isLocalAuthBypassAllowed(req: any): boolean {
  if (process.env.STUDIO_REQUIRE_AUTH_LOCAL === 'true') return false;
  if (process.env.NODE_ENV === 'production') return false;
  return isDirectLoopbackRequest(req);
}

/**
 * Extract API token strictly from HTTP headers (Authorization: Bearer or X-API-Key).
 * Query-string tokens (?token=...) are intentionally NOT accepted to prevent secret leakage
 * in browser history, Referer headers, and proxy/Cloudflare logs.
 */
export function extractRequestToken(req: any): string | null {
  const headers = req?.headers || {};
  const authHeader = String(headers.authorization || '');
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t) return t;
  }
  const apiKey = String(headers['x-api-key'] || headers['x-studio-token'] || '').trim();
  if (apiKey) return apiKey;
  return null;
}

export function isRequestAuthenticated(req: any): boolean {
  if (isLocalAuthBypassAllowed(req)) {
    return true;
  }
  const expectedToken = getStudioAuthToken();
  const presentedToken = extractRequestToken(req);
  if (presentedToken && timingSafeEqualStr(presentedToken, expectedToken)) {
    return true;
  }
  const cookies = parseCookies(req?.headers?.cookie);
  if (verifySignedSessionValue(cookies[SESSION_COOKIE_NAME])) {
    return true;
  }
  return false;
}
