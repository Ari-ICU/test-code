const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Transform } = require('stream');

const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const DEFAULT_MAX_CONCURRENT_UPLOADS = 2;
const DEFAULT_MIN_FREE_DISK_BYTES = 512 * 1024 * 1024; // 512 MB

let activeUploadCount = 0;

class UploadError extends Error {
  constructor(statusCode, message, code = 'UPLOAD_ERROR') {
    super(message);
    this.name = 'UploadError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function parsePositiveIntEnv(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function getUploadConfig(overrides = {}) {
  const maxUploadBytes =
    overrides.maxUploadBytes !== undefined
      ? Number(overrides.maxUploadBytes)
      : parsePositiveIntEnv(process.env.MAX_UPLOAD_BYTES, DEFAULT_MAX_UPLOAD_BYTES);
  const maxConcurrentUploads =
    overrides.maxConcurrentUploads !== undefined
      ? Number(overrides.maxConcurrentUploads)
      : Math.max(1, parsePositiveIntEnv(process.env.MAX_CONCURRENT_UPLOADS, DEFAULT_MAX_CONCURRENT_UPLOADS));
  const minFreeDiskBytes =
    overrides.minFreeDiskBytes !== undefined
      ? Number(overrides.minFreeDiskBytes)
      : parsePositiveIntEnv(process.env.MIN_FREE_DISK_BYTES, DEFAULT_MIN_FREE_DISK_BYTES);
  return {
    maxUploadBytes: Number.isFinite(maxUploadBytes) && maxUploadBytes > 0 ? maxUploadBytes : DEFAULT_MAX_UPLOAD_BYTES,
    maxConcurrentUploads: Number.isFinite(maxConcurrentUploads) && maxConcurrentUploads >= 1 ? maxConcurrentUploads : DEFAULT_MAX_CONCURRENT_UPLOADS,
    minFreeDiskBytes: Number.isFinite(minFreeDiskBytes) && minFreeDiskBytes >= 0 ? minFreeDiskBytes : DEFAULT_MIN_FREE_DISK_BYTES
  };
}

function getActiveUploadCount() {
  return activeUploadCount;
}

function resetUploadLimiterForTest() {
  activeUploadCount = 0;
}

function checkAvailableDiskSpace(targetDir, requiredBytes) {
  if (!requiredBytes || requiredBytes <= 0) return;
  if (typeof fs.statfsSync !== 'function') return;
  let statfs;
  try {
    statfs = fs.statfsSync(targetDir);
  } catch (_) {
    return;
  }
  const availableBytes = Number(statfs.bavail) * Number(statfs.bsize);
  if (Number.isFinite(availableBytes) && availableBytes < requiredBytes) {
    throw new UploadError(
      507,
      'Insufficient disk space available to accept this upload',
      'INSUFFICIENT_DISK_SPACE'
    );
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Stream raw file upload directly to disk with configurable size limits,
 * concurrency throttling, disk-space protection, collision-free temp files,
 * atomic rename on completion, and guaranteed cleanup on abort or error.
 */
function streamUploadToDisk(req, uploadsDir, originalName, options = {}) {
  return new Promise((resolve, reject) => {
    const config = getUploadConfig(options);

    // 1. Concurrency guard
    if (activeUploadCount >= config.maxConcurrentUploads) {
      return reject(
        new UploadError(
          429,
          `Too many concurrent uploads (limit: ${config.maxConcurrentUploads}). Please wait and try again.`,
          'TOO_MANY_CONCURRENT_UPLOADS'
        )
      );
    }

    // 2. Validate Content-Length header when provided
    const rawContentLength = req?.headers?.['content-length'];
    let declaredLength = null;
    if (rawContentLength !== undefined && rawContentLength !== '') {
      const parsedLen = Number(rawContentLength);
      if (!Number.isFinite(parsedLen) || parsedLen < 0) {
        return reject(new UploadError(400, 'Invalid Content-Length header', 'INVALID_CONTENT_LENGTH'));
      }
      declaredLength = Math.floor(parsedLen);
      if (declaredLength > config.maxUploadBytes) {
        return reject(
          new UploadError(
            413,
            `Upload exceeds maximum allowed size (${config.maxUploadBytes} bytes)`,
            'PAYLOAD_TOO_LARGE'
          )
        );
      }
    }

    // 3. Ensure target directory exists and verify available disk space
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
      const requiredBytes = config.minFreeDiskBytes + (declaredLength || 0);
      checkAvailableDiskSpace(uploadsDir, requiredBytes);
    } catch (err) {
      return reject(err);
    }

    // 4. Collision-free temporary and final filenames
    const baseOriginal = path.basename(String(originalName || 'video.mp4'));
    const safeName = (baseOriginal.replace(/[^a-zA-Z0-9._-]/g, '_') || 'video.mp4').slice(0, 140);
    const uniqueSuffix = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
    const tempPath = path.join(uploadsDir, `.tmp_${uniqueSuffix}_${safeName}.part`);
    const finalPath = path.join(uploadsDir, `${uniqueSuffix}_${safeName}`);

    activeUploadCount += 1;
    let settled = false;
    let reqEnded = false;
    let bytesWritten = 0;

    const cleanupTempFile = () => {
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch (_) {}
    };

    let fd;
    try {
      fd = fs.openSync(tempPath, 'wx', 0o600);
    } catch (err) {
      activeUploadCount = Math.max(0, activeUploadCount - 1);
      return reject(err);
    }
    const writeStream = fs.createWriteStream(tempPath, { fd, autoClose: true });

    const cleanupListeners = () => {
      try { req.off?.('end', onReqEnd); } catch (_) {}
      try { req.off?.('aborted', onReqAborted); } catch (_) {}
      try { req.off?.('close', onReqClose); } catch (_) {}
      try { req.off?.('timeout', onTimeout); } catch (_) {}
      try { req.off?.('error', onReqError); } catch (_) {}
      try { req.socket?.off?.('close', onSocketClose); } catch (_) {}
      try { req.socket?.off?.('timeout', onTimeout); } catch (_) {}
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      activeUploadCount = Math.max(0, activeUploadCount - 1);
      cleanupListeners();
      try {
        req.unpipe(byteLimiter);
      } catch (_) {}
      try {
        byteLimiter.unpipe(writeStream);
      } catch (_) {}
      try {
        byteLimiter.destroy();
      } catch (_) {}
      writeStream.once('close', cleanupTempFile);
      try {
        writeStream.destroy();
      } catch (_) {}
      cleanupTempFile();
      reject(err);
    };

    const byteLimiter = new Transform({
      transform(chunk, _encoding, callback) {
        if (settled) return callback();
        bytesWritten += chunk.length;
        if (bytesWritten > config.maxUploadBytes) {
          const limitErr = new UploadError(
            413,
            `Upload exceeded maximum allowed size (${config.maxUploadBytes} bytes)`,
            'PAYLOAD_TOO_LARGE'
          );
          fail(limitErr);
          return callback();
        }
        callback(null, chunk);
      }
    });

    const onReqEnd = () => {
      if (!req.aborted && req.complete !== false) {
        reqEnded = true;
      }
    };

    const onReqAborted = () => {
      fail(new UploadError(499, 'Upload aborted by client', 'UPLOAD_ABORTED'));
    };

    const onReqClose = () => {
      if (!settled && (!reqEnded || req.aborted || req.complete === false)) {
        fail(new UploadError(499, 'Client disconnected before upload completed', 'UPLOAD_ABORTED'));
      }
    };

    const onSocketClose = () => {
      if (!settled && (!reqEnded || req.aborted || req.complete === false)) {
        fail(new UploadError(499, 'Socket closed before upload completed', 'UPLOAD_ABORTED'));
      }
    };

    const onTimeout = () => {
      if (!settled) {
        fail(
          new UploadError(
            408,
            'Upload timed out due to inactivity or exceeding maximum duration',
            'UPLOAD_TIMEOUT'
          )
        );
      }
    };

    const onReqError = (err) => {
      fail(err instanceof UploadError ? err : new UploadError(400, err?.message || 'Upload stream error', 'UPLOAD_STREAM_ERROR'));
    };

    req.on('end', onReqEnd);
    req.on('aborted', onReqAborted);
    req.on('close', onReqClose);
    req.on('timeout', onTimeout);
    req.on('error', onReqError);

    if (req.socket) {
      req.socket.once('close', onSocketClose);
      req.socket.once('timeout', onTimeout);
    }

    byteLimiter.on('error', (err) => {
      fail(err);
    });

    writeStream.on('error', (err) => {
      fail(err);
    });

    writeStream.on('finish', () => {
      if (settled) {
        cleanupTempFile();
        return;
      }
      if (
        !reqEnded ||
        req.aborted ||
        req.complete === false ||
        (declaredLength !== null && bytesWritten !== declaredLength)
      ) {
        fail(new UploadError(499, 'Upload did not complete cleanly', 'UPLOAD_INCOMPLETE'));
        return;
      }
      try {
        if (config.minFreeDiskBytes > 0) {
          checkAvailableDiskSpace(uploadsDir, config.minFreeDiskBytes);
        }
        fs.renameSync(tempPath, finalPath);
      } catch (err) {
        fail(err);
        return;
      }
      settled = true;
      cleanupListeners();
      activeUploadCount = Math.max(0, activeUploadCount - 1);
      resolve({
        originalname: baseOriginal,
        fileName: baseOriginal,
        savedName: path.basename(finalPath),
        path: finalPath,
        size: bytesWritten
      });
    });

    req.pipe(byteLimiter).pipe(writeStream);
  });
}

/**
 * Search explicitly approved local directories for a file matching the exact
 * fileName and fileSize. Strictly rejects symlinks escaping approved roots.
 */
function findMatchingLocalFile(fileName, fileSize, allowedRoots) {
  if (!fileName || typeof fileName !== 'string') return null;
  if (
    fileName.includes('\0') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    fileName.startsWith('.')
  ) {
    return null;
  }
  const home = os.homedir();
  const searchRoots =
    Array.isArray(allowedRoots) && allowedRoots.length > 0
      ? allowedRoots
      : [
          path.join(home, 'Downloads'),
          path.join(home, 'Desktop'),
          path.join(home, 'Movies'),
          path.join(home, 'Documents')
        ];

  const isInsideRoot = (candidate, root) => {
    try {
      const realCand = fs.realpathSync(candidate);
      const realRoot = fs.realpathSync(root);
      const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
      return realCand === realRoot || realCand.startsWith(prefix);
    } catch (_) {
      return false;
    }
  };

  // 1. Direct candidate check without needing readdir permissions on parent directory!
  for (const root of searchRoots) {
    const directPath = path.join(root, fileName);
    try {
      if (fs.existsSync(directPath) && isInsideRoot(directPath, root)) {
        const stat = fs.statSync(directPath);
        if (stat.isFile() && (!fileSize || stat.size === Number(fileSize))) {
          return fs.realpathSync(directPath);
        }
      }
    } catch (_) {}
  }

  function scanDir(dir, root, depth = 0) {
    if (depth > 2) return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return null;
    }

    // Check direct file match first (never follow symlinks outside approved root)
    for (const entry of entries) {
      if (entry.name === fileName && (entry.isFile() || entry.isSymbolicLink())) {
        const fullPath = path.join(dir, entry.name);
        try {
          if (!isInsideRoot(fullPath, root)) continue;
          const stat = fs.statSync(fullPath);
          if (stat.isFile() && (!fileSize || stat.size === Number(fileSize))) {
            return fs.realpathSync(fullPath);
          }
        } catch (_) {}
      }
    }

    // Check real subdirectories (never traverse symlinked directories)
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        !entry.name.startsWith('.') &&
        entry.name !== 'node_modules' &&
        entry.name !== 'Library'
      ) {
        const subDir = path.join(dir, entry.name);
        if (!isInsideRoot(subDir, root)) continue;
        const found = scanDir(subDir, root, depth + 1);
        if (found) return found;
      }
    }

    return null;
  }

  for (const root of searchRoots) {
    try {
      if (fs.existsSync(root)) {
        const match = scanDir(root, root, 0);
        if (match) return match;
      }
    } catch (_) {}
  }
  return null;
}

/**
 * Serve a static file from baseDir safely
 */
function serveStaticFile(req, res, baseDir, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch (_) {
    return false;
  }
  if (decoded.includes('\0')) return false;
  const safeRel = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.resolve(baseDir, safeRel);

  let realBase;
  try {
    realBase = fs.realpathSync(baseDir);
  } catch (_) {
    return false;
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return false;
  }

  let realFile;
  try {
    realFile = fs.realpathSync(filePath);
  } catch (_) {
    return false;
  }
  const basePrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
  if (realFile !== realBase && !realFile.startsWith(basePrefix)) {
    return false;
  }

  const ext = path.extname(realFile).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff'
  });
  const stream = fs.createReadStream(realFile);
  const cleanup = () => {
    if (!stream.destroyed) stream.destroy();
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  stream.on('error', () => {
    cleanup();
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
  return true;
}

/**
 * Minimal RFC 6455 WebSocket Server Hub (zero external dependencies)
 */
class NativeWebSocketHub {
  constructor(server) {
    this.clients = new Set();

    server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }

      const acceptKey = crypto
        .createHash('sha1')
        .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${acceptKey}`,
          '\r\n'
        ].join('\r\n')
      );

      this.clients.add(socket);

      socket.on('data', (buf) => {
        if (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          if (opcode === 0x08) {
            this.clients.delete(socket);
            socket.end();
          } else if (opcode === 0x09) {
            const pong = Buffer.from([0x8a, 0x00]);
            socket.write(pong);
          }
        }
      });

      socket.on('close', () => this.clients.delete(socket));
      socket.on('error', () => this.clients.delete(socket));

      if (this.onConnection) {
        this.onConnection(socket);
      }
    });
  }

  sendToSocket(socket, obj) {
    try {
      const payload = Buffer.from(JSON.stringify(obj), 'utf8');
      const len = payload.length;
      let header;

      if (len < 126) {
        header = Buffer.from([0x81, len]);
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }

      socket.write(Buffer.concat([header, payload]));
    } catch (_) {
      this.clients.delete(socket);
    }
  }

  broadcast(type, payload) {
    for (const socket of this.clients) {
      this.sendToSocket(socket, { type, payload });
    }
  }
}

module.exports = {
  sendJson,
  readJsonBody,
  streamUploadToDisk,
  findMatchingLocalFile,
  serveStaticFile,
  NativeWebSocketHub,
  UploadError,
  getUploadConfig,
  getActiveUploadCount,
  resetUploadLimiterForTest
};
