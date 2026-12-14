import * as fs from 'fs';
import * as path from 'path';
import {
  isOriginAllowed,
  isRequestAuthenticated,
  isTrustedProxyConnection
} from './security.config';
import { assertSafePath } from './path-safety';

interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

export function resetRateLimitsForTest(): void {
  rateBuckets.clear();
}

function getClientIp(req: any): string {
  // Only trust forwarded client IP headers when the TCP peer is an explicitly trusted proxy
  if (isTrustedProxyConnection(req)) {
    const cfIp = String(req?.headers?.['cf-connecting-ip'] || '').trim();
    if (cfIp) return cfIp;
    const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return String(req?.socket?.remoteAddress || req?.ip || 'unknown');
}

function checkRateLimit(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
    };
  }
  // Prevent unbounded memory growth
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now >= v.resetAt) rateBuckets.delete(k);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

const PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/logout'
]);

const OUTPUT_MIME: Record<string, string> = {
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

export function createSecurityMiddleware() {
  return (req: any, res: any, next: any) => {
    // Baseline security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    // Enforce trusted CORS origins strictly
    const origin = req.headers?.origin;
    if (origin) {
      if (!isOriginAllowed(origin)) {
        return res.status(403).json({
          statusCode: 403,
          error: 'Forbidden',
          message: 'Origin not allowed'
        });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-API-Key, X-Studio-Token, Range'
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Length, Content-Range, Accept-Ranges, Content-Disposition'
      );
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }

    const urlPath = String(req.path || req.url || '').split('?')[0];

    // Rate limiting (configurable, disabled only if STUDIO_DISABLE_RATE_LIMIT=true)
    if (process.env.STUDIO_DISABLE_RATE_LIMIT !== 'true') {
      const ip = getClientIp(req);
      let limit = 600;
      let bucketName = 'general';
      let windowMs = 60_000;

      if (urlPath === '/api/auth/login') {
        limit = 20;
        bucketName = 'auth_login';
        windowMs = 60_000;
      } else if (
        urlPath.startsWith('/v1/') ||
        urlPath.startsWith('/v1beta/') ||
        urlPath.startsWith('/api/browser/') ||
        urlPath.startsWith('/api/accounts/')
      ) {
        limit = 120;
        bucketName = 'sensitive_api';
      } else if (urlPath.includes('/video-stream') || urlPath.includes('/sfx-audio')) {
        // Browsers issue many Range requests during seeking; allow generous bursts
        limit = 1200;
        bucketName = 'media_stream';
      }

      const rl = checkRateLimit(`${bucketName}:${ip}`, limit, windowMs);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        return res.status(429).json({
          statusCode: 429,
          error: 'Too Many Requests',
          message: 'Rate limit exceeded. Please try again shortly.'
        });
      }
    }

    // Public endpoints
    if (PUBLIC_PATHS.has(urlPath)) {
      return next();
    }

    // Protect all API, router, and output routes
    const isProtectedRoute =
      urlPath.startsWith('/api/') ||
      urlPath.startsWith('/v1/') ||
      urlPath.startsWith('/v1beta/') ||
      urlPath.startsWith('/outputs/') ||
      urlPath === '/outputs';

    if (isProtectedRoute && !isRequestAuthenticated(req)) {
      return res.status(401).json({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Authentication required'
      });
    }

    return next();
  };
}

/**
 * Authenticated, traversal-safe static handler for /outputs/*
 */
export function createProtectedOutputsHandler(outputsDir: string) {
  return (req: any, res: any) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const rawRel = String(req.path || '/').replace(/^\/+/, '');
    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch (_) {
      return res.status(400).json({ error: 'Invalid path encoding' });
    }

    if (!decodedRel || decodedRel.includes('\0') || decodedRel.includes('..')) {
      return res.status(400).json({ error: 'Invalid output file path' });
    }

    let safePath: string;
    try {
      safePath = assertSafePath(path.join(outputsDir, decodedRel), [outputsDir], {
        label: 'output file'
      });
    } catch (err: any) {
      const status = typeof err?.getStatus === 'function' ? err.getStatus() : 403;
      return res.status(status).json({ error: 'Access denied' });
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(safePath);
      if (!stat.isFile()) {
        return res.status(404).json({ error: 'Output file not found' });
      }
    } catch (_) {
      return res.status(404).json({ error: 'Output file not found' });
    }

    const ext = path.extname(safePath).toLowerCase();
    const contentType = OUTPUT_MIME[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'HEAD') {
      return res.status(200).end();
    }

    const stream = fs.createReadStream(safePath);
    const cleanup = () => {
      if (!stream.destroyed) stream.destroy();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    stream.on('error', () => {
      cleanup();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to read output file' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
    stream.pipe(res);
  };
}
