/**
 * Subtitle Parser, Formatter & Timestamp Utility
 * Supports .srt, .vtt, .ass/.ssa and smart parsing of Gemini Web responses.
 */
const { KHMER_CHAR_RE, normalizeKhmerUnicode, cleanTranslatedSubtitleText } = require('./khmerUtils');

/**
 * Parse timestamp string (HH:MM:SS,mmm or HH:MM:SS.mmm or MM:SS.mmm) into milliseconds
 */
function parseTimeToMs(timeStr) {
  if (!timeStr) return 0;
  const cleaned = timeStr.trim().replace(',', '.');
  const parts = cleaned.split(':');
  let hours = 0, minutes = 0, seconds = 0;

  if (parts.length === 3) {
    hours = parseInt(parts[0], 10) || 0;
    minutes = parseInt(parts[1], 10) || 0;
    seconds = parseFloat(parts[2]) || 0;
  } else if (parts.length === 2) {
    minutes = parseInt(parts[0], 10) || 0;
    seconds = parseFloat(parts[1]) || 0;
  } else if (parts.length === 1) {
    seconds = parseFloat(parts[0]) || 0;
  }

  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

/**
 * Format milliseconds into SRT timestamp (HH:MM:SS,mmm)
 */
function formatMsToSrtTime(ms) {
  const safeMs = Math.max(0, Math.round(ms));
  const hours = Math.floor(safeMs / 3600000);
  const minutes = Math.floor((safeMs % 3600000) / 60000);
  const seconds = Math.floor((safeMs % 60000) / 1000);
  const millis = safeMs % 1000;

  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');

  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)},${pad3(millis)}`;
}

/**
 * Format milliseconds into VTT timestamp (HH:MM:SS.mmm)
 */
function formatMsToVttTime(ms) {
  return formatMsToSrtTime(ms).replace(',', '.');
}

/**
 * Resolve a cue's stable original numeric subtitle ID without renumbering to array position.
 */
function resolveStableSubtitleId(cue, fallbackId = 1) {
  const candidates = [cue?.originalId, cue?.subtitleId, cue?.originalIndex, cue?.index];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isInteger(n) && n > 0) return n;
  }
  const fb = Number(fallbackId);
  return Number.isInteger(fb) && fb > 0 ? fb : 1;
}

/**
 * Parse SRT or VTT content into an array of subtitle cues:
 * [{ index, subtitleId, originalId, displayOrder, startTime, endTime, startMs, endMs, text, translatedText }]
 */
function parseSubtitles(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return [];

  // Normalize line endings and strip BOM / invisible Unicode artifacts
  const content = rawContent
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200F\u2060\uFFFD\u17B4\u17B5]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  // Check if ASS/SSA format
  if (content.includes('[Events]') && content.includes('Dialogue:')) {
    return parseAssSubtitles(content);
  }

  const lines = content.split('\n');
  const cues = [];
  const usedIds = new Set();
  let i = 0;

  // Regex matching both full (00:01:23,456 --> 00:01:25,789) and short (01:23.456 --> 01:25.789) timestamps, with -->, ->, or -
  const timeArrowRegex = /((?:\d{1,2}:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*(?:-->|--|->|-)\s*((?:\d{1,2}:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)/;

  while (i < lines.length) {
    const line = lines[i].trim();

    // Skip WEBVTT header or empty lines
    if (!line || line.startsWith('WEBVTT') || line.startsWith('NOTE')) {
      i++;
      continue;
    }

    let explicitIndex = null;
    let timeMatch = line.match(timeArrowRegex);
    if (!timeMatch && i + 1 < lines.length) {
      // Current line might be cue index number, next line has timestamp
      const nextLine = lines[i + 1].trim();
      const nextMatch = nextLine.match(timeArrowRegex);
      if (nextMatch) {
        if (/^\d+$/.test(line)) {
          explicitIndex = parseInt(line, 10);
        }
        timeMatch = nextMatch;
        i++; // Advance to the timestamp line
      }
    }

    if (timeMatch) {
      const startMs = parseTimeToMs(timeMatch[1]);
      const endMs = parseTimeToMs(timeMatch[2]);
      i++;

      const textLines = [];
      while (i < lines.length && lines[i].trim() !== '') {
        // Stop if a new timestamp arrow accidentally appears without a blank line
        if (timeArrowRegex.test(lines[i])) break;
        // Also check if current line is a pure integer and the line after it is a timestamp
        if (
          /^\d+$/.test(lines[i].trim()) &&
          i + 1 < lines.length &&
          timeArrowRegex.test(lines[i + 1])
        ) {
          break;
        }
        textLines.push(lines[i].trim());
        i++;
      }

      let cleanText = textLines
        .join('\n')
        .replace(/<[^>]+>/g, '') // Strip HTML tags if desired or keep clean text
        .trim();
      if (KHMER_CHAR_RE.test(cleanText)) {
        cleanText = cleanText
          .split('\n')
          .map((l) => (/^(?:ORIGINAL|SOURCE|SRC)\s*:/i.test(l) ? l : normalizeKhmerUnicode(l)))
          .join('\n')
          .trim();
      }

      if (cleanText) {
        let stableId =
          explicitIndex !== null && Number.isInteger(explicitIndex) && explicitIndex > 0 && !usedIds.has(explicitIndex)
            ? explicitIndex
            : cues.length + 1;
        while (usedIds.has(stableId)) stableId++;
        usedIds.add(stableId);
        cues.push({
          index: stableId,
          subtitleId: stableId,
          originalId: stableId,
          displayOrder: cues.length + 1,
          ...(explicitIndex !== null ? { originalIndex: explicitIndex } : {}),
          startTime: formatMsToSrtTime(startMs),
          endTime: formatMsToSrtTime(endMs),
          startMs,
          endMs,
          text: cleanText,
          translatedText: ''
        });
      }
    } else {
      i++;
    }
  }

  return cues;
}

/**
 * Parse ASS / SSA subtitle format
 */
function parseAssSubtitles(content) {
  const lines = content.split('\n');
  const cues = [];
  let inEvents = false;
  let formatFields = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '[Events]') {
      inEvents = true;
      continue;
    }
    if (line.startsWith('[') && line !== '[Events]') {
      inEvents = false;
      continue;
    }
    if (!inEvents) continue;

    if (line.startsWith('Format:')) {
      formatFields = line
        .slice(7)
        .split(',')
        .map((s) => s.trim());
    } else if (line.startsWith('Dialogue:')) {
      const rest = line.slice(9).trim();
      const parts = [];
      let current = rest;
      for (let f = 0; f < formatFields.length - 1; f++) {
        const commaIdx = current.indexOf(',');
        if (commaIdx === -1) break;
        parts.push(current.slice(0, commaIdx).trim());
        current = current.slice(commaIdx + 1);
      }
      parts.push(current); // Last field is Text (can contain commas)

      const startIdx = formatFields.indexOf('Start');
      const endIdx = formatFields.indexOf('End');
      const textIdx = formatFields.indexOf('Text');

      if (startIdx !== -1 && endIdx !== -1 && textIdx !== -1 && parts[textIdx]) {
        const startMs = parseTimeToMs(parts[startIdx]);
        const endMs = parseTimeToMs(parts[endIdx]);
        const cleanText = parts[textIdx]
          .replace(/\{[^}]*\}/g, '') // Strip ASS override tags like {\an8}
          .replace(/\\N/g, '\n')
          .replace(/\\n/g, '\n')
          .trim();

        if (cleanText) {
          const stableId = cues.length + 1;
          cues.push({
            index: stableId,
            subtitleId: stableId,
            originalId: stableId,
            displayOrder: stableId,
            startTime: formatMsToSrtTime(startMs),
            endTime: formatMsToSrtTime(endMs),
            startMs,
            endMs,
            text: cleanText,
            translatedText: ''
          });
        }
      }
    }
  }

  return cues;
}

function normalizeCueWindow(cue) {
  const startMs = Math.max(0, Math.round(cue.startMs ?? parseTimeToMs(cue.startTime)));
  const rawEndMs = Math.round(cue.endMs ?? parseTimeToMs(cue.endTime));
  const endMs = rawEndMs > startMs ? rawEndMs : startMs + 400;
  return { startMs, endMs };
}

function sortCuesForExportChronologically(cues) {
  return (Array.isArray(cues) ? cues : [])
    .map((cue, origPos) => ({
      cue,
      origPos,
      startMs: normalizeCueWindow(cue).startMs
    }))
    .sort((a, b) => a.startMs - b.startMs || a.origPos - b.origPos)
    .map((entry) => entry.cue);
}

/**
 * Format cues array back into SRT string in chronological order without mutating internal cue IDs or order.
 * @param {Array} cues
 * @param {Object} options { useTranslated: true, bilingual: false }
 */
function formatCuesToSrt(cues, options = {}) {
  const { useTranslated = true, bilingual = false } = options;
  const ordered = sortCuesForExportChronologically(cues);

  return ordered
    .map((cue, idx) => {
      const number = options.stableIds ? resolveStableSubtitleId(cue,idx+1) : idx + 1;
      const { startMs, endMs } = normalizeCueWindow(cue);
      const start = formatMsToSrtTime(startMs);
      const end = formatMsToSrtTime(endMs);
      const rawPrimary = useTranslated
        ? cue.translatedText || cue.text || ''
        : cue.text || '';
      const primary =
        useTranslated && !cue.humanApproved && !cue.locked && KHMER_CHAR_RE.test(rawPrimary)
          ? cleanTranslatedSubtitleText(rawPrimary, 'km')
          : rawPrimary;

      let body = primary;
      if (bilingual && cue.translatedText && cue.text && cue.translatedText !== cue.text) {
        const transLine = !cue.humanApproved && !cue.locked && KHMER_CHAR_RE.test(cue.translatedText)
          ? cleanTranslatedSubtitleText(cue.translatedText, 'km')
          : cue.translatedText;
        body = `${transLine}\n${cue.text}`;
      }

      return `${number}\n${start} --> ${end}\n${body.trim()}`;
    })
    .join('\n\n') + '\n';
}

/**
 * Format cues array into WebVTT string in chronological order without mutating internal cue IDs or order.
 */
function formatCuesToVtt(cues, options = {}) {
  const { useTranslated = true, bilingual = false } = options;
  const ordered = sortCuesForExportChronologically(cues);

  const blocks = ordered.map((cue, idx) => {
    const number = options.stableIds ? resolveStableSubtitleId(cue,idx+1) : idx + 1;
    const { startMs, endMs } = normalizeCueWindow(cue);
    const start = formatMsToVttTime(startMs);
    const end = formatMsToVttTime(endMs);
    const rawPrimary = useTranslated
      ? cue.translatedText || cue.text || ''
      : cue.text || '';
    const primary =
      useTranslated && !cue.humanApproved && !cue.locked && KHMER_CHAR_RE.test(rawPrimary)
        ? cleanTranslatedSubtitleText(rawPrimary, 'km')
        : rawPrimary;

    let body = primary;
    if (bilingual && cue.translatedText && cue.text && cue.translatedText !== cue.text) {
      const transLine = !cue.humanApproved && !cue.locked && KHMER_CHAR_RE.test(cue.translatedText)
        ? cleanTranslatedSubtitleText(cue.translatedText, 'km')
        : cue.translatedText;
      body = `${transLine}\n${cue.text}`;
    }

    return `${number}\n${start} --> ${end}\n${body.trim()}`;
  });

  return `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}

/**
 * Strip leaked leading numeric batch IDs (e.g. "[1] ", "**[2]**: ") and translation labels.
 */
function stripLeadingBatchId(text) {
  let out = String(text || '').trim();
  const batchIdRe = /^(?:\*{1,2})?\[\d{1,4}\](?:\*{1,2})?\s*[:\-–—]?\s*/;
  const labelRe = /^(?:TRANSLATION|TRANSLATED|DRAFT|TARGET|KM|KHMER|SLASH)\s*:\s*/i;
  while (batchIdRe.test(out) || labelRe.test(out)) {
    out = out.replace(batchIdRe, '').replace(labelRe, '').trim();
  }
  return out;
}

/**
 * Parse Gemini's translated response for a batch of numbered subtitle lines.
 * Supports:
 * 1) [ID] Translated text
 * 2) JSON array [{ id, translation }]
 * 3) Raw SRT blocks returned by Gemini
 */
function parseBatchTranslationResponse(responseText, batchCues, options = {}) {
  if (!responseText) return {};
  const resultMap = {};

  // Strip markdown code fences if present
  let cleaned = responseText.trim();
  const codeBlockMatch = cleaned.match(/```(?:json|srt|plaintext|text)?\s*([\s\S]*?)```/i);
  if (codeBlockMatch && codeBlockMatch[1].trim().length > 10) {
    cleaned = codeBlockMatch[1].trim();
  }

  // 1. Check if it matches [ID], **[ID]**, - [ID], or 1. [ID] / 1: [ID] pattern
  const bracketRegex = /(?:^|\n)\s*(?:[-*•]\s*|\d+[.):]\s+)?(?:\*{1,2})?\[(\d+)\](?:\*{1,2})?\s*[:\-–—]?\s*([\s\S]*?)(?=\n\s*(?:[-*•]\s*|\d+[.):]\s+)?(?:\*{1,2})?\[\d+\](?:\*{1,2})?|\s*$)/g;
  let match;
  let bracketMatches = 0;
  const expected = i => resolveStableSubtitleId(batchCues[i] || {},i+1);
  // Partial replies may omit IDs, but never invent, duplicate or reorder them.
  const positions = options.allowGaps ? new Map(batchCues.map((_,i)=>[expected(i),i])) : null;
  let lastPosition = -1;
  const accept = (id,i) => {
    if (!positions) return i<batchCues.length && expected(i)===id;
    const pos = positions.get(id);
    if (pos===undefined || pos<=lastPosition) return false;
    lastPosition=pos;
    return true;
  };
  while ((match = bracketRegex.exec(cleaned)) !== null) {
    const id = parseInt(match[1], 10);
    const trans = stripLeadingBatchId(match[2]);
    if (options.strict && (!accept(id,bracketMatches) || String(id)!==match[1])) return {};
    if (!isNaN(id) && trans) {
      resultMap[id] = trans;
      bracketMatches++;
    }
  }
  if (bracketMatches > 0) {
    return resultMap;
  }

  // 2. Try JSON parsing if Gemini returned JSON
  try {
    const jsonStart = cleaned.indexOf('[');
    const jsonEnd = cleaned.lastIndexOf(']');
    if (jsonStart !== -1 && jsonEnd > jsonStart) {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1));
      if (Array.isArray(parsed)) {
        for (const [position,item] of parsed.entries()) {
          const id = parseInt(item.id ?? item.index, 10);
          if(options.strict && (!accept(id,position) || String(id)!==String(item.id??item.index)))return {};
          const text = stripLeadingBatchId(item.translation ?? item.translatedText ?? item.text ?? '');
          if (!isNaN(id) && text) {
            if (options.strict && resultMap[id]) return {};
            resultMap[id] = text;
          }
        }
        if (Object.keys(resultMap).length > 0) return resultMap;
      }
    }
  } catch (_) {
    // Not JSON, continue to fallback parsers
  }

  if (options.strict) return {};

  // 3. Check if Gemini returned SRT blocks (match explicit cue IDs first so skipped cues never shift lines)
  const srtCues = parseSubtitles(cleaned);
  if (srtCues.length > 0) {
    const validIds = new Set((batchCues || []).map((c) => c.index));
    let matchedById = 0;
    for (const sc of srtCues) {
      const candidateId = sc.originalIndex ?? sc.index;
      const cleanText = stripLeadingBatchId(sc.text);
      if (validIds.has(candidateId) && cleanText) {
        resultMap[candidateId] = cleanText;
        matchedById++;
      }
    }
    if (matchedById === 0 && Array.isArray(batchCues) && srtCues.length === batchCues.length) {
      srtCues.forEach((sc, idx) => {
        const cleanText = stripLeadingBatchId(sc.text);
        if (cleanText) {
          resultMap[batchCues[idx].index] = cleanText;
        }
      });
    }
    return resultMap;
  }

  // 4. Fallback: numbered list like "1. text" or "1: text"
  const numberedLines = cleaned.split('\n');
  let currentId = null;
  let currentBuffer = [];
  for (const line of numberedLines) {
    const numMatch = line.match(/^\s*(\d+)[.):-]\s+(.*)$/);
    if (numMatch) {
      if (currentId !== null && currentBuffer.length > 0) {
        const cleanText = stripLeadingBatchId(currentBuffer.join('\n'));
        if (cleanText) resultMap[currentId] = cleanText;
      }
      currentId = parseInt(numMatch[1], 10);
      currentBuffer = [numMatch[2]];
    } else if (currentId !== null && line.trim()) {
      currentBuffer.push(line.trim());
    }
  }
  if (currentId !== null && currentBuffer.length > 0) {
    const cleanText = stripLeadingBatchId(currentBuffer.join('\n'));
    if (cleanText) resultMap[currentId] = cleanText;
  }

  return resultMap;
}

/**
 * Shift all cues by offsetMs (used when merging audio chunks back into full movie timeline)
 */
function shiftCuesWithOffset(cues, offsetMs, startIndex = 1) {
  return cues.map((cue, idx) => {
    const newStartMs = (cue.startMs ?? parseTimeToMs(cue.startTime)) + offsetMs;
    const newEndMs = (cue.endMs ?? parseTimeToMs(cue.endTime)) + offsetMs;
    return {
      ...cue,
      index: startIndex + idx,
      startMs: newStartMs,
      endMs: newEndMs,
      startTime: formatMsToSrtTime(newStartMs),
      endTime: formatMsToSrtTime(newEndMs)
    };
  });
}

/**
 * Validate exported SRT or VTT text for valid timestamps, monotonic ordering,
 * zero overlaps, and clean Khmer Unicode.
 */
function validateSubtitleContent(subtitleText, format = 'srt') {
  const errors = [];
  const warnings = [];
  const fmt = String(format || 'srt').toLowerCase();
  if (!subtitleText || typeof subtitleText !== 'string' || !subtitleText.trim()) {
    return { valid: false, format: fmt, cueCount: 0, errors: [`Empty ${fmt.toUpperCase()} content`], warnings };
  }
  if (fmt === 'vtt' && !/^WEBVTT\b/m.test(subtitleText.replace(/^\uFEFF/, '').trimStart())) {
    errors.push('Missing WEBVTT header');
  }
  const cues = parseSubtitles(subtitleText);
  if (cues.length === 0) {
    return { valid: false, format: fmt, cueCount: 0, errors: [...errors, `No valid ${fmt.toUpperCase()} cues found`], warnings };
  }
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (!Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.startMs < 0) {
      errors.push(`Cue #${i + 1}: invalid timestamp`);
      continue;
    }
    if (c.endMs <= c.startMs) {
      errors.push(`Cue #${i + 1}: end time (${c.endTime}) must be greater than start time (${c.startTime})`);
    } else if (c.endMs - c.startMs < 200) {
      warnings.push(`Cue #${i + 1}: very short duration (${c.endMs - c.startMs}ms)`);
    }
    if (i > 0 && c.startMs < cues[i - 1].endMs) {
      errors.push(`Cue #${i + 1}: overlaps previous cue #${i} by ${cues[i - 1].endMs - c.startMs}ms`);
    }
    if (/\uFFFD/.test(c.text) || /\u17D2(?![\u1780-\u17A2])/.test(c.text)) {
      errors.push(`Cue #${i + 1}: broken Khmer/Unicode sequence`);
    }
  }
  return {
    valid: errors.length === 0,
    format: fmt,
    cueCount: cues.length,
    errors,
    warnings
  };
}

function validateSrtContent(srtText) {
  return validateSubtitleContent(srtText, 'srt');
}

function validateVttContent(vttText) {
  return validateSubtitleContent(vttText, 'vtt');
}

module.exports = {
  parseTimeToMs,
  formatMsToSrtTime,
  formatMsToVttTime,
  normalizeCueWindow,
  resolveStableSubtitleId,
  parseSubtitles,
  formatCuesToSrt,
  formatCuesToVtt,
  parseBatchTranslationResponse,
  shiftCuesWithOffset,
  validateSubtitleContent,
  validateSrtContent,
  validateVttContent
};

