import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { Server } from 'http';
import { Socket } from 'net';
import { isOriginAllowed, isRequestAuthenticated } from '../security/security.config';

export interface LogEntry {
  id: string;
  timestamp: string;
  timeStr: string;
  source: 'browser' | 'gemini' | 'ffmpeg' | 'router' | 'system';
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  details?: any;
}

@Injectable()
export class WsHubService {
  private clients = new Set<Socket>();
  private logs: LogEntry[] = [];
  private maxLogs = 300;
  public onClientConnected?: (socket: Socket) => void;

  attachToServer(server: Server) {
    server.on('upgrade', (req, socket: Socket) => {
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
      this.addLog('system', 'info', 'Client connected to real-time WebSocket dashboard');

      socket.on('data', (buf: Buffer) => {
        if (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          if (opcode === 0x08) {
            this.clients.delete(socket);
            socket.end();
          } else if (opcode === 0x09) {
            socket.write(Buffer.from([0x8a, 0x00]));
          }
        }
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
    });
  }

  addLog(
    source: 'browser' | 'gemini' | 'ffmpeg' | 'router' | 'system',
    level: 'info' | 'warn' | 'error' | 'success',
    message: string,
    details?: any
  ): LogEntry {
    const now = new Date();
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

    // Broadcast log to all open dashboard tabs
    this.broadcast('log', entry);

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

  sendToSocket(socket: Socket, obj: any) {
    try {
      const payload = Buffer.from(JSON.stringify(obj), 'utf8');
      const len = payload.length;
      let header: Buffer;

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

  broadcast(type: string, payload: any) {
    for (const socket of this.clients) {
      this.sendToSocket(socket, { type, payload });
    }
  }
}
