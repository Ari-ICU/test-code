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
const VOICES_DIR = path.join(BACKEND_ROOT, 'data', 'voices');
const VOICES_PROFILES_DIR = path.join(VOICES_DIR, 'profiles');
const PROFILES_INDEX_PATH = path.join(VOICES_DIR, 'profiles.json');
const NARRATOR_VOICE_PATH = path.join(VOICES_DIR, 'narrator.wav');
const NARRATOR_META_PATH = path.join(VOICES_DIR, 'narrator.json');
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

function readProfilesIndex() {
  try {
    if (fs.existsSync(PROFILES_INDEX_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PROFILES_INDEX_PATH, 'utf8'));
      const profiles = Array.isArray(parsed?.profiles)
        ? parsed.profiles.filter((p) => p && p.id && p.wavPath && fs.existsSync(p.wavPath))
        : [];
      return {
        activeId: parsed?.activeId && profiles.some((p) => p.id === parsed.activeId) ? parsed.activeId : (profiles[0]?.id || null),
        profiles
      };
    }
  } catch (_) {}
  return { activeId: null, profiles: [] };
}

function writeProfilesIndex(index) {
  fs.mkdirSync(VOICES_DIR, { recursive: true });
  fs.writeFileSync(PROFILES_INDEX_PATH, JSON.stringify(index, null, 2), 'utf8');
}

function getNarratorVoiceInfo() {
  const index = readProfilesIndex();
  const publicProfiles = index.profiles.map((p) => ({
    id: p.id,
    name: p.name || p.originalName || 'Voice',
    fileName: p.originalName || 'narrator.wav',
    createdAt: p.createdAt || p.updatedAt || null
  }));
  if (!fs.existsSync(NARRATOR_VOICE_PATH)) {
    return {
      configured: false,
      voxcpmAvailable: isVoxcpmAvailable(),
      activeProfileId: null,
      profiles: publicProfiles
    };
  }
  const stat = fs.statSync(NARRATOR_VOICE_PATH);
  let meta = {};
  try {
    if (fs.existsSync(NARRATOR_META_PATH)) {
      meta = JSON.parse(fs.readFileSync(NARRATOR_META_PATH, 'utf8'));
    }
  } catch (_) {}
  return {
    configured: true,
    voxcpmAvailable: isVoxcpmAvailable(),
    path: NARRATOR_VOICE_PATH,
    fileName: meta.originalName || 'narrator.wav',
    refText: meta.refText || '',
    sizeBytes: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    updatedAt: meta.updatedAt || new Date(stat.mtimeMs).toISOString(),
    activeProfileId: index.activeId,
    profiles: publicProfiles
  };
}

function saveNarratorVoiceFromFile(srcPath, originalName = 'narrator.wav', refText = '', label = '') {
  if (!srcPath || !fs.existsSync(srcPath)) {
    throw new Error('Uploaded voice sample file not found');
  }
  fs.mkdirSync(VOICES_PROFILES_DIR, { recursive: true });
  const tmpOut = path.join(VOICES_DIR, `narrator_tmp_${Date.now()}.wav`);
  try {
    // Clean studio vocal chain: strip headset mic plosives ("phuk-phuk"), clicks, room noise & dead pauses,
    // and cap to a crisp 12s 24kHz mono WAV for artifact-free VoxCPM2 zero-shot voice cloning.
    const cleanFilter = [
      'highpass=f=115',
      'lowpass=f=9500',
      'adeclick=w=55:o=75',
      'afftdn=nf=-25:tn=1',
      'silenceremove=start_periods=1:start_silence=0.1:start_threshold=-35dB:stop_periods=-1:stop_duration=0.35:stop_threshold=-35dB',
      'acompressor=threshold=-20dB:ratio=2.5:attack=10:release=120',
      'loudnorm=I=-16:TP=-1.5:LRA=9'
    ].join(',');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-v', 'error',
        '-i', srcPath,
        '-vn',
        '-af', cleanFilter,
        '-t', '12',
        '-ar', '24000',
        '-ac', '1',
        '-c:a', 'pcm_s16le',
        tmpOut
      ],
      { maxBuffer: 20 * 1024 * 1024 }
    );
    const profileId = `voice_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const profileWavPath = path.join(VOICES_PROFILES_DIR, `${profileId}.wav`);
    const safeOrigName = path.basename(originalName || 'narrator.wav');
    const cleanLabel = String(label || '').trim() || safeOrigName.replace(/\.[^.]+$/, '').slice(0, 36);

    fs.copyFileSync(tmpOut, profileWavPath);
    fs.renameSync(tmpOut, NARRATOR_VOICE_PATH);

    const nowIso = new Date().toISOString();
    const meta = {
      originalName: safeOrigName,
      refText: String(refText || '').trim(),
      updatedAt: nowIso
    };
    fs.writeFileSync(NARRATOR_META_PATH, JSON.stringify(meta, null, 2), 'utf8');

    const index = readProfilesIndex();
    index.profiles.push({
      id: profileId,
      name: cleanLabel,
      originalName: safeOrigName,
      refText: meta.refText,
      wavPath: profileWavPath,
      createdAt: nowIso
    });
    index.activeId = profileId;
    writeProfilesIndex(index);

    return getNarratorVoiceInfo();
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch (_) {}
    throw err;
  }
}

function selectNarratorVoiceProfile(profileId) {
  const index = readProfilesIndex();
  const target = index.profiles.find((p) => p.id === profileId);
  if (!target || !fs.existsSync(target.wavPath)) {
    throw new Error('Voice profile not found');
  }
  fs.copyFileSync(target.wavPath, NARRATOR_VOICE_PATH);
  const meta = {
    originalName: target.originalName || `${target.name}.wav`,
    refText: target.refText || '',
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(NARRATOR_META_PATH, JSON.stringify(meta, null, 2), 'utf8');
  index.activeId = target.id;
  writeProfilesIndex(index);
  return getNarratorVoiceInfo();
}

function clearNarratorVoice(profileId) {
  const index = readProfilesIndex();
  if (profileId) {
    const target = index.profiles.find((p) => p.id === profileId);
    if (target) {
      try {
        if (target.wavPath && fs.existsSync(target.wavPath)) fs.unlinkSync(target.wavPath);
      } catch (_) {}
    }
    index.profiles = index.profiles.filter((p) => p.id !== profileId);
    if (index.activeId === profileId) {
      const next = index.profiles[0] || null;
      index.activeId = next ? next.id : null;
      if (next && fs.existsSync(next.wavPath)) {
        fs.copyFileSync(next.wavPath, NARRATOR_VOICE_PATH);
        fs.writeFileSync(
          NARRATOR_META_PATH,
          JSON.stringify(
            { originalName: next.originalName || `${next.name}.wav`, refText: next.refText || '', updatedAt: new Date().toISOString() },
            null,
            2
          ),
          'utf8'
        );
      } else {
        try {
          if (fs.existsSync(NARRATOR_VOICE_PATH)) fs.unlinkSync(NARRATOR_VOICE_PATH);
        } catch (_) {}
        try {
          if (fs.existsSync(NARRATOR_META_PATH)) fs.unlinkSync(NARRATOR_META_PATH);
        } catch (_) {}
      }
    }
    writeProfilesIndex(index);
    return getNarratorVoiceInfo();
  }

  try {
    if (fs.existsSync(NARRATOR_VOICE_PATH)) fs.unlinkSync(NARRATOR_VOICE_PATH);
  } catch (_) {}
  try {
    if (fs.existsSync(NARRATOR_META_PATH)) fs.unlinkSync(NARRATOR_META_PATH);
  } catch (_) {}
  index.activeId = null;
  writeProfilesIndex(index);
  return getNarratorVoiceInfo();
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
      const refAudio =
        options.refAudio && fs.existsSync(options.refAudio) ? options.refAudio : undefined;
      const instruct = refAudio
        ? options.instruct || undefined
        : options.instruct ||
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
        refAudio,
        refText: refAudio ? options.refText : undefined,
        steps: options.steps
      });
      return execFileSync(
        'ffmpeg',
        [
          '-v', 'error',
          '-i', tmpWav,
          '-af', 'highpass=f=90,adeclick=w=45:o=75',
          '-ac', '1',
          '-ar', '44100',
          '-b:a', '192k',
          '-f', 'mp3',
          'pipe:1'
        ],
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
  shutdownVoxcpm,
  getNarratorVoiceInfo,
  saveNarratorVoiceFromFile,
  selectNarratorVoiceProfile,
  clearNarratorVoice,
  NARRATOR_VOICE_PATH
};
