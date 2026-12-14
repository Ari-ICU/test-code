const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const util = require('util');

const {
  extractSpectralEmbedding,
  clusterSpeakers,
  detectCueEmotion,
  getEmotionProsody
} = require('./speakerDiarizer');

const execFileAsync = util.promisify(execFile);

const VOICE_PROFILE_VERSION = 2;

const NEURAL_VOICE_MAP = {
  km: { male: 'km-KH-PisethNeural', female: 'km-KH-SreymomNeural', maleF0: 126, femaleF0: 218 },
  en: { male: 'en-US-ChristopherNeural', female: 'en-US-AriaNeural', maleF0: 120, femaleF0: 210 },
  zh: { male: 'zh-CN-YunxiNeural', female: 'zh-CN-XiaoxiaoNeural', maleF0: 128, femaleF0: 222 },
  vi: { male: 'vi-VN-NamMinhNeural', female: 'vi-VN-HoaiMyNeural', maleF0: 128, femaleF0: 220 },
  ja: { male: 'ja-JP-KeitaNeural', female: 'ja-JP-NanamiNeural', maleF0: 124, femaleF0: 225 },
  ko: { male: 'ko-KR-InJoonNeural', female: 'ko-KR-SunHiNeural', maleF0: 122, femaleF0: 218 },
  fr: { male: 'fr-FR-HenriNeural', female: 'fr-FR-DeniseNeural', maleF0: 122, femaleF0: 212 },
  es: { male: 'es-ES-AlvaroNeural', female: 'es-ES-ElviraNeural', maleF0: 122, femaleF0: 214 },
  id: { male: 'id-ID-ArdiNeural', female: 'id-ID-GadisNeural', maleF0: 125, femaleF0: 216 }
};

function findFirstExisting(paths) {
  for (const p of paths) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Detect optional local zero-shot neural voice converter (Seed-VC or OpenVoice CLI) if installed.
 */
function detectLocalVoiceCloner() {
  const backendRoot = path.resolve(__dirname, '..', '..');
  const candidates = [
    {
      tool: 'seed-vc',
      paths: [
        path.join(backendRoot, '.venv', 'bin', 'seed-vc'),
        '/opt/homebrew/bin/seed-vc',
        '/usr/local/bin/seed-vc'
      ]
    },
    {
      tool: 'openvoice-cli',
      paths: [
        path.join(backendRoot, '.venv', 'bin', 'openvoice-cli'),
        '/opt/homebrew/bin/openvoice-cli',
        '/usr/local/bin/openvoice-cli'
      ]
    }
  ];
  for (const c of candidates) {
    const bin = findFirstExisting(c.paths);
    if (bin) return { tool: c.tool, bin };
  }
  return null;
}

/**
 * YIN cumulative mean normalized difference fundamental pitch (F0) estimator on a 16kHz Int16 frame.
 * Returns F0 in Hz within [78..310] for clean voiced speech frames, or null for silence/noise/unvoiced.
 */
function estimateFramePitchYin(pcmBuf, startSample, totalSamples, sampleRate = 16000) {
  const minLag = Math.ceil(sampleRate / 310); // ~52 samples
  const maxLag = Math.floor(sampleRate / 78); // ~205 samples
  const winLen = 256;
  if (startSample + winLen + maxLag >= totalSamples) return null;

  let sumSq = 0;
  let zc = 0;
  let prevS = pcmBuf.readInt16LE(startSample * 2);
  for (let i = 0; i < winLen; i++) {
    const s = pcmBuf.readInt16LE((startSample + i) * 2);
    sumSq += s * s;
    if ((s >= 0 && prevS < 0) || (s < 0 && prevS >= 0)) zc++;
    prevS = s;
  }
  const rms = Math.sqrt(sumSq / winLen);
  const zcr = zc / winLen;
  if (rms < 250 || zcr > 0.34) return null;

  const diff = new Float64Array(maxLag + 1);
  const cmnd = new Float64Array(maxLag + 1);
  cmnd[0] = 1.0;

  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    let d = 0;
    for (let j = 0; j < winLen; j++) {
      const a = pcmBuf.readInt16LE((startSample + j) * 2);
      const b = pcmBuf.readInt16LE((startSample + j + tau) * 2);
      const delta = a - b;
      d += delta * delta;
    }
    diff[tau] = d;
    runningSum += d;
    cmnd[tau] = runningSum > 0 ? (d * tau) / runningSum : 1.0;
  }

  const threshold = 0.22;
  let chosenTau = -1;
  for (let tau = minLag; tau < maxLag; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 < maxLag && cmnd[tau + 1] < cmnd[tau]) {
        tau++;
      }
      chosenTau = tau;
      break;
    }
  }

  if (chosenTau === -1) {
    let minVal = 1.0;
    let minIdx = -1;
    for (let tau = minLag; tau < maxLag; tau++) {
      if (cmnd[tau] < minVal) {
        minVal = cmnd[tau];
        minIdx = tau;
      }
    }
    if (minVal < 0.30) chosenTau = minIdx;
  }
  if (chosenTau <= 0) return null;

  // Parabolic refinement around chosenTau for sub-Hz precision
  let refinedTau = chosenTau;
  if (chosenTau > 1 && chosenTau < maxLag) {
    const y0 = cmnd[chosenTau - 1];
    const y1 = cmnd[chosenTau];
    const y2 = cmnd[chosenTau + 1];
    const denom = 2 * (2 * y1 - y2 - y0);
    if (Math.abs(denom) > 1e-9) {
      const shift = (y2 - y0) / denom;
      if (Math.abs(shift) < 1) refinedTau = chosenTau + shift;
    }
  }

  const f0 = sampleRate / refinedTau;
  return f0 >= 78 && f0 <= 310 ? f0 : null;
}

/**
 * Analyze a 16kHz PCM slice [s0..s1] to extract the speaker's F0, gender, 3-band vocal timbre, and energy.
 */
function analyzeSpeakerSlicePcm(pcmBuf, startSample, endSample, sampleRate = 16000) {
  const totalSamples = Math.floor(pcmBuf.length / 2);
  const s0 = Math.max(0, Math.min(totalSamples - 1, startSample));
  const s1 = Math.max(s0, Math.min(totalSamples, endSample));
  const len = s1 - s0;
  if (len < 600) return null;

  const hop = 256; // 16ms hop
  const pitches = [];
  for (let pos = s0; pos + 470 < s1; pos += hop) {
    const f0 = estimateFramePitchYin(pcmBuf, pos, s1, sampleRate);
    if (f0 !== null) pitches.push(f0);
  }

  // 1-pole IIR split at 260Hz (chest warmth) and 1150Hz (throat body vs bright presence)
  const aLow = Math.exp((-2 * Math.PI * 260) / sampleRate);
  const aMid = Math.exp((-2 * Math.PI * 1150) / sampleRate);
  let lpLow = 0;
  let lpMid = 0;
  let eLow = 0;
  let eMid = 0;
  let eHigh = 0;
  let eTot = 0;

  for (let i = s0; i < s1; i++) {
    const x = pcmBuf.readInt16LE(i * 2);
    lpLow = (1 - aLow) * x + aLow * lpLow;
    lpMid = (1 - aMid) * x + aMid * lpMid;
    const bandL = lpLow;
    const bandM = lpMid - lpLow;
    const bandH = x - lpMid;
    eLow += bandL * bandL;
    eMid += bandM * bandM;
    eHigh += bandH * bandH;
    eTot += x * x;
  }

  const rms = Math.sqrt(eTot / Math.max(1, len));
  if (pitches.length === 0) {
    return null;
  }

  pitches.sort((a, b) => a - b);
  const medianF0 = pitches[Math.floor(pitches.length / 2)];
  const clampedF0 = Math.max(84, Math.min(295, Math.round(medianF0)));
  const gender = clampedF0 < 168 ? 'male' : 'female';

  const safeTot = Math.max(1, eLow + eMid + eHigh);
  const lowFrac = eLow / safeTot;
  const highFrac = eHigh / safeTot;

  // Map relative spectral ratios into musical EQ dB offsets for speaker timbre transfer
  const warmthDb = Number(Math.max(-2.5, Math.min(4.8, (lowFrac - 0.34) * 14)).toFixed(1));
  const presenceDb = Number(Math.max(-2.0, Math.min(4.2, (highFrac - 0.18) * 16)).toFixed(1));
  const bodyDb = Number(Math.max(-2.0, Math.min(2.8, (0.48 - lowFrac - highFrac) * 8)).toFixed(1));

  let roleLabel = gender === 'male' ? 'Male' : 'Female';
  if (clampedF0 <= 106) roleLabel = 'Deep Elder';
  else if (clampedF0 <= 142) roleLabel = 'Male Hero';
  else if (clampedF0 < 168) roleLabel = 'Young Male';
  else if (clampedF0 <= 215) roleLabel = 'Female';
  else roleLabel = 'Young Female';

  const spec = extractSpectralEmbedding(pcmBuf, s0, s1, sampleRate);

  return {
    gender,
    f0Hz: clampedF0,
    warmthDb,
    bodyDb,
    presenceDb,
    rms,
    voicedFrames: pitches.length,
    bandFracs: spec?.bandFracs || [lowFrac, 0.25, 0.25, highFrac, 0.08],
    zcr: spec?.zcr ?? 0.1,
    label: roleLabel
  };
}

/**
 * Decode center speech channel of a movie at 16kHz mono and compute per-cue character voice profiles.
 * Attaches `voiceProfile` onto each cue and caches in `workDir/voice_profiles.json`.
 */
async function extractCueVoiceProfiles(mediaPath, cues, workDir = null) {
  if (!mediaPath || !fs.existsSync(mediaPath) || !Array.isArray(cues) || cues.length === 0) {
    return cues;
  }

  const sigInput = cues.map((c) => `${c.startMs || 0}-${c.endMs || 0}`).join('|');
  const sigHash = crypto.createHash('sha1').update(`${VOICE_PROFILE_VERSION}:${sigInput}`).digest('hex');
  const cachePath = workDir ? path.join(workDir, 'voice_profiles.json') : null;

  if (cachePath && fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (cached.sigHash === sigHash && Array.isArray(cached.profiles) && cached.profiles.length === cues.length) {
        for (let i = 0; i < cues.length; i++) {
          if (cached.profiles[i]) cues[i].voiceProfile = cached.profiles[i];
        }
        return cues;
      }
    } catch (_) {}
  }

  const sampleRate = 16000;
  const pcmBuf = await new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', mediaPath,
        '-vn',
        '-af', 'highpass=f=75,lowpass=f=3800',
        '-ac', '1',
        '-ar', String(sampleRate),
        '-f', 's16le',
        'pipe:1'
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else resolve(Buffer.alloc(0));
    });
  }).catch(() => Buffer.alloc(0));

  if (pcmBuf.length < 1600) return cues;

  const rawProfiles = cues.map((cue) => {
    const sSample = Math.round(((cue.startMs ?? 0) / 1000) * sampleRate);
    const eSample = Math.round(((cue.endMs ?? (cue.startMs ?? 0) + 1500) / 1000) * sampleRate);
    const feat = analyzeSpeakerSlicePcm(pcmBuf, sSample, eSample, sampleRate);
    if (feat && cue.speaker) {
      feat.speakerHint = cue.speaker;
    }
    return feat;
  });

  // Episode-wide acoustic speaker diarization & hierarchical clustering:
  // Locks each character's gender, canonical pitch register, and vocal timbre across all cues.
  const { speakerIds, speakers } = clusterSpeakers(rawProfiles);

  const finalProfiles = cues.map((cue, idx) => {
    const spkId = speakerIds[idx] || 'SPEAKER_01';
    const spk = speakers[spkId] || {
      speakerId: spkId,
      gender: 'male',
      f0Hz: 124,
      warmthDb: 1.2,
      bodyDb: 0.5,
      presenceDb: 1.5,
      medianRms: 1800,
      label: 'Male Hero'
    };
    const raw = rawProfiles[idx];
    const emotion = detectCueEmotion(cue, raw, spk);
    const prosody = getEmotionProsody(emotion);
    const rawEnergyRatio =
      raw && spk.medianRms > 0
        ? Math.max(0.78, Math.min(1.24, raw.rms / spk.medianRms))
        : 1.0;
    const energyRatio = Number(
      Math.max(0.76, Math.min(1.25, rawEnergyRatio * 0.55 + prosody.energyGain * 0.45)).toFixed(2)
    );
    return {
      speakerId: spkId,
      gender: spk.gender,
      f0Hz: spk.f0Hz,
      warmthDb: Number((spk.warmthDb + prosody.warmthBoostDb).toFixed(1)),
      bodyDb: spk.bodyDb,
      presenceDb: Number((spk.presenceDb + prosody.presenceBoostDb).toFixed(1)),
      energyRatio,
      emotion,
      label: spk.label
    };
  });

  for (let i = 0; i < cues.length; i++) {
    cues[i].voiceProfile = finalProfiles[i];
    cues[i].speakerId = finalProfiles[i].speakerId;
    cues[i].emotion = finalProfiles[i].emotion;
  }

  if (cachePath) {
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify({ sigHash, speakers, profiles: finalProfiles }), 'utf8');
    } catch (_) {}
  }

  return cues;
}

/**
 * Generate Edge Read-Aloud Sec-MS-GEC security token for natural human neural speech.
 */
function generateSecMsGec(trustedToken) {
  const winEpochOffset = 11644473600;
  const nowSec = Math.floor(Date.now() / 1000) + winEpochOffset;
  const rounded = nowSec - (nowSec % 300);
  const ticks = BigInt(rounded) * 10000000n;
  return crypto
    .createHash('sha256')
    .update(`${ticks.toString()}${trustedToken}`, 'ascii')
    .digest('hex')
    .toUpperCase();
}

function escapeSsml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function findEdgeTtsBinary() {
  const candidates = [
    '/Library/Frameworks/Python.framework/Versions/3.13/bin/edge-tts',
    '/Library/Frameworks/Python.framework/Versions/3.12/bin/edge-tts',
    '/Library/Frameworks/Python.framework/Versions/3.11/bin/edge-tts',
    '/opt/homebrew/bin/edge-tts',
    '/usr/local/bin/edge-tts',
    path.join(process.env.HOME || '', '.local', 'bin', 'edge-tts')
  ];
  return findFirstExisting(candidates);
}

/**
 * Synthesize natural human studio speech (`km-KH-PisethNeural` male / `km-KH-SreymomNeural` female)
 * with emotion-matched rate, pitch, and volume prosody.
 * Prefers installed `edge-tts` CLI (always up-to-date Microsoft auth & crystal-clear native Khmer accent),
 * with native WebSocket fallback.
 */
async function synthesizeNaturalHumanVoice(text, lang = 'km', gender = 'male', timeoutMs = 8000, options = {}) {
  const code = String(lang || 'km').toLowerCase().slice(0, 2);
  const voiceCfg = NEURAL_VOICE_MAP[code] || NEURAL_VOICE_MAP.km;
  const targetGender = gender === 'female' ? 'female' : 'male';
  const voiceName = targetGender === 'female' ? voiceCfg.female : voiceCfg.male;
  const baseF0 = targetGender === 'female' ? voiceCfg.femaleF0 : voiceCfg.maleF0;
  const langLocale = voiceName.split('-').slice(0, 2).join('-');

  const prosody = getEmotionProsody(options?.emotion || 'neutral');
  const ratePct = Math.max(-20, Math.min(25, Math.round(options?.ratePct ?? prosody.edgeRatePct)));
  const pitchHz = Math.max(-12, Math.min(12, Math.round(options?.pitchHz ?? prosody.edgePitchHz)));
  const volumePct = Math.max(-25, Math.min(15, Math.round(options?.volumePct ?? prosody.edgeVolumePct)));
  const rateArg = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;
  const pitchArg = `${pitchHz >= 0 ? '+' : ''}${pitchHz}Hz`;
  const volumeArg = `${volumePct >= 0 ? '+' : ''}${volumePct}%`;

  // 1. Primary: edge-tts CLI (authentic native Cambodian Khmer voices: Piseth & Sreymom)
  const edgeTtsBin = findEdgeTtsBinary();
  if (edgeTtsBin) {
    const tmpMp3 = path.join('/tmp', `edge_tts_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.mp3`);
    try {
      await execFileAsync(
        edgeTtsBin,
        [
          '--voice', voiceName,
          `--rate=${rateArg}`,
          `--pitch=${pitchArg}`,
          `--volume=${volumeArg}`,
          '--text', String(text || '').trim(),
          '--write-media', tmpMp3
        ],
        { timeout: timeoutMs }
      );
      if (fs.existsSync(tmpMp3)) {
        const buf = fs.readFileSync(tmpMp3);
        if (buf.length > 256) {
          return { buffer: buf, baseF0, baseGender: targetGender, isNativeNeural: true, emotion: prosody.emotion };
        }
      }
    } catch (_) {
      // Fall through to WebSocket fallback
    } finally {
      try { if (fs.existsSync(tmpMp3)) fs.unlinkSync(tmpMp3); } catch (_) {}
    }
  }

  if (typeof WebSocket !== 'function') return null;

  const trustedToken = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  const reqId = crypto.randomBytes(16).toString('hex');
  const gec = generateSecMsGec(trustedToken);
  const wsUrl =
    `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
    `?TrustedClientToken=${trustedToken}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=1-130.0.2849.68&ConnectionId=${reqId}`;

  return new Promise((resolve) => {
    let settled = false;
    const audioChunks = [];
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch (_) {}
      resolve(val);
    };

    let ws;
    try {
      ws = new WebSocket(wsUrl, {
        headers: {
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'
        }
      });
      ws.binaryType = 'arraybuffer';
    } catch (_) {
      try {
        ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
      } catch (__) {
        return resolve(null);
      }
    }

    const timer = setTimeout(() => finish(null), timeoutMs);

    ws.onopen = () => {
      const cfgMsg =
        `X-Timestamp:${new Date().toISOString()}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: 'audio-24khz-96kbitrate-mono-mp3'
              }
            }
          }
        });
      ws.send(cfgMsg);

      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${langLocale}'>` +
        `<voice name='${voiceName}'><prosody rate='${rateArg}' pitch='${pitchArg}' volume='${volumeArg}'>${escapeSsml(text)}</prosody></voice>` +
        `</speak>`;
      const ssmlMsg =
        `X-RequestId:${reqId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${new Date().toISOString()}Z\r\n` +
        `Path:ssml\r\n\r\n` +
        ssml;
      ws.send(ssmlMsg);
    };

    ws.onmessage = (evt) => {
      if (typeof evt.data === 'string') {
        if (evt.data.includes('Path:turn.end')) {
          const buf = Buffer.concat(audioChunks);
          finish(buf.length > 128 ? { buffer: buf, baseF0, baseGender: targetGender } : null);
        }
      } else if (evt.data instanceof ArrayBuffer) {
        const raw = Buffer.from(evt.data);
        if (raw.length > 2) {
          const headerLen = raw.readUInt16BE(0);
          if (raw.length > 2 + headerLen) {
            const headerStr = raw.subarray(2, 2 + headerLen).toString('utf8');
            if (headerStr.includes('Path:audio')) {
              audioChunks.push(raw.subarray(2 + headerLen));
            }
          }
        }
      }
    };

    ws.onerror = () => finish(null);
    ws.onclose = () => {
      const buf = Buffer.concat(audioChunks);
      finish(buf.length > 128 ? { buffer: buf, baseF0, baseGender: targetGender } : null);
    };
  });
}

function buildAtempoChainForRatio(tempo) {
  const parts = [];
  let rem = Math.max(0.25, Math.min(4.0, Number(tempo) || 1.0));
  while (rem > 2.0) {
    parts.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    parts.push('atempo=0.5');
    rem /= 0.5;
  }
  parts.push(`atempo=${rem.toFixed(4)}`);
  return parts.join(',');
}

/**
 * Optional local neural timbre conversion if Seed-VC or OpenVoice CLI is installed on the host.
 */
async function tryLocalNeuralVoiceClone(cloner, baseMp3Buf, mediaPath, cue, workDir) {
  if (!cloner || !mediaPath || !fs.existsSync(mediaPath) || !cue) return null;
  const tmpDir = fs.mkdtempSync(path.join(workDir || '/tmp', '_vc_'));
  const srcSpeechPath = path.join(tmpDir, 'src_speech.wav');
  const refVoicePath = path.join(tmpDir, 'ref_speaker.wav');
  const outClonedPath = path.join(tmpDir, 'cloned.wav');
  try {
    const startSec = Math.max(0, (cue.startMs ?? 0) / 1000);
    const durSec = Math.max(1.4, Math.min(4.0, ((cue.endMs ?? 2000) - (cue.startMs ?? 0)) / 1000));
    fs.writeFileSync(path.join(tmpDir, 'base.mp3'), baseMp3Buf);
    await Promise.all([
      execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', path.join(tmpDir, 'base.mp3'), '-ar', '24000', '-ac', '1', srcSpeechPath]),
      execFileAsync('ffmpeg', ['-y', '-v', 'error', '-ss', String(startSec), '-t', String(durSec), '-i', mediaPath, '-vn', '-af', 'highpass=f=80,lowpass=f=7500', '-ar', '24000', '-ac', '1', refVoicePath])
    ]);
    if (cloner.tool === 'openvoice-cli') {
      await execFileAsync(cloner.bin, ['single', '-i', srcSpeechPath, '-r', refVoicePath, '-o', outClonedPath], { timeout: 60000 });
    } else if (cloner.tool === 'seed-vc') {
      await execFileAsync(cloner.bin, ['--source', srcSpeechPath, '--target', refVoicePath, '--output', outClonedPath], { timeout: 60000 });
    }
    if (fs.existsSync(outClonedPath) && fs.statSync(outClonedPath).size > 512) {
      const mp3Path = path.join(tmpDir, 'cloned.mp3');
      await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', outClonedPath, '-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', mp3Path]);
      if (fs.existsSync(mp3Path)) return fs.readFileSync(mp3Path);
    }
    return null;
  } catch (_) {
    return null;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Transform a base Khmer speech MP3 clip to match the movie character's vocal pitch (F0),
 * gender vocal-tract formants, 3-band spectral envelope (chest warmth / body / presence),
 * and emotional intensity while keeping exact duration.
 */
async function cloneVoiceToCharacterProfile(baseMp3Buf, profile, options = {}) {
  if (!Buffer.isBuffer(baseMp3Buf) || baseMp3Buf.length === 0 || !profile) {
    return baseMp3Buf;
  }

  // 1. Upgrade automatically to neural timbre conversion if Seed-VC / OpenVoice CLI is installed
  const localCloner = options.skipNeural ? null : detectLocalVoiceCloner();
  if (localCloner && options.videoPath && options.cue) {
    const neuralBuf = await tryLocalNeuralVoiceClone(localCloner, baseMp3Buf, options.videoPath, options.cue, options.workDir);
    if (neuralBuf && neuralBuf.length > 256) return neuralBuf;
  }

  // 2. Clarity-First Studio Voice Polish (preserves 100% authentic Khmer accent & vowel register!)
  const sampleRate = 24000;
  const targetGender = profile.gender === 'female' ? 'female' : 'male';
  const defaultF0 = targetGender === 'female' ? 218 : 126;
  const targetF0 = Math.max(84, Math.min(295, Number(profile.f0Hz) || defaultF0));
  const baseGender = options.baseGender || 'female';
  const baseF0 = Number(options.baseF0) || (baseGender === 'male' ? 126 : 218);

  // Never aggressively pitch-warp (0.56x asetrate destroys Khmer pronunciation & accent!)
  let pitchRatio = targetF0 / baseF0;
  const crossGenderToMale = baseGender === 'female' && targetGender === 'male';
  if (crossGenderToMale) {
    // Gentle pitch adjustment only so Google TTS fallback remains 100% intelligible Khmer
    pitchRatio = Math.max(0.88, Math.min(0.96, pitchRatio));
  } else {
    // Native Khmer neural voice already matches gender — keep natural Khmer register intact (max ±5%)
    pitchRatio = Math.max(0.95, Math.min(1.05, pitchRatio));
  }

  const needsSubtlePitch = Math.abs(pitchRatio - 1.0) >= 0.035;
  const shiftedRate = Math.round(sampleRate * pitchRatio);
  const tempoFix = 1.0 / pitchRatio;
  const atempoChain = buildAtempoChainForRatio(tempoFix);

  const energyGain = Math.max(0.76, Math.min(1.22, Number(profile.energyRatio) || 1.0));
  const warmthEq = Math.max(-2.5, Math.min(3.5, Number(profile.warmthDb) || 0));
  const presenceEq = Math.max(-2.0, Math.min(3.5, Number(profile.presenceDb) || 1.4));

  const filters = [`aresample=${sampleRate}`];
  if (needsSubtlePitch) {
    filters.push(`asetrate=${shiftedRate}`, `aresample=${sampleRate}`, atempoChain);
  }
  filters.push('highpass=f=75');
  if (Math.abs(warmthEq) >= 0.4) {
    filters.push(`equalizer=f=220:t=q:w=1.0:g=${(warmthEq * 0.65).toFixed(1)}`);
  }
  filters.push(
    `equalizer=f=2400:t=q:w=1.2:g=${(1.0 + presenceEq * 0.5).toFixed(1)}`,
    `volume=${energyGain.toFixed(2)}`,
    'acompressor=threshold=-18dB:ratio=2.0:attack=10:release=140:makeup=1.2',
    'alimiter=limit=0.94'
  );

  return new Promise((resolve) => {
    const child = spawn(
      'ffmpeg',
      [
        '-v', 'error',
        '-i', 'pipe:0',
        '-vn',
        '-af', filters.join(','),
        '-ar', String(sampleRate),
        '-ac', '1',
        '-f', 'mp3',
        '-b:a', '96k',
        'pipe:1'
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] }
    );
    const outChunks = [];
    child.stdout.on('data', (d) => outChunks.push(d));
    child.on('error', () => resolve(baseMp3Buf));
    child.on('close', (code) => {
      const out = Buffer.concat(outChunks);
      resolve(code === 0 && out.length > 128 ? out : baseMp3Buf);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(baseMp3Buf);
  });
}

module.exports = {
  detectLocalVoiceCloner,
  estimateFramePitchYin,
  analyzeSpeakerSlicePcm,
  extractCueVoiceProfiles,
  synthesizeNaturalHumanVoice,
  cloneVoiceToCharacterProfile
};
