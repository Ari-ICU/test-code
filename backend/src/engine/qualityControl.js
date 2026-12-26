/**
 * Automated Pre-Export Quality Control (QC) Engine for Donghua Localization
 *
 * Verifies:
 *  1. Translation accuracy & clean Khmer Unicode / grammar hygiene
 *  2. Character name & cultivation terminology consistency against episode glossary
 *  3. Subtitle timing accuracy (overlaps, inverted spans, duration bounds, VAD drift)
 *  4. Missing or duplicated dialogue
 *  5. Audio & subtitle synchronization (dubbed placement alignment)
 *  6. Audio clipping & peak headroom on exported WAV tracks
 *  7. Consistent character voice identity across speaker clusters
 */

const fs = require('fs');
const {duplicateTranslations,separateSpeech}=require('./duplicateTranslations');
const { formatMsToSrtTime, resolveStableSubtitleId } = require('./subtitleParser');
const {
  readingUnits, numericTokens,
  cleanTranslatedSubtitleText,
  detectTranslationIssues,
  isLikelyOcrNoiseSegment,
  isSoundEffectCue
} = require('./khmerUtils');

function parseGlossaryEntries(episodeGlossary) {
  if (!episodeGlossary) return [];
  const entries = [];
  for (const rawLine of String(episodeGlossary).split('\n')) {
    const line = rawLine.trim();
    if (!line || /^SERIES\s*:/i.test(line)) continue;
    const m = line.match(/^([^:=→\->]{1,40}?)\s*(?:->|=>|→|=|:)\s*(.+)$/);
    if (!m) continue;
    const src = m[1].trim();
    const dst = m[2].trim();
    if (src.length >= 2 && dst.length >= 1 && src !== dst) {
      entries.push({ src, dst });
    }
  }
  return entries;
}

function normalizeForDup(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}，。！？、；：“”‘’（）《》【】「」『』—…·។៕៖ៗ]/gu, '');
}

function hasProtectedWorkflowReferences(cue, protectedIdsSet) {
  if (!cue || typeof cue !== 'object') return false;
  if (protectedIdsSet && protectedIdsSet.has(cue.subtitleId)) return true;
  if (cue.humanApproved || cue.locked) return true;
  if (cue.approvedCorrection !== undefined && cue.approvedCorrection !== null && String(cue.approvedCorrection).trim() !== '') {
    return true;
  }
  if (cue.geminiSuggestion !== undefined || cue.chatgptSuggestion !== undefined) return true;
  if (Array.isArray(cue.revisionHistory) && cue.revisionHistory.length > 0) return true;
  return false;
}

/**
 * Automatically repair deterministic export issues without altering creative phrasing
 * or destroying stable original subtitle IDs:
 *  - Cleans Khmer Unicode & meta leaks
 *  - Preserves every cue's original stable ID (index / subtitleId / originalId) across sorting and repair
 *  - Separates chronological displayOrder from stable subtitle identity
 *  - Never silently deletes/merges duplicate cues that carry workflow, approval, or revision references;
 *    when raw unreviewed duplicates are merged, records an explicit idMap and mergedFromIds lineage
 *  - Resolves overlapping or inverted timestamps while preserving monotonic order
 */
function autoRepairCuesForExport(cues, options = {}) {
  const targetLang = options.targetLanguage || 'km';
  if (!Array.isArray(cues) || cues.length === 0) {
    return { cues: [], fixesApplied: [], idMap: {} };
  }

  const allowDuplicateMerge = options.mergeDuplicates !== false && options.preserveDuplicateCues !== true;
  const protectedIdsSet = Array.isArray(options.protectedIds)
    ? new Set(options.protectedIds.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0))
    : null;

  const fixesApplied = [];
  const idMap = {};

  const sorted = cues
    .map((c, origPos) => {
      const stableId = resolveStableSubtitleId(c, origPos + 1);
      idMap[stableId] = stableId;
      if (c.locked || c.humanApproved) return {...c,subtitleId:stableId,_origPos:origPos};
      return {
        ...c,
        index: stableId,
        subtitleId: stableId,
        originalId: stableId,
        _origPos: origPos,
        startMs: Math.max(0, Math.round(Number(c.startMs) || 0)),
        endMs: Math.max(0, Math.round(Number(c.endMs) || 0)),
        translatedText: cleanTranslatedSubtitleText(c.translatedText || '', targetLang)
      };
    })
    .sort((a, b) => a.startMs - b.startMs || a._origPos - b._origPos)
    .map(({ _origPos, ...rest }) => rest);

  const deduped = [];
  for (const cue of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      const prevKm = normalizeForDup(prev.translatedText || prev.text);
      const curKm = normalizeForDup(cue.translatedText || cue.text);
      const prevSrc = normalizeForDup(prev.text);
      const curSrc = normalizeForDup(cue.text);
      const gapMs = cue.startMs - prev.endMs;
      const prevDur = prev.endMs - prev.startMs;
      const isExactDup = Boolean(curKm && curKm === prevKm && (!curSrc || curSrc === prevSrc) && gapMs <= 1800);
      const isTruncatedPrefixDup = Boolean(
        prevSrc.length >= 3 &&
        curSrc.length > prevSrc.length &&
        curSrc.startsWith(prevSrc) &&
        gapMs <= 900 &&
        prevDur <= 1500
      );
      if (isExactDup || isTruncatedPrefixDup) {
        const hasWorkflowRef =
          hasProtectedWorkflowReferences(prev, protectedIdsSet) ||
          hasProtectedWorkflowReferences(cue, protectedIdsSet);
        if (!allowDuplicateMerge || hasWorkflowRef || separateSpeech(prev,cue,options.voiceTimeline?.vadSegments || [])) {
          // Do NOT silently destroy an original ID or revision/approval reference
          fixesApplied.push({
            type: 'duplicate_cue_preserved',
            index: cue.index,
            subtitleId: cue.subtitleId,
            duplicateOfSubtitleId: prev.subtitleId,
            message: `Preserved duplicate cue #${cue.subtitleId} (matches #${prev.subtitleId}) to protect subtitle identity & revision history`
          });
          deduped.push(cue);
          continue;
        }

        // Safe merge of raw unreviewed duplicates: preserve explicit ID lineage and mapping
        if (isTruncatedPrefixDup) {
          // Keep the complete line's text and translation; drop early short flicker start time when clearly separated
          if (prevDur <= 450 && gapMs > 300) {
            prev.startMs = cue.startMs;
          }
          prev.text = cue.text;
          if (cue.translatedText) prev.translatedText = cue.translatedText;
        }
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        const existingMerged = Array.isArray(prev.mergedFromIds) ? prev.mergedFromIds : [prev.subtitleId];
        const incomingMerged = Array.isArray(cue.mergedFromIds) ? cue.mergedFromIds : [cue.subtitleId];
        prev.mergedFromIds = [...new Set([...existingMerged, ...incomingMerged])];
        for (const origId of incomingMerged) {
          idMap[origId] = prev.subtitleId;
        }
        idMap[cue.subtitleId] = prev.subtitleId;
        fixesApplied.push({
          type: 'deduplicated_cue',
          index: cue.index,
          originalId: cue.subtitleId,
          mergedIntoId: prev.subtitleId,
          message: `Merged consecutive duplicate cue #${cue.subtitleId} into #${prev.subtitleId} at ${formatMsToSrtTime(cue.startMs)}`
        });
        continue;
      }
    }
    deduped.push(cue);
  }

  for (let i = 0; i < deduped.length; i++) {
    const c = deduped[i];
    if (c.locked || c.humanApproved) continue;
    if (c.endMs <= c.startMs + 250) {
      c.endMs = c.startMs + 400;
      fixesApplied.push({
        type: 'fixed_min_duration',
        index: c.index,
        subtitleId: c.subtitleId,
        message: `Expanded too-short cue #${c.subtitleId} to minimum 400ms`
      });
    }
    if (i > 0 && c.startMs < deduped[i - 1].endMs) {
      const prev = deduped[i - 1];
      if (!prev.locked && !prev.humanApproved && c.startMs >= prev.startMs + 350) {
        prev.endMs = c.startMs - 20;
        prev.endTime = formatMsToSrtTime(prev.endMs);
      } else {
        c.startMs = prev.endMs + 20;
        if (c.endMs <= c.startMs + 350) {
          c.endMs = c.startMs + 500;
        }
      }
      fixesApplied.push({
        type: 'fixed_overlap',
        index: c.index,
        subtitleId: c.subtitleId,
        message: `Resolved subtitle overlap between cue #${prev.subtitleId} and #${c.subtitleId}`
      });
    }
    // Keep stable original subtitle identity intact; store chronological position separately in displayOrder.
    c.displayOrder = i + 1;
    c.startTime = formatMsToSrtTime(c.startMs);
    c.endTime = formatMsToSrtTime(c.endMs);
  }

  return { cues: deduped, fixesApplied, idMap };
}

/**
 * Inspect a 16-bit PCM WAV file for readability, valid RIFF/WAVE header, non-empty audio,
 * and digital clipping / peak headroom.
 */
function analyzeWavClipping(wavPath) {
  if (!wavPath || !fs.existsSync(wavPath)) {
    return { checked: false, readable: false, clippedSamples: 0, peakRatio: 0, passed: true };
  }
  const failure = reason => ({
    checked: true, readable: false, clippedSamples: 0, peakRatio: 0, passed: false, reason
  });
  let fd;
  let clippedSamples = 0;
  let peakAbs = 0;
  let totalSamples = 0;
  try {
    fd = fs.openSync(wavPath, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(65536);
    function read(position, length) {
      let offset = 0;
      while (offset < length) {
        const n = fs.readSync(fd, buf, offset, length - offset, position + offset);
        if (!n) return false;
        offset += n;
      }
      return true;
    }
    if (!read(0, 12)) return failure('empty_or_truncated');
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE')
      return failure('invalid_wav_header');
    const end = buf.readUInt32LE(4) + 8;
    if (end > size) return failure('empty_or_truncated');
    // FFmpeg can insert metadata between fmt and data. Only scan PCM frames.
    let frameBytes = 0;
    for (let pos = 12; pos + 8 <= end;) {
      if (!read(pos, 8)) return failure('empty_or_truncated');
      const kind = buf.toString('ascii', 0, 4);
      const bytes = buf.readUInt32LE(4);
      pos += 8;
      if (pos + bytes > end) return failure('empty_or_truncated');
      if (kind === 'fmt ') {
        if (bytes < 16 || !read(pos, 16) || buf.readUInt16LE(0) !== 1 || buf.readUInt16LE(14) !== 16)
          return failure('unsupported_wav_format');
        frameBytes = 2 * buf.readUInt16LE(2);
        if (!frameBytes || frameBytes !== buf.readUInt16LE(12)) return failure('invalid_wav_header');
      } else if (kind === 'data') {
        if (!frameBytes || bytes % frameBytes) return failure('invalid_wav_header');
        for (let offset = 0; offset < bytes; offset += buf.length) {
          const length = Math.min(buf.length, bytes - offset);
          if (!read(pos + offset, length)) return failure('empty_or_truncated');
          for (let i = 0; i < length; i += 2) {
            const sample = Math.abs(buf.readInt16LE(i));
            if (sample > peakAbs) peakAbs = sample;
            if (sample >= 32700) clippedSamples++;
          }
        }
        totalSamples += bytes / 2;
      }
      pos += bytes + (bytes % 2);
    }
    if (!totalSamples) return failure('empty_or_truncated');
  } catch (_) {
    return failure('unreadable');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const peakRatio = Number((peakAbs / 32768).toFixed(4));
  const clipRate = totalSamples > 0 ? clippedSamples / totalSamples : 0;
  return {
    checked: true,
    readable: true,
    totalSamples,
    clippedSamples,
    peakRatio,
    passed: totalSamples > 0 && (clippedSamples === 0 || clipRate < 0.0005)
  };
}

/**
 * Validate dubbed audio placements against dialogue cues for missing, empty,
 * corrupted, overlapping, or excessively time-stretched audio segments.
 */
function validateAudioSegments(cues, dubbedPlacements, options = {}) {
  const list = Array.isArray(cues) ? cues : [];
  const placements = Array.isArray(dubbedPlacements) ? dubbedPlacements : [];
  const maxDriftMsAllowed = Number(options.maxDriftMsAllowed) || 650;
  const maxSpeedRatio = Number(options.maxSpeedRatio) || 1.65;

  const issues = [];
  const placedIndices = new Set();

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    const cueIdx = p.cueIndex ?? i;
    placedIndices.add(cueIdx);

    const startMs = Number(p.placedStartMs);
    const endMs = Number(p.placedEndMs);
    const durMs = endMs - startMs;

    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || durMs < 80 || p.empty || p.corrupted) {
      issues.push({
        category: 'audio_segment',
        severity: 'error',
        cueIndex: cueIdx + 1,
        message: `Audio segment for cue #${cueIdx + 1} is empty, corrupted, or has invalid duration (${durMs}ms)`
      });
    }

    if (options.durationMs > 0 && endMs > options.durationMs) {
      issues.push({category:'audio_sync', severity:'error', cueIndex:cueIdx+1,
        message:'Speech extends past the video at cue #' + (list[cueIdx]?.subtitleId ?? cueIdx+1) + '. Shorten the dubbing text.'});
    }
    const minGap = Number(options.minGapMs) || 0;
    if (i > 0 && Number.isFinite(startMs) && startMs < Number(placements[i - 1].placedEndMs) + minGap) {
      issues.push({
        category: 'audio_sync',
        severity: 'error',
        cueIndex: cueIdx + 1,
        message: `Dubbed audio overlap or insufficient separation at cue #${cueIdx + 1}`
      });
    }

    const driftMs = Math.abs(Number(p.driftMs) || 0);
    if (driftMs > maxDriftMsAllowed) {
      issues.push({
        category: 'audio_sync',
        severity: 'warning',
        cueIndex: cueIdx + 1,
        message: `Audio drift of ${driftMs}ms exceeds ${maxDriftMsAllowed}ms threshold at cue #${cueIdx + 1}`
      });
    }

    const speedRatio = Number(p.speedRatio) || 1.0;
    if (speedRatio > maxSpeedRatio) {
      issues.push({
        category: 'audio_quality',
        severity: 'warning',
        cueIndex: cueIdx + 1,
        message: `Excessive speech speed-up (${speedRatio.toFixed(2)}x) at cue #${cueIdx + 1}`
      });
    }
  }

  let missingCount = 0;
  if (placements.length > 0 || options.requireAllSegments) {
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const text = String(c.translatedText || c.text || '').trim();
      if (!text || c.soundEffect || isSoundEffectCue(c.text)) continue;
      if (!placedIndices.has(i)) {
        missingCount++;
        issues.push({
          category: 'audio_segment',
          severity: 'error',
          cueIndex: c.index || i + 1,
          message: `Missing dubbed audio segment for cue #${c.index || i + 1}`
        });
      }
    }
  }

  return {
    passed: issues.every((it) => it.severity !== 'error'),
    missingCount,
    segmentCount: placements.length,
    issues
  };
}

/**
 * Run all 7 automated pre-export Quality Control checks on a localization job.
 */
function runFullQualityControl(cues, options = {}) {
  const list = Array.isArray(cues) ? cues : [];
  const targetLang = options.targetLanguage || 'km';
  const glossaryEntries = parseGlossaryEntries(options.episodeGlossary || '');
  const voiceTimeline = options.voiceTimeline || null;
  const dubbedPlacements = Array.isArray(options.dubbedPlacements) ? options.dubbedPlacements : [];

  const issues = [];

  const ids = new Set();
  if (!list.length) issues.push({category:'structure',severity:'error',message:'Empty subtitle track'});
  for (const [i,c] of list.entries()) {
    const id = c.originalId ?? c.subtitleId ?? c.index;
    const block = message=>issues.push({category:'structure',severity:'error',cueIndex:id || i+1,message});
    if (!Number.isSafeInteger(id) || id<=0 || ids.has(id)) block('Missing or duplicate subtitle ID at line '+(i+1));
    ids.add(id);
    if ([c.originalId,c.subtitleId,c.index].some(key=>key!=null && key!==id))
      block('Conflicting stable IDs at line '+(i+1));
    if (c.humanApproved && c.approvedCorrection != null && c.translatedText!==c.approvedCorrection)
      block('Approved text changed at line '+(i+1));
    if (!Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.startMs<0) block('Invalid time at line '+(i+1));
    const text = String(c.translatedText || '');
    if (!text.trim() && !isSoundEffectCue(c.text)) block('Missing translation at line '+(i+1));
    if (/\uFFFD|\u17D2(?![\u1780-\u17A2])|\n\s*\n|-->/.test(text)) block('Broken formatting or Unicode at line '+(i+1));
    const units = readingUnits(text);
    if (!isSoundEffectCue(c.text) && (units > 100 || text.split('\n').length > 2 || units*1000 > 28*(c.endMs-c.startMs)))
      issues.push({category:'readability',severity:'warning',cueIndex:id,message:'Review length or reading speed at line '+(i+1)});
  }

  // 1. Translation accuracy & Khmer Unicode hygiene
  const allowedChineseTerms = Array.isArray(options.allowedChineseTerms) ? options.allowedChineseTerms : [];
  const allowedEnglishTerms = Array.isArray(options.allowedEnglishTerms) ? options.allowedEnglishTerms : [];
  const episodeGlossary = options.episodeGlossary || '';
  let translationErrorCount = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const idx = resolveStableSubtitleId(c, i + 1);
    if (isSoundEffectCue(c.text)) continue;
    const chk = detectTranslationIssues(c.text, c.translatedText, targetLang, {
      episodeGlossary,
      allowedChineseTerms,
      allowedEnglishTerms
    });
    if (!chk.ok && !isLikelyOcrNoiseSegment(c.text)) {
      translationErrorCount++;
      issues.push({
        category: 'translation',
        severity: 'error',
        cueIndex: idx,
        message: `Cue #${idx} translation issue: ${chk.reasons.join(', ')}`
      });
    }
    if (targetLang === 'km' && c.translatedText && numericTokens(c.text) !== numericTokens(c.translatedText)) {
      issues.push({category:'quantity', severity:'warning', cueIndex:idx,
        message:'Check Chinese and Khmer quantities and units at subtitle #' + idx});
    }
    // Flag extreme length anomalies (hallucinated paragraph or severely truncated translation)
    const srcLen = normalizeForDup(c.text).length;
    const kmLen = normalizeForDup(c.translatedText).length;
    if (srcLen >= 2 && srcLen <= 6 && kmLen > 120) {
      issues.push({
        category: 'translation',
        severity: 'warning',
        cueIndex: idx,
        message: `Cue #${idx} suspiciously long translation (${kmLen} chars for ${srcLen}-char source)`
      });
    } else if (srcLen >= 18 && kmLen > 0 && kmLen < 6) {
      issues.push({
        category: 'translation',
        severity: 'warning',
        cueIndex: idx,
        message: `Cue #${idx} suspiciously short translation (${kmLen} chars for ${srcLen}-char source)`
      });
    }
  }

  // 2. Glossary & character name consistency
  let glossaryMismatchCount = 0;
  if (glossaryEntries.length > 0) {
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const idx = c.index || i + 1;
      const src = String(c.text || '');
      const km = String(c.translatedText || '');
      for (const entry of glossaryEntries) {
        const variants = entry.dst.split(/\s*[\/|]\s*/).map((s) => s.trim()).filter(Boolean);
        const matched = variants.length > 0 ? variants.some((v) => km.includes(v)) : km.includes(entry.dst);
        if (src.includes(entry.src) && km && !matched) {
          glossaryMismatchCount++;
          issues.push({
            category: 'glossary',
            severity: 'warning',
            cueIndex: idx,
            message: `Cue #${idx} mentions "${entry.src}" but Khmer line is missing canonical term "${entry.dst}"`
          });
        }
      }
    }
  }

  // 3. Subtitle timing accuracy (overlaps, inverted spans, duration bounds)
  let overlapCount = 0;
  let timingAnomalyCount = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const idx = resolveStableSubtitleId(c, i + 1);
    const dur = (c.endMs || 0) - (c.startMs || 0);
    if (dur < 200) {
      timingAnomalyCount++;
      issues.push({
        category: 'timing',
        severity: 'error',
        cueIndex: idx,
        message: `Cue #${idx} duration too short (${dur}ms)`
      });
    } else if (dur > 9500) {
      timingAnomalyCount++;
      issues.push({
        category: 'timing',
        severity: 'warning',
        cueIndex: idx,
        message: `Cue #${idx} duration unusually long (${(dur / 1000).toFixed(1)}s)`
      });
    }
    if (i > 0 && (c.startMs || 0) < (list[i - 1].endMs || 0)) {
      overlapCount++;
      issues.push({
        category: 'timing',
        severity: 'error',
        cueIndex: idx,
        message: `Cue #${idx} overlaps cue #${i} by ${(list[i - 1].endMs || 0) - (c.startMs || 0)}ms`
      });
    }
  }

  // 4. Missing or duplicated dialogue
  const pairs=duplicateTranslations(list,voiceTimeline?.vadSegments || options.vadSegments || []);
  const duplicateCount=pairs.length;
  for (const {firstId,id,kind} of pairs) {
    issues.push({
      category:'dialogue_integrity',severity:'warning',cueIndex:id,
      message:kind==='translation'
        ? 'Different Chinese lines #'+firstId+' and #'+id+' share a Khmer translation.'
        : 'Possible repeated dialogue #'+firstId+' and #'+id+'.'
    });
  }

  let uncoveredVadCount = 0;
  if (Array.isArray(voiceTimeline?.vadSegments) && voiceTimeline.vadSegments.length > 0) {
    // For increasing speech start times discard cues that can no longer overlap.
    const ordered = [...list].sort((a,b)=>a.startMs-b.startMs);
    let first = 0;
    for (const v of [...voiceTimeline.vadSegments].sort((a,b)=>a.startMs-b.startMs)) {
      if ((v.endMs - v.startMs) < 700) continue;
      while (first < ordered.length && ordered[first].endMs < v.startMs+150) first++;
      let covered = false;
      for (let i=first; i<ordered.length && ordered[i].startMs <= v.endMs-150; i++) {
        const c = ordered[i];
        if (Math.min(c.endMs,v.endMs)-Math.max(c.startMs,v.startMs)>=150) { covered=true; break; }
      }
      if (!covered) uncoveredVadCount++;
    }
    if (uncoveredVadCount > 0) {
      issues.push({
        category: 'dialogue_integrity',
        severity: 'warning',
        cueIndex: null,
        message: `${uncoveredVadCount} detected speech burst(s) >= 700ms have no matching subtitle cue`
      });
    }
  }

  // 5. Audio & subtitle synchronization check
  let maxDubDriftMs = 0;
  let audioOverlapCount = 0;
  for (let i = 0; i < dubbedPlacements.length; i++) {
    const p = dubbedPlacements[i];
    const absDrift = Math.abs(Number(p.driftMs) || 0);
    if (absDrift > maxDubDriftMs) maxDubDriftMs = absDrift;
    if (i > 0 && p.placedStartMs < dubbedPlacements[i - 1].placedEndMs) {
      audioOverlapCount++;
      issues.push({
        category: 'audio_sync',
        severity: 'error',
        cueIndex: (p.cueIndex ?? i) + 1,
        message: `Dubbed audio overlap detected at cue #${(p.cueIndex ?? i) + 1}`
      });
    }
  }

  // 6. Audio clipping check (if WAV provided)
  const wavCheck = analyzeWavClipping(options.wavPath);
  if (wavCheck.checked && !wavCheck.passed) {
    issues.push({
      category: 'audio_quality',
      severity: 'error',
      cueIndex: null,
      message: `Digital audio clipping detected (${wavCheck.clippedSamples} clipped samples, peak ${wavCheck.peakRatio})`
    });
  }

  // 7. Consistent voice identity across speaker clusters
  const speakerGenders = new Map();
  let voiceInconsistencyCount = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const spkId = c.speakerId || c.voiceProfile?.speakerId;
    const gender = c.voiceProfile?.gender;
    if (!spkId || !gender) continue;
    if (speakerGenders.has(spkId) && speakerGenders.get(spkId) !== gender) {
      voiceInconsistencyCount++;
      issues.push({
        category: 'voice_identity',
        severity: 'error',
        cueIndex: c.index || i + 1,
        message: `Speaker ${spkId} switched gender from ${speakerGenders.get(spkId)} to ${gender}`
      });
    } else {
      speakerGenders.set(spkId, gender);
    }
  }

  const errorCount = issues.filter((it) => it.severity === 'error').length;
  const warningCount = issues.filter((it) => it.severity === 'warning').length;
  const score = Math.max(0, Math.min(100, 100 - errorCount * 12 - warningCount * 2));

  return {
    passed: errorCount === 0,
    score,
    cueCount: list.length,
    errorCount,
    warningCount,
    checks: {
      translation: { passed: translationErrorCount === 0, errorCount: translationErrorCount },
      glossary: { passed: glossaryMismatchCount === 0, mismatchCount: glossaryMismatchCount, termCount: glossaryEntries.length },
      timing: { passed: overlapCount === 0 && timingAnomalyCount === 0, overlapCount, timingAnomalyCount },
      dialogueIntegrity: { passed: duplicateCount === 0, duplicateCount, pairs, uncoveredVadCount },
      audioSync: { passed: audioOverlapCount === 0, audioOverlapCount, maxDubDriftMs },
      audioClipping: wavCheck,
      voiceIdentity: {
        passed: voiceInconsistencyCount === 0,
        speakerCount: speakerGenders.size,
        inconsistencyCount: voiceInconsistencyCount
      }
    },
    issues: issues.slice(0, 100)
  };
}

module.exports = {
  parseGlossaryEntries,
  autoRepairCuesForExport,
  analyzeWavClipping,
  validateAudioSegments,
  runFullQualityControl
};
