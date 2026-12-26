import { sanitizeErrorMessage } from '../security/path-safety';
import { dispatchExternalAlert } from './notifier';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Server } from 'http';
import { Socket } from 'net';
import { isOriginAllowed, isRequestAuthenticated } from '../security/security.config';
import {
  computeWsAcceptKey,
  encodeCloseFrame,
  encodeWsFrame,
  validateWsUpgradeRequest,
  WS_CLOSE_CODE,
  WS_OPCODE,
  WsFrameParser
} from './ws-protocol';

export interface LogEntry {
  id: string;
  timestamp: string;
  timeStr: string;
  source: 'browser' | 'gemini' | 'ffmpeg' | 'router' | 'system';
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  details?: any;
}

interface WsClientState {
  socket: Socket;
  parser: WsFrameParser;
  lastActivityAt: number;
  isClosing: boolean;
  backpressured: boolean;
}

const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 MB
const DEFAULT_MAX_BUFFERED_BYTES = 2 * 1024 * 1024; // 2 MB per client
const DEFAULT_PING_INTERVAL_MS = 30_000;

@Injectable()
export class WsHubService implements OnModuleDestroy {
  private clients = new Map<Socket, WsClientState>();
  private logs: LogEntry[] = [];
  private maxLogs = 300;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  public onClientConnected?: (socket: Socket) => void;
  public onClientMessage?: (socket: Socket, message: string) => void;

  private getMaxPayloadBytes(): number {
    const raw = Number(process.env.WS_MAX_PAYLOAD_BYTES);
    return Number.isFinite(raw) && raw >= 1024 ? Math.floor(raw) : DEFAULT_MAX_PAYLOAD_BYTES;
  }

  private getMaxBufferedBytes(): number {
    const raw = Number(process.env.WS_MAX_BUFFERED_BYTES);
    return Number.isFinite(raw) && raw >= 4096 ? Math.floor(raw) : DEFAULT_MAX_BUFFERED_BYTES;
  }

  public getClientCount(): number {
    return this.clients.size;
  }

  public onModuleDestroy() {
    this.stopHeartbeat();
    for (const [socket] of this.clients) {
      this.closeClient(socket, WS_CLOSE_CODE.GOING_AWAY, 'Server shutting down');
    }
    this.clients.clear();
  }

  private startHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [socket, client] of this.clients.entries()) {
        if (socket.destroyed || !socket.writable) {
          this.clients.delete(socket);
          continue;
        }
        // Disconnect silent/dead sockets after 3 missed intervals
        if (now - client.lastActivityAt > DEFAULT_PING_INTERVAL_MS * 3) {
          this.closeClient(socket, WS_CLOSE_CODE.GOING_AWAY, 'Heartbeat timeout');
          continue;
        }
        this.writeFrame(socket, encodeWsFrame(WS_OPCODE.PING, Buffer.from('hb')), { dropIfBackpressured: true });
      }
    }, DEFAULT_PING_INTERVAL_MS);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  attachToServer(server: Server) {
    this.startHeartbeat();

    server.on('upgrade', (req, socket: Socket, head?: Buffer) => {
      const origin = req.headers['origin'];
      if (origin && !isOriginAllowed(String(origin))) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!isRequestAuthenticated(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const upgradeCheck = validateWsUpgradeRequest(req);
      if (!upgradeCheck.ok || !upgradeCheck.key) {
        const statusLine =
          upgradeCheck.statusCode === 426
            ? 'HTTP/1.1 426 Upgrade Required'
            : 'HTTP/1.1 400 Bad Request';
        socket.write(
          [
            statusLine,
            'Sec-WebSocket-Version: 13',
            'Connection: close',
            '',
            ''
          ].join('\r\n')
        );
        socket.destroy();
        return;
      }

      const acceptKey = computeWsAcceptKey(upgradeCheck.key);
      socket.setNoDelay(true);
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${acceptKey}`,
          '\r\n'
        ].join('\r\n')
      );

      const clientState: WsClientState = {
        socket,
        parser: new WsFrameParser({
          maxPayloadBytes: this.getMaxPayloadBytes(),
          requireMask: true
        }),
        lastActivityAt: Date.now(),
        isClosing: false,
        backpressured: false
      };
      this.clients.set(socket, clientState);
      this.addLog('system', 'info', 'Client connected to real-time WebSocket dashboard');

      const handleChunk = (buf: Buffer) => {
        const state = this.clients.get(socket);
        if (!state || state.isClosing) return;
        state.lastActivityAt = Date.now();

        const events = state.parser.push(buf);
        for (const ev of events) {
          if (ev.type === 'ping') {
            this.writeFrame(socket, encodeWsFrame(WS_OPCODE.PONG, ev.data || Buffer.alloc(0)));
          } else if (ev.type === 'pong') {
            state.lastActivityAt = Date.now();
          } else if (ev.type === 'close') {
            this.closeClient(socket, ev.closeCode ?? WS_CLOSE_CODE.NORMAL, '');
            return;
          } else if (ev.type === 'error') {
            this.closeClient(socket, ev.closeCode ?? WS_CLOSE_CODE.PROTOCOL_ERROR, ev.reason || 'Protocol error');
            return;
          } else if (ev.type === 'text' && ev.text !== undefined) {
            if (this.onClientMessage) {
              try {
                this.onClientMessage(socket, ev.text);
              } catch (_) {}
            }
          }
        }
      };

      socket.on('data', handleChunk);

      socket.on('drain', () => {
        const state = this.clients.get(socket);
        if (state) state.backpressured = false;
      });

      socket.on('close', () => {
        this.clients.delete(socket);
      });

      socket.on('error', () => {
        this.clients.delete(socket);
      });

      if (this.onClientConnected) {
        this.onClientConnected(socket);
      }

      if (head && head.length > 0) {
        handleChunk(head);
      }
    });
  }

  private closeClient(socket: Socket, code: number = WS_CLOSE_CODE.NORMAL, reason = '') {
    const state = this.clients.get(socket);
    if (state) {
      if (state.isClosing) return;
      state.isClosing = true;
      state.parser.reset();
    }
    this.clients.delete(socket);
    try {
      if (!socket.destroyed && socket.writable) {
        socket.end(encodeCloseFrame(code, reason));
      } else {
        socket.destroy();
      }
    } catch (_) {
      try {
        socket.destroy();
      } catch (_) {}
    }
  }

  private writeFrame(socket: Socket, frame: Buffer, options: { dropIfBackpressured?: boolean } = {}): boolean {
    const state = this.clients.get(socket);
    if (socket.destroyed || !socket.writable) {
      this.clients.delete(socket);
      return false;
    }

    const maxBuffered = this.getMaxBufferedBytes();
    if (socket.writableLength + frame.length > maxBuffered) {
      if (options.dropIfBackpressured) {
        return false;
      }
      // Disconnect stalled slow consumer rather than letting memory grow unboundedly
      this.closeClient(socket, WS_CLOSE_CODE.POLICY_VIOLATION, 'Client buffer overflow (backpressure)');
      return false;
    }

    try {
      const ok = socket.write(frame);
      if (!ok && state) {
        state.backpressured = true;
      }
      return true;
    } catch (_) {
      this.clients.delete(socket);
      return false;
    }
  }

  addLog(
    source: 'browser' | 'gemini' | 'ffmpeg' | 'router' | 'system',
    level: 'info' | 'warn' | 'error' | 'success',
    message: string,
    details?: any
  ): LogEntry {
    const now = new Date();
    message = sanitizeErrorMessage(message,'Studio event');
    if (details) {
      const serialized = JSON.stringify(details,(key,value)=>
        /token|cookie|authorization|password|secret|api.?key/i.test(key) ? '[REDACTED]' :
        typeof value === 'string' ? sanitizeErrorMessage(value,'') : value);
      details = serialized && JSON.parse(serialized);
    }
    const timeStr = now.toLocaleTimeString('en-US', { hour12: false });
    const entry: LogEntry = {
      id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: now.toISOString(),
      timeStr,
      source,
      level,
      message,
      details
    };

    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) {
      this.logs.shift();
    }

    // Broadcast log to all open dashboard tabs (non-critical log frames drop under extreme backpressure)
    this.broadcast('log', entry, { dropIfBackpressured: true });

    // Terminal log with colors
    const colors: Record<string, string> = {
      info: '\x1b[36m', // Cyan
      success: '\x1b[32m', // Green
      warn: '\x1b[33m', // Yellow
      error: '\x1b[31m' // Red
    };
    const c = colors[level] || '\x1b[37m';
    console.log(`[${timeStr}] ${c}[${source.toUpperCase()}/${level.toUpperCase()}]\x1b[0m ${message}`);

    return entry;
  }

  getLogs(): LogEntry[] {
    return this.logs;
  }

  clearLogs() {
    this.logs = [];
    this.broadcast('logs_cleared', {});
  }

  sendToSocket(socket: Socket, obj: any, options: { dropIfBackpressured?: boolean } = {}) {
    try {
      const payload = Buffer.from(JSON.stringify(obj), 'utf8');
      const frame = encodeWsFrame(WS_OPCODE.TEXT, payload);
      this.writeFrame(socket, frame, options);
    } catch (_) {
      this.clients.delete(socket);
    }
  }

  broadcast(type: string, payload: any, options: { dropIfBackpressured?: boolean } = {}) {
    let frame: Buffer;
    try {
      frame = encodeWsFrame(WS_OPCODE.TEXT, Buffer.from(JSON.stringify({ type, payload }), 'utf8'));
    } catch (_) {
      return;
    }
    for (const socket of Array.from(this.clients.keys())) {
      this.writeFrame(socket, frame, options);
    }

    if (type === 'job_update' && payload && typeof payload === 'object') {
      const status = String(payload.status || '');
      if (status === 'completed' || status === 'failed' || status === 'error') {
        void dispatchExternalAlert({
          event: `job_${status}`,
          jobId: payload.id ? String(payload.id) : undefined,
          title: status === 'completed' ? 'Translation Completed' : 'Translation Failed',
          message: String(payload.filename || payload.fileName || payload.message || payload.id || 'Studio job update'),
          severity: status === 'completed' ? 'success' : 'error'
        });
      }
    }
  }
}
