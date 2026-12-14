import * as fs from 'fs';

export interface ParsedByteRange {
  start: number;
  end: number;
}

/**
 * Parse an RFC 7233 single byte range header (e.g., "bytes=0-1023", "bytes=1024-", "bytes=-500").
 * Returns null if the range is syntactically invalid or unsatisfiable for fileSize.
 */
export function parseByteRangeHeader(rangeHeader: string, fileSize: number): ParsedByteRange | null {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmed)) return null;

  const spec = trimmed.slice(6).trim();
  // Reject multi-range or empty spec
  if (!spec || spec.includes(',')) return null;

  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return null;

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (fileSize <= 0) return null;

  // Suffix byte range: bytes=-<suffixLength>
  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) return null;
    const suffixLen = Number(endStr);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return null;
    const clampedLen = Math.min(suffixLen, fileSize);
    return {
      start: fileSize - clampedLen,
      end: fileSize - 1
    };
  }

  // Normal or open-ended byte range: bytes=<start>-<end?>
  if (!/^\d+$/.test(startStr)) return null;
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) return null;

  if (endStr === '') {
    return { start, end: fileSize - 1 };
  }

  if (!/^\d+$/.test(endStr)) return null;
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) return null;

  return {
    start,
    end: Math.min(rawEnd, fileSize - 1)
  };
}

/**
 * Stream a local media file with full RFC 7233 Range support, zero full-file RAM buffering,
 * and deterministic stream cleanup on client disconnect / Cloudflare Tunnel cancellation.
 */
export async function streamMediaFileWithRange(
  req: any,
  res: any,
  filePath: string,
  contentType: string
): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      res.status(404).json({ error: 'Media file not found' });
      return;
    }
  } catch (_) {
    res.status(404).json({ error: 'Media file not found' });
    return;
  }

  const fileSize = stat.size;
  const rangeHeader = req.headers?.range;
  const isHead = String(req.method || 'GET').toUpperCase() === 'HEAD';

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  let start = 0;
  let end = fileSize > 0 ? fileSize - 1 : 0;
  let statusCode = 200;

  if (rangeHeader) {
    const parsed = parseByteRangeHeader(String(rangeHeader), fileSize);
    if (!parsed) {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      res.setHeader('Content-Length', '0');
      res.end();
      return;
    }
    start = parsed.start;
    end = parsed.end;
    statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
  }

  const chunkSize = fileSize === 0 ? 0 : end - start + 1;
  res.status(statusCode);
  res.setHeader('Content-Length', String(chunkSize));

  if (isHead || chunkSize === 0) {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath, {
    start,
    end,
    highWaterMark: 256 * 1024
  });

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    req.off?.('aborted', cleanup);
    req.off?.('close', onReqClose);
    res.off?.('close', cleanup);
    res.off?.('error', cleanup);
    if (!stream.destroyed) {
      stream.destroy();
    }
  };

  const onReqClose = () => {
    if (!res.writableEnded) {
      cleanup();
    }
  };

  req.on('aborted', cleanup);
  req.on('close', onReqClose);
  res.on('close', cleanup);
  res.on('error', () => {
    // Expected when browser seeks or Cloudflare Tunnel cancels an in-flight stream (code 0)
    cleanup();
  });

  stream.on('error', (err: any) => {
    cleanup();
    // Ignore benign abort/close errors
    const code = err?.code || '';
    if (code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ECONNRESET' || code === 'EPIPE') {
      return;
    }
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to stream media file' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  stream.on('end', () => {
    cleanup();
  });

  stream.pipe(res);
}
