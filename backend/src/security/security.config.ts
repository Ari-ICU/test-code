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

export class SessionPersistenceError extends Error {
  public readonly code: string;

  constructor(message: string, code = 'SESSION_PERSISTENCE_ERROR') {
    super(message);
    this.name = 'SessionPersistenceError';
    this.code = code;
  }
}

let sessionVersion = 1;
let sessionStateLoaded = false;
let sessionStateLoadError: string | null = null;
const activeSessions = new Map<string, { exp: number; createdAt: number }>();
const revokedSessions = new Map<string, number>();

function logSessionSecurityEvent(
  level: 'warn' | 'error',
  event: string,
  details: Record<string, string | number | boolean>
): void {
  // Structured log strictly excluding tokens, session IDs, secrets, and host filesystem paths
  const payload = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    component: 'security.session',
    event,
    ...details
  });
  if (level === 'error') {
    console.error(payload);
  } else {
    console.warn(payload);
  }
}

function getTokenFilePath(): string {
  const rootDir = path.resolve(__dirname, '..', '..', '..');
  return path.join(rootDir, 'backend', 'data', '.studio_token');
}

function getSessionStatePath(): string {
  const custom = (process.env.STUDIO_SESSION_STATE_PATH || '').trim();
  if (custom) {
    return path.resolve(custom);
  }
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

function parsePersistedSessionState(raw: string): PersistedSessionState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    throw new SessionPersistenceError('Session revocation state file contains invalid JSON', 'SESSION_STATE_CORRUPT_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SessionPersistenceError('Session revocation state must be a JSON object', 'SESSION_STATE_INVALID_SCHEMA');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.version !== 'number' || !Number.isInteger(obj.version) || obj.version < 1) {
    throw new SessionPersistenceError('Session revocation state has invalid version', 'SESSION_STATE_INVALID_VERSION');
  }
  if (!obj.revoked || typeof obj.revoked !== 'object' || Array.isArray(obj.revoked)) {
    throw new SessionPersistenceError('Session revocation state has invalid revoked map', 'SESSION_STATE_INVALID_REVOKED');
  }
  const validatedRevoked: Record<string, number> = {};
  for (const [sid, exp] of Object.entries(obj.revoked as Record<string, unknown>)) {
    if (typeof sid !== 'string' || !/^[a-f0-9]{16,64}$/i.test(sid)) {
      throw new SessionPersistenceError('Session revocation state has malformed session key', 'SESSION_STATE_INVALID_ENTRY');
    }
    if (typeof exp !== 'number' || !Number.isFinite(exp)) {
      throw new SessionPersistenceError('Session revocation state has non-numeric expiry', 'SESSION_STATE_INVALID_ENTRY');
    }
    validatedRevoked[sid] = exp;
  }
  return {
    version: obj.version,
    revoked: validatedRevoked
  };
}

function ensureSessionStateLoaded(): void {
  if (sessionStateLoaded) return;
  sessionStateLoaded = true;
  sessionStateLoadError = null;
  if (process.env.STUDIO_PERSIST_SESSIONS === 'false') return;
  const statePath = getSessionStatePath();
  let raw: string;
  try {
    raw = fs.readFileSync(statePath, 'utf8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      // Clean initial startup with no prior revocation state file
      return;
    }
    const errCode = typeof err?.code === 'string' ? err.code : 'READ_ERROR';
    sessionStateLoadError = `Unable to read persisted session state (${errCode})`;
    logSessionSecurityEvent('error', 'session_state_load_failed', {
      code: errCode,
      failClosed: true
    });
    return;
  }

  try {
    const validated = parsePersistedSessionState(raw);
    sessionVersion = validated.version;
    revokedSessions.clear();
    const now = Date.now();
    for (const [sid, exp] of Object.entries(validated.revoked)) {
      if (exp > now) {
        revokedSessions.set(sid, exp);
      }
    }
  } catch (err: any) {
    const errCode = err instanceof SessionPersistenceError ? err.code : 'CORRUPT_STATE';
    sessionStateLoadError = `Persisted session state is corrupted (${errCode})`;
    logSessionSecurityEvent('error', 'session_state_load_failed', {
      code: errCode,
      failClosed: true
    });
  }
}

function persistSessionState(): void {
  if (process.env.STUDIO_PERSIST_SESSIONS === 'false') return;
  pruneExpiredSessions();
  const statePath = getSessionStatePath();
  const tmpPath = `${statePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let fd: number | null = null;
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const payload: PersistedSessionState = {
      version: sessionVersion,
      revoked: Object.fromEntries(revokedSessions.entries())
    };
    const serialized = JSON.stringify(payload);
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, statePath);
  } catch (err: any) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (_) {}
    const errCode = typeof err?.code === 'string' ? err.code : 'PERSIST_ERROR';
    logSessionSecurityEvent('error', 'session_state_persist_failed', {
      code: errCode
    });
    throw new SessionPersistenceError(
      `Failed to persist session revocation state (${errCode})`,
      'SESSION_PERSISTENCE_FAILED'
    );
  }
}

export function getSessionStateHealth(): { healthy: boolean; error: string | null } {
  ensureSessionStateLoaded();
  return {
    healthy: sessionStateLoadError === null,
    error: sessionStateLoadError
  };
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

export function resetCachedAuthConfig(options: { reloadFromDisk?: boolean } = {}): void {
  cachedToken = null;
  cachedSessionSecret = null;
  sessionVersion = 1;
  sessionStateLoaded = !options.reloadFromDisk;
  sessionStateLoadError = null;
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
  if (sessionStateLoadError) {
    throw new SessionPersistenceError(
      'Cannot issue session while persisted revocation state is unhealthy',
      'SESSION_STATE_UNHEALTHY'
    );
  }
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
  // Fail closed when persisted revocation state could not be loaded safely
  if (sessionStateLoadError) return false;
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
 * Throws SessionPersistenceError if revocation state cannot be durably persisted.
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
  if (sessionStateLoadError) {
    throw new SessionPersistenceError(
      'Cannot persist session revocation while existing session state is corrupted',
      'SESSION_STATE_UNHEALTHY'
    );
  }
  persistSessionState();
  return true;
}

/**
 * Invalidate all currently active sessions globally by incrementing the server session version.
 * Throws SessionPersistenceError if the updated session version cannot be durably persisted.
 */
export function revokeAllSessions(): number {
  ensureSessionStateLoaded();
  if (sessionStateLoadError) {
    throw new SessionPersistenceError(
      'Cannot rotate session version while existing session state is corrupted',
      'SESSION_STATE_UNHEALTHY'
    );
  }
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
