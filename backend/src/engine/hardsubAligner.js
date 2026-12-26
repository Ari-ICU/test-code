const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, execFileSync, spawn } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const { isLikelyOcrNoiseSegment, cleanHardsubOcrText } = require('./khmerUtils');

const MODELS_DIR = path.resolve(__dirname, '..', '..', 'data', 'models');
const HARDSUB_OCR_SRC = path.resolve(__dirname, 'hardsub_ocr.swift');
const HARDSUB_OCR_BIN = path.join(MODELS_DIR, 'hardsub_ocr');

const SWIFT_OCR_SOURCE = `
import Foundation
import Vision
import AppKit

var args = Array(CommandLine.arguments.dropFirst())
var customLangs: [String] = []
if let first = args.first, first.hasPrefix("--langs=") {
    customLangs = String(first.dropFirst("--langs=".count)).split(separator: ",").map { String($0) }
    args.removeFirst()
}
if args.isEmpty { exit(0) }

let probeReq = VNRecognizeTextRequest()
probeReq.recognitionLevel = .accurate
let supported = Set((try? probeReq.supportedRecognitionLanguages()) ?? ["en-US"])
let defaultOrder = ["zh-Hans", "zh-Hant", "ja-JP", "ko-KR", "th-TH", "vi-VT", "en-US"]
let rawLangs = customLangs.isEmpty ? defaultOrder : customLangs
let chosenLangs = rawLangs.filter { supported.contains($0) }
let finalLangs = chosenLangs.isEmpty ? ["en-US"] : chosenLangs

let lock = NSLock()
var outputs = Array(repeating: "", count: args.count)
let queue = OperationQueue()
queue.maxConcurrentOperationCount = 4

for (idx, filePath) in args.enumerated() {
    queue.addOperation {
        guard let img = NSImage(contentsOfFile: filePath),
              let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return
        }
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.recognitionLanguages = finalLangs
        req.usesLanguageCorrection = true
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        try? handler.perform([req])
        // In a subtitle strip, a QR card or opening/ending credits can sit on the left/right edges.
        // Preserve centered lines, horizontally adjacent same-row fragments, and drop separate-row
        // English bilingual lines when a Chinese (Han) subtitle is present on the same frame.
        let boxes = req.results ?? []
        let countHan: (String) -> Int = { s in
            s.unicodeScalars.filter { (0x4E00...0x9FFF).contains($0.value) || (0x3400...0x4DBF).contains($0.value) }.count
        }
        let countLatin: (String) -> Int = { s in
            s.unicodeScalars.filter { (0x41...0x5A).contains($0.value) || (0x61...0x7A).contains($0.value) }.count
        }
        let hasHan: (String) -> Bool = { countHan($0) > 0 }
        let hasLatin: (String) -> Bool = { countLatin($0) > 0 }
        let isBilingualEnglishRow: (String) -> Bool = { s in
            let l = countLatin(s)
            let h = countHan(s)
            return l > 0 && (h == 0 || l >= 8)
        }
        let isCentered: (CGRect) -> Bool = { b in
            abs(b.midX - 0.5) < 0.22 || (b.minX < 0.55 && b.maxX > 0.45)
        }
        var centerIndices = boxes.enumerated().filter { isCentered($0.element.boundingBox) }.map { $0.offset }
        let centerPureHanBoxes = centerIndices.map { boxes[$0] }.filter {
            let s = $0.topCandidates(1).first?.string ?? ""
            return hasHan(s) && !isBilingualEnglishRow(s)
        }
        if !centerPureHanBoxes.isEmpty {
            // Drop separate-row English bilingual lines (even if a side credit glyph merged into the English box)
            // BEFORE expanding to side boxes, so upper-row side credits are never pulled in.
            centerIndices = centerIndices.filter { idx in
                let obs = boxes[idx]
                let s = obs.topCandidates(1).first?.string ?? ""
                if !isBilingualEnglishRow(s) { return true }
                let b = obs.boundingBox
                let separateRow = centerPureHanBoxes.allSatisfy { hb in
                    abs(b.midY - hb.boundingBox.midY) > min(b.height, hb.boundingBox.height) * 0.45
                }
                return !separateRow
            }
        }
        let centerHeight = centerIndices.map { boxes[$0].boundingBox.height }.max() ?? 0
        var keptIndices = Set<Int>(centerIndices)
        if keptIndices.isEmpty {
            for (i, obs) in boxes.enumerated() {
                let b = obs.boundingBox
                if b.width >= 0.35 && !(b.maxY >= 0.95 && b.midY > 0.60) {
                    keptIndices.insert(i)
                }
            }
        } else {
            var changed = true
            while changed {
                changed = false
                for (i, obs) in boxes.enumerated() where !keptIndices.contains(i) {
                    let b = obs.boundingBox
                    if b.height < max(0.095, centerHeight * 0.7) { continue }
                    // Skip vertical credit blocks clipped by the top edge of the subtitle strip
                    if b.maxY >= 0.95 && b.midY > 0.60 { continue }
                    let adjacent = keptIndices.contains { ki in
                        let c = boxes[ki].boundingBox
                        let sameRow = abs(b.midY - c.midY) < max(b.height, c.height) * 0.55
                        let horizClose = b.maxX >= c.minX - 0.08 && b.minX <= c.maxX + 0.08
                        return sameRow && horizClose
                    }
                    if adjacent {
                        keptIndices.insert(i)
                        changed = true
                    }
                }
            }
        }
        var kept = boxes.enumerated().filter { keptIndices.contains($0.offset) }.map { $0.element }
        let pureHanBoxes = kept.filter {
            let s = $0.topCandidates(1).first?.string ?? ""
            return hasHan(s) && !isBilingualEnglishRow(s)
        }
        if !pureHanBoxes.isEmpty {
            kept = kept.filter { obs in
                let s = obs.topCandidates(1).first?.string ?? ""
                if !isBilingualEnglishRow(s) { return true }
                let b = obs.boundingBox
                let separateRow = pureHanBoxes.allSatisfy { hb in
                    abs(b.midY - hb.boundingBox.midY) > min(b.height, hb.boundingBox.height) * 0.45
                }
                return !separateRow
            }
        }
        let lines = kept.compactMap { $0.topCandidates(1).first?.string }
        let text = lines.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        lock.lock()
        outputs[idx] = text
        lock.unlock()
    }
}
queue.waitUntilAllOperationsAreFinished()
for (idx, filePath) in args.enumerated() {
    print("\\(filePath)\\t\\(outputs[idx])")
}
`;

function mapSourceLangToVisionLocales(sourceLanguage) {
  const s = String(sourceLanguage || 'auto').toLowerCase();
  if (s === 'zh' || s === 'zh-cn' || s === 'zh-hans' || s === 'chinese') return ['zh-Hans', 'zh-Hant', 'en-US'];
  if (s === 'zh-tw' || s === 'zh-hk' || s === 'zh-hant') return ['zh-Hant', 'zh-Hans', 'en-US'];
  if (s === 'ja' || s === 'japanese') return ['ja-JP', 'zh-Hans', 'en-US'];
  if (s === 'ko' || s === 'korean') return ['ko-KR', 'en-US'];
  if (s === 'th' || s === 'thai') return ['th-TH', 'en-US'];
  if (s === 'vi' || s === 'vietnamese') return ['vi-VT', 'en-US'];
  if (s && s !== 'auto' && s.length >= 2) return [`${s}-${s.toUpperCase()}`, 'en-US', 'zh-Hans'];
  return ['zh-Hans', 'zh-Hant', 'ja-JP', 'ko-KR', 'th-TH', 'vi-VT', 'en-US'];
}

/**
 * Ensures the compiled native macOS Vision OCR helper binary exists and matches current Swift source.
 */
function ensureHardsubOcrBinary() {
  if (process.platform !== 'darwin') return null;
  try {
    const srcMatches =
      fs.existsSync(HARDSUB_OCR_SRC) &&
      fs.readFileSync(HARDSUB_OCR_SRC, 'utf8') === SWIFT_OCR_SOURCE;
    if (srcMatches && fs.existsSync(HARDSUB_OCR_BIN) &&
        fs.statSync(HARDSUB_OCR_BIN).mtimeMs >= fs.statSync(HARDSUB_OCR_SRC).mtimeMs) return HARDSUB_OCR_BIN;
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    if (!srcMatches) fs.writeFileSync(HARDSUB_OCR_SRC, SWIFT_OCR_SOURCE, 'utf8');
    const modCache = path.join(os.tmpdir(), 'swift_mod_cache');
    fs.mkdirSync(modCache, { recursive: true });
    execFileSync('swiftc', ['-module-cache-path', modCache, '-O', HARDSUB_OCR_SRC, '-o', HARDSUB_OCR_BIN], {
      stdio: 'pipe',
      timeout: 60000
    });
    return fs.existsSync(HARDSUB_OCR_BIN) ? HARDSUB_OCR_BIN : null;
  } catch (err) {
    console.warn(`[HARDSUB] Could not compile Vision OCR helper: ${err.message}`);
    return null;
  }
}

/**
 * Probes media video stream dimensions and duration. Returns null if no video stream exists.
 */
function probeVideoStream(mediaPath) {
  try {
    const raw = execFileSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration', '-show_entries', 'format=duration', '-of', 'json', mediaPath],
      { encoding: 'utf8', timeout: 15000 }
    );
    const parsed = JSON.parse(raw);
    const stream = parsed.streams?.[0];
    if (!stream || !stream.width || !stream.height) return null;
    const durationSec = Number(stream.duration) || Number(parsed.format?.duration) || 0;
    return { width: Number(stream.width), height: Number(stream.height), durationSec };
  } catch (_) {
    return null;
  }
}

/**
 * Writes an uncompressed 8-bit grayscale BMP image (bottom-up rows) from a cropped slice.
 * When boostWhite is true, stretches high-luminance pixels >=170 so bright white text separates cleanly from snow/glowing VFX.
 */
function writeGrayBmp(filePath, width, height, srcBuf, srcOffset, boostWhite = false) {
  const rowStride = (width + 3) & ~3;
  const paletteSize = 256 * 4;
  const headerSize = 54 + paletteSize;
  const pixelBytes = rowStride * height;
  const out = Buffer.alloc(headerSize + pixelBytes);

  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(headerSize + pixelBytes, 2);
  out.writeUInt32LE(headerSize, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(8, 28);
  out.writeUInt32LE(pixelBytes, 34);
  out.writeUInt32LE(256, 46);
  out.writeUInt32LE(256, 50);

  let pOff = 54;
  for (let i = 0; i < 256; i++) {
    out[pOff++] = i;
    out[pOff++] = i;
    out[pOff++] = i;
    out[pOff++] = 0;
  }

  for (let y = 0; y < height; y++) {
    const srcRow = srcOffset + (height - 1 - y) * width;
    const dstRow = headerSize + y * rowStride;
    if (!boostWhite) {
      srcBuf.copy(out, dstRow, srcRow, srcRow + width);
    } else {
      for (let x = 0; x < width; x++) {
        const v = srcBuf[srcRow + x];
        out[dstRow + x] = v <= 170 ? 0 : Math.min(255, Math.round((v - 170) * 3.8));
      }
    }
  }
  fs.writeFileSync(filePath, out);
}

/**
 * Counts sharp bright-on-dark subtitle glyph edges and builds a 45x13 spatial bitmap signature
 * using only verified outline-edge pixels so moving VFX particles do not fragment stationary text.
 */
function analyzeSubtitleStripFrame(buf, offset, w, h) {
  let edges = 0;
  // 180x26 fine spatial glyph signature distinguishes zero-gap switches between
  // equal-length lines (0.68-0.75 diff) while staying <0.05 on stationary text.
  const sigW = 180;
  const sigH = 26;
  const sig = new Uint8Array(sigW * sigH);
  // Sample the centered subtitle zone (excluding the bottom-right QR/watermark area)
  const xStart = Math.max(20, Math.floor(w * 0.08));
  const xEnd = Math.min(w - 20, Math.floor(w * 0.78));
  for (let y = 4; y < h - 4; y += 2) {
    const sy = Math.min(sigH - 1, Math.floor((y * sigH) / h));
    for (let x = xStart; x < xEnd; x += 2) {
      const idx = offset + y * w + x;
      // 202 captures crisp white & yellow subtitle strokes cleanly without picking up grass/snow scenery
      if (buf[idx] >= 202) {
        const minNeighbor = Math.min(
          buf[idx - 4],
          buf[idx + 4],
          buf[idx - 3 * w],
          buf[idx + 3 * w]
        );
        if (minNeighbor <= 122) {
          edges++;
          const sx = Math.min(sigW - 1, Math.floor((x * sigW) / w));
          sig[sy * sigW + sx] = 1;
        }
      }
    }
  }
  return { edges, sig };
}

/**
 * Computes normalized bitmap change ratio between two active frames (0 = identical text, 1 = completely different).
 */
function bitmapChangeRatio(a, b) {
  let union = 0;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] || b[i]) {
      union++;
      if (a[i] !== b[i]) diff++;
    }
  }
  if (union < 8) return 0;
  return diff / union;
}

/**
 * Runs ffmpeg on [startSec, startSec+durSec] extracting the bottom-center subtitle band at 8fps
 * with a wide 76% horizontal crop so long donghua lines never clip edge characters.
 */
function decodeSubtitleStripSlice(mediaPath, startSec, durSec, width, height) {
  return new Promise((resolve, reject) => {
    const args = [
      '-skip_loop_filter', 'all',
      '-flags2', 'fast',
      '-an', '-sn'
    ];
    if (startSec > 0) {
      // Accurate decode when a slice offset is ever requested (never keyframe-snapped -ss before -i)
      args.push('-i', mediaPath, '-ss', String(startSec));
      if (durSec > 0) args.push('-t', String(durSec));
    } else {
      args.push('-i', mediaPath);
      if (durSec > 0) args.push('-t', String(durSec));
    }
    args.push(
      '-vf', `fps=8,crop=iw*0.76:ih*0.18:iw*0.12:ih*0.79,scale=${width}:${height},format=gray`,
      '-f', 'rawvideo',
      '-'
    );
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    p.stdout.on('data', (d) => chunks.push(d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg exited with ${code}`));
    });
  });
}

function extractSourceCueText(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return '';
  const m = raw.match(
    /(?:ORIGINAL|SOURCE|ZH|ORIG|RAW|CN)\s*:\s*([\s\S]*?)(?:\r?\n\s*(?:TRANSLATION|TRANSLATED|TARGET|KM|KHMER)\s*:|$)/i
  );
  if (m) return cleanHardsubOcrText(m[1]);

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:TRANSLATION|TRANSLATED|TARGET|KM|KHMER)\s*:/i.test(l));
  if (lines.length >= 2) {
    const nonKhmer = lines.filter((l) => !/[\u1780-\u17FF]/.test(l));
    if (nonKhmer.length > 0) {
      return cleanHardsubOcrText(nonKhmer.join(' '));
    }
  }
  const first = lines[0] || raw;
  const strippedKhmer = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF]/.test(first)
    ? first.replace(/[\u1780-\u17FF]+/g, '').trim()
    : first;
  return cleanHardsubOcrText(strippedKhmer);
}

function normalizeCmp(s) {
  return cleanHardsubOcrText(s)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}，。！？、；：“”‘’（）《》〈〉【】「」『』—…·]/gu, '');
}

function lcsSimilarity(a, b) {
  const s1 = normalizeCmp(a);
  const s2 = normalizeCmp(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  const m = s1.length;
  const n = s2.length;
  const prev = new Uint16Array(n + 1);
  const curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr.fill(0);
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) curr[j] = prev[j - 1] + 1;
      else curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
    }
    prev.set(curr);
  }
  const lcs = prev[n];
  return (2 * lcs) / (m + n);
}

/**
 * Character recall + precision (F1) plus matched character count on normalized strings.
 */
function charLcsStats(target, candidateJoined) {
  const s1 = normalizeCmp(target);
  const s2 = normalizeCmp(candidateJoined);
  if (!s1 || !s2) return { lcs: 0, recall: 0, precision: 0, f1: 0 };
  const m = s1.length;
  const n = s2.length;
  const prev = new Uint16Array(n + 1);
  const curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr.fill(0);
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) curr[j] = prev[j - 1] + 1;
      else curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
    }
    prev.set(curr);
  }
  const lcs = prev[n];
  const recall = lcs / m;
  const precision = lcs / n;
  const f1 = lcs === 0 ? 0 : (2 * recall * precision) / (recall + precision);
  return { lcs, recall, precision, f1 };
}

/**
 * Scans a video for burnt-in hardsubs, splits consecutive zero-gap transitions, OCRs each plateau
 * using native macOS Vision, and returns frame-accurate hardsub segments { startMs, endMs, text }.
 */
async function extractHardsubTimeline(mediaPath, durationHintSec = 0, sourceLanguage = 'auto', gapReview = false) {
  const ocrBin = ensureHardsubOcrBinary();
  if (!ocrBin) return { hasHardsubs: false, segments: [] };
  const langArg = `--langs=${mapSourceLangToVisionLocales(sourceLanguage).join(',')}`;

  const info = probeVideoStream(mediaPath);
  const durationSec = info?.durationSec || durationHintSec || 0;
  if (!info || durationSec < (gapReview ? 0.2 : 5)) return { hasHardsubs: false, segments: [] };

  const stripW = 720;
  const stripH = 104;
  const frameSize = stripW * stripH;
  const stepMs = 125; // 8 fps (~+-62ms frame accuracy)

  // Always decode in a single continuous stream from t=0 so there is ZERO mid-video keyframe seek drift
  const workerCount = 1;
  const slices = [{ startSec: 0, durSec: 0 }];

  console.log(`[HARDSUB] Scanning ${durationSec.toFixed(1)}s video continuously at 8fps (zero-drift)...`);
  const tStart = Date.now();
  const bufs = await Promise.all(
    slices.map((s) => decodeSubtitleStripSlice(mediaPath, s.startSec, s.durSec, stripW, stripH))
  );

  // Detect stationary bright glyph plateaus without caching all raw 720x104 frames long-term
  const rawSegments = [];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hardsub_ocr_'));

  try {
    let segId = 0;
    for (let wi = 0; wi < workerCount; wi++) {
      const buf = bufs[wi];
      const baseMs = slices[wi].startSec * 1000;
      const numFrames = Math.floor(buf.length / frameSize);
      let active = null;

      const flushActive = () => {
        if (!active) return;
        const durFrames = active.frames;
        const peak = active.peakEdges;
        if (durFrames >= 2 || peak >= 45) {
          const bmpPath = path.join(tempDir, `seg_${String(segId++).padStart(4, '0')}.bmp`);
          // Pick the temporal midpoint frame of the plateau so fade-in/fade-out edge frames
          // or transient bright background objects never cause partial 1-char OCR reads.
          const midFrameOffset =
            active.startOffset !== undefined
              ? active.startOffset + Math.floor(durFrames / 2) * frameSize
              : active.midOffset;
          const midSlice = Buffer.from(buf.subarray(midFrameOffset, midFrameOffset + frameSize));
          writeGrayBmp(bmpPath, stripW, stripH, midSlice, 0, false);
          rawSegments.push({
            startMs: active.startMs,
            endMs: active.endMs + stepMs,
            peakEdges: peak,
            bmpPath,
            midSlice
          });
        }
        active = null;
      };

      let pendingSplitCount = 0;
      for (let f = 0; f < numFrames; f++) {
        const off = f * frameSize;
        const tMs = Math.round(baseMs + f * stepMs);
        const { edges, sig } = analyzeSubtitleStripFrame(buf, off, stripW, stripH);

        if (edges >= 22) {
          if (!active) {
            active = {
              startMs: tMs,
              endMs: tMs,
              frames: 1,
              peakEdges: edges,
              startOffset: off,
              midOffset: off,
              refSig: sig
            };
            pendingSplitCount = 0;
          } else {
            const diffRatio = bitmapChangeRatio(active.refSig, sig);
            // Split zero-gap hardsub switches (e.g. "申公兄" -> "姚家" -> "奈何不了尊主") when strokes change clearly for >= 2 frames
            if (diffRatio >= 0.58 && active.frames >= 2) {
              pendingSplitCount++;
              if (pendingSplitCount >= 2) {
                active.endMs = Math.max(active.startMs, tMs - 2 * stepMs);
                active.frames = Math.max(1, active.frames - 1);
                flushActive();
                active = {
                  startMs: Math.max(0, tMs - stepMs),
                  endMs: tMs,
                  frames: 2,
                  peakEdges: edges,
                  startOffset: Math.max(0, off - frameSize),
                  midOffset: off,
                  refSig: sig
                };
                pendingSplitCount = 0;
                continue;
              }
            } else {
              pendingSplitCount = 0;
            }
            active.endMs = tMs;
            active.frames++;
            if (edges >= active.peakEdges) {
              active.peakEdges = edges;
              active.midOffset = off;
            } else if (edges >= active.peakEdges * 0.72 && (active.frames % 3 === 0)) {
              active.midOffset = off;
            }
          }
        } else {
          flushActive();
        }
      }
      flushActive();
      bufs[wi] = null; // Free slice buffer immediately
    }

    // A human-requested rescan can contain just one subtitle.
    if (rawSegments.length < (gapReview ? 1 : 8)) {
      console.log(`[HARDSUB] Only ${rawSegments.length} visual plateaus detected; treating video as clean (no hardsubs).`);
      return { hasHardsubs: false, segments: [] };
    }

    // Pass 1: Native Vision OCR on standard grayscale subtitle strips (async so HTTP/WS never freezes)
    const runOcrBatch = async (paths) => {
      const map = new Map();
      for (let i = 0; i < paths.length; i += 140) {
        const batch = paths.slice(i, i + 140);
        const { stdout: out } = await execFileAsync(ocrBin, [langArg, ...batch], {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024
        });
        for (const line of String(out || '').split('\n')) {
          const tab = line.indexOf('\t');
          if (tab === -1) continue;
          const p = line.slice(0, tab);
          const txt = line.slice(tab + 1).trim();
          if (txt) map.set(p, txt);
        }
      }
      return map;
    };

    const ocrTexts = await runOcrBatch(rawSegments.map((s) => s.bmpPath));

    // Pass 2: White-text high-contrast boost on any strip where bright bubbles/snow masked Vision OCR
    const boostItems = [];
    for (const seg of rawSegments) {
      const txt = ocrTexts.get(seg.bmpPath) || '';
      if (normalizeCmp(txt).length < 1 && seg.peakEdges >= 35) {
        const boostPath = seg.bmpPath.replace('.bmp', '_boost.bmp');
        writeGrayBmp(boostPath, stripW, stripH, seg.midSlice, 0, true);
        boostItems.push({ seg, boostPath });
      }
      seg.midSlice = null; // Release slice memory promptly
    }
    if (boostItems.length > 0) {
      const boostResults = await runOcrBatch(boostItems.map((b) => b.boostPath));
      for (const { seg, boostPath } of boostItems) {
        const bTxt = boostResults.get(boostPath) || '';
        if (normalizeCmp(bTxt).length >= 1) {
          ocrTexts.set(seg.bmpPath, bTxt);
        }
      }
    }

    const ocrSegments = [];
    for (const seg of rawSegments) {
      const rawText = ocrTexts.get(seg.bmpPath) || '';
      // Strip embedded QR/WeChat ad banners & edge artifacts BEFORE comparing consecutive plateaus
      // so a persistent on-screen promo banner never glues distinct dialogue lines into one giant span
      const text = cleanHardsubOcrText(rawText);
      const norm = normalizeCmp(text);
      // Filter fleeting single-frame VFX/glare sparks and non-dialogue license/frame OCR noise
      const isSparkNoise = seg.endMs - seg.startMs <= 420 && norm.length <= 1 && (seg.peakEdges || 0) < 60;
      if (norm.length >= 1 && !isSparkNoise && !isLikelyOcrNoiseSegment(text)) {
        const prev = ocrSegments[ocrSegments.length - 1];
        const prevNorm = prev ? normalizeCmp(prev.text) : '';
        const sim = prev ? (norm === prevNorm ? 1 : lcsSimilarity(prev.text, text)) : 0;
        const gapMs = prev ? seg.startMs - prev.endMs : Infinity;
        const prevDur = prev ? prev.endMs - prev.startMs : 0;
        const mergedDur = prev ? seg.endMs - prev.startMs : 0;
        const isPrefixOrSuffix =
          prev &&
          norm.length >= 3 &&
          prevNorm.length >= 3 &&
          (norm.startsWith(prevNorm) || prevNorm.startsWith(norm));
        const isShortOverlapFlicker =
          prev &&
          gapMs <= 125 &&
          norm.length === 2 &&
          prevNorm.length === 2 &&
          sim >= 0.5 &&
          mergedDur <= 2200;
        const isPreFadeTruncatedPrefix =
          prev &&
          prevNorm.length >= 3 &&
          norm.length > prevNorm.length &&
          norm.startsWith(prevNorm) &&
          prevDur <= 650 &&
          gapMs <= 900 &&
          mergedDur <= 5500;
        if (
          prev &&
          (isPreFadeTruncatedPrefix ||
            (gapMs <= 750 && (norm === prevNorm || isPrefixOrSuffix) && mergedDur <= 5500) ||
            (gapMs <= 360 && (isShortOverlapFlicker || (sim >= 0.55 && (mergedDur <= 5500 || sim >= 0.85)))))
        ) {
          // If the earlier fragment was a tiny pre-fade flicker well before the full subtitle,
          // keep the full subtitle's true start time instead of stretching it early.
          if (isPreFadeTruncatedPrefix && prevDur <= 400 && gapMs > 300) {
            prev.startMs = Math.max(0, seg.startMs - 60);
          }
          prev.endMs = seg.endMs;
          if (text.length > prev.text.length) prev.text = text;
        } else {
          // Center 200ms frame quantization error evenly (-60ms lead-in)
          const centeredStart = Math.max(0, seg.startMs - 60);
          ocrSegments.push({
            startMs: centeredStart,
            endMs: seg.endMs,
            text
          });
        }
      }
    }

    const hanSegCount = ocrSegments.filter((s) => /\p{Script=Han}/u.test(s.text)).length;
    const isPredominantlyHan = hanSegCount >= 3 && hanSegCount / Math.max(1, ocrSegments.length) >= 0.45;
    const filteredSegments = isPredominantlyHan
      ? ocrSegments.filter((s) => /\p{Script=Han}/u.test(s.text) || !/[A-Za-z]{2,}/.test(s.text))
      : ocrSegments;

    console.log(
      `[HARDSUB] Scan + Vision OCR complete in ${((Date.now() - tStart) / 1000).toFixed(1)}s: ` +
        `${rawSegments.length} visual plateaus -> ${filteredSegments.length} text-verified hardsubs` +
        (filteredSegments.length < ocrSegments.length ? ` (dropped ${ocrSegments.length - filteredSegments.length} bilingual Latin-only fade frames)` : '')
    );

    const minSegments = gapReview ? 1 : durationSec < 60 ? 4 : 12;
    if (filteredSegments.length < minSegments) {
      return { hasHardsubs: false, segments: [] };
    }
    return { hasHardsubs: true, segments: filteredSegments };
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Aligns ordered Gemini cues inside [chunkStartMs, chunkEndMs] against OCR-verified hardsub segments,
 * VAD-verified Whisper cues, and Silero VAD windows using monotone dynamic programming + gap sandwich locking.
 */
function alignChunkWithHardsubs(
  rawChunkCues,
  hardsubSegments,
  whisperAnchors = [],
  vadSegments = [],
  chunkStartMs = 0,
  chunkEndMs = Infinity
) {
  if (!Array.isArray(rawChunkCues) || rawChunkCues.length === 0) return [];

  const windowStart = Math.max(0, chunkStartMs - 1500);
  const windowEnd = Number.isFinite(chunkEndMs) ? chunkEndMs + 1500 : Infinity;
  const hSegs = (hardsubSegments || [])
    .filter((s) => s.endMs >= windowStart && s.startMs <= windowEnd)
    .sort((a, b) => a.startMs - b.startMs);

  const vadWhisper = (whisperAnchors || [])
    .filter((w) => w.hasVad && w.endMs >= windowStart && w.startMs <= windowEnd)
    .sort((a, b) => a.startMs - b.startMs);

  // Build candidate hardsub span matches [jStart..jEnd] (m = 1..4 consecutive hardsubs) per cue
  const candidatesPerCue = rawChunkCues.map((cue) => {
    const gStart = cue.startMs ?? 0;
    const gNorm = normalizeCmp(extractSourceCueText(cue.text));
    const list = [];
    if (!gNorm || hSegs.length === 0) return list;

    for (let j = 0; j < hSegs.length; j++) {
      // Allow full chunk-wide search when Gemini drifted within a chunk (e.g., 35-75s inside a 180s chunk);
      // only clamp ultra-short <=2 char exclamations closer to Gemini raw timing
      const maxSearchDist = gNorm.length <= 2 ? 25000 : Number.isFinite(chunkEndMs) ? 185000 : 35000;
      if (Math.abs(hSegs[j].startMs - gStart) > maxSearchDist) continue;
      let joinedText = '';
      let prevStats = { lcs: 0, f1: 0 };

      for (let m = 1; m <= 4 && j + m - 1 < hSegs.length; m++) {
        const curH = hSegs[j + m - 1];
        if (m > 1 && curH.startMs - hSegs[j + m - 2].endMs > 2800) break;

        joinedText += curH.text;
        const stats = charLcsStats(gNorm, joinedText);

        if (m > 1) {
          const addedNorm = normalizeCmp(curH.text);
          const addedLcs = stats.lcs - prevStats.lcs;
          if (addedLcs < 2 && !(addedNorm.length <= 2 && addedLcs === 1 && stats.f1 > prevStats.f1 + 0.08)) {
            break;
          }
          if (addedNorm.length >= 4 && addedLcs / addedNorm.length < 0.35) {
            break;
          }
        }
        prevStats = stats;

        const minF1 = gNorm.length <= 3 ? 0.45 : 0.34;
        if (stats.f1 < minF1 || stats.lcs < (gNorm.length <= 2 ? 1 : 2)) continue;

        const hStart = hSegs[j].startMs;
        const hEnd = curH.endMs;
        const distMs = Math.abs(hStart - gStart);
        // Gentle distance tie-breaker capped so intra-chunk Gemini compression (up to ~75s) still locks to strong OCR
        const distPenalty = Math.min(2.2, (distMs / 1000) * 0.015);
        const score = stats.f1 * 10 + stats.lcs * 0.48 - (m - 1) * 0.12 - distPenalty;
        list.push({
          jStart: j,
          jEnd: j + m - 1,
          startMs: hStart,
          endMs: hEnd,
          score,
          f1: stats.f1,
          distMs
        });
      }
    }

    list.sort((a, b) => b.score - a.score);
    return list.slice(0, 12);
  });

  // Strict monotone DP over matched hardsub intervals (chronological order, zero overlap)
  const N = rawChunkCues.length;
  const dp = new Array(N).fill(null).map(() => new Map()); // key jEnd -> { totalScore, match, prevKey, cueIdx }

  // Also include "-1" skipped choice per cue so noisy cues don't block good downstream anchors
  let bestGlobal = new Map(); // jEnd -> { score, matches: Array }
  bestGlobal.set(-1, { score: 0, picks: [] });

  for (let i = 0; i < N; i++) {
    const nextMap = new Map(bestGlobal); // Skip cue i option
    for (const [prevEndJ, state] of bestGlobal.entries()) {
      for (const cand of candidatesPerCue[i]) {
        if (cand.jStart <= prevEndJ) continue;
        // Require temporal monotonicity wrt already picked cue timestamp
        const prevPick = state.picks[state.picks.length - 1];
        if (prevPick && cand.startMs < prevPick.endMs - 200) continue;

        const newScore = state.score + cand.score;
        const curBest = nextMap.get(cand.jEnd);
        if (!curBest || newScore > curBest.score) {
          nextMap.set(cand.jEnd, {
            score: newScore,
            picks: [...state.picks, { cueIdx: i, ...cand }]
          });
        }
      }
    }
    bestGlobal = nextMap;
  }

  let winningState = { score: -Infinity, picks: [] };
  for (const state of bestGlobal.values()) {
    if (state.score > winningState.score) winningState = state;
  }

  const matched = new Array(N).fill(null);
  const usedHardsubIdx = new Set();
  for (const p of winningState.picks) {
    matched[p.cueIdx] = { startMs: p.startMs, endMs: p.endMs, source: 'hardsub', f1: p.f1 };
    for (let j = p.jStart; j <= p.jEnd; j++) usedHardsubIdx.add(j);
  }

  // Pass 2: Recover unmatched cues via unused sandwiched hardsubs or verified Whisper VAD anchors
  let lastMatched = -1;
  for (let i = 0; i <= N; i++) {
    if (i < N && matched[i]) {
      if (i - lastMatched > 1) {
        const leftIdx = lastMatched;
        const rightIdx = i;
        const gapStartMs = leftIdx >= 0 ? matched[leftIdx].endMs : Math.max(0, (rawChunkCues[leftIdx + 1]?.startMs ?? 0) - 8000);
        const gapEndMs = rightIdx < N ? matched[rightIdx].startMs : (rawChunkCues[rightIdx - 1]?.endMs ?? 0) + 8000;
        const missingCount = rightIdx - leftIdx - 1;

        const unusedHardsubs = hSegs.filter(
          (h, hIdx) =>
            !usedHardsubIdx.has(hIdx) &&
            h.startMs >= gapStartMs - 250 &&
            h.endMs <= gapEndMs + 250
        );

        // Group unused hardsubs only across tight dialogue pauses (<= 1.5s), never spanning 10-30s battle gaps
        const subClusters = [];
        for (const u of unusedHardsubs) {
          const prevC = subClusters[subClusters.length - 1];
          if (!prevC || u.startMs - prevC[prevC.length - 1].endMs > 1500) {
            subClusters.push([u]);
          } else {
            prevC.push(u);
          }
        }

        if (subClusters.length === missingCount && missingCount > 0) {
          for (let k = 0; k < missingCount; k++) {
            const cl = subClusters[k];
            const first = cl[0];
            const last = cl[cl.length - 1];
            const rawCue = rawChunkCues[leftIdx + 1 + k];
            const srcText = extractSourceCueText(rawCue?.text || '');
            const clusterJoined = cl.map((x) => x.text).join('');
            const sim = lcsSimilarity(srcText, clusterJoined);
            const hasVad = vadSegments.some((v) => v.endMs > first.startMs && v.startMs < last.endMs);
            // Never force an unrelated sentence onto a mismatched hardsub across a wide gap
            if (sim < 0.20 && !(missingCount === 1 && gapEndMs - gapStartMs <= 4200 && hasVad)) {
              continue;
            }
            const cueTextLen = normalizeCmp(srcText).length;
            const rawDur = Math.max(800, (rawCue?.endMs ?? 0) - (rawCue?.startMs ?? 0));
            const maxSpan = cueTextLen >= 16 ? 7500 : Math.min(5800, Math.max(2200, rawDur * 2.0));
            const spanStart = first.startMs;
            const spanEnd = Math.min(last.endMs, spanStart + maxSpan);
            matched[leftIdx + 1 + k] = { startMs: spanStart, endMs: Math.max(spanStart + 450, spanEnd), source: 'hardsub_cluster' };
          }
        } else if (subClusters.length > missingCount && missingCount > 0) {
          // Pick closest-paced tight cluster ONLY when text genuinely overlaps (sim >= 0.25), avoiding reuse
          const usedClIdx = new Set();
          for (let k = 0; k < missingCount; k++) {
            const cRaw = rawChunkCues[leftIdx + 1 + k];
            const srcText = extractSourceCueText(cRaw?.text || '');
            const frac = (k + 0.5) / missingCount;
            const targetMs = gapStartMs + frac * (gapEndMs - gapStartMs);
            let bestCl = null;
            let bestClIdx = -1;
            let bestScore = -Infinity;
            for (let ci = 0; ci < subClusters.length; ci++) {
              if (usedClIdx.has(ci)) continue;
              const cl = subClusters[ci];
              const s = cl[0].startMs;
              const sim = lcsSimilarity(srcText, cl.map((x) => x.text).join(''));
              if (sim < 0.25) continue;
              const sc = sim * 8 - Math.abs(s - targetMs) / 10000;
              if (sc > bestScore) {
                bestScore = sc;
                bestCl = cl;
                bestClIdx = ci;
              }
            }
            if (bestCl && bestClIdx !== -1) {
              usedClIdx.add(bestClIdx);
              matched[leftIdx + 1 + k] = {
                startMs: bestCl[0].startMs,
                endMs: Math.min(bestCl[bestCl.length - 1].endMs, bestCl[0].startMs + 5500),
                source: 'hardsub_pick'
              };
            }
          }
        }
      }
      lastMatched = i;
    }
  }
  // Trailing unmatched cues at chunk end (only lock when text similarity confirms the match)
  if (lastMatched < N - 1 && lastMatched >= 0) {
    const gapStartMs = matched[lastMatched].endMs;
    const tailCount = N - 1 - lastMatched;
    const unusedTail = hSegs.filter((h, hIdx) => !usedHardsubIdx.has(hIdx) && h.startMs >= gapStartMs - 200);
    if (unusedTail.length === tailCount) {
      for (let k = 0; k < tailCount; k++) {
        const rawCue = rawChunkCues[lastMatched + 1 + k];
        const sim = lcsSimilarity(extractSourceCueText(rawCue?.text || ''), unusedTail[k].text);
        if (sim >= 0.20) {
          matched[lastMatched + 1 + k] = {
            startMs: unusedTail[k].startMs,
            endMs: Math.min(unusedTail[k].endMs, unusedTail[k].startMs + 6000),
            source: 'hardsub_sandwich'
          };
        }
      }
    }
  }

  // Pass 3: Remaining gaps check VAD-verified Whisper (chunk-wide if text matches strongly) + bounded interpolation
  const out = rawChunkCues.map((cue, i) => {
    const rawS = cue.startMs ?? 0;
    const rawE = Math.max(rawS + 450, cue.endMs ?? rawS + 1500);
    if (matched[i]) {
      return {
        ...cue,
        startMs: matched[i].startMs,
        endMs: Math.max(matched[i].startMs + 450, matched[i].endMs)
      };
    }

    let leftBound = chunkStartMs - 15000;
    let rightBound = chunkEndMs + 15000;
    let pIdx = -1;
    let nIdx = -1;
    for (let k = i - 1; k >= 0; k--) {
      if (matched[k]) {
        pIdx = k;
        leftBound = matched[k].endMs - 100;
        break;
      }
    }
    for (let k = i + 1; k < N; k++) {
      if (matched[k]) {
        nIdx = k;
        rightBound = matched[k].startMs + 100;
        break;
      }
    }

    // Try high-confidence VAD-verified Whisper cue strictly inside [leftBound, rightBound]
    const gNorm = normalizeCmp(extractSourceCueText(cue.text));
    let bestW = null;
    for (const w of vadWhisper) {
      if (w.startMs < leftBound || w.endMs > rightBound) continue;
      const dist = Math.abs(w.startMs - rawS);
      const s = lcsSimilarity(gNorm, w.text);
      // Allow chunk-wide VAD match only when similarity is strong (>= 0.55) or within +-8s
      if ((s >= 0.45 && dist <= 8000) || (s >= 0.58 && dist <= 90000)) {
        if (!bestW || s > bestW.s) bestW = { w, s };
      }
    }
    if (bestW) {
      matched[i] = { startMs: bestW.w.startMs, endMs: Math.max(bestW.w.startMs + 450, bestW.w.endMs), source: 'vad_whisper' };
      return {
        ...cue,
        startMs: matched[i].startMs,
        endMs: matched[i].endMs
      };
    }

    // Bounded local offset interpolation, respecting neighboring hard anchors if sandwiched
    let estStart = rawS;
    let estDur = Math.max(500, rawE - rawS);
    if (pIdx !== -1 && nIdx !== -1) {
      const gapCount = nIdx - pIdx;
      const availSpan = Math.max(450 * (gapCount - 1), matched[nIdx].startMs - matched[pIdx].endMs);
      // Prefer placing inside an uncovered Silero VAD burst within [matched[pIdx].endMs, matched[nIdx].startMs]
      const gapVads = vadSegments.filter(
        (v) => v.startMs >= matched[pIdx].endMs - 150 && v.endMs <= matched[nIdx].startMs + 150
      );
      if (gapVads.length === gapCount - 1) {
        const vPick = gapVads[i - pIdx - 1];
        estStart = Math.max(matched[pIdx].endMs + 20, vPick.startMs);
        estDur = Math.max(500, Math.min(4500, vPick.endMs - vPick.startMs + 120));
      } else {
        const frac = (i - pIdx) / gapCount;
        const interpStart = matched[pIdx].endMs + frac * Math.max(0, availSpan - estDur);
        const pOff = matched[pIdx].startMs - (rawChunkCues[pIdx].startMs ?? 0);
        const nOff = matched[nIdx].startMs - (rawChunkCues[nIdx].startMs ?? 0);
        const shiftStart = rawS + Math.round(pOff * (1 - frac) + nOff * frac);
        estStart = Math.max(matched[pIdx].endMs + 20, Math.min(matched[nIdx].startMs - 450, (interpStart + shiftStart) / 2));
      }
    } else if (pIdx !== -1) {
      const anchorOffset = matched[pIdx].startMs - (rawChunkCues[pIdx].startMs ?? 0);
      estStart = Math.max(matched[pIdx].endMs + 80, rawS + anchorOffset);
    } else if (nIdx !== -1) {
      // Spread multiple leading unmatched cues [0..nIdx-1] evenly before matched[nIdx] instead of piling onto 0ms
      const leadCount = nIdx;
      const ceilingMs = Math.max(500 * leadCount, matched[nIdx].startMs - 40);
      const leadVads = vadSegments.filter((v) => v.startMs >= 0 && v.endMs <= matched[nIdx].startMs + 100);
      if (leadVads.length === leadCount) {
        estStart = leadVads[i].startMs;
        estDur = Math.max(450, leadVads[i].endMs - leadVads[i].startMs + 100);
      } else {
        const slotMs = ceilingMs / leadCount;
        const anchorOffset = matched[nIdx].startMs - (rawChunkCues[nIdx].startMs ?? 0);
        const candidateS = rawS + anchorOffset;
        if (leadCount === 1 && candidateS >= 0 && candidateS <= ceilingMs - estDur) {
          estStart = candidateS;
        } else {
          estStart = Math.round(i * slotMs);
          estDur = Math.min(estDur, Math.max(450, Math.round(slotMs - 40)));
        }
      }
    }

    return {
      ...cue,
      startMs: Math.max(0, Math.round(estStart)),
      endMs: Math.max(450, Math.round(estStart + estDur))
    };
  });

  // Cap runaway merged hardsub spans (> reasonable spoken length) using Silero VAD end + text length
  // and tighten start onset within +-260ms of acoustic speech start when available
  for (let i = 0; i < out.length; i++) {
    const srcLen = Math.max(1, normalizeCmp(extractSourceCueText(out[i].text)).length);
    const maxSpokenDur = Math.min(6500, Math.max(2000, srcLen * 390 + 950));
    const prevEnd = i > 0 ? out[i - 1].endMs + 25 : 0;
    const nextStart = i + 1 < out.length ? out[i + 1].startMs - 25 : Infinity;

    if (vadSegments.length > 0) {
      const nearOnset = vadSegments.find(
        (v) => Math.abs(v.startMs - out[i].startMs) <= 260 && v.startMs >= prevEnd
      );
      if (nearOnset && nearOnset.startMs < out[i].endMs - 350) {
        out[i].startMs = Math.round(out[i].startMs * 0.5 + nearOnset.startMs * 0.5);
      }
    }

    if (out[i].endMs - out[i].startMs > maxSpokenDur) {
      const overlapVads = vadSegments.filter(
        (v) => v.endMs > out[i].startMs + 200 && v.startMs < out[i].startMs + maxSpokenDur
      );
      const vadTailEnd =
        overlapVads.length > 0
          ? overlapVads[overlapVads.length - 1].endMs + 240
          : out[i].startMs + maxSpokenDur;
      out[i].endMs = Math.min(
        nextStart,
        Math.max(out[i].startMs + 1100, Math.min(out[i].endMs, Math.max(vadTailEnd, out[i].startMs + maxSpokenDur)))
      );
    }
  }

  // Recover clean readable duration if an unmatched cue gets squeezed <600ms next to a long merged hardsub span
  for (let i = 0; i < out.length; i++) {
    const dur = out[i].endMs - out[i].startMs;
    if (dur < 600 && (!matched[i] || matched[i].source !== 'hardsub')) {
      const prev = i > 0 ? out[i - 1] : null;
      const next = i + 1 < out.length ? out[i + 1] : null;
      const lenCur = Math.max(2, normalizeCmp(extractSourceCueText(out[i].text)).length);
      if (prev && matched[i - 1] && (prev.endMs - prev.startMs) >= 3000) {
        const prevDur = prev.endMs - prev.startMs;
        const lenPrev = Math.max(4, normalizeCmp(extractSourceCueText(prev.text)).length);
        const share = Math.min(2000, Math.max(950, Math.round((prevDur * lenCur) / (lenPrev + lenCur))));
        if (prevDur - share >= 1800) {
          prev.endMs -= share;
          out[i].startMs = prev.endMs + 20;
          if (out[i].endMs < out[i].startMs + share - 40) {
            const ceiling = next ? next.startMs - 20 : out[i].startMs + share;
            out[i].endMs = Math.min(ceiling, out[i].startMs + share);
          }
        }
      } else if (next && matched[i + 1] && (next.endMs - next.startMs) >= 3000) {
        const nextDur = next.endMs - next.startMs;
        const lenNext = Math.max(4, normalizeCmp(extractSourceCueText(next.text)).length);
        const share = Math.min(2000, Math.max(950, Math.round((nextDur * lenCur) / (lenNext + lenCur))));
        if (nextDur - share >= 1800) {
          next.startMs += share;
          out[i].endMs = next.startMs - 20;
          out[i].startMs = Math.max(prev ? prev.endMs + 20 : 0, out[i].endMs - share);
        }
      }
    }
  }

  // Ensure smooth reading readability (pad ultra-brief <=550ms flashes up to 750ms when silent gap allows)
  for (let i = 0; i < out.length; i++) {
    const dur = out[i].endMs - out[i].startMs;
    if (dur < 680) {
      const nextStart = i + 1 < out.length ? out[i + 1].startMs - 50 : Infinity;
      const paddedEnd = Math.min(nextStart, out[i].startMs + 750);
      if (paddedEnd > out[i].endMs) out[i].endMs = paddedEnd;
    }
  }

  // Strict non-overlap chronological enforcement without ever producing inverted (endMs <= startMs) cues
  for (let i = 0; i < out.length - 1; i++) {
    out[i].endMs = Math.max(out[i].startMs + 400, out[i].endMs);
    if (out[i].endMs > out[i + 1].startMs) {
      if (matched[i + 1] && !matched[i]) {
        const minAllowedStart = i > 0 ? out[i - 1].endMs + 20 : 0;
        const shiftedLeft = Math.max(minAllowedStart, out[i + 1].startMs - 550);
        if (out[i + 1].startMs - shiftedLeft >= 400) {
          out[i].startMs = shiftedLeft;
          out[i].endMs = out[i + 1].startMs - 20;
        } else {
          out[i + 1].startMs = out[i].startMs + 400;
          out[i + 1].endMs = Math.max(out[i + 1].startMs + 400, out[i + 1].endMs);
          out[i].endMs = out[i + 1].startMs - 20;
        }
      } else {
        out[i].endMs = Math.max(out[i].startMs + 400, out[i + 1].startMs - 20);
        if (out[i + 1].startMs < out[i].endMs) {
          out[i + 1].startMs = out[i].endMs;
          if (out[i + 1].endMs < out[i + 1].startMs + 400) {
            out[i + 1].endMs = out[i + 1].startMs + 400;
          }
        }
      }
    }
  }
  if (out.length > 0) {
    const last = out[out.length - 1];
    last.endMs = Math.max(last.startMs + 400, last.endMs);
  }

  const hardsubCount = matched.filter(Boolean).length;
  console.log(
    `[HARDSUB] Aligned ${out.length} cues [${(chunkStartMs / 1000).toFixed(0)}..${Number.isFinite(chunkEndMs) ? (chunkEndMs / 1000).toFixed(0) : 'end'}s]: ` +
      `${hardsubCount} hardsub-locked, ${out.length - hardsubCount} VAD/bounded`
  );
  return out;
}

module.exports = {
  ensureHardsubOcrBinary,
  extractHardsubTimeline,
  alignChunkWithHardsubs
};
