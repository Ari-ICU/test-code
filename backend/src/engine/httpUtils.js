const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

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
 * Stream raw file upload directly to disk via fs.createWriteStream.
 * Supports unlimited file sizes (4GB, 10GB, 50GB+) with near-zero RAM usage!
 */
function streamUploadToDisk(req, uploadsDir, originalName) {
  return new Promise((resolve, reject) => {
    const safeName = (originalName || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
    const savedPath = path.join(uploadsDir, `${Date.now()}_${safeName}`);
    const writeStream = fs.createWriteStream(savedPath);
    let bytesWritten = 0;

    req.on('data', (chunk) => {
      bytesWritten += chunk.length;
    });

    req.pipe(writeStream);

    writeStream.on('finish', () => {
      resolve({
        originalname: originalName,
        path: savedPath,
        size: bytesWritten
      });
    });

    writeStream.on('error', (err) => {
      reject(err);
    });

    req.on('error', (err) => {
      writeStream.destroy();
      reject(err);
    });
  });
}

/**
 * Search common local Mac directories (Downloads, Desktop, Movies, Documents)
 * for a file matching the exact fileName and fileSize so multi-GB movies don't even need to be copied!
 */
function findMatchingLocalFile(fileName, fileSize) {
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
  const searchRoots = [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Movies'),
    path.join(home, 'Documents'),
    process.cwd()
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

  function scanDir(dir, depth = 0) {
    if (depth > 2) return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return null;
    }

    // Check direct file match first
    for (const entry of entries) {
      if (entry.isFile() && entry.name === fileName) {
        const fullPath = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(fullPath);
          if (!fileSize || stat.size === Number(fileSize)) {
            return fullPath;
          }
        } catch (_) {}
      }
    }

    // Check subdirectories (up to depth 2)
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        entry.name !== 'node_modules' &&
        entry.name !== 'Library'
      ) {
        const found = scanDir(path.join(dir, entry.name), depth + 1);
        if (found) return found;
      }
    }

    return null;
  }

  for (const root of searchRoots) {
    try {
      if (fs.existsSync(root)) {
        const match = scanDir(root, 0);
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
  NativeWebSocketHub
};
