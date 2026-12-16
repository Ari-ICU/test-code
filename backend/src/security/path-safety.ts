import { BadRequestException, ForbiddenException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export function validateJobId(jobId: string): string {
  const cleaned = String(jobId || '').trim();
  if (!SAFE_ID_RE.test(cleaned)) {
    throw new BadRequestException('Invalid job ID format');
  }
  return cleaned;
}

export function validateAccountId(accountId: string): string {
  const cleaned = String(accountId || '').trim();
  if (!SAFE_ID_RE.test(cleaned)) {
    throw new BadRequestException('Invalid account ID format');
  }
  return cleaned;
}

export function validateSimpleFileName(rawName: string): string {
  const name = String(rawName || '').trim();
  if (!name || name.includes('\0') || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new BadRequestException('Invalid file name');
  }
  if (name.includes('..')) {
    throw new BadRequestException('Invalid file name');
  }
  return name;
}

function realpathOrNearestExisting(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch (_) {
    // Walk up until an existing ancestor is found, then join the remaining segments
    const trailing: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) break;
      trailing.unshift(path.basename(current));
      current = parent;
      try {
        const realParent = fs.realpathSync(current);
        return path.join(realParent, ...trailing);
      } catch (_) {}
    }
    return resolved;
  }
}

export function isPathInsideRoots(candidatePath: string, allowedRoots: string[]): boolean {
  if (!candidatePath || candidatePath.includes('\0')) return false;
  const realCandidate = realpathOrNearestExisting(candidatePath);
  for (const rawRoot of allowedRoots) {
    if (!rawRoot) continue;
    const realRoot = realpathOrNearestExisting(rawRoot);
    if (realCandidate === realRoot) return true;
    const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (realCandidate.startsWith(prefix)) return true;
  }
  return false;
}

export function assertSafePath(
  inputPath: string,
  allowedRoots: string[],
  options: { allowTilde?: boolean; label?: string } = {}
): string {
  const label = options.label || 'path';
  const raw = typeof inputPath === 'string' ? inputPath.trim() : '';
  if (!raw || raw.includes('\0')) {
    throw new BadRequestException(`Invalid ${label}`);
  }
  const expanded =
    options.allowTilde && raw.startsWith('~')
      ? path.join(os.homedir(), raw.slice(1).replace(/^\/+/, ''))
      : raw;
  const resolved = path.resolve(expanded);
  const realTarget = realpathOrNearestExisting(resolved);

  if (!isPathInsideRoots(realTarget, allowedRoots)) {
    throw new ForbiddenException(`Access to ${label} outside approved directories is not allowed`);
  }
  return realTarget;
}

export function getApprovedMediaRoots(rootDir: string): string[] {
  const home = os.homedir();
  const extra = (process.env.ALLOWED_MEDIA_DIRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [
    path.join(rootDir, 'data', 'uploads'),
    path.join(rootDir, 'data', 'outputs'),
    path.join(rootDir, 'data', 'temp'),
    path.join(rootDir, 'backend', 'data', 'jobs'),
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Movies'),
    path.join(home, 'Documents'),
    ...extra
  ];
}

export function getApprovedOutputRoots(rootDir: string): string[] {
  const home = os.homedir();
  const extra = (process.env.ALLOWED_OUTPUT_DIRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [
    path.join(rootDir, 'data', 'outputs'),
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Movies'),
    path.join(home, 'Documents'),
    ...extra
  ];
}

/**
 * Strip local filesystem paths, tokens, cookies, and stack traces from error messages
 * before sending them to clients.
 */
export function sanitizeErrorMessage(err: any, fallback = 'Request failed'): string {
  const raw = typeof err === 'string' ? err : err?.message ? String(err.message) : '';
  if (!raw) return fallback;
  let cleaned = raw
    .split('\n')[0]
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(?:token|api[_-]?key|cookie|secret|password)\s*[:=]\s*\S+/gi, '[REDACTED]')
    .replace(/\/Users\/[^\s:'")]+/g, '[local-path]')
    .replace(/\/home\/[^\s:'")]+/g, '[local-path]')
    .replace(/\/private\/var\/[^\s:'")]+/g, '[local-path]')
    .replace(/\/var\/[^\s:'")]+/g, '[local-path]')
    .replace(/\/tmp\/[^\s:'")]+/g, '[temp-path]')
    .replace(/[A-Za-z]:\\[^\s:'")]+/g, '[local-path]')
    .trim();

  if (!cleaned) return fallback;
  return cleaned.slice(0, 280);
}

/**
 * Return a client-safe copy of a Job object without exposing raw host disk paths.
 */
export function sanitizeJobForClient(job: any): any {
  if (!job || typeof job !== 'object') return job;
  const safeOutputs = job.outputs
    ? {
        srtUrl: job.outputs.srtUrl,
        finalSrtUrl: job.outputs.finalSrtUrl,
        srtStage: job.outputs.srtStage,
        muxedVideoUrl: job.outputs.muxedVideoUrl,
        muxedVideoName: job.outputs.muxedVideoName
      }
    : undefined;

  const safeMuxedFiles: Record<string, any> | undefined = job.muxedFiles
    ? Object.fromEntries(
        Object.entries(job.muxedFiles).map(([k, v]: [string, any]) => [
          k,
          v
            ? {
                fileName: v.fileName,
                format: v.format,
                burnSubtitles: v.burnSubtitles,
                cuesVersion: v.cuesVersion
              }
            : v
        ])
      )
    : undefined;

  const { filePath: _fp, sfxAudioPath: _sfx, ...rest } = job;
  return {
    ...rest,
    ...(safeOutputs ? { outputs: safeOutputs } : {}),
    ...(safeMuxedFiles ? { muxedFiles: safeMuxedFiles } : {})
  };
}
