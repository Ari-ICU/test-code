import * as crypto from 'crypto';
import { IncomingMessage } from 'http';

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const WS_OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa
} as const;

export const WS_CLOSE_CODE = {
  NORMAL: 1000,
  GOING_AWAY: 1001,
  PROTOCOL_ERROR: 1002,
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  INTERNAL_ERROR: 1011
} as const;

export interface ParsedWsEvent {
  type: 'text' | 'binary' | 'ping' | 'pong' | 'close' | 'error';
  data?: Buffer;
  text?: string;
  closeCode?: number;
  reason?: string;
}

export function validateWsUpgradeRequest(
  req: IncomingMessage
): { ok: boolean; key?: string; statusCode?: number; error?: string } {
  const upgrade = String(req.headers['upgrade'] || '').trim().toLowerCase();
  const connection = String(req.headers['connection'] || '').toLowerCase();
  const version = String(req.headers['sec-websocket-version'] || '').trim();
  const key = String(req.headers['sec-websocket-key'] || '').trim();

  if (upgrade !== 'websocket') {
    return { ok: false, statusCode: 400, error: 'Missing or invalid Upgrade: websocket header' };
  }
  if (!connection.split(',').some((t) => t.trim() === 'upgrade')) {
    return { ok: false, statusCode: 400, error: 'Missing Connection: Upgrade header' };
  }
  if (!version) {
    return { ok: false, statusCode: 400, error: 'Missing Sec-WebSocket-Version header (expected 13)' };
  }
  if (version !== '13') {
    return { ok: false, statusCode: 426, error: 'Unsupported Sec-WebSocket-Version (expected 13)' };
  }
  if (!key) {
    return { ok: false, statusCode: 400, error: 'Missing Sec-WebSocket-Key header' };
  }
  try {
    const decoded = Buffer.from(key, 'base64');
    if (decoded.length !== 16) {
      return { ok: false, statusCode: 400, error: 'Invalid Sec-WebSocket-Key length' };
    }
  } catch (_) {
    return { ok: false, statusCode: 400, error: 'Malformed Sec-WebSocket-Key header' };
  }
  return { ok: true, key };
}

export function computeWsAcceptKey(key: string): string {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

export function encodeWsFrame(opcode: number, payload: Buffer = Buffer.alloc(0), fin = true): Buffer {
  const len = payload.length;
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  let header: Buffer;

  if (len < 126) {
    header = Buffer.from([firstByte, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return len > 0 ? Buffer.concat([header, payload]) : header;
}

export function encodeCloseFrame(code: number = WS_CLOSE_CODE.NORMAL, reason = ''): Buffer {
  const reasonBuf = reason ? Buffer.from(reason.slice(0, 100), 'utf8') : Buffer.alloc(0);
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  if (reasonBuf.length > 0) {
    reasonBuf.copy(payload, 2);
  }
  return encodeWsFrame(WS_OPCODE.CLOSE, payload);
}

/**
 * Stateful RFC 6455 client-to-server WebSocket frame parser.
 * Supports:
 * - Multiple frames coalesced into a single TCP chunk
 * - Partial frames split across arbitrary TCP chunks
 * - Fragmented data messages (continuation frames)
 * - Interleaved control frames (ping, pong, close)
 * - Strict masking, RSV bits, control frame length, and payload size enforcement
 */
export class WsFrameParser {
  private buffer: Buffer = Buffer.alloc(0);
  private fragmentOpcode: number | null = null;
  private fragmentChunks: Buffer[] = [];
  private fragmentBytes = 0;
  private readonly maxPayloadBytes: number;
  private readonly requireMask: boolean;

  constructor(options: { maxPayloadBytes?: number; requireMask?: boolean } = {}) {
    this.maxPayloadBytes = options.maxPayloadBytes ?? 1024 * 1024; // 1 MB default
    this.requireMask = options.requireMask ?? true;
  }

  public push(chunk: Buffer): ParsedWsEvent[] {
    if (!chunk || chunk.length === 0) return [];
    this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, chunk]) : chunk;

    const events: ParsedWsEvent[] = [];

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];

      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;

      if (rsv !== 0) {
        this.reset();
        events.push({
          type: 'error',
          closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
          reason: 'Non-zero RSV bits without negotiated extension'
        });
        return events;
      }

      if (this.requireMask && !masked) {
        this.reset();
        events.push({
          type: 'error',
          closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
          reason: 'Client WebSocket frames must be masked'
        });
        return events;
      }

      const isControl = opcode >= 0x8;
      const isKnownOpcode =
        opcode === WS_OPCODE.CONTINUATION ||
        opcode === WS_OPCODE.TEXT ||
        opcode === WS_OPCODE.BINARY ||
        opcode === WS_OPCODE.CLOSE ||
        opcode === WS_OPCODE.PING ||
        opcode === WS_OPCODE.PONG;

      if (!isKnownOpcode) {
        this.reset();
        events.push({
          type: 'error',
          closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
          reason: `Unsupported opcode 0x${opcode.toString(16)}`
        });
        return events;
      }

      if (isControl && (!fin || payloadLen > 125)) {
        this.reset();
        events.push({
          type: 'error',
          closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
          reason: 'Control frames must not be fragmented and must be <= 125 bytes'
        });
        return events;
      }

      let offset = 2;
      if (payloadLen === 126) {
        if (this.buffer.length < 4) break;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) break;
        const bigLen = this.buffer.readBigUInt64BE(2);
        // RFC 6455: most significant bit of 64-bit length MUST be 0
        if ((this.buffer[2] & 0x80) !== 0) {
          this.reset();
          events.push({
            type: 'error',
            closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
            reason: 'Invalid 64-bit payload length (MSB set)'
          });
          return events;
        }
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.reset();
          events.push({
            type: 'error',
            closeCode: WS_CLOSE_CODE.MESSAGE_TOO_BIG,
            reason: 'WebSocket frame exceeds maximum allowed size'
          });
          return events;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.reset();
        events.push({
          type: 'error',
          closeCode: WS_CLOSE_CODE.MESSAGE_TOO_BIG,
          reason: `WebSocket frame size (${payloadLen}) exceeds limit (${this.maxPayloadBytes})`
        });
        return events;
      }

      const maskBytes = masked ? 4 : 0;
      const totalFrameLen = offset + maskBytes + payloadLen;
      if (this.buffer.length < totalFrameLen) {
        // Wait for more TCP bytes
        break;
      }

      let payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const dataStart = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this.buffer[dataStart + i] ^ maskKey[i & 3];
        }
      } else {
        this.buffer.copy(payload, 0, offset, offset + payloadLen);
      }

      // Advance buffer past this complete frame
      this.buffer = totalFrameLen === this.buffer.length ? Buffer.alloc(0) : this.buffer.subarray(totalFrameLen);

      // Handle control frames immediately (allowed even between data fragments)
      if (opcode === WS_OPCODE.PING) {
        events.push({ type: 'ping', data: payload });
        continue;
      }
      if (opcode === WS_OPCODE.PONG) {
        events.push({ type: 'pong', data: payload });
        continue;
      }
      if (opcode === WS_OPCODE.CLOSE) {
        if (payload.length === 1) {
          this.reset();
          events.push({
            type: 'error',
            closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
            reason: 'Close frame payload cannot be 1 byte'
          });
          return events;
        }
        const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : WS_CLOSE_CODE.NORMAL;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        events.push({ type: 'close', closeCode, reason, data: payload });
        return events;
      }

      // Data & continuation frames
      if (opcode === WS_OPCODE.CONTINUATION) {
        if (this.fragmentOpcode === null) {
          this.reset();
          events.push({
            type: 'error',
            closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
            reason: 'Unexpected continuation frame without initial fragmented frame'
          });
          return events;
        }
        this.fragmentBytes += payload.length;
        if (this.fragmentBytes > this.maxPayloadBytes) {
          this.reset();
          events.push({
            type: 'error',
            closeCode: WS_CLOSE_CODE.MESSAGE_TOO_BIG,
            reason: 'Reassembled fragmented message exceeds maximum allowed size'
          });
          return events;
        }
        this.fragmentChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragmentChunks);
          const msgOpcode = this.fragmentOpcode;
          this.fragmentOpcode = null;
          this.fragmentChunks = [];
          this.fragmentBytes = 0;
          if (msgOpcode === WS_OPCODE.TEXT) {
            events.push({ type: 'text', data: full, text: full.toString('utf8') });
          } else {
            events.push({ type: 'binary', data: full });
          }
        }
      } else {
        // TEXT or BINARY frame
        if (this.fragmentOpcode !== null) {
          this.reset();
          events.push({
            type: 'error',
            closeCode: WS_CLOSE_CODE.PROTOCOL_ERROR,
            reason: 'Received new data frame while previous fragmented message was incomplete'
          });
          return events;
        }
        if (fin) {
          if (opcode === WS_OPCODE.TEXT) {
            events.push({ type: 'text', data: payload, text: payload.toString('utf8') });
          } else {
            events.push({ type: 'binary', data: payload });
          }
        } else {
          this.fragmentOpcode = opcode;
          this.fragmentChunks = [payload];
          this.fragmentBytes = payload.length;
        }
      }
    }

    return events;
  }

  public reset() {
    this.buffer = Buffer.alloc(0);
    this.fragmentOpcode = null;
    this.fragmentChunks = [];
    this.fragmentBytes = 0;
  }
}
