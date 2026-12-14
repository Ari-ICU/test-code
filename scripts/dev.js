const { spawn, execSync } = require('child_process');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const backendDir = path.join(rootDir, 'backend');
const frontendDir = path.join(rootDir, 'frontend');

// Free stale processes holding dev ports 3456 / 3000 so `npm run dev` never hits EADDRINUSE
function freeDevPort(port) {
  try {
    const pids = execSync(`lsof -ti :${port} -sTCP:LISTEN 2>/dev/null || true`, { encoding: 'utf8' })
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    for (const pid of pids) {
      if (Number(pid) && Number(pid) !== process.pid) {
        try {
          process.kill(Number(pid), 'SIGKILL');
        } catch (_) {}
      }
    }
  } catch (_) {}
}

freeDevPort(3456);
freeDevPort(3000);

console.log('\n=============================================================');
console.log('🚀 Starting Gemini Router (NestJS Backend + Next.js Frontend)');
console.log('📡 Backend API & WebSocket: http://localhost:3456');
console.log('🌐 Frontend Web Studio    : http://localhost:3000');
console.log('=============================================================\n');

function runService(name, command, args, cwd, color) {
  const proc = spawn(command, args, {
    cwd,
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: true,
    detached: process.platform !== 'win32',
    env: { ...process.env, FORCE_COLOR: '1' }
  });

  const prefix = `${color}[${name}]\x1b[0m `;

  proc.stdout.on('data', (data) => {
    const lines = data.toString().split('\n');
    for (const line of lines) {
      if (line.trim()) process.stdout.write(`${prefix}${line}\n`);
    }
  });

  proc.stderr.on('data', (data) => {
    const lines = data.toString().split('\n');
    for (const line of lines) {
      if (line.trim()) process.stderr.write(`${prefix}${line}\n`);
    }
  });

  proc.on('close', (code) => {
    console.log(`${prefix}Process exited with code ${code}`);
  });

  return proc;
}

// Blue for Backend, Cyan for Frontend
const backendProc = runService('Backend', 'npm', ['run', 'dev'], backendDir, '\x1b[34m');
const frontendProc = runService('Frontend', 'npm', ['run', 'dev'], frontendDir, '\x1b[36m');

function cleanup() {
  console.log('\n🛑 Shutting down backend and frontend...');
  for (const p of [backendProc, frontendProc]) {
    try {
      if (p?.pid && process.platform !== 'win32') {
        process.kill(-p.pid, 'SIGTERM');
      } else {
        p?.kill('SIGINT');
      }
    } catch (_) {}
  }
  freeDevPort(3456);
  freeDevPort(3000);
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

