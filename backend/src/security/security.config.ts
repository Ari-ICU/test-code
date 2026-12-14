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

let cachedToken: string | null = null;
let cachedSessionSecret: string | null = null;

function getTokenFilePath(): string {
  const rootDir = path.resolve(__dirname, '..', '..', '..');
  return path.join(rootDir, 'backend', 'data', '.studio_token');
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

/**
 * Create a signed, time-limited session cookie value: `<expMs>.<hmacHex>`
 */
export function createSignedSessionValue(ttlMs = 7 * 24 * 60 * 60 * 1000): string {
  const exp = Date.now() + ttlMs;
  const payload = String(exp);
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySignedSessionValue(cookieVal: string | undefined | null): boolean {
  if (!cookieVal || typeof cookieVal !== 'string') return false;
  const dot = cookieVal.indexOf('.');
  if (dot <= 0) return false;
  const payload = cookieVal.slice(0, dot);
  const sig = cookieVal.slice(dot + 1);
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
  return timingSafeEqualStr(sig, expectedSig);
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
