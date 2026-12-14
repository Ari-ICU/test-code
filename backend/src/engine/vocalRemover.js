const fs = require('fs');
const path = require('path');
const { execFile, execFileSync, spawn } = require('child_process');
const util = require('util');

const execFileAsync = util.promisify(execFile);

const SFX_CACHE_VERSION = 1;
const TARGET_SAMPLE_RATE = 44100;

function findFirstExisting(paths) {
  for (const p of paths) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function getSileroPaths() {
  const backendRoot = path.resolve(__dirname, '..', '..');
  const modelsDir = path.join(backendRoot, 'data', 'models');
  const vadCli = findFirstExisting([
    '/opt/homebrew/bin/whisper-vad-speech-segments',
    '/usr/local/bin/whisper-vad-speech-segments'
  ]);
  const vadModel = findFirstExisting([
    path.join(modelsDir, 'ggml-silero-v6.2.0.bin'),
    path.join(modelsDir, 'ggml-silero-v5.1.2.bin')
  ]);
  return { vadCli, vadModel };
}

/**
 * Checks if an optional neural vocal separator (`audio-separator` or `demucs`) is installed locally.
 * Returns `{ tool, bin }` or null so the fast FFmpeg DSP + Silero VAD engine runs immediately.
 */
function detectAiSeparator() {
  const backendRoot = path.resolve(__dirname, '..', '..');
  const candidates = [
    { tool: 'audio-separator', paths: [path.join(backendRoot, '.venv', 'bin', 'audio-separator'), '/opt/homebrew/bin/audio-separator', '/usr/local/bin/audio-separator'] },
    { tool: 'demucs', paths: [path.join(backendRoot, '.venv', 'bin', 'demucs'), '/opt/homebrew/bin/demucs', '/usr/local/bin/demucs'] }
  ];
  for (const item of candidates) {
    const found = findFirstExisting(item.paths);
    if (found) return { tool: item.tool, bin: found };
  }
  return null;
}

/**
 * Resolve consistent per-movie job cache directory across rootDir and cwd.
 */
function findJobWorkDir(rootDir, filePath, explicitWorkDir = null) {
  if (explicitWorkDir) {
    fs.mkdirSync(explicitWorkDir, { recursive: true });
    return explicitWorkDir;
  }
  const baseName = path.basename(filePath || 'movie', path.extname(filePath || 'movie'));
  const safeBase = baseName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'movie';
  const dirName = `movie_${safeBase}`;
  const candidates = [
    path.join(rootDir, 'backend', 'data', 'jobs', dirName),
    path.join(rootDir, 'data', 'jobs', dirName),
    path.join(process.cwd(), 'data', 'jobs', dirName)
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'whisper_voice_timeline.json')) || fs.existsSync(path.join(dir, 'sfx_clean.m4a'))) {
      return dir;
    }
  }
  const chosen = fs.existsSync(path.join(rootDir, 'backend', 'data'))
    ? candidates[0]
    : candidates[1];
  fs.mkdirSync(chosen, { recursive: true });
  return chosen;
}

/**
 * Probe primary audio stream properties via ffprobe.
 */
function probeAudioStream(mediaPath) {
  try {
    const raw = execFileSync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', mediaPath],
      { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 }
    );
    const meta = JSON.parse(raw);
    const aStream = (meta.streams || []).find((s) => s.codec_type === 'audio');
    if (!aStream) {
      return { hasAudio: false, channels: 0, channelLayout: '', sampleRate: 0, durationSec: 0 };
    }
    return {
      hasAudio: true,
      channels: Number(aStream.channels) || 2,
      channelLayout: String(aStream.channel_layout || ''),
      sampleRate: Number(aStream.sample_rate) || 44100,
      durationSec: parseFloat(meta.format?.duration || aStream.duration || '0') || 0
    };
  } catch (_) {
    return { hasAudio: false, channels: 0, channelLayout: '', sampleRate: 0, durationSec: 0 };
  }
}

/**
 * Measure L-R stereo side RMS vs L+R mid RMS across up to 45s to detect dual-mono tracks
 * where pure M/S center cancellation would mute non-vocal audio.
 */
async function measureStereoSideRatio(mediaPath, sampleDurationSec = 45) {
  return new Promise((resolve) => {
    const child = spawn(
      'ffmpeg',
      ['-v', 'error', '-t', String(sampleDurationSec), '-i', mediaPath, '-vn', '-ac', '2', '-ar', '16000', '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    let sideSq = 0;
    let midSq = 0;
    let frames = 0;
    let leftover = Buffer.alloc(0);

    child.stdout.on('data', (chunk) => {
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
      const aligned = buf.length - (buf.length % 4);
      leftover = aligned < buf.length ? buf.subarray(aligned) : Buffer.alloc(0);
      for (let i = 0; i < aligned; i += 4) {
        const l = buf.readInt16LE(i);
        const r = buf.readInt16LE(i + 2);
        const m = (l + r) * 0.5;
        const s = (l - r) * 0.5;
        midSq += m * m;
        sideSq += s * s;
        frames++;
      }
    });
    child.on('error', () => resolve(0.5));
    child.on('close', () => {
      if (frames < 100 || midSq <= 1) return resolve(0.5);
      resolve(Math.sqrt(sideSq / frames) / Math.max(1, Math.sqrt(midSq / frames)));
    });
  });
}

/**
 * Pad and merge nearby speech intervals so brief pauses inside sentences do not flutter background SFX.
 */
function mergeSpeechIntervals(rawIntervals, mergeGapMs = 260, padBeforeMs = 70, padAfterMs = 110) {
  if (!Array.isArray(rawIntervals) || rawIntervals.length === 0) return [];
  const padded = rawIntervals
    .map((iv) => ({
      startMs: Math.max(0, Math.round((Number(iv.startMs) || 0) - padBeforeMs)),
      endMs: Math.max(0, Math.round((Number(iv.endMs) || 0) + padAfterMs))
    }))
    .filter((iv) => iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  if (padded.length === 0) return [];
  const merged = [{ ...padded[0] }];
  for (let i = 1; i < padded.length; i++) {
    const cur = padded[i];
    const prev = merged[merged.length - 1];
    if (cur.startMs <= prev.endMs + mergeGapMs) {
      prev.endMs = Math.max(prev.endMs, cur.endMs);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/**
 * Load speech timestamps from cached Whisper timeline, or run lightweight Silero VAD directly.
 */
async function detectSileroVadIntervals(mediaPath, workDir, fallbackCues = []) {
  const whisperTimelinePath = path.join(workDir, 'whisper_voice_timeline.json');
  if (fs.existsSync(whisperTimelinePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(whisperTimelinePath, 'utf8'));
      if (Array.isArray(parsed?.vadSegments) && parsed.vadSegments.length > 0) {
        return mergeSpeechIntervals(parsed.vadSegments);
      }
    } catch (_) {}
  }

  const vadCachePath = path.join(workDir, 'sfx_vad_cache.json');
  if (fs.existsSync(vadCachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(vadCachePath, 'utf8'));
      if (Array.isArray(cached?.vadSegments) && cached.vadSegments.length > 0) {
        return mergeSpeechIntervals(cached.vadSegments);
      }
    } catch (_) {}
  }

  const { vadCli, vadModel } = getSileroPaths();
  if (vadCli && vadModel) {
    const tempWav = path.join(workDir, `_tmp_sfx_vad_${Date.now()}.wav`);
    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-v', 'error', '-i', mediaPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', tempWav],
        { maxBuffer: 20 * 1024 * 1024 }
      );
      const { stdout } = await execFileAsync(
        vadCli,
        ['-vm', vadModel, '-vt', '0.24', '-vspd', '90', '-vsd', '180', '-f', tempWav],
        { maxBuffer: 10 * 1024 * 1024 }
      );
      const vadSegments = [...stdout.matchAll(/start\s*=\s*([\d.]+),\s*end\s*=\s*([\d.]+)/g)].map((m) => ({
        startMs: Math.round(parseFloat(m[1]) * 10),
        endMs: Math.round(parseFloat(m[2]) * 10)
      }));
      if (vadSegments.length > 0) {
        try {
          fs.writeFileSync(vadCachePath, JSON.stringify({ vadSegments }), 'utf8');
        } catch (_) {}
        return mergeSpeechIntervals(vadSegments);
      }
    } catch (_) {
    } finally {
      try { if (fs.existsSync(tempWav)) fs.unlinkSync(tempWav); } catch (_) {}
    }
  }

  if (Array.isArray(fallbackCues) && fallbackCues.length > 0) {
    return mergeSpeechIntervals(
      fallbackCues.map((c) => ({ startMs: c.startMs ?? 0, endMs: c.endMs ?? 0 })),
      300,
      40,
      80
    );
  }
  return [];
}

/**
 * Optional neural stem extraction if user later installs Demucs or audio-separator.
 */
async function tryAiStemExtraction(separator, mediaPath, outM4aPath, workDir) {
  const aiTmpDir = fs.mkdtempSync(path.join(workDir, '_ai_sep_'));
  const tmpWav = path.join(aiTmpDir, 'input.wav');
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-v', 'error', '-i', mediaPath, '-vn', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', tmpWav],
      { maxBuffer: 20 * 1024 * 1024 }
    );

    if (separator.tool === 'demucs') {
      await execFileAsync(
        separator.bin,
        ['--two-stems=vocals', '-o', aiTmpDir, tmpWav],
        { timeout: 10 * 60 * 1000, maxBuffer: 20 * 1024 * 1024 }
      );
      const noVocals = findFirstExisting([
        path.join(aiTmpDir, 'htdemucs', 'input', 'no_vocals.wav'),
        path.join(aiTmpDir, 'mdx_extra', 'input', 'no_vocals.wav')
      ]);
      if (noVocals) {
        await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', noVocals, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outM4aPath]);
        return fs.existsSync(outM4aPath) && fs.statSync(outM4aPath).size > 1024;
      }
    } else if (separator.tool === 'audio-separator') {
      await execFileAsync(
        separator.bin,
        ['--output_dir', aiTmpDir, '--single_stem', 'Instrumental', '--output_format', 'WAV', tmpWav],
        { timeout: 10 * 60 * 1000, maxBuffer: 20 * 1024 * 1024 }
      );
      const instFile = fs.readdirSync(aiTmpDir).find((f) => /instrumental/i.test(f) && f.endsWith('.wav'));
      if (instFile) {
        await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', path.join(aiTmpDir, instFile), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outM4aPath]);
        return fs.existsSync(outM4aPath) && fs.statSync(outM4aPath).size > 1024;
      }
    }
    return false;
  } catch (_) {
    return false;
  } finally {
    try { fs.rmSync(aiTmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

function buildQuadFilterComplex(mode) {
  if (mode === 'surround51') {
    return (
      '[0:a]aresample=44100,asplit=2[raw_orig][raw_cut];' +
      '[raw_orig]aformat=channel_layouts=stereo[orig];' +
      '[raw_cut]aformat=channel_layouts=5.1,pan=stereo|c0=0.85*FL+0.60*BL+0.50*LFE+0.03*FC|c1=0.85*FR+0.60*BR+0.50*LFE+0.03*FC[cut];' +
      '[orig][cut]amerge=inputs=2[quad]'
    );
  }
  if (mode === 'mono_band') {
    return (
      '[0:a]aresample=44100,aformat=channel_layouts=stereo,asplit=2[orig][src];' +
      '[src]asplit=3[a_lo][a_hi][a_res];' +
      '[a_lo]lowpass=f=210,volume=0.88[lo];' +
      '[a_hi]highpass=f=4500,volume=0.35[hi];' +
      '[a_res]volume=0.07[res];' +
      '[lo][hi][res]amix=inputs=3:duration=shortest:normalize=0[cut];' +
      '[orig][cut]amerge=inputs=2[quad]'
    );
  }
  // True stereo: keep stereo side signal (L-R) at full level while cancelling center-panned speech (mlev=-36dB)
  // and restoring center sub-bass (<180Hz) for explosions/punches/rumble.
  return (
    '[0:a]aresample=44100,aformat=channel_layouts=stereo,asplit=2[orig][src];' +
    '[src]asplit=2[a_side][a_sub];' +
    '[a_side]stereotools=mlev=0.015625:slev=1.0[side];' +
    '[a_sub]pan=stereo|c0=0.5*FL+0.5*FR|c1=0.5*FL+0.5*FR,lowpass=f=180,volume=0.90[sub];' +
    '[side][sub]amix=inputs=2:duration=shortest:normalize=0[cut];' +
    '[orig][cut]amerge=inputs=2[quad]'
  );
}

/**
 * Sample-by-sample streaming blender over quad PCM ([L_orig, R_orig, L_cut, R_cut]).
 * Crossfades smoothly between untouched SFX/BGM (between speech) and vocal-removed stem (during speech).
 */
async function streamBlendSpeechRemovalToM4a(mediaPath, mode, speechIntervals, outM4aPath) {
  const filterComplex = buildQuadFilterComplex(mode);
  const fadeSamples = Math.round(0.085 * TARGET_SAMPLE_RATE); // 85ms smooth transition
  const intervalSamples = speechIntervals.map((iv) => ({
    s: Math.round((iv.startMs / 1000) * TARGET_SAMPLE_RATE),
    e: Math.round((iv.endMs / 1000) * TARGET_SAMPLE_RATE)
  }));

  await new Promise((resolve, reject) => {
    const decoder = spawn(
      'ffmpeg',
      ['-v', 'error', '-i', mediaPath, '-vn', '-filter_complex', filterComplex, '-map', '[quad]', '-ac', '4', '-ar', String(TARGET_SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const encoder = spawn(
      'ffmpeg',
      ['-y', '-v', 'error', '-f', 's16le', '-ar', String(TARGET_SAMPLE_RATE), '-ac', '2', '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outM4aPath],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );

    let errTail = '';
    decoder.stderr.on('data', (d) => { errTail = (errTail + d.toString('utf8')).slice(-600); });
    encoder.stderr.on('data', (d) => { errTail = (errTail + d.toString('utf8')).slice(-600); });

    let decDone = false;
    let encDone = false;
    let encCode = null;
    let decCode = null;
    let settled = false;
    const maybeFinish = () => {
      if (settled || !decDone || !encDone) return;
      settled = true;
      if (decCode === 0 && encCode === 0) resolve();
      else reject(new Error(`SFX vocal-removal pipeline failed (${decCode}/${encCode}): ${errTail}`));
    };

    decoder.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    encoder.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    decoder.stdout.on('end', () => {
      try { encoder.stdin.end(); } catch (_) {}
    });
    decoder.on('close', (code) => {
      decDone = true;
      decCode = code;
      maybeFinish();
    });
    encoder.on('close', (code) => {
      encDone = true;
      encCode = code;
      maybeFinish();
    });

    let leftover = Buffer.alloc(0);
    let sampleIdx = 0;
    let ivIdx = 0;

    const gainAtSample = (n) => {
      if (intervalSamples.length === 0) return 1.0; // No VAD cues -> continuous vocal suppression
      while (ivIdx < intervalSamples.length && n > intervalSamples[ivIdx].e + fadeSamples) {
        ivIdx++;
      }
      if (ivIdx >= intervalSamples.length) return 0.0;
      const { s, e } = intervalSamples[ivIdx];
      if (n < s - fadeSamples) return 0.0;
      if (n < s) return (n - (s - fadeSamples)) / fadeSamples;
      if (n <= e) return 1.0;
      return Math.max(0, 1 - (n - e) / fadeSamples);
    };

    decoder.stdout.on('data', (chunk) => {
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
      const frameCount = Math.floor(buf.length / 8);
      const aligned = frameCount * 8;
      leftover = aligned < buf.length ? buf.subarray(aligned) : Buffer.alloc(0);
      if (frameCount === 0) return;

      const out = Buffer.allocUnsafe(frameCount * 4);
      for (let f = 0; f < frameCount; f++) {
        const off = f * 8;
        const lOrig = buf.readInt16LE(off);
        const rOrig = buf.readInt16LE(off + 2);
        const lCut = buf.readInt16LE(off + 4);
        const rCut = buf.readInt16LE(off + 6);

        const g = gainAtSample(sampleIdx++);
        const lOut = Math.max(-32768, Math.min(32767, Math.round(lOrig * (1 - g) + lCut * g)));
        const rOut = Math.max(-32768, Math.min(32767, Math.round(rOrig * (1 - g) + rCut * g)));

        const outOff = f * 4;
        out.writeInt16LE(lOut, outOff);
        out.writeInt16LE(rOut, outOff + 2);
      }

      if (!encoder.stdin.write(out)) {
        decoder.stdout.pause();
        encoder.stdin.once('drain', () => decoder.stdout.resume());
      }
    });
  });
}

/**
 * Extract & cache an SFX/BGM-preserved, original-speaker-removed audio file (.m4a) for a video.
 * Returns null if the media has no audio stream.
 */
async function extractCleanSfxTrack(mediaPath, outM4aPath, options = {}) {
  if (!mediaPath || !fs.existsSync(mediaPath)) return null;
  const info = probeAudioStream(mediaPath);
  if (!info.hasAudio) return null;

  const stat = fs.statSync(mediaPath);
  const workDir = options.workDir || path.dirname(outM4aPath);
  fs.mkdirSync(path.dirname(outM4aPath), { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const metaPath = `${outM4aPath}.meta.json`;
  const aiSep = options.skipAi ? null : detectAiSeparator();
  const modeKey = aiSep ? `ai_${aiSep.tool}` : 'dsp_vad';

  if (!options.force && fs.existsSync(outM4aPath) && fs.statSync(outM4aPath).size > 1024 && fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (
        meta.version === SFX_CACHE_VERSION &&
        meta.sourceSize === stat.size &&
        meta.sourceMtimeMs === Math.round(stat.mtimeMs) &&
        meta.mode === modeKey
      ) {
        return outM4aPath;
      }
    } catch (_) {}
  }

  const tmpOut = `${outM4aPath}.tmp_${process.pid}_${Date.now()}.m4a`;
  try {
    let usedMethod = modeKey;
    let builtByAi = false;

    if (aiSep) {
      builtByAi = await tryAiStemExtraction(aiSep, mediaPath, tmpOut, workDir);
    }

    if (!builtByAi) {
      usedMethod = 'dsp_vad';
      const speechIntervals = await detectSileroVadIntervals(mediaPath, workDir, options.cues || []);
      let dspMode = 'stereo_side';
      if (info.channels >= 6) {
        dspMode = 'surround51';
      } else if (info.channels <= 1) {
        dspMode = 'mono_band';
      } else {
        const sideRatio = await measureStereoSideRatio(mediaPath);
        if (sideRatio < 0.08) {
          dspMode = 'mono_band';
        }
      }
      await streamBlendSpeechRemovalToM4a(mediaPath, dspMode, speechIntervals, tmpOut);
    }

    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size < 512) {
      return null;
    }

    fs.renameSync(tmpOut, outM4aPath);
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        version: SFX_CACHE_VERSION,
        sourceSize: stat.size,
        sourceMtimeMs: Math.round(stat.mtimeMs),
        mode: builtByAi ? modeKey : usedMethod
      }),
      'utf8'
    );
    return outM4aPath;
  } finally {
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (_) {}
  }
}

module.exports = {
  detectAiSeparator,
  findJobWorkDir,
  probeAudioStream,
  measureStereoSideRatio,
  mergeSpeechIntervals,
  detectSileroVadIntervals,
  extractCleanSfxTrack
};
