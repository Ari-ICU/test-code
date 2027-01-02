const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, execFileSync, spawn } = require('child_process');
const util = require('util');
const { burnSubtitlesIntoVideo } = require('./subBurner');
const { cleanTranslatedSubtitleText } = require('./khmerUtils');

const execFileAsync = util.promisify(execFile);

const MODELS_DIR = path.resolve(__dirname, '..', '..', 'data', 'models');
const REEL_OVERLAY_SRC = path.resolve(__dirname, 'reel_overlay.swift');
const REEL_OVERLAY_BIN = path.join(MODELS_DIR, 'reel_overlay');

const SWIFT_REEL_OVERLAY_SOURCE = `
import AppKit
import Foundation

struct OverlayConfig: Decodable {
    let badge: String
    let title: String
    let subtitle: String
    let cta: String
    let videoTopY: Int
    let videoHeight: Int
    let outputPath: String
}

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: reel_overlay <config.json>\\n", stderr)
    exit(1)
}

let cfgPath = CommandLine.arguments[1]
let cfgData = try Data(contentsOf: URL(fileURLWithPath: cfgPath))
let cfg = try JSONDecoder().decode(OverlayConfig.self, from: cfgData)

let width = 1080
let height = 1920

let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: width,
    pixelsHigh: height,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
let cg = ctx.cgContext
cg.clear(CGRect(x: 0, y: 0, width: width, height: height))

// AppKit coordinates have y=0 at the bottom
let videoBottomAppKit = CGFloat(height - (cfg.videoTopY + cfg.videoHeight))
let videoTopAppKit = CGFloat(height - cfg.videoTopY)

// Crimson/gold accent divider lines above and below foreground video
cg.setStrokeColor(NSColor(calibratedRed: 0.95, green: 0.25, blue: 0.25, alpha: 0.88).cgColor)
cg.setLineWidth(4)
cg.move(to: CGPoint(x: 0, y: videoBottomAppKit - 2))
cg.addLine(to: CGPoint(x: CGFloat(width), y: videoBottomAppKit - 2))
cg.move(to: CGPoint(x: 0, y: videoTopAppKit + 2))
cg.addLine(to: CGPoint(x: CGFloat(width), y: videoTopAppKit + 2))
cg.strokePath()

func makeShadow(blur: CGFloat = 10, offsetY: CGFloat = -4, alpha: CGFloat = 0.9) -> NSShadow {
    let s = NSShadow()
    s.shadowColor = NSColor(white: 0, alpha: alpha)
    s.shadowBlurRadius = blur
    s.shadowOffset = NSSize(width: 0, height: offsetY)
    return s
}

func khmerFont(size: CGFloat, bold: Bool = true) -> NSFont {
    let candidates = ["Khmer Sangam MN", "Khmer MN", "Noto Sans Khmer", "Helvetica Neue"]
    for name in candidates {
        if let f = NSFont(name: name, size: size) {
            return bold ? NSFontManager.shared.convert(f, toHaveTrait: .boldFontMask) : f
        }
    }
    return bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.systemFont(ofSize: size)
}

func drawCenteredText(_ text: String, y: CGFloat, font: NSFont, color: NSColor, outlineColor: NSColor? = nil, outlineWidth: CGFloat = 0, boxHeight: CGFloat = 140) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return }
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let rect = CGRect(x: 40, y: y, width: CGFloat(width - 80), height: boxHeight)
    if let oc = outlineColor, outlineWidth > 0 {
        let strokeAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .strokeColor: oc,
            .strokeWidth: outlineWidth,
            .paragraphStyle: style,
            .shadow: makeShadow(blur: 14, offsetY: -5, alpha: 0.95)
        ]
        NSAttributedString(string: trimmed, attributes: strokeAttrs).draw(in: rect)
    }
    let fillAttrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: color,
        .paragraphStyle: style,
        .shadow: outlineColor == nil ? makeShadow() : makeShadow(blur: 0, offsetY: 0, alpha: 0)
    ]
    NSAttributedString(string: trimmed, attributes: fillAttrs).draw(in: rect)
}

// 1. Top Pill Badge (clean separation above title)
if !cfg.badge.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let pillY = min(CGFloat(height - 220), videoTopAppKit + 315)
    let pillRect = CGRect(x: 180, y: pillY, width: 720, height: 68)
    let pillPath = NSBezierPath(roundedRect: pillRect, xRadius: 34, yRadius: 34)
    NSColor(calibratedRed: 0.78, green: 0.08, blue: 0.14, alpha: 0.92).setFill()
    pillPath.fill()
    NSColor(calibratedRed: 1.0, green: 0.82, blue: 0.35, alpha: 0.92).setStroke()
    pillPath.lineWidth = 3
    pillPath.stroke()

    drawCenteredText(
        cfg.badge,
        y: pillY - 80,
        font: khmerFont(size: 34, bold: true),
        color: .white
    )
}

// 2. Main Khmer Hook Title (scaled cleanly so 2 lines never touch subtitle)
if !cfg.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let len = cfg.title.count
    let titleSize: CGFloat = len > 44 ? 44 : (len > 32 ? 50 : (len > 20 ? 58 : 66))
    let titleY = videoTopAppKit + 82
    drawCenteredText(
        cfg.title,
        y: titleY,
        font: khmerFont(size: titleSize, bold: true),
        color: NSColor(calibratedRed: 1.0, green: 0.90, blue: 0.25, alpha: 1.0),
        outlineColor: .black,
        outlineWidth: 10.0,
        boxHeight: 205
    )
}

// 3. Secondary English / Episode Subtitle right above video (never overlaps title)
if !cfg.subtitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let subLen = cfg.subtitle.count
    let subSize: CGFloat = subLen > 42 ? 25 : 29
    let subFont = NSFont(name: "Khmer Sangam MN", size: subSize).map {
        NSFontManager.shared.convert($0, toHaveTrait: .boldFontMask)
    } ?? (NSFont(name: "HelveticaNeue-Bold", size: subSize) ?? NSFont.boldSystemFont(ofSize: subSize))
    drawCenteredText(
        cfg.subtitle,
        y: videoTopAppKit - 74,
        font: subFont,
        color: NSColor(white: 0.95, alpha: 0.95),
        outlineColor: .black,
        outlineWidth: 5.0,
        boxHeight: 120
    )
}

// 4. Bottom CTA Pill right below video (safely above Facebook Reels bottom UI)
if !cfg.cta.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    let ctaY = max(440, videoBottomAppKit - 140)
    let ctaPill = CGRect(x: 110, y: ctaY, width: 860, height: 74)
    let ctaPath = NSBezierPath(roundedRect: ctaPill, xRadius: 37, yRadius: 37)
    NSColor(white: 0.0, alpha: 0.65).setFill()
    ctaPath.fill()
    NSColor(calibratedRed: 1.0, green: 0.85, blue: 0.3, alpha: 0.78).setStroke()
    ctaPath.lineWidth = 2.5
    ctaPath.stroke()

    drawCenteredText(
        cfg.cta,
        y: ctaY - 76,
        font: khmerFont(size: 33, bold: true),
        color: .white
    )
}

NSGraphicsContext.restoreGraphicsState()

let pngData = rep.representation(using: .png, properties: [:])!
try pngData.write(to: URL(fileURLWithPath: cfg.outputPath))
`;

/**
 * Parse "MM:SS", "HH:MM:SS", or numeric seconds into seconds (number)
 */
function parseTimestampToSeconds(val) {
  if (typeof val === 'number' && !Number.isNaN(val)) return Math.max(0, val);
  const str = String(val || '0').trim();
  if (!str) return 0;
  if (/^\d+(?:\.\d+)?$/.test(str)) return Math.max(0, parseFloat(str));
  const parts = str.replace(',', '.').split(':').map((p) => parseFloat(p) || 0);
  if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
  if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
  return Math.max(0, parts[0] || 0);
}

function formatSecondsToClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hh > 0 ? `${pad(hh)}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;
}

const KHMER_DIGITS = ['០', '១', '២', '៣', '៤', '៥', '៦', '៧', '៨', '៩'];
function toKhmerDigits(str) {
  return String(str || '').replace(/\d/g, (d) => KHMER_DIGITS[Number(d)] || d);
}

/**
 * Extract clean series name & episode number from filename (e.g. "Renegade Immortal Episode 168 Xiao Qin.mp4")
 */
function parseEpisodeMetaFromFilename(fileName = '') {
  const base = path
    .basename(String(fileName || ''), path.extname(String(fileName || '')))
    .replace(/\.km\.subtitled$/i, '')
    .replace(/MULTI\s*SUB/gi, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const epMatch = base.match(/(?:episode|ep\.?|ភាគ)\s*0*(\d{1,4})/i);
  const episodeNum = epMatch ? epMatch[1] : '';
  let seriesName = epMatch ? base.slice(0, epMatch.index).trim() : base;
  seriesName = seriesName.replace(/[-|–—]+$/, '').trim();
  if (!seriesName || /^\d{4}-\d{2}-\d{2}/.test(seriesName)) {
    seriesName = 'Renegade Immortal';
  }

  const badge = episodeNum
    ? `រឿងគំនូរជីវចលចិន • ភាគ ${toKhmerDigits(episodeNum)}`
    : 'រឿងគំនូរជីវចលចិន • ភាគថ្មី';
  const subtitle = episodeNum
    ? `${seriesName.toUpperCase()} | EP ${episodeNum}`
    : seriesName.toUpperCase();

  return { seriesName, episodeNum, badge, subtitle };
}

/**
 * Deterministic fallback scorer: picks 3 high-action / high-dialogue-density 60-75s windows
 * skipping intro (~90s) and end credits (~75s).
 */
function pickHeuristicSmartClips(cues, durationSec, meta) {
  const safeDur = durationSec > 0 ? durationSec : Math.max(300, Math.ceil(((cues[cues.length - 1]?.endMs || 600000) / 1000) + 10));
  const minStart = Math.min(90, Math.floor(safeDur * 0.1));
  const maxStart = Math.max(minStart + 10, safeDur - 95);
  const dramaticRe = /[!！?？]|ស្លាប់|សម្លាប់|កំទេច|បិសាច|ប្រយុទ្ធ|ថាមពល|អមតៈ|វ៉ាងលីន|ឈាម|រន្ទះ|មហា|បំបែក/;

  const candidates = [];
  for (let s = minStart; s <= maxStart; s += 20) {
    const winStartMs = s * 1000;
    const winEndMs = (s + 70) * 1000;
    const inWin = (cues || []).filter((c) => (c.startMs ?? 0) >= winStartMs && (c.startMs ?? 0) < winEndMs);
    if (inWin.length < 3) continue;
    let score = inWin.length * 2;
    for (const c of inWin) {
      const t = `${c.translatedText || ''} ${c.text || ''}`;
      if (dramaticRe.test(t)) score += 4;
    }
    // Slight boost for mid-to-late climax scenes
    if (s > safeDur * 0.45 && s < safeDur * 0.85) score += 6;
    candidates.push({ startSec: s, score, cues: inWin });
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const cand of candidates) {
    if (picked.some((p) => Math.abs(p.startSec - cand.startSec) < 90)) continue;
    // Snap to first cue start inside window
    const firstCueSec = Math.max(0, Math.floor((cand.cues[0].startMs ?? cand.startSec * 1000) / 1000));
    const hookLine = cleanTranslatedSubtitleText(
      cand.cues.find((c) => /[!！]/.test(c.translatedText || ''))?.translatedText ||
        cand.cues[0]?.translatedText ||
        'ឈុតប្រយុទ្ធពិសេស!',
      'km'
    );
    const shortTitle = hookLine.length > 30 ? `${hookLine.slice(0, 28)}…` : hookLine;
    picked.push({
      startSec: firstCueSec,
      startTime: formatSecondsToClock(firstCueSec),
      durationSec: 70,
      badge: meta.badge,
      title: shortTitle || 'ឈុតប្រយុទ្ធពិសេស!',
      subtitle: meta.subtitle,
      reason: `High-intensity scene (${cand.cues.length} dialogue lines)`
    });
    if (picked.length >= 3) break;
  }

  if (picked.length === 0) {
    const s = Math.min(Math.max(0, minStart), Math.max(0, safeDur - 65));
    picked.push({
      startSec: s,
      startTime: formatSecondsToClock(s),
      durationSec: 70,
      badge: meta.badge,
      title: 'ឈុតប្រយុទ្ធពិសេស!',
      subtitle: meta.subtitle,
      reason: 'Featured episode highlight'
    });
  }
  return picked.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Use Gemini (with automatic heuristic fallback) to pick the Top 3 most viral 60-75s Reel moments
 * and write catchy Khmer hook titles for each clip.
 */
async function suggestSmartReelClips(cues, fileName, durationSec, geminiBrowser, options = {}) {
  const meta = parseEpisodeMetaFromFilename(fileName);
  const heuristic = pickHeuristicSmartClips(cues || [], durationSec, meta);
  if (!geminiBrowser || !Array.isArray(cues) || cues.length < 8) {
    return { clips: heuristic, source: 'heuristic', meta };
  }

  // Build compact timestamped Khmer script skipping first 60s and last 60s
  const safeDur = durationSec > 0 ? durationSec : Math.ceil(((cues[cues.length - 1]?.endMs || 600000) / 1000) + 10);
  const usable = cues.filter((c) => {
    const s = (c.startMs ?? 0) / 1000;
    return s >= Math.min(45, safeDur * 0.06) && s <= Math.max(60, safeDur - 65);
  });
  const step = Math.max(1, Math.ceil(usable.length / 130));
  const scriptSample = usable
    .filter((_, idx) => idx % step === 0)
    .map((c) => `[${formatSecondsToClock((c.startMs ?? 0) / 1000)}] ${(c.translatedText || c.text || '').replace(/\n/g, ' ').trim()}`)
    .join('\n');

  const prompt =
    `You are a viral Cambodian Donghua Facebook Reels editor.\n` +
    `Analyze this episode script (${meta.seriesName}${meta.episodeNum ? ` EP ${meta.episodeNum}` : ''}) and pick the TOP 3 most exciting, high-retention 60-75 second Reel moments (big fights, badass quotes, plot twists, cliffhangers — NEVER intro or credits).\n\n` +
    `For EACH of the 3 clips, return a JSON array with:\n` +
    `- startTime: "MM:SS" (exact start of the hook)\n` +
    `- durationSec: number (60 to 75)\n` +
    `- title: short viral Khmer hook title (4-8 words max, punchy, pure Khmer Unicode, e.g. "វ៉ាងលីន បញ្ចេញកម្លាំងកំទេចសត្រូវ!")\n` +
    `- reason: short 6-10 word reason in English\n\n` +
    `EPISODE SCRIPT:\n${scriptSample}\n\n` +
    `Output ONLY a valid JSON array (no extra commentary):`;

  try {
    const raw = await geminiBrowser.enqueuePrompt(prompt, {
      model: options.model,
      statusLabel: 'AI selecting top 3 viral 9:16 Reel moments...',
      newChat: true,
      timeoutMs: 75000
    });
    const cleaned = String(raw || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
    const sIdx = cleaned.indexOf('[');
    const eIdx = cleaned.lastIndexOf(']');
    if (sIdx !== -1 && eIdx > sIdx) {
      const parsed = JSON.parse(cleaned.slice(sIdx, eIdx + 1));
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = parsed
          .slice(0, 3)
          .map((item) => {
            const startSec = Math.min(
              Math.max(0, parseTimestampToSeconds(item.startTime)),
              Math.max(0, safeDur - 35)
            );
            const dur = Math.max(45, Math.min(90, Number(item.durationSec) || 70));
            const title = cleanTranslatedSubtitleText(String(item.title || '').trim(), 'km') || 'ឈុតប្រយុទ្ធពិសេស!';
            return {
              startSec,
              startTime: formatSecondsToClock(startSec),
              durationSec: dur,
              badge: meta.badge,
              title,
              subtitle: meta.subtitle,
              reason: String(item.reason || 'High-retention highlight').trim()
            };
          })
          .filter((c) => c.title);
        if (valid.length > 0) {
          return { clips: valid, source: 'gemini', meta };
        }
      }
    }
  } catch (_) {}

  return { clips: heuristic, source: 'heuristic', meta };
}

/**
 * Compile native macOS CoreText Khmer overlay renderer once and cache binary in backend/data/models
 */
function ensureReelOverlayBinary() {
  if (process.platform !== 'darwin') return null;
  try {
    const srcMatches =
      fs.existsSync(REEL_OVERLAY_SRC) &&
      fs.readFileSync(REEL_OVERLAY_SRC, 'utf8') === SWIFT_REEL_OVERLAY_SOURCE;
    if (srcMatches && fs.existsSync(REEL_OVERLAY_BIN)) {
      return REEL_OVERLAY_BIN;
    }
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    fs.writeFileSync(REEL_OVERLAY_SRC, SWIFT_REEL_OVERLAY_SOURCE, 'utf8');
    const modCache = path.join('/tmp', 'swift_reel_overlay_cache');
    fs.mkdirSync(modCache, { recursive: true });
    execFileSync(
      'swiftc',
      ['-module-cache-path', modCache, '-O', REEL_OVERLAY_SRC, '-o', REEL_OVERLAY_BIN],
      { stdio: 'pipe', timeout: 60000 }
    );
    return fs.existsSync(REEL_OVERLAY_BIN) ? REEL_OVERLAY_BIN : null;
  } catch (err) {
    console.warn(`[REEL] Could not compile Swift overlay renderer: ${err.message}`);
    return null;
  }
}

async function probeMediaInfo(inputPath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,width,height,duration',
    '-show_entries', 'format=duration',
    '-of', 'json',
    inputPath
  ]);
  const info = JSON.parse(stdout || '{}');
  const stream = info.streams?.find(s => s.codec_type === 'video') || {};
  const width = Number(stream.width) || 1920;
  const height = Number(stream.height) || 1080;
  const durationSec = Number(info.format?.duration) || Number(stream.duration) || 0;
  return { width, height, durationSec, hasAudio: info.streams?.some(s => s.codec_type === 'audio') };
}

/**
 * Generate a ready-to-paste Khmer Facebook Reels caption + hashtags
 */
function buildReelCaption(options = {}) {
  const title = (options.title || 'ឈុតប្រយុទ្ធពិសេស!').trim();
  const subtitle = (options.subtitle || '').trim();
  const badge = (options.badge || '').trim();
  const pageName = (options.pageName || 'The Donghua').trim();
  const extraTags = Array.isArray(options.hashtags) && options.hashtags.length > 0
    ? options.hashtags
    : ['#DonghuaKhmer', '#គំនូរជីវចលចិន', '#រឿងគំនូរជីវចលចិន', '#ដុងហួ', '#ReelsKhmer'];

  const lines = [
    `${title} 🔥 តើអ្នកទាំងអស់គ្នាគិតថាឈុតនេះល្អមើលកម្រិតណា? Comment ខាងក្រោម & Follow ផេក ${pageName}! 👇`
  ];
  if (subtitle || badge) {
    lines.push('');
    lines.push([subtitle, badge].filter(Boolean).join(' | '));
  }
  lines.push('');
  lines.push(extraTags.join(' '));
  return lines.join('\n');
}

function runFfmpegWithProgress(args, totalDurationSec, onProgress) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrBuf = '';
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      if (stderrBuf.length > 12000) stderrBuf = stderrBuf.slice(-12000);
      const timeMatch = text.match(/time=(\d{2}):(\d{2}):(\d{2}\.\d+)/);
      if (timeMatch && totalDurationSec > 0 && typeof onProgress === 'function') {
        const curSec =
          parseInt(timeMatch[1], 10) * 3600 +
          parseInt(timeMatch[2], 10) * 60 +
          parseFloat(timeMatch[3]);
        const pct = Math.min(98, Math.max(5, Math.round((curSec / totalDurationSec) * 95)));
        onProgress(pct, `Encoding 9:16 Reel (${pct}%)...`);
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderrBuf.slice(-400)}`));
    });
  });
}

/**
 * Export a 1080x1920 9:16 Facebook Reel from a horizontal/ultrawide movie or subtitled MP4.
 */
async function exportVerticalReel(inputPath, outputPath, options = {}) {
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`Input video not found: ${inputPath}`);
  }

  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  onProgress(2, 'Inspecting video dimensions & duration...');

  const media = await probeMediaInfo(inputPath);
  const startSec = Math.max(0, parseTimestampToSeconds(options.startTime ?? options.startSec ?? 0));
  if (media.durationSec <= startSec) throw new Error('Clip starts outside the video');
  const durationSec = Math.min(Number(options.durationSec) || 75, media.durationSec - startSec);
  if (durationSec <= 0) throw new Error('Invalid clip duration');

  const badge = options.badge ?? 'រឿងគំនូរជីវចលចិន';
  const title = options.title ?? 'ឈុតប្រយុទ្ធពិសេស!';
  const subtitle = options.subtitle ?? '';
  const cta = options.cta ?? 'តាមដានទំព័រដើម្បីមើលភាគបន្ត!';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel_export_'));
  let overlayPngPath = null;
  let effectiveInputPath = inputPath;
  let effectiveStartSec = startSec;
  let preCropped = false;

  try {
    // Smart Subtitle & Optional Voiceover Burn: burn ONLY this clip's Khmer subtitles (and optional Khmer voiceover + SFX) first!
    const wantVoiceover = Boolean(options.voiceover) && typeof options.synthesizeTts === 'function';
    if (Array.isArray(options.cues) && options.cues.length > 0 && (!options.alreadyBurned || wantVoiceover)) {
      const winStartMs = startSec * 1000;
      const winEndMs = (startSec + durationSec) * 1000;
      const clipCues = options.cues
        .filter((c) => (c.endMs ?? 0) > winStartMs && (c.startMs ?? 0) < winEndMs)
        .map((c, idx) => ({
          ...c,
          index: idx + 1,
          startMs: Math.max(0, (c.startMs ?? 0) - winStartMs),
          endMs: Math.min(durationSec * 1000, (c.endMs ?? 0) - winStartMs)
        }))
        .filter((c) => c.endMs > c.startMs + 150);

      if (clipCues.length > 0) {
        onProgress(
          4,
          wantVoiceover
            ? `Burning ${clipCues.length} Khmer subtitles & Khmer voiceover onto clip...`
            : `Burning ${clipCues.length} Khmer subtitles onto clip...`
        );
        const rawTrimPath = path.join(tmpDir, 'trim_raw.mp4');
        const burnedTrimPath = path.join(tmpDir, 'trim_burned.mp4');
        // Pre-crop horizontal clips to the visible 9:16 foreground window BEFORE burning,
        // so Khmer subtitles are laid out inside the visible area (never clipped at the edges).
        const preCropArgs = [];
        if (media.width > media.height) {
          const pcW = Math.round((media.width * 0.865) / 2) * 2;
          preCropArgs.push('-vf', `crop=${pcW}:${media.height}:(iw-${pcW})/2:0`);
          preCropped = true;
        }
        await execFileAsync('ffmpeg', [
          '-y', '-ss', String(startSec), '-t', String(durationSec),
          '-i', inputPath,
          ...preCropArgs,
          '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18',
          '-c:a', 'aac', '-b:a', '192k',
          rawTrimPath
        ]);
        await burnSubtitlesIntoVideo(rawTrimPath, clipCues, burnedTrimPath, {
          voiceover: wantVoiceover,
          preserveSfx: wantVoiceover,
          coverHardsubs: false,
          targetLanguage: options.targetLanguage || 'km',
          captionStyle: options.captionStyle,
          accentColor: options.accentColor,
          synthesizeTts: wantVoiceover ? options.synthesizeTts : undefined,
          onProgress: (p) =>
            onProgress(
              Math.min(40, Math.round(5 + p * 0.35)),
              wantVoiceover ? 'Synthesizing Khmer voiceover & subtitles...' : 'Burning Khmer subtitles onto Reel clip...'
            )
        });
        effectiveInputPath = burnedTrimPath;
        effectiveStartSec = 0;
      }
    }

    const effMedia = effectiveInputPath === inputPath ? media : await probeMediaInfo(effectiveInputPath);
    const isHorizontal = effMedia.width > effMedia.height;
    const cropW = isHorizontal && !preCropped ? Math.round((effMedia.width * 0.865) / 2) * 2 : effMedia.width;
    const cropH = effMedia.height;
    const fgWidth = 1080;
    const fgHeight = Math.min(
      1120,
      Math.max(460, Math.round(((fgWidth * cropH) / cropW) / 2) * 2)
    );
    const videoTopY = Math.round((1920 - fgHeight) / 2);

    const overlayBin = ensureReelOverlayBinary();
    if (overlayBin) {
      onProgress(5, 'Rendering crisp Khmer 9:16 title overlay...');
      overlayPngPath = path.join(tmpDir, 'overlay.png');
      const cfgPath = path.join(tmpDir, 'config.json');
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          badge,
          title,
          subtitle,
          cta,
          videoTopY,
          videoHeight: fgHeight,
          outputPath: overlayPngPath
        }),
        'utf8'
      );
      await execFileAsync(overlayBin, [cfgPath], { timeout: 30000 });
    }

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });

    const fadeStart = Math.max(0, durationSec - 0.7).toFixed(2);
    const fgCropFilter = isHorizontal
      ? `crop=${cropW}:${cropH}:(iw-${cropW})/2:0,scale=${fgWidth}:${fgHeight},eq=contrast=1.06:saturation=1.15`
      : `scale=1080:1920:force_original_aspect_ratio=decrease,eq=contrast=1.06:saturation=1.15`;

    const bgFilter =
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=25:5,eq=brightness=-0.22:saturation=1.25[bg];` +
      `[0:v]${fgCropFilter}[fg];` +
      `[bg][fg]overlay=(W-w)/2:(H-h)/2[v1]`;

    const overlay = overlayPngPath && fs.existsSync(overlayPngPath) ? '[1:v]overlay=0:0,' : '';
    const audio = effMedia.hasAudio ? `;[0:a]afade=t=out:st=${fadeStart}:d=0.7[aout]` : '';
    const filterComplex = `${bgFilter};[v1]${overlay}fade=t=out:st=${fadeStart}:d=0.7[vout]${audio}`;

    const buildArgs = (videoCodecArgs) => {
      const a = ['-y', '-ss', String(effectiveStartSec), '-t', String(durationSec), '-i', effectiveInputPath];
      if (overlayPngPath && fs.existsSync(overlayPngPath)) {
        a.push('-i', overlayPngPath);
      }
      a.push(
        '-filter_complex', filterComplex,
        '-map', '[vout]',
        ...(effMedia.hasAudio ? ['-map', '[aout]'] : []),
        ...videoCodecArgs,
        '-pix_fmt', 'yuv420p',
        '-r', '30',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        outputPath
      );
      return a;
    };

    // Use libx264 (reliable everywhere, including sandboxed environments) unless hardware requested
    const preferHw = Boolean(options.useHardwareEncoder) && process.platform === 'darwin';
    try {
      if (preferHw) {
        await runFfmpegWithProgress(
          buildArgs(['-c:v', 'h264_videotoolbox', '-b:v', '8000k']),
          durationSec,
          onProgress
        );
      } else {
        await runFfmpegWithProgress(
          buildArgs(['-c:v', 'libx264', '-preset', 'fast', '-crf', '20']),
          durationSec,
          onProgress
        );
      }
    } catch (err) {
      if (!preferHw) throw err;
      await runFfmpegWithProgress(
        buildArgs(['-c:v', 'libx264', '-preset', 'fast', '-crf', '20']),
        durationSec,
        onProgress
      );
    }

    onProgress(100, '9:16 Facebook Reel ready!');
    const caption = buildReelCaption({ badge, title, subtitle, pageName: options.pageName });

    return {
      outputPath,
      fileName: path.basename(outputPath),
      startSec,
      startClock: formatSecondsToClock(startSec),
      durationSec: Math.round(durationSec * 10) / 10,
      sizeBytes: fs.statSync(outputPath).size,
      caption
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

/**
 * Split a full episode duration into N sequential parts (e.g. 3, 4, or 5),
 * aligning each cut point to a clean silence gap between dialogue cues when available
 * so speech is never cut off mid-sentence.
 */
function computeEpisodePartWindows(totalDurationSec, cues = [], partCount = 4) {
  const safeDur = Math.max(5, Number(totalDurationSec) || 0);
  const n = Math.max(1, Math.min(8, Math.round(Number(partCount) || 4)));
  if (n === 1) {
    const endSec = Math.round(safeDur * 100) / 100;
    return [
      {
        partIndex: 1,
        totalParts: 1,
        startSec: 0,
        endSec,
        durationSec: Math.max(1, endSec)
      }
    ];
  }
  const totalMs = Math.round(safeDur * 1000);
  const sorted = (Array.isArray(cues) ? cues : [])
    .filter((c) => Number.isFinite(c?.startMs) && Number.isFinite(c?.endMs) && c.endMs > c.startMs)
    .slice()
    .sort((a, b) => a.startMs - b.startMs);

  const boundariesMs = [0];
  const minPartMs = Math.min(4000, Math.floor(totalMs / (n + 1)));

  for (let i = 1; i < n; i++) {
    const idealMs = Math.round((totalMs * i) / n);
    const prevMs = boundariesMs[i - 1];
    const searchWin = Math.min(18000, Math.floor(totalMs / (n * 3)));
    const minAllowed = Math.max(prevMs + minPartMs, idealMs - searchWin);
    const maxAllowed = Math.min(totalMs - minPartMs * (n - i), idealMs + searchWin);

    let chosenMs = Math.min(Math.max(idealMs, minAllowed), maxAllowed);
    const insideCue = sorted.some((c) => c.startMs <= chosenMs + 120 && c.endMs >= chosenMs - 120);

    if (insideCue || sorted.length > 1) {
      let bestDist = Infinity;
      let bestGapScore = -1;
      for (let j = 0; j < sorted.length - 1; j++) {
        const gapStart = sorted[j].endMs;
        const gapEnd = sorted[j + 1].startMs;
        const gapLen = gapEnd - gapStart;
        if (gapLen < 180) continue;
        const mid = Math.round((gapStart + gapEnd) / 2);
        if (mid < minAllowed || mid > maxAllowed) continue;
        const dist = Math.abs(mid - idealMs);
        // Prefer comfortable pauses >= 400ms close to the ideal cut point
        const score = (gapLen >= 400 ? 10000 : 0) - dist;
        if (score > bestGapScore || (score === bestGapScore && dist < bestDist)) {
          bestGapScore = score;
          bestDist = dist;
          chosenMs = mid;
        }
      }
    }
    boundariesMs.push(chosenMs);
  }
  boundariesMs.push(totalMs);

  const parts = [];
  for (let i = 0; i < n; i++) {
    const startSec = Math.round((boundariesMs[i] / 1000) * 100) / 100;
    const endSec = Math.round((boundariesMs[i + 1] / 1000) * 100) / 100;
    parts.push({
      partIndex: i + 1,
      totalParts: n,
      startSec,
      endSec,
      durationSec: Math.max(1, Math.round((endSec - startSec) * 100) / 100)
    });
  }
  return parts;
}

/**
 * Export one sequential horizontal (16:9 / original aspect) episode part with Khmer subtitles.
 */
async function exportHorizontalPart(inputPath, outputPath, options = {}) {
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`Input video not found: ${inputPath}`);
  }
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const startSec = Math.max(0, parseTimestampToSeconds(options.startSec ?? 0));
  const durationSec = Math.max(0.1, Number(options.durationSec) || 60);
  const wantVoiceover = Boolean(options.voiceover) && typeof options.synthesizeTts === 'function';

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ep_part_'));
  try {
    const rawTrimPath = path.join(tmpDir, 'trim_raw.mp4');
    onProgress(5, 'Trimming episode segment...');
    await execFileAsync('ffmpeg', [
      '-y', '-ss', String(startSec), '-t', String(durationSec),
      '-i', inputPath,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '19',
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      rawTrimPath
    ]);

    const winStartMs = startSec * 1000;
    const winEndMs = (startSec + durationSec) * 1000;
    const partCues = Array.isArray(options.cues)
      ? options.cues
          .filter((c) => (c.endMs ?? 0) > winStartMs && (c.startMs ?? 0) < winEndMs)
          .map((c, idx) => ({
            ...c,
            index: idx + 1,
            startMs: Math.max(0, (c.startMs ?? 0) - winStartMs),
            endMs: Math.min(durationSec * 1000, (c.endMs ?? 0) - winStartMs)
          }))
          .filter((c) => c.endMs > c.startMs + 150)
      : [];

    if (partCues.length > 0 && (!options.alreadyBurned || wantVoiceover)) {
      await burnSubtitlesIntoVideo(rawTrimPath, partCues, outputPath, {
        voiceover: wantVoiceover,
        preserveSfx: wantVoiceover,
        coverHardsubs: false,
        targetLanguage: options.targetLanguage || 'km',
        synthesizeTts: wantVoiceover ? options.synthesizeTts : undefined,
        onProgress: (p) => onProgress(Math.min(99, Math.round(15 + p * 0.84)), 'Burning Khmer subtitles onto part...')
      });
    } else {
      fs.copyFileSync(rawTrimPath, outputPath);
    }

    onProgress(100, 'Episode part ready!');
    return {
      outputPath,
      fileName: path.basename(outputPath),
      startSec,
      startClock: formatSecondsToClock(startSec),
      durationSec: Math.round(durationSec * 10) / 10,
      sizeBytes: fs.statSync(outputPath).size
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

module.exports = {
  parseTimestampToSeconds,
  formatSecondsToClock,
  toKhmerDigits,
  parseEpisodeMetaFromFilename,
  pickHeuristicSmartClips,
  suggestSmartReelClips,
  buildReelCaption,
  exportVerticalReel,
  computeEpisodePartWindows,
  exportHorizontalPart,
  probeMediaInfo
};
