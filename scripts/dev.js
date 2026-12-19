const { spawn, execFileSync } = require('child_process');
const path = require('path');
const readline = require('readline');

const rootDir = path.resolve(__dirname, '..');
const backendDir = path.join(rootDir, 'backend');
const frontendDir = path.join(rootDir, 'frontend');

const DEV_PORTS = [
  { port: 3456, service: 'Backend (NestJS)' },
  { port: 3000, service: 'Frontend (Next.js)' }
];

function inspectPortListeners(port) {
  const results = [];
  try {
    const raw = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const pids = Array.from(
      new Set(
        raw
          .split(/\s+/)
          .map((s) => Number(s))
          .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid)
      )
    );

    for (const pid of pids) {
      let command = '';
      let args = '';
      let cwd = '';
      try {
        command = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
        args = execFileSync('ps', ['-p', String(pid), '-o', 'args='], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
      } catch (_) {}
      try {
        const lsofCwd = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        });
        const match = lsofCwd.match(/^n(.+)$/m);
        if (match) cwd = match[1].trim();
      } catch (_) {}

      results.push({ pid, port, command, args, cwd });
    }
  } catch (_) {}
  return results;
}

/**
 * Identify whether a listening process clearly belongs to THIS repository's dev stack.
 * Unrelated applications on port 3000/3456 must NEVER be killed automatically.
 */
function isProjectDevProcess(procInfo, repoRoot = rootDir) {
  if (!procInfo || typeof procInfo !== 'object') return false;
  const resolvedRoot = path.resolve(repoRoot);
  const cwd = String(procInfo.cwd || '');
  const args = String(procInfo.args || '');
  const command = String(procInfo.command || '').toLowerCase();

  const isNodeRuntime =
    command.includes('node') ||
    command.includes('ts-node') ||
    command.includes('next') ||
    /\b(node|ts-node|next)\b/i.test(args);
  if (!isNodeRuntime) return false;

  const cwdInRepo =
    Boolean(cwd) &&
    (path.resolve(cwd) === resolvedRoot ||
      path.resolve(cwd).startsWith(`${resolvedRoot}${path.sep}`));
  // A sibling checkout such as gemini-router-backup shares the prefix.
  // Require an exact path boundary and prefer the listener's known cwd.
  const argsInRepo = !cwd && args.includes(resolvedRoot + path.sep);
  const looksLikeRepoServer =
    /src[\\/]main\.ts\b|next\s+dev\b|next-server\b/i.test(args);

  return (cwdInRepo && looksLikeRepoServer) || (argsInRepo && looksLikeRepoServer);
}

function askConfirmation(question) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      return resolve(false);
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      const norm = String(answer || '').trim().toLowerCase();
      resolve(norm === 'y' || norm === 'yes');
    });
  });
}

async function stopProcessGracefully(pid, timeoutMs = 2500) {
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if (err && err.code === 'ESRCH') return true;
    return false;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') return true;
    }
  }
  return false;
}

async function ensureDevPortsReady(options = {}) {
  const allowStopOwn = Boolean(options.stopOwnPorts);

  for (const { port, service } of DEV_PORTS) {
    const listeners = inspectPortListeners(port);
    if (listeners.length === 0) continue;

    for (const proc of listeners) {
      const ownedByProject = isProjectDevProcess(proc, rootDir);
      const summary = `PID ${proc.pid} (${proc.command || 'unknown'}): ${proc.args || '(no args)'}${
        proc.cwd ? ` [cwd: ${proc.cwd}]` : ''
      }`;

      if (!ownedByProject) {
        console.error(`\n⚠️  Port ${port} (${service}) is in use by an UNRELATED process:`);
        console.error(`    ${summary}`);
        console.error(
          `    Refusing to kill unrelated applications automatically. Stop it manually or choose a different PORT.\n`
        );
        return false;
      }

      let approved = allowStopOwn;
      if (!approved) {
        console.log(`\n⚠️  Port ${port} (${service}) is held by an existing Donghua Studio dev process:`);
        console.log(`    ${summary}`);
        approved = await askConfirmation(`Stop this Donghua Studio process (PID ${proc.pid})? [y/N] `);
      }

      if (!approved) {
        console.error(
          `    Left PID ${proc.pid} running. Re-run with --restart-ports (or stop PID ${proc.pid} manually) to continue.\n`
        );
        return false;
      }

      console.log(`🛑 Sending SIGTERM to stale Donghua Studio process PID ${proc.pid} on port ${port}...`);
      const exited = await stopProcessGracefully(proc.pid);
      if (!exited) {
        console.error(`    PID ${proc.pid} did not exit cleanly after SIGTERM. Please stop it manually.\n`);
        return false;
      }
    }
  }

  return true;
}

function runService(name, cwd, color, options = {}) {
  // npm supplies the CLI path on all platforms, including Windows where
  // npm.cmd otherwise needs a command interpreter.
  const npmCli = process.env.npm_execpath;
  const [command, ...args] = npmCli
    ? [process.execPath, npmCli, 'run', 'dev']
    : process.platform === 'win32'
      ? ['cmd.exe', '/d', '/c', 'npm run dev']
      : ['npm', 'run', 'dev'];
  const prefix = `${color}[${name}]\x1b[0m `;
  const maxRestarts = Number(options.maxRestarts) >= 0 ? Number(options.maxRestarts) : 5;
  const isShuttingDown = () => Boolean(options.isShuttingDown?.());

  const spawnService = () =>
    spawn(command, args, {
      cwd,
      stdio: ['inherit', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: { ...process.env, FORCE_COLOR: '1' }
    });

  const wire = (proc) => {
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
    return proc;
  };

  const state = { proc: wire(spawnService()), restarts: 0, stopped: false };

  const handleExit = async (code) => {
    console.log(`${prefix}Process exited with code ${code}`);
    if (state.stopped || isShuttingDown()) return;
    if (state.restarts >= maxRestarts) {
      console.error(`${prefix}Giving up after ${state.restarts} restart(s). Run npm run dev again to retry.`);
      return;
    }
    state.restarts++;
    console.warn(`${prefix}Service died unexpectedly — restarting (attempt ${state.restarts}/${maxRestarts}) in 4s...`);
    await new Promise((r) => setTimeout(r, 4000));
    if (state.stopped || isShuttingDown()) return;
    state.proc = wire(spawnService());
    state.proc.on('close', handleExit);
  };
  state.proc.on('close', handleExit);

  return {
    killTree: () => {
      state.stopped = true;
      try {
        if (state.proc?.pid && process.platform !== 'win32') {
          process.kill(-state.proc.pid, 'SIGTERM');
        } else {
          state.proc?.kill('SIGINT');
        }
      } catch (_) {}
    },
    get pid() {
      return state.proc?.pid;
    }
  };
}

async function main() {
  const cliArgs = new Set(process.argv.slice(2));
  const stopOwnPorts = cliArgs.has('--restart-ports') || cliArgs.has('--kill-own-ports');

  const portsReady = await ensureDevPortsReady({ stopOwnPorts });
  if (!portsReady) {
    process.exit(1);
  }

  console.log('\n=============================================================');
  console.log('🚀 Starting Gemini Router (NestJS Backend + Next.js Frontend)');
  console.log('📡 Backend API & WebSocket: http://localhost:3456');
  console.log('🌐 Frontend Web Studio    : http://localhost:3000');
  console.log('=============================================================\n');

  let shuttingDown = false;
  const isShuttingDown = () => shuttingDown;

  // Blue for Backend, Cyan for Frontend. Children that die (e.g. the macOS
  // memory compressor SIGKILLs ts-node during long QA runs) are restarted with
  // backoff so an in-flight workforce run can be resumed via its retry endpoint.
  const backendProc = runService('Backend', backendDir, '\x1b[34m', { isShuttingDown });
  const frontendProc = runService('Frontend', frontendDir, '\x1b[36m', { isShuttingDown });

  function cleanup() {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n🛑 Shutting down backend and frontend...');
    for (const p of [backendProc, frontendProc]) {
      try {
        p.killTree();
      } catch (_) {}
    }
    process.exit(0);
  }

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  inspectPortListeners,
  isProjectDevProcess,
  ensureDevPortsReady
};
