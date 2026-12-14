/**
 * VoxCPM2 (mlx-community/VoxCPM2-8bit) local Khmer TTS bridge.
 *
 * Spawns ONE persistent Python worker (backend/scripts/voxcpm_worker.py) inside
 * backend/.venv-voxcpm so the ~3 GB model is loaded only once, then serves
 * sequential synthesis requests over JSON lines. Returns MP3 buffers so callers
 * can treat it exactly like the edge-tts path.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { buildVoxcpmInstruct } = require('./speakerDiarizer');

const BACKEND_ROOT = path.resolve(__dirname, '..', '..');
const VENV_PYTHON = process.env.VOXCPM_PYTHON || path.join(BACKEND_ROOT, '.venv-voxcpm', 'bin', 'python');
const WORKER_SCRIPT = path.join(BACKEND_ROOT, 'scripts', 'voxcpm_worker.py');
const LOAD_TIMEOUT_MS = Number(process.env.VOXCPM_LOAD_TIMEOUT_MS || 20 * 60 * 1000);
const REQUEST_TIMEOUT_MS = Number(process.env.VOXCPM_REQUEST_TIMEOUT_MS || 3 * 60 * 1000);
const IDLE_SHUTDOWN_MS = Number(process.env.VOXCPM_IDLE_MS || 10 * 60 * 1000);

let worker = null;
let readyPromise = null;
let stdoutBuf = '';
const pending = new Map();
let queue = Promise.resolve();
let idleTimer = null;

function isVoxcpmAvailable() {
  return fs.existsSync(VENV_PYTHON) && fs.existsSync(WORKER_SCRIPT);
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => shutdownVoxcpm(), IDLE_SHUTDOWN_MS);
  if (idleTimer.unref) idleTimer.unref();
}

function shutdownVoxcpm() {
  if (worker) {
    try {
      worker.kill();
    } catch (_) {}
  }
  worker = null;
  readyPromise = null;
}

function failAllPending(err) {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  pending.clear();
}

function startWorker() {
  if (readyPromise) return readyPromise;
  if (!isVoxcpmAvailable()) {
    return Promise.reject(
      new Error('VoxCPM2 is not installed (missing backend/.venv-voxcpm). Run: npm run setup:voxcpm')
    );
  }

  readyPromise = new Promise((resolve, reject) => {
    stdoutBuf = '';
    const child = spawn(VENV_PYTHON, [WORKER_SCRIPT], {
      cwd: BACKEND_ROOT,
      env: { ...process.env, PYTHONUNBUFFERED: '1', TOKENIZERS_PARALLELISM: 'false' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    worker = child;
    let settled = false;

    const loadTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        shutdownVoxcpm();
        reject(new Error('VoxCPM2 model load timed out'));
      }
    }, LOAD_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (_) {
          continue;
        }
        if (msg.ready !== undefined && !settled) {
          settled = true;
          clearTimeout(loadTimer);
          if (msg.ready) resolve(msg);
          else {
            shutdownVoxcpm();
            reject(new Error(msg.error || 'VoxCPM2 worker failed to start'));
          }
          continue;
        }
        const p = msg.id ? pending.get(msg.id) : null;
        if (p) {
          pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.ok) p.resolve(msg);
          else p.reject(new Error(msg.error || 'VoxCPM2 synthesis failed'));
        }
      }
    });

    child.stderr.on('data', () => {});

    child.on('exit', (code) => {
      const err = new Error(`VoxCPM2 worker exited (code ${code})`);
      if (!settled) {
        settled = true;
        clearTimeout(loadTimer);
        reject(err);
      }
      failAllPending(err);
      if (worker === child) {
        worker = null;
        readyPromise = null;
      }
    });
  });

  return readyPromise;
}

function sendRequest(payload) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomBytes(6).toString('hex');
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('VoxCPM2 synthesis timed out'));
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    try {
      worker.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err);
    }
  });
}

/**
 * Synthesize Khmer speech with VoxCPM2. Returns an MP3 Buffer.
 * Requests are serialized (one GPU job at a time) to keep 16 GB Macs stable.
 */
function synthesizeVoxcpm(text, gender = 'male', options = {}) {
  const clean = String(text || '').trim();
  if (!clean) return Promise.reject(new Error('Empty text for VoxCPM2'));

  const job = queue.then(async () => {
    await startWorker();
    resetIdleTimer();
    const tmpWav = path.join(os.tmpdir(), `voxcpm_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.wav`);
    try {
      const instruct =
        options.instruct ||
        (options.emotion || options.profile
          ? buildVoxcpmInstruct(
              { gender: gender === 'female' ? 'female' : 'male', ...(options.profile || {}) },
              options.emotion || options.profile?.emotion || 'neutral'
            )
          : undefined);
      await sendRequest({
        text: clean,
        gender: gender === 'female' ? 'female' : 'male',
        out: tmpWav,
        instruct,
        steps: options.steps
      });
      return execFileSync(
        'ffmpeg',
        ['-v', 'error', '-i', tmpWav, '-ac', '1', '-ar', '44100', '-b:a', '160k', '-f', 'mp3', 'pipe:1'],
        { maxBuffer: 50 * 1024 * 1024 }
      );
    } finally {
      try {
        fs.unlinkSync(tmpWav);
      } catch (_) {}
      resetIdleTimer();
    }
  });
  queue = job.catch(() => {});
  return job;
}

module.exports = {
  isVoxcpmAvailable,
  synthesizeVoxcpm,
  shutdownVoxcpm
};
