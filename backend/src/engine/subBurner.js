const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const { cleanTranslatedSubtitleText, isSoundEffectCue } = require('./khmerUtils');
const { validateAudioSegments, analyzeWavClipping } = require('./qualityControl');
const { extractCleanSfxTrack } = require('./vocalRemover');

const MODELS_DIR = path.resolve(__dirname, '..', '..', 'data', 'models');
const SUB_RENDERER_SRC = path.resolve(__dirname, 'sub_renderer.swift');
const SUB_RENDERER_BIN = path.join(MODELS_DIR, 'sub_renderer');

const SWIFT_RENDERER_SOURCE = `
import Foundation
import AppKit

struct CueInput: Codable {
    let index: Int
    let startMs: Double
    let endMs: Double
    let text: String
    let subText: String?
}
struct RenderConfig: Codable {
    let width: Int
    let height: Int
    let videoHeight: Int?
    let bottomMarginPx: Double?
    let captionStyle: String?
    let accentColor: String?
    let outDir: String
    let cues: [CueInput]
}

func colorFromHex(_ hex: String?, fallback: NSColor) -> NSColor {
    guard var s = hex?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
        return fallback
    }
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let val = UInt64(s, radix: 16) else { return fallback }
    let r = CGFloat((val >> 16) & 0xFF) / 255.0
    let g = CGFloat((val >> 8) & 0xFF) / 255.0
    let b = CGFloat(val & 0xFF) / 255.0
    return NSColor(calibratedRed: r, green: g, blue: b, alpha: 1.0)
}

guard CommandLine.arguments.count > 1 else { exit(1) }
let cfgData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cfg = try JSONDecoder().decode(RenderConfig.self, from: cfgData)

let w = cfg.width
let h = cfg.height
let scale = Double(w) / 1280.0
let mainFontSize = CGFloat(max(24.0, 35.0 * scale))
let subFontSize = CGFloat(max(13.0, 18.0 * scale))

func resolveKhmerFont(size: CGFloat) -> NSFont {
    return NSFont(name: "Khmer Sangam MN", size: size)
        ?? NSFont(name: "Noto Sans Khmer", size: size)
        ?? NSFont(name: "Khmer MN", size: size)
        ?? NSFont(name: "Khmer OS Siemreap", size: size)
        ?? NSFont.boldSystemFont(ofSize: size)
}

func makeBitmap() -> (NSBitmapImageRep, NSGraphicsContext) {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    return (rep, ctx)
}

func writePng(bitmap: NSBitmapImageRep, to path: String) {
    if let data = bitmap.representation(using: .png, properties: [:]) {
        try? data.write(to: URL(fileURLWithPath: path))
    }
}

do {
    let (rep, ctx) = makeBitmap()
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: w, height: h).fill()
    NSGraphicsContext.restoreGraphicsState()
    writePng(bitmap: rep, to: (cfg.outDir as NSString).appendingPathComponent("blank.png"))
}

let para = NSMutableParagraphStyle()
para.alignment = .center
para.lineBreakMode = .byWordWrapping
para.lineSpacing = CGFloat(5.0 * scale)

for cue in cfg.cues {
    let (rep, ctx) = makeBitmap()
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: w, height: h).fill()

    let mainText = cue.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if !mainText.isEmpty {
        let maxTextW = CGFloat(w) * 0.86
        let padX = CGFloat(28.0 * scale)
        let padY = CGFloat(14.0 * scale)
        let vidH = Double(cfg.videoHeight ?? (h * 3))
        let bottomMargin = CGFloat(cfg.bottomMarginPx ?? max(22.0 * scale, vidH * 0.032))
        let maxBoxH = max(CGFloat(60.0 * scale), CGFloat(h) - bottomMargin - CGFloat(6.0 * scale))

        var fitScale: CGFloat = 1.0
        var khmerFont = resolveKhmerFont(size: mainFontSize)
        var subFont = NSFont.systemFont(ofSize: subFontSize, weight: .medium)
        var mainRect = NSRect.zero
        var subAttr: NSAttributedString? = nil
        var subRect = NSRect.zero
        var gapY: CGFloat = 0

        for _ in 0..<5 {
            khmerFont = resolveKhmerFont(size: mainFontSize * fitScale)
            subFont = NSFont.systemFont(ofSize: subFontSize * fitScale, weight: .medium)
            let attrMeasure = NSAttributedString(string: mainText, attributes: [
                .font: khmerFont,
                .paragraphStyle: para
            ])
            mainRect = attrMeasure.boundingRect(
                with: NSSize(width: maxTextW, height: CGFloat(h) * 0.9),
                options: [.usesLineFragmentOrigin, .usesFontLeading]
            )

            subAttr = nil
            subRect = NSRect.zero
            if let st = cue.subText?.trimmingCharacters(in: .whitespacesAndNewlines), !st.isEmpty {
                let a = NSAttributedString(string: st, attributes: [
                    .font: subFont,
                    .foregroundColor: NSColor(white: 0.88, alpha: 0.96),
                    .paragraphStyle: para
                ])
                subAttr = a
                subRect = a.boundingRect(
                    with: NSSize(width: maxTextW, height: CGFloat(h) * 0.4),
                    options: [.usesLineFragmentOrigin, .usesFontLeading]
                )
            }

            gapY = subAttr != nil ? CGFloat(5.0 * scale) : 0
            let neededH = mainRect.height + (subAttr != nil ? subRect.height + gapY : 0) + padY * 2 + CGFloat(8.0 * scale)
            if neededH <= maxBoxH || fitScale <= 0.68 {
                break
            }
            fitScale = max(0.68, fitScale * (maxBoxH / neededH) * 0.96)
        }

        let boxW = min(CGFloat(w) - CGFloat(20.0 * scale), max(mainRect.width, subRect.width) + padX * 2)
        let contentH = mainRect.height + (subAttr != nil ? subRect.height + gapY : 0)
        let boxH = min(maxBoxH, contentH + padY * 2 + CGFloat(6.0 * scale))
        let boxX = (CGFloat(w) - boxW) / 2.0
        let boxY = bottomMargin

        let styleId = (cfg.captionStyle ?? "bold").lowercased()
        let accent = colorFromHex(cfg.accentColor, fallback: NSColor(calibratedRed: 0.99, green: 0.83, blue: 0.30, alpha: 1.0))

        let bgPath = NSBezierPath(
            roundedRect: NSRect(x: boxX, y: boxY, width: boxW, height: boxH),
            xRadius: CGFloat(14.0 * scale),
            yRadius: CGFloat(14.0 * scale)
        )
        if styleId == "box" {
            accent.withAlphaComponent(0.95).setFill()
            bgPath.fill()
        } else if styleId == "clean" || styleId == "editorial" || styleId == "highlight" {
            // No solid pill background for clean/editorial/highlight presets
        } else {
            NSColor(calibratedRed: 0.0, green: 0.0, blue: 0.0, alpha: styleId == "subtitle" ? 0.78 : 0.82).setFill()
            bgPath.fill()
            NSColor(white: 1.0, alpha: 0.12).setStroke()
            bgPath.lineWidth = CGFloat(1.0 * scale)
            bgPath.stroke()
        }

        let mainDrawY = boxY + padY + (subAttr != nil ? subRect.height + gapY : 0)
        let drawBox = NSRect(x: boxX + padX, y: mainDrawY, width: boxW - padX * 2, height: mainRect.height + CGFloat(10.0 * scale))

        let textColor: NSColor = {
            if styleId == "box" { return NSColor(calibratedRed: 0.04, green: 0.04, blue: 0.06, alpha: 1.0) }
            if styleId == "clean" || styleId == "subtitle" || styleId == "editorial" { return NSColor.white }
            return accent
        }()

        let usedFont: NSFont = styleId == "editorial"
            ? (NSFont(name: "Georgia-Italic", size: mainFontSize * fitScale) ?? khmerFont)
            : khmerFont

        if styleId != "box" {
            let strokePass = NSAttributedString(string: mainText, attributes: [
                .font: usedFont,
                .foregroundColor: NSColor.black,
                .strokeColor: NSColor.black,
                .strokeWidth: NSNumber(value: styleId == "highlight" ? 6.0 : 4.0),
                .paragraphStyle: para
            ])
            strokePass.draw(with: drawBox, options: [.usesLineFragmentOrigin, .usesFontLeading])
        }
        let fillPass = NSAttributedString(string: mainText, attributes: [
            .font: usedFont,
            .foregroundColor: textColor,
            .paragraphStyle: para
        ])
        fillPass.draw(with: drawBox, options: [.usesLineFragmentOrigin, .usesFontLeading])

        if let sa = subAttr {
            sa.draw(
                with: NSRect(x: boxX + padX, y: boxY + padY - 2, width: boxW - padX * 2, height: subRect.height + 6),
                options: [.usesLineFragmentOrigin, .usesFontLeading]
            )
        }
    }

    NSGraphicsContext.restoreGraphicsState()
    let name = String(format: "cue_%05d.png", cue.index)
    writePng(bitmap: rep, to: (cfg.outDir as NSString).appendingPathComponent(name))
}
`;

function ensureSubRendererBinary() {
  if (process.platform !== 'darwin') return null;
  try {
    const upToDate =
      fs.existsSync(SUB_RENDERER_SRC) &&
      fs.readFileSync(SUB_RENDERER_SRC, 'utf8') === SWIFT_RENDERER_SOURCE &&
      fs.existsSync(SUB_RENDERER_BIN);
    if (upToDate) return SUB_RENDERER_BIN;
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    fs.writeFileSync(SUB_RENDERER_SRC, SWIFT_RENDERER_SOURCE, 'utf8');
    const modCache = path.join('/tmp', 'swift_mod_cache');
    fs.mkdirSync(modCache, { recursive: true });
    execFileSync('swiftc', ['-module-cache-path', modCache, '-O', SUB_RENDERER_SRC, '-o', SUB_RENDERER_BIN], {
      stdio: 'pipe',
      timeout: 60000
    });
    return fs.existsSync(SUB_RENDERER_BIN) ? SUB_RENDERER_BIN : null;
  } catch (err) {
    throw new Error(`Could not initialize native subtitle renderer: ${err.message}`);
  }
}

function probeVideoForBurn(videoPath) {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,bit_rate,duration', '-show_entries', 'format=duration,bit_rate', '-of', 'json', videoPath],
    { encoding: 'utf8', timeout: 15000 }
  );
  const parsed = JSON.parse(raw);
  const st = (parsed.streams || []).find((s) => s.codec_type === 'video') || {};
  const audioSt = (parsed.streams || []).find((s) => s.codec_type === 'audio') || null;
  const fmt = parsed.format || {};
  const width = Number(st.width) || 1920;
  const height = Number(st.height) || 1080;
  const durationSec = Number(st.duration) || Number(fmt.duration) || 0;
  const bitRate = Number(st.bit_rate) || Number(fmt.bit_rate) || 6000000;
  const audioCodec = String(audioSt?.codec_name || '').toLowerCase();
  return { width, height, durationSec, bitRate, audioCodec };
}

function cleanSpeechForTts(raw) {
  return String(raw || '')
    .replace(/\[cite:\s*\d+\]/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\\[Nn]/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[.]{3,}|…/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimPcmSilence(pcmBuf, sampleRate = 24000) {
  if (!Buffer.isBuffer(pcmBuf) || pcmBuf.length < 4) return pcmBuf;
  const totalSamples = Math.floor(pcmBuf.length / 2);
  const threshold = 390; // ~0.012 full scale
  let first = -1;
  let last = -1;
  for (let i = 0; i < totalSamples; i++) {
    if (Math.abs(pcmBuf.readInt16LE(i * 2)) >= threshold) {
      first = i;
      break;
    }
  }
  if (first === -1) return pcmBuf;
  for (let i = totalSamples - 1; i >= first; i--) {
    if (Math.abs(pcmBuf.readInt16LE(i * 2)) >= threshold) {
      last = i;
      break;
    }
  }
  const headMargin = Math.floor(sampleRate * 0.015);
  const tailMargin = Math.floor(sampleRate * 0.025);
  const startSample = Math.max(0, first - headMargin);
  const endSample = Math.min(totalSamples - 1, last + tailMargin);
  return pcmBuf.subarray(startSample * 2, (endSample + 1) * 2);
}

function buildAtempoChain(speed) {
  const filters = [];
  let remaining = Math.max(0.5, Number(speed) || 1.0);
  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining.toFixed(4)}`);
  return filters.join(',');
}

function runFfmpegPipe(args, inputBuf) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const outChunks = [];
    let errTail = '';
    child.stdout.on('data', (d) => outChunks.push(d));
    child.stderr.on('data', (d) => {
      errTail = (errTail + d.toString('utf8')).slice(-500);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(outChunks));
      else reject(new Error(`ffmpeg pipe failed (${code}): ${errTail}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(inputBuf);
  });
}

function applyPcmEdgeFade(pcmBuf, sampleRate = 24000) {
  const totalSamples = Math.floor(pcmBuf.length / 2);
  if (totalSamples < 32) return pcmBuf;
  const copy = Buffer.from(pcmBuf);
  const fadeInSamples = Math.min(Math.floor(sampleRate * 0.008), Math.floor(totalSamples / 4));
  const fadeOutSamples = Math.min(Math.floor(sampleRate * 0.018), Math.floor(totalSamples / 3));
  for (let i = 0; i < fadeInSamples; i++) {
    const s = copy.readInt16LE(i * 2);
    copy.writeInt16LE(Math.round(s * (i / fadeInSamples)), i * 2);
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = totalSamples - 1 - i;
    const s = copy.readInt16LE(idx * 2);
    copy.writeInt16LE(Math.round(s * (i / fadeOutSamples)), idx * 2);
  }
  return copy;
}

/**
 * Decode an MP3 TTS clip to 16-bit mono PCM and fit it cleanly into the speaking window
 * using pitch-preserving WSOLA time-stretching (atempo) WITHOUT ever truncating speech endings.
 */
async function decodeMp3ToFittedPcm(mp3Buf, availableSec, sampleRate = 24000, options = {}) {
  const rawPcm = await runFfmpegPipe(
    ['-y', '-f', 'mp3', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'],
    mp3Buf
  );
  let pcm = trimPcmSilence(rawPcm, sampleRate);
  if (pcm.length < 4) return Buffer.alloc(0);

  const trimmedDurSec = pcm.length / (sampleRate * 2);
  const naturalSec = Number(options.naturalSec) || availableSec || trimmedDurSec;
  const maxStretch = Number(options.maxStretch) || 2.15;
  let appliedSpeed = 1.0;

  if (availableSec && availableSec > 0.2 && trimmedDurSec > naturalSec * 1.03) {
    // Prefer gentle stretch into the available window (borrowing adjacent silence before speeding up hard)
    const targetSec = trimmedDurSec <= availableSec ? trimmedDurSec : availableSec;
    const neededSpeed = trimmedDurSec / Math.max(0.22, targetSec);
    if (neededSpeed > 1.03) {
      appliedSpeed = Math.min(maxStretch, Math.max(1.03, neededSpeed));
      pcm = await runFfmpegPipe(
        [
          '-y', '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0',
          '-af', buildAtempoChain(appliedSpeed),
          '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', 'pipe:1'
        ],
        pcm
      );
    }
  } else if (options.allowSlowdown && naturalSec > 1.2 && trimmedDurSec < naturalSec * 0.52) {
    // Gently slow down ultra-rushed short Khmer lines (max 0.90x) so intonation stays natural
    appliedSpeed = Math.max(0.90, trimmedDurSec / (naturalSec * 0.60));
    if (appliedSpeed < 0.97) {
      pcm = await runFfmpegPipe(
        [
          '-y', '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0',
          '-af', buildAtempoChain(appliedSpeed),
          '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', 'pipe:1'
        ],
        pcm
      );
    }
  }

  // Never hard-slice/truncate spoken PCM bytes (prevents cutting off the end of sentences).
  // If audio still slightly exceeds availableSec after maxStretch, apply one final pitch-preserving atempo fit.
  const fittedDurSec = pcm.length / (sampleRate * 2);
  if (availableSec && availableSec > 0.2 && fittedDurSec > availableSec * 1.02) {
    const extraSpeed = Math.min(1.65, fittedDurSec / availableSec);
    pcm = await runFfmpegPipe(
      [
        '-y', '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0',
        '-af', buildAtempoChain(extraSpeed),
        '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', 'pipe:1'
      ],
      pcm
    );
  }

  options.onSpeed?.(trimmedDurSec * sampleRate * 2 / Math.max(1, pcm.length));
  return applyPcmEdgeFade(pcm, sampleRate);
}

/**
 * Post-translation forced alignment: synchronize each subtitle cue's [startMs, endMs]
 * directly to the actual placed Khmer dubbed speech boundaries so subtitles and audio
 * never drift apart and never overlap across the entire video.
 */
function alignCuesToDubbedPlacements(sortedCues, placements) {
  if (!Array.isArray(sortedCues) || !Array.isArray(placements) || placements.length === 0) {
    return sortedCues;
  }
  const byIndex = new Map();
  for (const p of placements) {
    if (p && typeof p.cueIndex === 'number') {
      byIndex.set(p.cueIndex, p);
    }
  }
  const aligned = sortedCues.map((cue, idx) => {
    const p = byIndex.get(idx);
    if (!p) return { ...cue };
    const startMs = Math.max(0, Math.round(p.placedStartMs));
    // Keep subtitle readable for at least 350ms and add tiny 80ms visual tail (clamped before next cue)
    const endMs = Math.max(startMs + 350, Math.round(p.placedEndMs + 80));
    return {
      ...cue,
      startMs,
      endMs,
      dubbedStartMs: p.placedStartMs,
      dubbedEndMs: p.placedEndMs
    };
  });

  // Guarantee strict non-overlapping monotonic subtitle order
  for (let i = 0; i < aligned.length; i++) {
    if (i > 0 && aligned[i].startMs < aligned[i - 1].endMs) {
      aligned[i - 1].endMs = Math.max(aligned[i - 1].startMs + 250, aligned[i].startMs - 20);
    }
  }
  return aligned;
}

/**
 * Synthesizes a single synchronized mono PCM WAV track containing all translated subtitle
 * voiceovers timed cleanly to each cue's speaking window (without overlapping adjacent lines
 * or truncating sentence endings). Populates optional `outPlacements` with exact placed
 * [placedStartMs, placedEndMs] for forced subtitle alignment.
 */
async function buildVoiceoverWavTrack(
  sortedCues,
  durationMs,
  wavPath,
  synthesizeTts,
  targetLang = 'km',
  onProgress = () => {},
  outPlacements = null
) {
  if (!Array.isArray(sortedCues) || sortedCues.length === 0 || typeof synthesizeTts !== 'function') {
    return null;
  }

  const sampleRate = 24000;
  const cuePcms = new Array(sortedCues.length).fill(null);
  let completed = 0;
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < sortedCues.length) {
      const i = nextIdx++;
      const cue = sortedCues[i];
      const speechText = cleanSpeechForTts(cue.dubbingText || cue.translatedText || cue.text);
      if (!speechText || cue.soundEffect || isSoundEffectCue(cue.text)) {
        completed++;
        continue;
      }
      const prevCue = i > 0 ? sortedCues[i - 1] : null;
      const nextCue = sortedCues[i + 1];

      // Borrow up to 80ms leading silence if available and up to 420ms trailing silence before next speaker
      const leadGapMs = prevCue ? Math.max(0, cue.startMs - prevCue.endMs - 60) : Math.min(80, cue.startMs);
      const borrowLeadMs = Math.min(80, leadGapMs);
      const targetStartMs = Math.max(0, cue.startMs - borrowLeadMs);

      const maxTailMs = nextCue
        ? Math.max(cue.endMs, nextCue.startMs - 65)
        : Math.min(durationMs, cue.endMs + 420);
      const deadlineMs = Math.min(cue.endMs + 420, maxTailMs);
      const naturalSec = Math.max(0.28, (cue.endMs - cue.startMs) / 1000);
      const availableSec = Math.max(0.32, (deadlineMs - targetStartMs) / 1000);

      try {
        const mp3Buf = await synthesizeTts(speechText, targetLang, cue);
        if (mp3Buf && mp3Buf.length > 0) {
          let speedRatio = 1;
          const pcm = await decodeMp3ToFittedPcm(mp3Buf, availableSec, sampleRate, {
            onSpeed: speed => { speedRatio = speed; },
            naturalSec,
            allowSlowdown: true
          });
          if (pcm.length >= 4 && pcm.some((_, offset) =>
            offset % 2 === 0 && Math.abs(pcm.readInt16LE(offset)) > 32)) {
            cuePcms[i] = { cueIndex: i, speedRatio, startMs: targetStartMs, origStartMs: cue.startMs, pcm };
          }
        }
      } catch (_) {}
      completed++;
      if (completed === sortedCues.length || completed % 8 === 0) {
        const pct = Math.min(16, 2 + Math.round((completed / sortedCues.length) * 14));
        onProgress(pct, `Synthesizing Khmer voiceover (${completed}/${sortedCues.length})...`);
      }
    }
  };

  const workers = Array.from({ length: Math.min(8, sortedCues.length) }, () => worker());
  await Promise.all(workers);

  const placements = [];
  const missing = sortedCues.filter((cue, i) =>
    !cuePcms[i] && !cue.soundEffect && !isSoundEffectCue(cue.text) && (cue.translatedText || cue.text)?.trim());
  if (missing.length) throw new Error('Missing or silent dubbed audio for subtitle #' +
    missing.slice(0, 8).map(c => c.subtitleId ?? c.index).join(', #'));
  if (!cuePcms.some(Boolean)) return null;

  const fd = fs.openSync(wavPath, 'w');
  const minGapSamples = Math.round(0.045 * sampleRate); // 45ms clean separation between speakers
  try {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // Mono
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    fs.writeSync(fd, header, 0, 44);

    const ZERO_CHUNK = Buffer.alloc(65536);
    const writeSilenceSamples = (sampleCount) => {
      let bytesLeft = Math.max(0, Math.floor(sampleCount) * 2);
      while (bytesLeft > 0) {
        const chunkLen = Math.min(bytesLeft, ZERO_CHUNK.length);
        fs.writeSync(fd, ZERO_CHUNK, 0, chunkLen);
        bytesLeft -= chunkLen;
      }
    };

    let cursorSample = 0;
    for (const item of cuePcms) {
      if (!item) continue;
      const desiredStartSample = Math.round((item.startMs / 1000) * sampleRate);
      const minAllowedSample = cursorSample > 0 ? cursorSample + minGapSamples : 0;
      const targetStartSample = Math.max(minAllowedSample, desiredStartSample);
      if (targetStartSample > cursorSample) {
        writeSilenceSamples(targetStartSample - cursorSample);
        cursorSample = targetStartSample;
      }
      const placedStartMs = Math.round((cursorSample / sampleRate) * 1000);
      fs.writeSync(fd, item.pcm, 0, item.pcm.length);
      cursorSample += Math.floor(item.pcm.length / 2);
      const placedEndMs = Math.round((cursorSample / sampleRate) * 1000);
      placements.push({
        cueIndex: item.cueIndex,
        origStartMs: item.origStartMs,
        placedStartMs, placedEndMs, speedRatio: item.speedRatio,
        driftMs: placedStartMs - item.origStartMs
      });
    }

    const qa = validateAudioSegments(sortedCues, placements, {requireAllSegments: true, durationMs, minGapMs: 45});
    if (!qa.passed) throw new Error(qa.issues.filter(i => i.severity === 'error').slice(0, 3).map(i => i.message).join(' · '));
    if (qa.issues.length) onProgress(16, qa.issues[0].message);
    if (Array.isArray(outPlacements)) placements.forEach(p => outPlacements.push(p));

    const totalSamples = Math.max(cursorSample, Math.ceil((durationMs / 1000) * sampleRate));
    if (totalSamples > cursorSample) {
      writeSilenceSamples(totalSamples - cursorSample);
      cursorSample = totalSamples;
    }

    const dataBytes = cursorSample * 2;
    const sizeBuf = Buffer.alloc(4);
    sizeBuf.writeUInt32LE(36 + dataBytes, 0);
    fs.writeSync(fd, sizeBuf, 0, 4, 4);
    sizeBuf.writeUInt32LE(dataBytes, 0);
    fs.writeSync(fd, sizeBuf, 0, 4, 40);
  } finally {
    fs.closeSync(fd);
  }

  verifyDubbedWav(wavPath);
  return wavPath;
}

function verifyDubbedWav(file) {
  const check = analyzeWavClipping(file);
  if (!check.checked || !check.readable || !check.passed || !check.peakRatio)
    throw new Error('Dubbed WAV failed audio checks. Check missing speech, silence or clipping.');
}

function runFfmpegAsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errTail = '';
    child.stderr.on('data', (d) => {
      errTail = (errTail + d.toString('utf8')).slice(-600);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${errTail}`));
    });
  });
}

/**
 * Mix Khmer TTS voiceover with preserved speaker-removed SFX/BGM track at 44.1kHz stereo WAV.
 * Keeps SFX at 100% between Khmer lines and smoothly ducks to sfxDuckLevel (default 0.70) during Khmer speech.
 */
async function mixVoiceoverWithSfx(voiceoverWavPath, sfxAudioPath, outMixedWavPath, sfxDuckLevel = 0.70) {
  const sampleRate = 44100;
  const workTmp = path.dirname(outMixedWavPath);
  const idTag = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const voPcmPath = path.join(workTmp, `_mix_vo_${idTag}.pcm`);
  const sfxPcmPath = path.join(workTmp, `_mix_sfx_${idTag}.pcm`);

  try {
    await Promise.all([
      runFfmpegAsync(['-y', '-v', 'error', '-i', voiceoverWavPath, '-vn', '-ac', '2', '-ar', String(sampleRate), '-f', 's16le', voPcmPath]),
      runFfmpegAsync(['-y', '-v', 'error', '-i', sfxAudioPath, '-vn', '-ac', '2', '-ar', String(sampleRate), '-f', 's16le', sfxPcmPath])
    ]);

    const voFd = fs.openSync(voPcmPath, 'r');
    const sfxFd = fs.openSync(sfxPcmPath, 'r');
    const outFd = fs.openSync(outMixedWavPath, 'w');

    try {
      const header = Buffer.alloc(44);
      header.write('RIFF', 0, 'ascii');
      header.write('WAVE', 8, 'ascii');
      header.write('fmt ', 12, 'ascii');
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(2, 22);
      header.writeUInt32LE(sampleRate, 24);
      header.writeUInt32LE(sampleRate * 4, 28);
      header.writeUInt16LE(4, 32);
      header.writeUInt16LE(16, 34);
      header.write('data', 36, 'ascii');
      fs.writeSync(outFd, header, 0, 44);

      const CHUNK_BYTES = 65536; // exact multiple of 4 bytes per stereo frame
      const voBuf = Buffer.allocUnsafe(CHUNK_BYTES);
      const sfxBuf = Buffer.allocUnsafe(CHUNK_BYTES);
      const outBuf = Buffer.allocUnsafe(CHUNK_BYTES);

      const hangSamples = Math.round(0.18 * sampleRate);
      const attackStep = (1.0 - sfxDuckLevel) / Math.max(1, Math.round(0.055 * sampleRate));
      const releaseStep = (1.0 - sfxDuckLevel) / Math.max(1, Math.round(0.24 * sampleRate));
      let holdCounter = 0;
      let sfxGain = 1.0;
      let totalFrames = 0;

      while (true) {
        const voRead = fs.readSync(voFd, voBuf, 0, CHUNK_BYTES, null);
        const sfxRead = fs.readSync(sfxFd, sfxBuf, 0, CHUNK_BYTES, null);
        const maxBytes = Math.max(voRead, sfxRead);
        const frames = Math.floor(maxBytes / 4);
        if (frames <= 0) break;

        for (let f = 0; f < frames; f++) {
          const off = f * 4;
          const voL = off + 3 < voRead ? voBuf.readInt16LE(off) : 0;
          const voR = off + 3 < voRead ? voBuf.readInt16LE(off + 2) : 0;
          const sfxL = off + 3 < sfxRead ? sfxBuf.readInt16LE(off) : 0;
          const sfxR = off + 3 < sfxRead ? sfxBuf.readInt16LE(off + 2) : 0;

          if (Math.max(Math.abs(voL), Math.abs(voR)) > 180) {
            holdCounter = hangSamples;
          } else if (holdCounter > 0) {
            holdCounter--;
          }
          const targetGain = holdCounter > 0 ? sfxDuckLevel : 1.0;
          if (sfxGain > targetGain) {
            sfxGain = Math.max(targetGain, sfxGain - attackStep);
          } else if (sfxGain < targetGain) {
            sfxGain = Math.min(targetGain, sfxGain + releaseStep);
          }

          // Soft-knee limiter above 28800 (0.88 FS) prevents harsh digital clipping during loud SFX + speech peaks
          const softLimit = (val) => {
            const abs = Math.abs(val);
            if (abs <= 28800) return Math.round(val);
            const excess = (abs - 28800) / 3600;
            const limited = 28800 + 3600 * Math.tanh(excess);
            return Math.round(val < 0 ? -limited : limited);
          };
          const mixL = softLimit(voL + sfxL * sfxGain);
          const mixR = softLimit(voR + sfxR * sfxGain);
          outBuf.writeInt16LE(mixL, off);
          outBuf.writeInt16LE(mixR, off + 2);
        }

        fs.writeSync(outFd, outBuf, 0, frames * 4);
        totalFrames += frames;
      }

      const dataBytes = totalFrames * 4;
      const sizeBuf = Buffer.alloc(4);
      sizeBuf.writeUInt32LE(36 + dataBytes, 0);
      fs.writeSync(outFd, sizeBuf, 0, 4, 4);
      sizeBuf.writeUInt32LE(dataBytes, 0);
      fs.writeSync(outFd, sizeBuf, 0, 4, 40);
    } finally {
      try { fs.closeSync(voFd); } catch (_) {}
      try { fs.closeSync(sfxFd); } catch (_) {}
      try { fs.closeSync(outFd); } catch (_) {}
    }

    return outMixedWavPath;
  } finally {
    try { if (fs.existsSync(voPcmPath)) fs.unlinkSync(voPcmPath); } catch (_) {}
    try { if (fs.existsSync(sfxPcmPath)) fs.unlinkSync(sfxPcmPath); } catch (_) {}
  }
}

let cachedHasLibass = null;

function hasFfmpegLibass(forceRefresh = false) {
  if (!forceRefresh && cachedHasLibass !== null) return cachedHasLibass;
  try {
    const out = execFileSync('ffmpeg', ['-hide_banner', '-filters'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000
    });
    cachedHasLibass = /(?:^|\n)\s*[A-Za-z.]+\s+ass\s+V->V/i.test(out);
  } catch (_) {
    cachedHasLibass = false;
  }
  return cachedHasLibass;
}

function formatAssTimestamp(msRaw) {
  const ms = Math.max(0, Math.round(Number(msRaw) || 0));
  const totalCs = Math.floor(ms / 10);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  return `${hr}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(raw) {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r\n|\r|\n/g, '\\N');
}

function hexToAssColor(hex, alphaHex = '00', fallback = '&H004CFACC') {
  const cleaned = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return fallback;
  const r = cleaned.slice(0, 2).toUpperCase();
  const g = cleaned.slice(2, 4).toUpperCase();
  const b = cleaned.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

function escapeFfmpegFilterPath(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function buildKhmerAssDocument(cues, config) {
  const width = Math.max(320, Number(config.width) || 1280);
  const height = Math.max(240, Number(config.height) || 720);
  const scale = width / 1280.0;
  const fontSize = Math.round(Math.max(24, 36 * scale));
  const marginV = Math.max(12, Math.round(Number(config.bottomMarginPx) || Math.max(22 * scale, height * 0.032)));
  const marginH = Math.max(20, Math.round(width * 0.06));
  const styleId = String(config.captionStyle || 'bold').toLowerCase();
  const primaryColor =
    styleId === 'box'
      ? '&H000A0A0A'
      : styleId === 'clean' || styleId === 'subtitle' || styleId === 'editorial'
      ? '&H00FFFFFF'
      : hexToAssColor(config.accentColor, '00', '&H004CFACC');
  const backColor =
    styleId === 'box'
      ? hexToAssColor(config.accentColor, '0D', '&H0D4CFACC')
      : '&H50000000';
  const borderStyle = styleId === 'clean' || styleId === 'editorial' || styleId === 'highlight' ? 1 : 3;
  const outline = styleId === 'box' ? 0 : Math.max(2, Math.round(3 * scale));

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: KhmerMain,Noto Sans Khmer,${fontSize},${primaryColor},&H00FFFFFF,&H00000000,${backColor},-1,0,0,0,100,100,0,0,${borderStyle},${outline},0,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const nextCue = cues[i + 1];
    const s = Math.max(0, Math.round(c.startMs || 0));
    const e = nextCue ? Math.min(c.endMs, Math.max(s + 200, nextCue.startMs)) : Math.round(c.endMs || s + 350);
    if (e <= s) continue;
    const main = escapeAssText(c.text);
    const sub = c.subText ? `\\N{\\fs${Math.max(14, Math.round(fontSize * 0.6))}\\c&H00E0E0E0&}${escapeAssText(c.subText)}` : '';
    events.push(`Dialogue: 0,${formatAssTimestamp(s)},${formatAssTimestamp(e)},KhmerMain,,0,0,0,,${main}${sub}`);
  }

  return `${header.join('\n')}\n${events.join('\n')}\n`;
}

/**
 * Burns shaped subtitles (including full Khmer Unicode glyphs & English names) into an MP4 video
 * via Apple CoreText RGBA overlays on macOS, or FFmpeg libass (HarfBuzz + Fontconfig) on Linux/cross-platform,
 * with VideoToolbox hardware encoding (macOS) or libx264 fallback.
 */
async function burnSubtitlesIntoVideo(videoPath, cues, outputVideoPath, options = {}) {
  const rendererBin = ensureSubRendererBinary();
  const useLibass = !rendererBin && hasFfmpegLibass();
  if (!rendererBin && !useLibass) {
    throw new Error('Burnt-in Khmer subtitle rendering requires macOS CoreText or ffmpeg libass');
  }

  const info = probeVideoForBurn(videoPath);
  const targetW = Math.min(1920, Math.max(640, (info.width + 1) & ~1));
  const scaledH = Math.max(360, ((Math.round((info.height * targetW) / info.width) + 1) & ~1));
  // Pad ultrawide cinema video (e.g. 2.35:1 1920x816) to standard 16:9 (1920x1080) so the Khmer
  // subtitle pill sits cleanly in the bottom black letterbox bar below Chinese hardsubs — matching the preview!
  const isUltrawide = targetW / scaledH > 1.9;
  const outH = isUltrawide ? ((Math.round((targetW * 9) / 16) + 1) & ~1) : scaledH;
  const letterboxBarH = isUltrawide ? Math.floor((outH - scaledH) / 2) : 0;
  const bandH = options.bandH
    ? Math.max(240, Math.min(outH - 20, Number(options.bandH) & ~1))
    : Math.max(240, Math.min(outH - 20, ((Math.round(outH * 0.34) + 1) & ~1)));
  const bottomMarginPx =
    typeof options.bottomMarginPx === 'number'
      ? Math.max(12, Math.min(bandH - 60, Math.round(options.bottomMarginPx)))
      : isUltrawide
      ? Math.max(16, Math.round(letterboxBarH * 0.28))
      : Math.max(22, Math.round(outH * 0.032));
  const durationMs = Math.max(1000, Math.round((info.durationSec || 0) * 1000));
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  const sortedCues = (cues || [])
    .map((c, idx) => ({
      index: idx + 1,
      startMs: Math.max(0, Math.round(c.startMs ?? 0)),
      endMs: Math.round(c.endMs ?? 0),
      text: c.humanApproved || c.locked ? c.translatedText : cleanTranslatedSubtitleText(c.translatedText || c.text || '', 'km'),
      subtitleId: c.originalId ?? c.subtitleId ?? c.index ?? idx + 1,
      soundEffect: isSoundEffectCue(c.text),
      dubbingText: c.dubbingText,
      speakerId: c.speakerId,
      emotion: c.emotion,
      subText: options.bilingual && c.translatedText && c.text && c.text !== c.translatedText ? String(c.text).trim() : null,
      voiceProfile: c.voiceProfile || null
    }))
    .filter((c) => c.text.length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'khmer_burn_'));
  try {
    let sfxAudioPath = options.sfxAudioPath && fs.existsSync(options.sfxAudioPath) ? options.sfxAudioPath : null;
    if (!sfxAudioPath && options.voiceover !== false && options.preserveSfx !== false) {
      onProgress(2, 'Removing original speaker voice while keeping sound effects...');
      sfxAudioPath = await extractCleanSfxTrack(
        videoPath,
        path.join(tmpDir, 'sfx_clean.m4a'),
        { cues: sortedCues }
      ).catch(() => null);
    }

    let voiceoverWavPath = null;
    let renderCues = sortedCues;
    const dubbedPlacements = [];
    if (options.voiceover !== false && typeof options.synthesizeTts === 'function') {
      onProgress(4, `Synthesizing Khmer voiceover for ${sortedCues.length} lines...`);
      voiceoverWavPath = await buildVoiceoverWavTrack(
        sortedCues,
        durationMs,
        path.join(tmpDir, 'voiceover.wav'),
        options.synthesizeTts,
        options.targetLanguage || 'km',
        onProgress,
        dubbedPlacements
      );
      // Force-align burned subtitles to actual placed Khmer dubbed speech boundaries
      if (dubbedPlacements.length > 0 && options.alignSubtitlesToDub !== false) {
        renderCues = alignCuesToDubbedPlacements(sortedCues, dubbedPlacements);
      }
    }

    let finalAudioPath = null;
    if (voiceoverWavPath && sfxAudioPath) {
      onProgress(16, 'Mixing Khmer voice with movie sound effects...');
      finalAudioPath = await mixVoiceoverWithSfx(
        voiceoverWavPath,
        sfxAudioPath,
        path.join(tmpDir, 'mixed_khmer_sfx.wav'),
        0.70
      );
    } else if (voiceoverWavPath) {
      finalAudioPath = voiceoverWavPath;
    } else if (sfxAudioPath) {
      finalAudioPath = sfxAudioPath;
    }

    if (voiceoverWavPath && finalAudioPath !== voiceoverWavPath) verifyDubbedWav(finalAudioPath);
    if (voiceoverWavPath && sfxAudioPath) {
      let mode;
      try { mode = JSON.parse(fs.readFileSync(sfxAudioPath + '.meta.json', 'utf8')).mode; } catch {}
      onProgress(17, 'Dub checked · ' + (mode === 'dsp_vad' ? 'DSP with voice or subtitle timing' : mode || 'provided SFX'));
    }

    let concatPath = null;
    let assPath = null;
    if (rendererBin) {
      onProgress(17, `Rendering ${renderCues.length} shaped subtitle frames...`);
      const cfgPath = path.join(tmpDir, 'render_cfg.json');
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          width: targetW,
          height: bandH,
          videoHeight: outH,
          bottomMarginPx,
          captionStyle: options.captionStyle || 'bold',
          accentColor: options.accentColor || '#facc15',
          outDir: tmpDir,
          cues: renderCues
        }),
        'utf8'
      );
      execFileSync(rendererBin, [cfgPath], { timeout: 60000 });

      // Build chronological non-overlapping ffconcat playlist matching exact cue start/end timings
      const lines = ['ffconcat version 1.0'];
      let cursorMs = 0;
      for (let i = 0; i < renderCues.length; i++) {
        const c = renderCues[i];
        const nextCue = renderCues[i + 1];
        let s = Math.max(cursorMs, c.startMs);
        let e = nextCue ? Math.min(c.endMs, Math.max(s + 200, nextCue.startMs)) : c.endMs;
        if (e <= s) continue;

        const gapMs = s - cursorMs;
        if (gapMs >= 20) {
          lines.push("file 'blank.png'", `duration ${(gapMs / 1000).toFixed(3)}`);
        } else {
          s = cursorMs;
        }

        const cueFile = `cue_${String(c.index).padStart(5, '0')}.png`;
        lines.push(`file '${cueFile}'`, `duration ${((e - s) / 1000).toFixed(3)}`);
        cursorMs = e;
      }
      if (durationMs > cursorMs + 50) {
        lines.push("file 'blank.png'", `duration ${((durationMs - cursorMs) / 1000).toFixed(3)}`);
      }
      lines.push("file 'blank.png'");
      concatPath = path.join(tmpDir, 'overlay.ffconcat');
      fs.writeFileSync(concatPath, lines.join('\n'), 'utf8');
    } else {
      onProgress(17, `Preparing libass subtitle track for ${renderCues.length} Khmer cues...`);
      assPath = path.join(tmpDir, 'subtitles.ass');
      const assContent = buildKhmerAssDocument(renderCues, {
        width: targetW,
        height: outH,
        bottomMarginPx,
        captionStyle: options.captionStyle || 'bold',
        accentColor: options.accentColor || '#facc15'
      });
      fs.writeFileSync(assPath, assContent, 'utf8');
    }

    const needsScale = info.width !== targetW;
    const coverHardsubs = Boolean(options.coverHardsubs);
    const blurX = Math.round(targetW * 0.10) & ~1;
    const blurW = Math.max(16, Math.min(targetW - blurX, Math.round(targetW * 0.80) & ~1));
    const blurY = Math.round(letterboxBarH + scaledH * 0.785) & ~1;
    const blurH = Math.max(16, Math.min(outH - blurY, Math.round(scaledH * 0.155) & ~1));
    const lumaR = Math.max(2, Math.min(20, Math.floor(Math.min(blurW, blurH) / 4)));
    const chromaR = Math.max(1, Math.min(10, Math.floor(Math.min(blurW, blurH) / 8)));
    const scaleAndPad = isUltrawide
      ? (needsScale
          ? `[0:v]scale=${targetW}:${scaledH},pad=${targetW}:${outH}:(ow-iw)/2:(oh-ih)/2:black[base]`
          : `[0:v]pad=${targetW}:${outH}:(ow-iw)/2:(oh-ih)/2:black[base]`)
      : (needsScale ? `[0:v]scale=${targetW}:-2[base]` : `[0:v]null[base]`);
    const assFilterExpr = assPath ? `ass=filename='${escapeFfmpegFilterPath(assPath)}'` : '';
    const filterComplex = rendererBin
      ? coverHardsubs
        ? `${scaleAndPad};[base]split=2[v_main][v_sub];[v_sub]crop=${blurW}:${blurH}:${blurX}:${blurY},boxblur=${lumaR}:2:${chromaR}:1,eq=brightness=-0.16:saturation=0.85[v_blur];[v_main][v_blur]overlay=${blurX}:${blurY}[v_cov];[v_cov][1:v]overlay=(W-w)/2:H-h:eof_action=pass:shortest=1[v]`
        : `${scaleAndPad};[base][1:v]overlay=(W-w)/2:H-h:eof_action=pass:shortest=1[v]`
      : coverHardsubs
      ? `${scaleAndPad};[base]split=2[v_main][v_sub];[v_sub]crop=${blurW}:${blurH}:${blurX}:${blurY},boxblur=${lumaR}:2:${chromaR}:1,eq=brightness=-0.16:saturation=0.85[v_blur];[v_main][v_blur]overlay=${blurX}:${blurY}[v_cov];[v_cov]${assFilterExpr}[v]`
      : `${scaleAndPad};[base]${assFilterExpr}[v]`;

    const targetBitrateK = Math.min(9000, Math.max(3800, Math.round((info.bitRate / 1000) * 0.8)));
    const libx264Args = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
    const videoEncCandidates =
      process.platform === 'darwin'
        ? [['-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-b:v', `${targetBitrateK}k`, '-pix_fmt', 'yuv420p'], libx264Args]
        : [libx264Args];

    const mp4CopyAudio = new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac']);
    const audioArgs = finalAudioPath
      ? ['-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '192k']
      : !info.audioCodec
      ? []
      : mp4CopyAudio.has(info.audioCodec)
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-b:a', '192k'];

    const tmpOutPath = `${outputVideoPath}.tmp_${process.pid}_${Date.now()}.mp4`;
    fs.mkdirSync(path.dirname(outputVideoPath), { recursive: true });
    const audioInputIdx = rendererBin ? 2 : 1;

    const runEncodeAttempt = (vEncArgs) =>
      new Promise((resolve, reject) => {
        const ffArgs = [
          '-y',
          '-i', videoPath,
          ...(rendererBin ? ['-f', 'concat', '-safe', '0', '-i', concatPath] : []),
          ...(finalAudioPath ? ['-i', finalAudioPath] : []),
          '-filter_complex', filterComplex,
          '-map', '[v]',
          ...(finalAudioPath ? ['-map', `${audioInputIdx}:a`] : ['-map', '0:a?']),
          ...vEncArgs,
          ...audioArgs,
          '-movflags', '+faststart',
          '-progress', 'pipe:1',
          '-nostats',
          tmpOutPath
        ];

        const child = spawn('ffmpeg', ffArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stderrTail = '';
        let lastPct = 20;

        child.stdout.on('data', (chunk) => {
          const str = chunk.toString('utf8');
          const m = str.match(/out_time_us=(\d+)/);
          if (m && durationMs > 0) {
            const outMs = Number(m[1]) / 1000;
            const pct = Math.min(99, Math.max(20, Math.round(20 + (outMs / durationMs) * 79)));
            if (pct >= lastPct + 3) {
              lastPct = pct;
              onProgress(
                pct,
                finalAudioPath
                  ? `Exporting MP4 with Khmer voice & SFX (${pct}%)...`
                  : `Burning Khmer subtitles into MP4 (${pct}%)...`
              );
            }
          }
        });
        child.stderr.on('data', (d) => {
          stderrTail = (stderrTail + d.toString('utf8')).slice(-1500);
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0 && fs.existsSync(tmpOutPath) && fs.statSync(tmpOutPath).size > 1024) {
            resolve();
          } else {
            reject(new Error(`FFmpeg subtitle burn-in failed (code ${code}): ${stderrTail.slice(-300)}`));
          }
        });
      });

    onProgress(
      20,
      finalAudioPath
        ? 'Encoding MP4 with Khmer voice, SFX & subtitles...'
        : 'Encoding MP4 with burned-in Khmer subtitles...'
    );
    try {
      let lastEncErr = null;
      for (const encArgs of videoEncCandidates) {
        try {
          try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch (_) {}
          await runEncodeAttempt(encArgs);
          lastEncErr = null;
          break;
        } catch (err) {
          lastEncErr = err;
        }
      }
      if (lastEncErr) throw lastEncErr;
      fs.renameSync(tmpOutPath, outputVideoPath);
      onProgress(100, 'MP4 video with Khmer voice & SFX ready!');
    } finally {
      try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch (_) {}
    }

    return outputVideoPath;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = {
  burnSubtitlesIntoVideo,
  hasFfmpegLibass,
  formatAssTimestamp,
  escapeAssText,
  buildKhmerAssDocument,
  cleanSpeechForTts,
  trimPcmSilence,
  buildAtempoChain,
  decodeMp3ToFittedPcm,
  alignCuesToDubbedPlacements,
  buildVoiceoverWavTrack,
  mixVoiceoverWithSfx
};
