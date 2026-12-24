
const { execFile } = require('child_process');
const util = require('util');
const fs = require('fs');
const path = require('path');
const { parseSubtitles, formatMsToSrtTime } = require('./subtitleParser');
const { extractHardsubTimeline, alignChunkWithHardsubs } = require('./hardsubAligner');

const execFileAsync = util.promisify(execFile);

function findExecutable(candidates) {
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function getWhisperPaths() {
  const backendRoot = path.resolve(__dirname, '..', '..');
  const modelsDir = path.join(backendRoot, 'data', 'models');
  const whisperCli = findExecutable([
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli'
  ]);
  const vadCli = findExecutable([
    '/opt/homebrew/bin/whisper-vad-speech-segments',
    '/usr/local/bin/whisper-vad-speech-segments'
  ]);
  const whisperModel = findExecutable([
    path.join(modelsDir, 'ggml-large-v3.bin'),
    path.join(modelsDir, 'ggml-medium.bin'),
    path.join(modelsDir, 'ggml-small.bin'),
    path.join(modelsDir, 'ggml-base.bin'),
    path.join(modelsDir, 'ggml-tiny.bin')
  ]);
  const vadModel = findExecutable([
    path.join(modelsDir, 'ggml-silero-v6.2.0.bin'),
    path.join(modelsDir, 'ggml-silero-v5.1.2.bin')
  ]);

  return {
    available: Boolean(whisperCli && whisperModel),
    whisperCli,
    vadCli,
    whisperModel,
    vadModel
  };
}

/**
 * Extract clean source dialogue line (strips ORIGINAL:/TRANSLATION: wrappers when present).
 */
function extractSourceDialogueText(rawText) {
  if (!rawText) return '';
  const lines = String(rawText).split(/\r?\n/);
  const origLine = lines.find((l) => /^ORIGINAL\s*:/i.test(l.trim()));
  const picked = origLine !== undefined ? origLine : lines[0] || '';
  return picked.replace(/^ORIGINAL\s*:\s*/i, '').trim();
}

/**
 * Clean Whisper cues using Silero VAD segments:
 * - Collapses multi-cue hallucination repeat loops (1..4 cue cycles) and prefers VAD-backed timestamps
 * - Re-anchors 30s-window-slipped Whisper blocks onto an uncovered multi-segment VAD speech burst
 *   using duration-weighted assignment (so multi-clause cues get proportionally more VAD sub-segments)
 * - Keeps non-VAD cues (except <5s intro hallucinations) so soft/BGM-heavy scenes are never lost
 * - Snaps start/end boundaries to acoustic speech edges within ±450ms
 */
function refineWhisperCuesWithVad(rawCues, vadSegments) {
  if (!Array.isArray(vadSegments) || vadSegments.length === 0) {
    return rawCues;
  }

  const maxVadMs = vadSegments[vadSegments.length - 1].endMs;
  const hasVadOverlap = (s, e) => vadSegments.some((v) => v.endMs > s && v.startMs < e);

  // 1) Collapse 1..4 cue repeat loops, pulling earlier non-VAD loop occurrences forward when the tail hits real VAD
  const dedupedLoops = [];
  for (let i = 0; i < rawCues.length; i++) {
    const c = rawCues[i];
    let recentMatch = null;
    for (let back = 1; back <= 6 && dedupedLoops.length - back >= 0; back++) {
      const cand = dedupedLoops[dedupedLoops.length - back];
      if (cand.text === c.text && c.startMs - cand.endMs < 35000) {
        recentMatch = cand;
        break;
      }
    }
    // Repeated dialogue with acoustic support at both locations is real evidence.
    if (recentMatch && c.startMs >= recentMatch.endMs &&
        hasVadOverlap(recentMatch.startMs,recentMatch.endMs) && hasVadOverlap(c.startMs,c.endMs)) {
      dedupedLoops.push({...c});
      continue;
    }
    if (recentMatch) {
      if (!hasVadOverlap(recentMatch.startMs, recentMatch.endMs) && hasVadOverlap(c.startMs, c.endMs)) {
        recentMatch.words = c.words;
        recentMatch.startMs = c.startMs;
        recentMatch.endMs = c.endMs;
        recentMatch.startTime = c.startTime;
        recentMatch.endTime = c.endTime;
        recentMatch._loopTailVad = true;
      }
      continue;
    }
    dedupedLoops.push({ ...c });
  }
  dedupedLoops.sort((a, b) => a.startMs - b.startMs);

  // If a non-VAD prefix leads directly into a VAD-backed repeat-loop cue within 25s (e.g. Whisper loop starting at 60s
  // before real speech at 81.7..89.2s), pull that non-VAD prefix onto the enclosing VAD speech cluster of the loop tail
  for (let idx = 0; idx < dedupedLoops.length; idx++) {
    if (!dedupedLoops[idx]._loopTailVad) continue;
    let p = idx - 1;
    while (
      p >= 0 &&
      !hasVadOverlap(dedupedLoops[p].startMs, dedupedLoops[p].endMs) &&
      dedupedLoops[idx].startMs - dedupedLoops[p].startMs <= 25000
    ) {
      p--;
    }
    const prefixStart = p + 1;
    if (prefixStart < idx) {
      const cnt = idx - prefixStart + 1;
      const tailS = dedupedLoops[idx].startMs;
      const tailE = dedupedLoops[idx].endMs;
      const candidateVads = vadSegments.filter(
        (v) => v.endMs >= tailS - 1500 && v.startMs <= tailE + 9000
      );
      if (candidateVads.length > 0 && candidateVads[candidateVads.length - 1].endMs - candidateVads[0].startMs >= 2500) {
        const spanStart = candidateVads[0].startMs;
        const spanEnd = candidateVads[candidateVads.length - 1].endMs;
        for (let k = 0; k < cnt; k++) {
          const item = dedupedLoops[prefixStart + k];
          if (candidateVads.length >= cnt) {
            const sub = candidateVads[Math.floor((k * candidateVads.length) / cnt)];
            item.startMs = sub.startMs;
            item.endMs = Math.max(sub.startMs + 350, sub.endMs);
          } else {
            item.startMs = Math.round(spanStart + (k / cnt) * (spanEnd - spanStart));
            item.endMs = Math.round(spanStart + ((k + 1) / cnt) * (spanEnd - spanStart));
          }
          item.hasVad = true;
        }
      }
    }
  }
  dedupedLoops.sort((a, b) => a.startMs - b.startMs);

  // 2) Group VAD segments whose gaps are <= 1600ms into dialogue bursts
  const vadClusters = [];
  for (const v of vadSegments) {
    const prev = vadClusters[vadClusters.length - 1];
    if (prev && v.startMs - prev.endMs <= 1600) {
      prev.endMs = Math.max(prev.endMs, v.endMs);
      prev.subSegs.push(v);
    } else {
      vadClusters.push({ startMs: v.startMs, endMs: v.endMs, subSegs: [v] });
    }
  }

  // Track which VAD clusters already overlap any kept Whisper cue
  const coveredCluster = new Set();
  dedupedLoops.forEach((c) => {
    vadClusters.forEach((cl, idx) => {
      if (cl.endMs > c.startMs && cl.startMs < c.endMs) coveredCluster.add(idx);
    });
  });

  // 3) Re-anchor contiguous non-VAD Whisper blocks (e.g., 30s-window early slips) onto uncovered VAD bursts
  const cleaned = [];
  let i = 0;
  while (i < dedupedLoops.length) {
    const c = dedupedLoops[i];
    if (c.startMs <= maxVadMs && !hasVadOverlap(c.startMs, c.endMs)) {
      let j = i + 1;
      while (
        j < dedupedLoops.length &&
        dedupedLoops[j].startMs <= maxVadMs &&
        !hasVadOverlap(dedupedLoops[j].startMs, dedupedLoops[j].endMs) &&
        dedupedLoops[j].startMs - dedupedLoops[j - 1].endMs <= 2500
      ) {
        j++;
      }
      const blockEnd = dedupedLoops[j - 1].endMs;
      const cnt = j - i;
      const isThirtySecBoundary = c.startMs % 30000 < 600 || Math.abs(c.startMs % 30000 - 30000) < 600;
      const maxLookaheadMs = isThirtySecBoundary ? 18000 : 3500;

      const targetClusterIdx = vadClusters.findIndex(
        (cl, idx) =>
          !coveredCluster.has(idx) &&
          cl.startMs >= c.startMs - 500 &&
          cl.startMs <= blockEnd + maxLookaheadMs &&
          cl.endMs - cl.startMs >= 1000 &&
          (cl.subSegs.length >= cnt || cl.endMs - cl.startMs >= cnt * 900)
      );

      if (targetClusterIdx !== -1) {
        const cl = vadClusters[targetClusterIdx];
        coveredCluster.add(targetClusterIdx);
        const subs = cl.subSegs;
        if (subs.length >= cnt) {
          // Distribute VAD sub-segments proportionally to each cue's raw duration/text weight
          const weights = [];
          for (let k = i; k < j; k++) {
            const durW = Math.max(800, dedupedLoops[k].endMs - dedupedLoops[k].startMs);
            const charW = Math.max(400, (dedupedLoops[k].text || '').length * 250);
            weights.push(Math.max(durW, charW));
          }
          const totalW = weights.reduce((a, b) => a + b, 0);
          let cumW = 0;
          let prevSubEnd = 0;
          for (let pos = 0; pos < cnt; pos++) {
            const k = i + pos;
            const remainingCues = cnt - pos - 1;
            cumW += weights[pos];
            const sFromIdx = Math.min(subs.length - 1 - remainingCues, Math.max(prevSubEnd, 0));
            const idealEnd = Math.round((cumW / totalW) * subs.length) - 1;
            const sToIdx =
              pos === cnt - 1
                ? subs.length - 1
                : Math.min(subs.length - 1 - remainingCues, Math.max(sFromIdx, idealEnd));
            prevSubEnd = sToIdx + 1;
            cleaned.push({
              ...dedupedLoops[k],
              startMs: subs[sFromIdx].startMs,
              endMs: Math.max(subs[sFromIdx].startMs + 350, subs[sToIdx].endMs),
              hasVad: true
            });
          }
        } else {
          const span = cl.endMs - cl.startMs;
          for (let k = i; k < j; k++) {
            const pos = k - i;
            cleaned.push({
              ...dedupedLoops[k],
              startMs: Math.round(cl.startMs + (pos / cnt) * span),
              endMs: Math.round(cl.startMs + ((pos + 1) / cnt) * span),
              hasVad: true
            });
          }
        }
        i = j;
        continue;
      }

      // Keep un-rescued non-VAD cues (except <5s opening BGM hallucinations) so quiet/crying scenes keep anchors
      for (let k = i; k < j; k++) {
        if (dedupedLoops[k].startMs < 5000 && dedupedLoops[k].endMs < 5000) continue;
        cleaned.push({ ...dedupedLoops[k], hasVad: false });
      }
      i = j;
      continue;
    }
    cleaned.push({ ...c, hasVad: hasVadOverlap(c.startMs, c.endMs) });
    i++;
  }

  // Keep timeline sorted cleanly
  cleaned.sort((a, b) => a.startMs - b.startMs);

  // Final acoustic edge snapping ±450ms
  return cleaned.map((cue, idx) => {
    const prevEnd = idx > 0 ? cleaned[idx - 1].endMs : 0;
    const nextStart = idx + 1 < cleaned.length ? cleaned[idx + 1].startMs : Number.MAX_SAFE_INTEGER;
    let startMs = cue.startMs;
    let endMs = cue.endMs;

    const nearStart = vadSegments.find(
      (v) => Math.abs(v.startMs - startMs) <= 450 && v.startMs >= prevEnd
    );
    if (nearStart && nearStart.startMs < endMs - 200) startMs = nearStart.startMs;

    const nearEnd = vadSegments.find(
      (v) => Math.abs(v.endMs - endMs) <= 450 && v.endMs <= nextStart
    );
    if (nearEnd && nearEnd.endMs > startMs + 200) endMs = nearEnd.endMs;

    return {
      ...cue,
      index: idx + 1,
      startMs,
      endMs,
      startTime: formatMsToSrtTime(startMs),
      endTime: formatMsToSrtTime(endMs)
    };
  });
}

/**
 * Parse whisper-cli `-ojf` full JSON output into cues with word/phrase-level timestamps.
 * Tightens each cue's startMs/endMs to the first and last spoken token and splits long segments
 * at natural pause boundaries (>= 450ms) or sentence-ending punctuation.
 */
function parseWhisperJsonWithWords(rawJson) {
  let data;
  try {
    data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  } catch (_) {
    return [];
  }
  const transcription = Array.isArray(data?.transcription) ? data.transcription : [];
  if (transcription.length === 0) return [];

  const cues = [];
  for (const seg of transcription) {
    const segStartMs = Number(seg?.offsets?.from ?? 0);
    const segEndMs = Number(seg?.offsets?.to ?? segStartMs + 500);
    const segText = String(seg?.text || '').trim();
    if (!segText) continue;

    const rawTokens = Array.isArray(seg?.tokens) ? seg.tokens : [];
    const words = [];
    for (const tok of rawTokens) {
      const tText = String(tok?.text || '');
      // Skip whisper special tokens like [_BEG_], [_TT_123], [_SOT_], [_EOT_]
      if (!tText || /^\[_[^\]]*\]$/.test(tText.trim())) continue;
      const wStart = Number(tok?.offsets?.from ?? segStartMs);
      const wEnd = Number(tok?.offsets?.to ?? wStart);
      const prob = typeof tok?.p === 'number' ? Number(tok.p.toFixed(3)) : 1.0;
      if (wEnd < wStart) continue;
      words.push({
        word: tText,
        startMs: Math.round(wStart),
        endMs: Math.round(Math.max(wStart + 20, wEnd)),
        probability: prob
      });
    }

    if (words.length === 0) {
      cues.push({
        index: cues.length + 1,
        startMs: Math.round(segStartMs),
        endMs: Math.round(Math.max(segStartMs + 250, segEndMs)),
        startTime: formatMsToSrtTime(Math.round(segStartMs)),
        endTime: formatMsToSrtTime(Math.round(Math.max(segStartMs + 250, segEndMs))),
        text: segText,
        words: []
      });
      continue;
    }

    // Group tokens into tight phrase-level cues when there is a clear inter-word pause (>= 450ms)
    // or sentence-ending punctuation followed by a noticeable pause (>= 220ms)
    const groups = [];
    let cur = [words[0]];
    for (let i = 1; i < words.length; i++) {
      const prev = words[i - 1];
      const w = words[i];
      const gapMs = w.startMs - prev.endMs;
      const curSpanMs = prev.endMs - cur[0].startMs;
      const prevEndsSentence = /[。！？!?]$/.test(prev.word.trim());
      const shouldSplit =
        (gapMs >= 450 && curSpanMs >= 350) ||
        (prevEndsSentence && gapMs >= 220 && curSpanMs >= 400) ||
        (curSpanMs >= 4800 && /[，、,;；。！？!?]$/.test(prev.word.trim()));
      if (shouldSplit) {
        groups.push(cur);
        cur = [w];
      } else {
        cur.push(w);
      }
    }
    if (cur.length > 0) groups.push(cur);

    for (const grp of groups) {
      const text = grp.map((w) => w.word).join('').trim();
      if (!text) continue;
      const sMs = Math.max(0, grp[0].startMs);
      const eMs = Math.max(sMs + 250, grp[grp.length - 1].endMs);
      const avgProb =
        grp.reduce((sum, w) => sum + (w.probability || 0), 0) / Math.max(1, grp.length);
      cues.push({
        index: cues.length + 1,
        startMs: sMs,
        endMs: eMs,
        startTime: formatMsToSrtTime(sMs),
        endTime: formatMsToSrtTime(eMs),
        text,
        confidence: Number(avgProb.toFixed(3)),
        words: grp.map((w) => ({
          word: w.word.trim(),
          startMs: w.startMs,
          endMs: w.endMs,
          probability: w.probability
        })).filter((w) => w.word.length > 0)
      });
    }
  }

  return cues;
}

/**
 * Extract true voice timestamps & draft transcript across an entire movie/audio file
 * using local Metal-accelerated whisper-cli (with word-level JSON timestamps) + Silero VAD.
 */
async function extractTimedAudio(mediaPath,wavPath) {
  // WAV has no PTS. Preserve initial audio delay and discontinuities as silence
  // on the normalized media clock before Whisper and VAD consume the samples.
  await execFileAsync('ffmpeg', ['-v','error','-y','-i',mediaPath,'-vn',
    '-af','aresample=16000:async=1:first_pts=0','-ac','1','-c:a','pcm_s16le',wavPath]);
}

async function extractVoiceTimeline(mediaPath, workDir, options = {}) {
  const paths = getWhisperPaths();
  fs.mkdirSync(workDir, { recursive: true });
  const cacheJson = path.join(workDir, 'whisper_voice_timeline.json');
  if (!options.force && fs.existsSync(cacheJson)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheJson, 'utf8'));
      if (Array.isArray(cached.cues) && cached.cues.length > 0) {
        if (cached.hardsubChecked || !paths.available) return cached;
        const htl = await extractHardsubTimeline(mediaPath, 0, options.sourceLanguage || 'auto').catch(() => ({ hasHardsubs: false, segments: [] }));
        const upgraded = {
          ...cached,
          hardsubChecked: true,
          hasHardsubs: Boolean(htl.hasHardsubs),
          hardsubSegments: Array.isArray(htl.segments) ? htl.segments : []
        };
        fs.writeFileSync(cacheJson, JSON.stringify(upgraded, null, 2), 'utf8');
        return upgraded;
      }
    } catch (_) {}
  }
  if (!paths.available) {
    if (!options.gapReview) return null;
    const htl=await extractHardsubTimeline(mediaPath,0,options.sourceLanguage || 'auto',true);
    return htl.segments?.length ? {cues:[],vadSegments:[],hardsubSegments:htl.segments} : null;
  }

  const wavPath = path.join(workDir, '_temp_whisper_16k.wav');
  const outPrefix = path.join(workDir, '_temp_whisper_out');
  const hardsubPromise = extractHardsubTimeline(mediaPath, 0, options.sourceLanguage || 'auto',options.gapReview).catch(() => ({ hasHardsubs: false, segments: [] }));

  try {
    await extractTimedAudio(mediaPath,wavPath);

    const lang = options.sourceLanguage || 'auto';
    const whisperArgs = [
      '-m', paths.whisperModel,
      '-l', lang,
      '-mc', '0',
      '-sow',
      '-ojf',
      '-osrt',
      '-f', wavPath,
      '-of', outPrefix
    ];
    if (lang === 'zh' || lang === 'auto') {
      whisperArgs.push('--prompt', '简体中文国漫修仙对话。');
    }

    const runWhisper = async args => {
      try {
        await execFileAsync(paths.whisperCli,args,{maxBuffer:40*1024*1024});
      } catch (error) {
        if (!/failed to allocate (?:Metal|MTL)|ggml_metal.*error|CUDA error/i.test(error.stderr || '')) throw error;
        // Keep word timestamps on machines where the GPU cannot load the model.
        await execFileAsync(paths.whisperCli,['-ng',...args],{maxBuffer:40*1024*1024});
      }
    };
    try {
      await runWhisper(whisperArgs);
    } catch (error) {
      if (!/unknown (?:argument|option)|unrecognized option|invalid option/i.test(error.stderr || error.message)) throw error;
      await runWhisper(['-m', paths.whisperModel, '-l', lang, '-mc', '0', '-f', wavPath, '-osrt', '-of', outPrefix]);
    }

    const jsonFile = `${outPrefix}.json`;
    const srtFile = `${outPrefix}.srt`;
    let parsed = [];
    if (fs.existsSync(jsonFile)) {
      try {
        parsed = parseWhisperJsonWithWords(fs.readFileSync(jsonFile, 'utf8'));
      } catch (_) {}
    }
    if (parsed.length === 0) {
      const rawSrt = fs.existsSync(srtFile) ? fs.readFileSync(srtFile, 'utf8') : '';
      parsed = parseSubtitles(rawSrt);
    }

    let vadSegments = [];
    if (paths.vadCli && paths.vadModel) {
      try {
        const { stdout } = await execFileAsync(
          paths.vadCli,
          ['-vm', paths.vadModel, '-vt', '0.24', '-vspd', '100', '-vsd', '180', '-f', wavPath],
          { maxBuffer: 10 * 1024 * 1024 }
        );
        vadSegments = [...stdout.matchAll(/start\s*=\s*([\d.]+),\s*end\s*=\s*([\d.]+)/g)].map(
          (m) => ({
            startMs: Math.round(parseFloat(m[1]) * 10),
            endMs: Math.round(parseFloat(m[2]) * 10)
          })
        );
      } catch (_) {}
    }

    const cues = refineWhisperCuesWithVad(parsed, vadSegments);
    const htl = await hardsubPromise;
    const result = {
      cues,
      vadSegments,
      hasWordTimestamps: cues.some((c) => Array.isArray(c.words) && c.words.length > 0),
      hardsubChecked: true,
      hasHardsubs: Boolean(htl.hasHardsubs),
      hardsubSegments: Array.isArray(htl.segments) ? htl.segments : []
    };
    fs.writeFileSync(cacheJson, JSON.stringify(result, null, 2), 'utf8');
    return result;
  } finally {
    try { if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath); } catch (_) {}
    try { if (fs.existsSync(`${outPrefix}.srt`)) fs.unlinkSync(`${outPrefix}.srt`); } catch (_) {}
    try { if (fs.existsSync(`${outPrefix}.json`)) fs.unlinkSync(`${outPrefix}.json`); } catch (_) {}
  }
}

/**
 * Get chunk-relative Whisper anchor lines for a specific time slice [offsetMs, offsetMs + durationMs]
 */
function getChunkVoiceAnchors(voiceTimeline, offsetMs, durationMs) {
  if (!voiceTimeline) return { whisperCues: [], vadSegments: [] };
  const endMs = offsetMs + durationMs;

  // Partition segments across chunks by midpoint so zero boundary lines fall into cracks or get duplicated
  const belongsToChunk = (start, end) => {
    const mid = (start + end) / 2;
    return mid >= offsetMs && mid < endMs;
  };

  const whisperCues = (voiceTimeline.cues || [])
    .filter((c) => belongsToChunk(c.startMs, c.endMs))
    .map((c, idx) => {
      const s = Math.max(0, c.startMs - offsetMs);
      const e = Math.min(durationMs + 1500, Math.max(s + 200, c.endMs - offsetMs));
      const relWords = Array.isArray(c.words)
        ? c.words.map((w) => ({
            word: w.word,
            startMs: Math.max(0, w.startMs - offsetMs),
            endMs: Math.min(durationMs + 1500, Math.max(0, w.endMs - offsetMs)),
            probability: w.probability
          }))
        : [];
      return {
        id: idx + 1,
        startMs: s,
        endMs: e,
        startTime: formatMsToSrtTime(s),
        endTime: formatMsToSrtTime(e),
        hasVad: Boolean(c.hasVad),
        text: c.text,
        ...(relWords.length > 0 ? { words: relWords } : {})
      };
    });

  const vadSegments = (voiceTimeline.vadSegments || [])
    .filter((v) => v.endMs > offsetMs + 50 && v.startMs < endMs - 50)
    .map((v) => ({
      startMs: Math.max(0, v.startMs - offsetMs),
      endMs: Math.min(durationMs + 1500, v.endMs - offsetMs)
    }));

  let hardsubSegments = [];
  if (voiceTimeline.hasHardsubs && Array.isArray(voiceTimeline.hardsubSegments)) {
    hardsubSegments = voiceTimeline.hardsubSegments
      .filter((h) => belongsToChunk(h.startMs, h.endMs))
      .map((h) => {
        const s = Math.max(0, h.startMs - offsetMs);
        const e = Math.min(durationMs + 1500, Math.max(s + 250, h.endMs - offsetMs));
        return {
          startMs: s,
          endMs: e,
          startTime: formatMsToSrtTime(s),
          endTime: formatMsToSrtTime(e),
          text: h.text
        };
      });
    Object.defineProperty(whisperCues, '_hasHardsubs', { value: true, enumerable: false });
    Object.defineProperty(whisperCues, '_hardsubSegments', { value: hardsubSegments, enumerable: false });
    Object.defineProperty(whisperCues, '_durationMs', { value: durationMs, enumerable: false });
  }

  const nextPool = (voiceTimeline.hasHardsubs && Array.isArray(voiceTimeline.hardsubSegments))
    ? voiceTimeline.hardsubSegments
    : (voiceTimeline.cues || []);
  let prevAnchorEndMs;
  let nextAnchorStartMs;
  for (const seg of nextPool) {
    if (!seg || !Number.isFinite(seg.startMs) || !Number.isFinite(seg.endMs)) continue;
    const mid = (seg.startMs + seg.endMs) / 2;
    if (mid < offsetMs && seg.endMs > offsetMs - 1500) {
      const relEnd = seg.endMs - offsetMs;
      if (prevAnchorEndMs === undefined || relEnd > prevAnchorEndMs) {
        prevAnchorEndMs = relEnd;
      }
    }
    if (mid >= endMs && seg.startMs < endMs + 1500) {
      const relStart = seg.startMs - offsetMs;
      if (nextAnchorStartMs === undefined || relStart < nextAnchorStartMs) {
        nextAnchorStartMs = relStart;
      }
    }
  }

  return {
    whisperCues,
    vadSegments,
    hasHardsubs: Boolean(voiceTimeline.hasHardsubs && hardsubSegments.length > 0),
    hardsubSegments,
    ...(Number.isFinite(prevAnchorEndMs) ? { prevAnchorEndMs } : {}),
    ...(Number.isFinite(nextAnchorStartMs) ? { nextAnchorStartMs } : {})
  };
}

/**
 * Many-to-many monotone DP aligner pairing Gemini cues with Whisper acoustic timestamps + VAD segments,
 * preferring frame-accurate visual hardsub OCR locking whenever the video has burnt-in subtitles.
 */
function snapChunkCuesToVoiceAnchors(cues, anchorCues, vadSegments = []) {
  if (!Array.isArray(cues) || cues.length === 0) return cues;
  if (anchorCues?._hasHardsubs && Array.isArray(anchorCues._hardsubSegments) && anchorCues._hardsubSegments.length > 0) {
    return alignChunkWithHardsubs(
      cues,
      anchorCues._hardsubSegments,
      Array.isArray(anchorCues) ? anchorCues : [],
      vadSegments,
      0,
      anchorCues._durationMs || Infinity
    );
  }
  if (!Array.isArray(anchorCues) || anchorCues.length === 0) {
    return cues;
  }

  const tradToSimp = {
    虧: '亏', 說: '说', 語: '语', 時: '时', 這: '这', 來: '来', 為: '为', 與: '与',
    國: '国', 門: '门', 們: '们', 靈: '灵', 師: '师', 劍: '剑', 處: '处', 會: '会',
    實: '实', 驗: '验', 隨: '随', 動: '动', 劫: '劫', 界: '界', 經: '经', 過: '过',
    還: '还', 沒: '没', 個: '个', 對: '对', 錯: '错', 嗎: '吗', 呢: '呢', 讓: '让',
    見: '见', 親: '亲', 麼: '么', 裡: '里', 無: '无', 異: '异', 應: '应', 該: '该',
    當: '当', 將: '将', 滅: '灭', 盡: '尽', 斷: '断', 絕: '绝', 情: '情', 殺: '杀',
    陣: '阵', 困: '困', 離: '离', 開: '开', 關: '关', 萬: '万', 歲: '岁', 師: '师',
    學: '学', 術: '术', 道: '道', 聖: '圣', 聯: '联', 盟: '盟', 域: '域', 雲: '云',
    夢: '梦', 兒: '儿', 爺: '爷', 孫: '孙', 聽: '听', 聲: '声', 音: '音', 問: '问'
  };
  const stripBilingualWrap = (raw) => {
    const s = String(raw || '').trim();
    const m = s.match(/ORIGINAL\s*:\s*([\s\S]*?)(?:\r?\n\s*TRANSLATION\s*:|$)/i);
    return (m ? m[1] : s).trim();
  };
  const norm = (s) =>
    stripBilingualWrap(s)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
      .split('')
      .map((ch) => tradToSimp[ch] || ch)
      .join('');
  const lcsScore = (aRaw, bRaw) => {
    const a = norm(aRaw);
    const b = norm(bRaw);
    if (!a || !b) return 0;
    const n = a.length;
    const m = b.length;
    const dp = new Uint16Array(m + 1);
    for (let i = 1; i <= n; i++) {
      let prev = 0;
      for (let j = 1; j <= m; j++) {
        const tmp = dp[j];
        if (a[i - 1] === b[j - 1]) dp[j] = prev + 1;
        else if (dp[j - 1] > dp[j]) dp[j] = dp[j - 1];
        prev = tmp;
      }
    }
    return dp[m] / Math.max(n, m);
  };

  const M = cues.length;
  const N = anchorCues.length;
  const dp = Array.from({ length: M + 1 }, () => new Float64Array(N + 1).fill(-1e9));
  const back = Array.from({ length: M + 1 }, () => new Array(N + 1).fill(null));
  dp[0][0] = 0;

  for (let i = 0; i <= M; i++) {
    for (let j = 0; j <= N; j++) {
      if (dp[i][j] < -1e8) continue;
      if (i < M && dp[i][j] - 0.05 > dp[i + 1][j]) {
        dp[i + 1][j] = dp[i][j] - 0.05;
        back[i + 1][j] = { pi: i, pj: j, type: 'skipG' };
      }
      if (j < N && dp[i][j] > dp[i][j + 1]) {
        dp[i][j + 1] = dp[i][j];
        back[i][j + 1] = { pi: i, pj: j, type: 'skipW' };
      }
      for (let k = 1; k <= 3 && i + k <= M; k++) {
        const gText = cues
          .slice(i, i + k)
          .map((x) => extractSourceDialogueText(x.text))
          .join('');
        const gStart = cues[i].startMs;
        const gEnd = cues[i + k - 1].endMs;
        const gDur = Math.max(400, gEnd - gStart);

        for (let m = 1; m <= 4 && j + m <= N; m++) {
          // Only allow 1-to-1, N-to-1, or 1-to-N splits so unrelated adjacent cues never pad a multi-to-multi block
          if (k > 1 && m > 1) continue;
          const wStart = anchorCues[j].startMs;
          const wEnd = anchorCues[j + m - 1].endMs;
          const anyHasVad = anchorCues.slice(j, j + m).some((x) => x.hasVad);
          const distMs = Math.abs(wStart - gStart);
          const wText = anchorCues.slice(j, j + m).map((x) => x.text).join('');
          const sim = lcsScore(gText, wText);
          if (sim < 0.28) continue;
          // Allow chunk-wide jumps up to 65s for strong VAD-verified dialogue (handles clean non-hardsub movies cleanly),
          // while strictly clamping non-VAD Whisper guesses to <= 3.5s
          const maxVadDist = sim >= 0.56 ? 65000 : 18000;
          if (distMs > (anyHasVad ? maxVadDist : 3500)) continue;
          if (!anyHasVad && sim < 0.55) continue;

          const wDur = Math.max(400, wEnd - wStart);
          const durRatio = Math.min(gDur, wDur) / Math.max(gDur, wDur);
          const timePenalty = distMs / 60000;
          const mergePenalty = 0.22 * (k - 1) + 0.12 * (m - 1);
          const vadBonus = anyHasVad ? 1.15 : 1.0;
          const gain =
            sim * (1.2 + 0.9 * k + 0.45 * m) * (0.6 + 0.4 * durRatio) * vadBonus -
            timePenalty -
            mergePenalty;
          if (dp[i][j] + gain > dp[i + k][j + m]) {
            dp[i + k][j + m] = dp[i][j] + gain;
            back[i + k][j + m] = { pi: i, pj: j, type: 'match', k, m, sim };
          }
        }
      }
    }
  }

  const matches = [];
  let ci = M;
  let cj = N;
  while (ci > 0 || cj > 0) {
    const b = back[ci][cj];
    if (!b) break;
    if (b.type === 'match') {
      matches.unshift({ gi: b.pi, k: b.k, wi: b.pj, m: b.m, sim: b.sim });
    }
    ci = b.pi;
    cj = b.pj;
  }

  if (matches.length === 0) return cues;

  const anchoredStart = new Array(M).fill(null);
  const anchoredEnd = new Array(M).fill(null);

  for (const mt of matches) {
    const wStart = anchorCues[mt.wi].startMs;
    const wEnd = anchorCues[mt.wi + mt.m - 1].endMs;
    if (mt.k === 1) {
      anchoredStart[mt.gi] = wStart;
      anchoredEnd[mt.gi] = wEnd;
    } else if (mt.m >= mt.k) {
      for (let idx = 0; idx < mt.k; idx++) {
        const wFrom = mt.wi + Math.floor((idx * mt.m) / mt.k);
        const wTo = mt.wi + Math.floor(((idx + 1) * mt.m) / mt.k) - 1;
        anchoredStart[mt.gi + idx] = anchorCues[wFrom].startMs;
        anchoredEnd[mt.gi + idx] = anchorCues[Math.max(wFrom, wTo)].endMs;
      }
    } else {
      // Split merged Whisper window using overlapping VAD sub-segments if count matches, else char length
      const subVads = vadSegments.filter((v) => v.endMs > wStart && v.startMs < wEnd);
      if (subVads.length === mt.k) {
        for (let idx = 0; idx < mt.k; idx++) {
          anchoredStart[mt.gi + idx] = subVads[idx].startMs;
          anchoredEnd[mt.gi + idx] = subVads[idx].endMs;
        }
      } else {
        const totalChars = cues
          .slice(mt.gi, mt.gi + mt.k)
          .reduce((s, x) => s + Math.max(2, norm(extractSourceDialogueText(x.text)).length), 0);
        let cur = wStart;
        for (let idx = 0; idx < mt.k; idx++) {
          const share =
            (Math.max(2, norm(extractSourceDialogueText(cues[mt.gi + idx].text)).length) / totalChars) *
            (wEnd - wStart);
          anchoredStart[mt.gi + idx] = Math.round(cur);
          cur += share;
          anchoredEnd[mt.gi + idx] = Math.round(cur);
        }
      }
    }
  }

  const anchorPts = [];
  for (let i = 0; i < M; i++) {
    if (anchoredStart[i] !== null) anchorPts.push({ i, off: anchoredStart[i] - cues[i].startMs });
  }

  const aligned = cues.map((c, i) => {
    let s = anchoredStart[i];
    let e = anchoredEnd[i];
    const origDur = Math.max(450, c.endMs - c.startMs);
    if (s === null) {
      const left = [...anchorPts].reverse().find((a) => a.i < i);
      const right = anchorPts.find((a) => a.i > i);
      let off = 0;
      if (left && right) {
        const span = Math.max(1, cues[right.i].startMs - cues[left.i].startMs);
        off = left.off + ((c.startMs - cues[left.i].startMs) / span) * (right.off - left.off);
        const maxJump = span > 15000 ? 4500 : 12000;
        off = Math.max(-maxJump, Math.min(maxJump, off));
      } else if (left) {
        const gap = Math.max(0, c.startMs - cues[left.i].startMs);
        const decay = Math.max(0, 1 - gap / 15000);
        const clamped = gap <= 8000 ? left.off : Math.max(-4500, Math.min(4500, left.off)) * decay;
        off = clamped;
      } else if (right) {
        const gap = Math.max(0, cues[right.i].startMs - c.startMs);
        const decay = Math.max(0, 1 - gap / 15000);
        const clamped = gap <= 8000 ? right.off : Math.max(-4500, Math.min(4500, right.off)) * decay;
        off = clamped;
      }
      s = Math.max(0, Math.round(c.startMs + off));
      if (left && anchoredEnd[left.i] !== null) s = Math.max(anchoredEnd[left.i] + 50, s);
      if (right && anchoredStart[right.i] !== null) s = Math.min(anchoredStart[right.i] - origDur - 50, s);
      s = Math.max(0, s);
      e = Math.max(s + 450, s + origDur);
    }

    if (vadSegments.length > 0) {
      const nearVadStart = vadSegments.find((v) => Math.abs(v.startMs - s) <= 350);
      if (nearVadStart && nearVadStart.startMs < e - 250) {
        s = nearVadStart.startMs;
      }
    }
    return { ...c, startMs: s, endMs: e };
  });

  // Preserve overlaps for review without delaying later speech.
  for (let i = 0; i < aligned.length; i++) {
    aligned[i].startTime = formatMsToSrtTime(aligned[i].startMs);
    aligned[i].endTime = formatMsToSrtTime(aligned[i].endMs);
  }

  return aligned;
}

module.exports = {
  getWhisperPaths,
  extractTimedAudio,
  parseWhisperJsonWithWords,
  extractVoiceTimeline,
  refineWhisperCuesWithVad,
  getChunkVoiceAnchors,
  snapChunkCuesToVoiceAnchors
};
