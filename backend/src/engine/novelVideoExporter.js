const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, execFileSync } = require('child_process');
const util = require('util');
const { burnSubtitlesIntoVideo } = require('./subBurner');
const { exportVerticalReel, probeMediaInfo, toKhmerDigits } = require('./reelExporter');
const { cleanTranslatedSubtitleText } = require('./khmerUtils');

const execFileAsync = util.promisify(execFile);

const MODELS_DIR = path.resolve(__dirname, '..', '..', 'data', 'models');
const QUESTION_CARD_SRC = path.resolve(__dirname, 'question_card.swift');
const QUESTION_CARD_BIN = path.join(MODELS_DIR, 'question_card');

const SWIFT_QUESTION_CARD_SOURCE = `
import AppKit
import Foundation

struct CardConfig: Decodable {
    let author: String
    let text: String
    let outputPath: String
}

guard CommandLine.arguments.count >= 2 else { exit(1) }
let cfgData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cfg = try JSONDecoder().decode(CardConfig.self, from: cfgData)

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

func khmerFont(size: CGFloat, bold: Bool = false) -> NSFont {
    let candidates = ["Khmer Sangam MN", "Noto Sans Khmer", "Khmer MN", "Helvetica Neue"]
    for name in candidates {
        if let f = NSFont(name: name, size: size) {
            return bold ? NSFontManager.shared.convert(f, toHaveTrait: .boldFontMask) : f
        }
    }
    return bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.systemFont(ofSize: size)
}

let trimmedText = cfg.text.trimmingCharacters(in: .whitespacesAndNewlines)
if !trimmedText.isEmpty {
    let cardW: CGFloat = 920
    let padX: CGFloat = 34
    let padY: CGFloat = 26
    let avatarSize: CGFloat = 58
    let textLeft = padX + avatarSize + 20
    let maxTextW = cardW - textLeft - padX

    let para = NSMutableParagraphStyle()
    para.lineBreakMode = .byWordWrapping
    para.lineSpacing = 6

    let authorFont = khmerFont(size: 25, bold: true)
    let bodyFont = khmerFont(size: 31, bold: false)

    let authorAttr = NSAttributedString(string: cfg.author.isEmpty ? "Viewer Question" : cfg.author, attributes: [
        .font: authorFont,
        .foregroundColor: NSColor(calibratedRed: 0.35, green: 0.37, blue: 0.42, alpha: 1.0)
    ])
    let bodyAttr = NSAttributedString(string: trimmedText, attributes: [
        .font: bodyFont,
        .foregroundColor: NSColor(calibratedRed: 0.08, green: 0.09, blue: 0.11, alpha: 1.0),
        .paragraphStyle: para
    ])

    let authorRect = authorAttr.boundingRect(with: NSSize(width: maxTextW, height: 60), options: [.usesLineFragmentOrigin])
    let bodyRect = bodyAttr.boundingRect(with: NSSize(width: maxTextW, height: 340), options: [.usesLineFragmentOrigin, .usesFontLeading])

    let cardH = max(140, padY * 2 + authorRect.height + 10 + bodyRect.height + 8)
    let cardX = (CGFloat(width) - cardW) / 2.0
    let cardY = (CGFloat(height) - cardH) / 2.0 + 30

    let shadow = NSShadow()
    shadow.shadowColor = NSColor(white: 0, alpha: 0.55)
    shadow.shadowBlurRadius = 24
    shadow.shadowOffset = NSSize(width: 0, height: -8)

    NSGraphicsContext.saveGraphicsState()
    shadow.set()
    let bgPath = NSBezierPath(roundedRect: NSRect(x: cardX, y: cardY, width: cardW, height: cardH), xRadius: 22, yRadius: 22)
    NSColor(calibratedRed: 0.98, green: 0.98, blue: 0.99, alpha: 0.97).setFill()
    bgPath.fill()
    NSGraphicsContext.restoreGraphicsState()

    // Circular avatar badge
    let avX = cardX + padX
    let avY = cardY + cardH - padY - avatarSize
    let avPath = NSBezierPath(ovalIn: NSRect(x: avX, y: avY, width: avatarSize, height: avatarSize))
    NSColor(calibratedRed: 0.14, green: 0.58, blue: 0.92, alpha: 1.0).setFill()
    avPath.fill()
    let avInitial = String((cfg.author.isEmpty ? "Q" : cfg.author).prefix(1)).uppercased()
    let avStr = NSAttributedString(string: avInitial, attributes: [
        .font: NSFont.boldSystemFont(ofSize: 28),
        .foregroundColor: NSColor.white
    ])
    let avSz = avStr.size()
    avStr.draw(at: NSPoint(x: avX + (avatarSize - avSz.width) / 2.0, y: avY + (avatarSize - avSz.height) / 2.0))

    let aDrawY = cardY + cardH - padY - authorRect.height
    authorAttr.draw(in: NSRect(x: cardX + textLeft, y: aDrawY, width: maxTextW, height: authorRect.height + 4))
    let bDrawY = aDrawY - 10 - bodyRect.height
    bodyAttr.draw(with: NSRect(x: cardX + textLeft, y: bDrawY, width: maxTextW, height: bodyRect.height + 10), options: [.usesLineFragmentOrigin, .usesFontLeading])
}

NSGraphicsContext.restoreGraphicsState()
if let pngData = rep.representation(using: .png, properties: [:]) {
    try pngData.write(to: URL(fileURLWithPath: cfg.outputPath))
}
`;

function ensureQuestionCardBinary() {
  if (process.platform !== 'darwin') return null;
  try {
    const srcMatches =
      fs.existsSync(QUESTION_CARD_SRC) &&
      fs.readFileSync(QUESTION_CARD_SRC, 'utf8') === SWIFT_QUESTION_CARD_SOURCE;
    if (srcMatches && fs.existsSync(QUESTION_CARD_BIN)) {
      return QUESTION_CARD_BIN;
    }
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    fs.writeFileSync(QUESTION_CARD_SRC, SWIFT_QUESTION_CARD_SOURCE, 'utf8');
    const modCache = path.join('/tmp', 'swift_question_card_cache');
    fs.mkdirSync(modCache, { recursive: true });
    execFileSync(
      'swiftc',
      ['-module-cache-path', modCache, '-O', QUESTION_CARD_SRC, '-o', QUESTION_CARD_BIN],
      { stdio: 'pipe', timeout: 60000 }
    );
    return fs.existsSync(QUESTION_CARD_BIN) ? QUESTION_CARD_BIN : null;
  } catch (err) {
    return null;
  }
}

/**
 * Split a long Khmer narration paragraph into readable subtitle chunks (~55–80 chars)
 * so both TTS synthesis and burned-in Khmer subtitles stay crisp and natural.
 */
function splitKhmerNarrationSentences(text, maxLen = 85) {
  const clean = cleanTranslatedSubtitleText(String(text || ''), 'km')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];

  // Split on Khmer sentence terminators or punctuation first
  const rawParts = clean
    .split(/(?<=[។!?！？])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  for (const part of rawParts) {
    if (part.length <= maxLen) {
      chunks.push(part);
      continue;
    }
    let rem = part;
    while (rem.length > maxLen) {
      const slice = rem.slice(0, maxLen);
      let cut = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('、'), slice.lastIndexOf(','));
      if (cut < 28) cut = maxLen;
      chunks.push(rem.slice(0, cut).trim());
      rem = rem.slice(cut).trim();
    }
    if (rem) chunks.push(rem);
  }
  return chunks.filter(Boolean);
}

/**
 * Decode an MP3 buffer into 24kHz mono signed 16-bit PCM via FFmpeg.
 */
function decodeAudioToPcm24k(mp3Buf, tempo) {
  const tempoFilter = tempo === 1 ? [] : ['-af', `atempo=${tempo}`];
  return execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', 'pipe:0', '-vn', ...tempoFilter, '-ac', '1', '-ar', '24000', '-f', 's16le', 'pipe:1'],
    { input: mp3Buf, maxBuffer: 50 * 1024 * 1024 }
  );
}

/**
 * Write raw 24kHz mono s16le PCM buffer into a valid WAV file.
 */
function writeWav24kMono(outPath, pcmBuf) {
  const sampleRate = 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmBuf.length, 40);
  fs.writeFileSync(outPath, Buffer.concat([header, pcmBuf]));
}

function formatMsToMmSs(ms) {
  const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Synthesize sequential Khmer narration audio + exact sample-accurate subtitle & chapter timestamps.
 */
async function buildTimedNarrationTrack(narrationScript, synthesizeTts, outWavPath, onProgress = () => {}, tempo = 1) {
  const items = [];
  const segList = Array.isArray(narrationScript) ? narrationScript : [];
  for (let segIdx = 0; segIdx < segList.length; segIdx++) {
    const seg = segList[segIdx];
    const partLabel = String(seg?.part || `វគ្គទី ${segIdx + 1}`).trim();
    const parts = splitKhmerNarrationSentences(seg?.text || '', 82);
    for (const p of parts) {
      items.push({ segIdx, part: partLabel, text: p });
    }
  }
  if (items.length === 0) {
    throw new Error('Narration script is empty');
  }

  const sampleRate = 24000;
  const pauseSamples = Math.round(sampleRate * 0.28); // 6720 samples = 280ms exact
  const leadSamples = Math.round(sampleRate * 0.35);  // 8400 samples = 350ms exact
  const tailSamples = Math.round(sampleRate * 0.5);   // 12000 samples = 500ms exact
  const pauseBuf = Buffer.alloc(pauseSamples * 2, 0);
  const leadBuf = Buffer.alloc(leadSamples * 2, 0);
  const pcmParts = [leadBuf];
  const cues = [];
  const rawChapters = [];
  let totalSamples = leadSamples;

  for (let i = 0; i < items.length; i++) {
    const { part, text } = items[i];
    onProgress(
      Math.round(5 + (i / items.length) * 30),
      `Synthesizing Khmer narration (${i + 1}/${items.length})...`
    );
    const mp3Buf = await synthesizeTts(text);
    const pcm = decodeAudioToPcm24k(mp3Buf, tempo);
    const pcmSamples = Math.floor(pcm.length / 2);
    const startMs = Math.round((totalSamples / sampleRate) * 1000);
    totalSamples += pcmSamples;
    const endMs = Math.max(startMs + 100, Math.round((totalSamples / sampleRate) * 1000));

    cues.push({
      index: i + 1,
      startMs,
      endMs,
      text,
      translatedText: text
    });

    const lastCh = rawChapters[rawChapters.length - 1];
    if (!lastCh || lastCh.part !== part) {
      rawChapters.push({
        index: rawChapters.length + 1,
        part,
        startMs,
        endMs,
        sentenceCount: 1
      });
    } else {
      lastCh.endMs = endMs;
      lastCh.sentenceCount += 1;
    }

    pcmParts.push(pcm, pauseBuf);
    totalSamples += pauseSamples;
  }

  // Add 500ms clean tail
  pcmParts.push(Buffer.alloc(tailSamples * 2, 0));
  totalSamples += tailSamples;
  const fullPcm = Buffer.concat(pcmParts);
  writeWav24kMono(outWavPath, fullPcm);

  const chapters = rawChapters.map((ch) => ({
    ...ch,
    startSec: Math.round((ch.startMs / 1000) * 10) / 10,
    endSec: Math.round((ch.endMs / 1000) * 10) / 10,
    startTime: formatMsToMmSs(ch.startMs),
    endTime: formatMsToMmSs(ch.endMs),
    timestamp: `${formatMsToMmSs(ch.startMs)} – ${formatMsToMmSs(ch.endMs)}`
  }));

  return {
    wavPath: outWavPath,
    cues,
    chapters,
    totalDurationSec: fullPcm.length / 2 / sampleRate
  };
}

/**
 * Group sentences cleanly into `partCount` balanced narration parts without splitting a sentence or dropping chapter labels.
 */
function splitNarrationIntoBalancedParts(narrationScript, partCount = 1) {
  const items = [];
  const segList = Array.isArray(narrationScript) ? narrationScript : [];
  for (let segIdx = 0; segIdx < segList.length; segIdx++) {
    const seg = segList[segIdx];
    const partLabel = String(seg?.part || `វគ្គទី ${segIdx + 1}`).trim();
    for (const text of splitKhmerNarrationSentences(seg?.text || '', 82)) {
      items.push({ part: partLabel, text });
    }
  }
  if (items.length === 0) throw new Error('Narration script is empty');

  const n = Math.max(1, Math.min(Math.round(Number(partCount) || 1), items.length));
  if (n <= 1) return [items];

  const totalChars = items.reduce((sum, s) => sum + s.text.length, 0);
  const groups = [];
  let cursor = 0;
  let consumedChars = 0;

  for (let p = 0; p < n; p++) {
    const remainingParts = n - p;
    const remainingCount = items.length - cursor;
    if (remainingParts === 1 || remainingCount <= 1) {
      groups.push(items.slice(cursor));
      break;
    }
    const targetEndChars = ((p + 1) * totalChars) / n;
    const maxEndIdx = items.length - (remainingParts - 1);
    const chunk = [];
    while (cursor < maxEndIdx) {
      chunk.push(items[cursor]);
      consumedChars += items[cursor].text.length;
      cursor++;
      if (consumedChars >= targetEndChars) break;
    }
    groups.push(chunk);
  }
  return groups;
}

async function renderSingleNovelPart(previewVideoPath, narrationScript, outputPath, options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const videoSyncMode = options.videoSyncMode || 'smart'; // 'smart' | 'slowmo' | 'loop'
  const aspect = options.aspect === '16:9' ? '16:9' : '9:16';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel_recap_vid_'));
  try {
    onProgress(2, 'Inspecting Preview video...');
    const media = await probeMediaInfo(previewVideoPath);
    const srcDur = Math.max(2, media.durationSec || 30);

    // 1. Synthesize full Khmer narration WAV + exact sample-accurate sentence & chapter timestamps
    const wavPath = path.join(tmpDir, 'narration.wav');
    const { cues, chapters, totalDurationSec } = await buildTimedNarrationTrack(
      narrationScript,
      options.synthesizeTts,
      wavPath,
      onProgress,
      options.narrationTempo
    );

    // 2. Extend / pace the short Preview video to match totalDurationSec cleanly
    onProgress(40, `Syncing Preview video (${srcDur.toFixed(0)}s -> ${totalDurationSec.toFixed(0)}s, mode: ${videoSyncMode})...`);
    const burnSubtitles = options.burnSubtitles === true;
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const pacedPath = aspect === '16:9' && !burnSubtitles ? outputPath : path.join(tmpDir, 'paced_preview.mp4');

    let ptsFactor = 1.0;
    if (videoSyncMode === 'smart') {
      ptsFactor = 1.28;
    } else if (videoSyncMode === 'slowmo') {
      ptsFactor = Math.min(1.82, Math.max(1.15, totalDurationSec / srcDur));
    } else {
      ptsFactor = 1.0;
    }

    const vfChain =
      ptsFactor > 1.01
        ? `setpts=${ptsFactor.toFixed(3)}*(PTS-STARTPTS),fps=30,eq=contrast=1.05:saturation=1.1`
        : 'setpts=PTS-STARTPTS,fps=30,eq=contrast=1.04:saturation=1.08';

    // Rotate starting scene across split parts so Part 2/3/4 each begin with fresh visuals
    const offsetSec = Math.max(0, Math.min(srcDur - 2, Number(options.videoStartOffsetSec) || 0));
    const inputArgs = ['-stream_loop', '-1'];
    if (offsetSec > 0.2) inputArgs.push('-ss', offsetSec.toFixed(2));
    inputArgs.push('-i', previewVideoPath);

    const hasBgm = Boolean(options.bgmPath && fs.existsSync(options.bgmPath));
    const bgmVol = Math.max(0.02, Math.min(0.6, Number(options.bgmVolume) || 0.15));
    const ffmpegArgs = ['-y', ...inputArgs, '-i', wavPath];
    if (hasBgm) {
      ffmpegArgs.push('-stream_loop', '-1', '-i', options.bgmPath);
    }
    const audioFilter = hasBgm
      ? `[1:a]asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,asplit=2[narr_out][narr_sc];[2:a]asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,volume=${bgmVol.toFixed(2)}[bgm_raw];[bgm_raw][narr_sc]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=450[bgm_duck];[narr_out][bgm_duck]amix=inputs=2:duration=first:dropout_transition=2,alimiter=limit=0.95[narr]`
      : `[1:a]asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,volume=1.0[narr]`;

    await execFileAsync('ffmpeg', [
      ...ffmpegArgs,
      '-t', totalDurationSec.toFixed(2),
      '-filter_complex',
      `[0:v]${vfChain}[vout];${audioFilter}`,
      '-map', '[vout]',
      '-map', '[narr]',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-shortest',
      pacedPath
    ], { maxBuffer: 20 * 1024 * 1024 });

    // 3. Optional subtitles (disabled by default for clean summary storytelling videos)
    if (aspect === '16:9' && burnSubtitles) {
      onProgress(60, `Burning ${cues.length} synced Khmer narration subtitles...`);
      await burnSubtitlesIntoVideo(pacedPath, cues, outputPath, {
        voiceover: false,
        preserveSfx: false,
        coverHardsubs: false,
        onProgress: (p) => onProgress(Math.min(98, Math.round(60 + p * 0.38)), 'Burning Khmer subtitles...')
      });
    }

    // 4. If 9:16 Reels requested, render either Clean Black Bars (ANIME 3D+ style) or Reel Overlay
    if (aspect === '9:16') {
      if (options.videoLayoutStyle === 'clean_black') {
        onProgress(62, 'Framing Clean 9:16 Black-Bar Storytelling Reel...');
        let cardPngPath = null;
        const qText = String(options.questionCardText || '').trim();
        if (qText) {
          const cardBin = ensureQuestionCardBinary();
          if (cardBin) {
            cardPngPath = path.join(tmpDir, 'question_card.png');
            const cfgPath = path.join(tmpDir, 'card_cfg.json');
            fs.writeFileSync(
              cfgPath,
              JSON.stringify({
                author: String(options.questionCardAuthor || 'Viewer Question').trim(),
                text: qText,
                outputPath: cardPngPath
              }),
              'utf8'
            );
            await execFileAsync(cardBin, [cfgPath], { timeout: 30000 }).catch(() => {
              cardPngPath = null;
            });
          }
        }

        const fadeStart = Math.max(0, totalDurationSec - 0.6).toFixed(2);
        const args = ['-y', '-i', pacedPath];
        let fc =
          `[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1[vbase]`;
        if (cardPngPath && fs.existsSync(cardPngPath)) {
          args.push('-i', cardPngPath);
          fc += `;[vbase][1:v]overlay=0:0:enable='between(t,0.3,5.8)',fade=t=out:st=${fadeStart}:d=0.6[vout];[0:a]afade=t=out:st=${fadeStart}:d=0.6[aout]`;
        } else {
          fc += `;[vbase]fade=t=out:st=${fadeStart}:d=0.6[vout];[0:a]afade=t=out:st=${fadeStart}:d=0.6[aout]`;
        }
        args.push(
          '-filter_complex', fc,
          '-map', '[vout]',
          '-map', '[aout]',
          '-c:v', 'libx264',
          '-preset', 'fast',
          '-crf', '20',
          '-pix_fmt', 'yuv420p',
          '-r', '30',
          '-c:a', 'aac',
          '-b:a', '192k',
          '-movflags', '+faststart',
          outputPath
        );
        await execFileAsync('ffmpeg', args, { maxBuffer: 20 * 1024 * 1024 });
      } else {
        onProgress(62, 'Framing into 9:16 Facebook Reel...');
        const cleanSub = String(options.subtitle || '').replace(/\s*·.*$/, '').replace(/\s*[（(].*$/, '').trim().slice(0, 48);
        await exportVerticalReel(pacedPath, outputPath, {
          startSec: 0,
          durationSec: totalDurationSec,
          badge: options.badge || 'សម្រាយរឿងគំនូរជីវចលចិន',
          title: options.hookTitle || 'សម្រាយរឿងឈុតខ្លីភាគក្រោយ!',
          subtitle: cleanSub,
          cta: options.cta || 'Follow ផេក The Donghua ដើម្បីមើលភាគបន្ត!',
          cues: burnSubtitles ? cues : undefined,
          targetLanguage: 'km',
          onProgress: (p) => onProgress(Math.min(99, Math.round(62 + p * 0.37)), 'Encoding 9:16 Reel...')
        });
      }
    }

    onProgress(100, 'សម្រាយរឿង video ready!');
    return {
      outputPath,
      fileName: path.basename(outputPath),
      durationSec: Math.round(totalDurationSec * 10) / 10,
      cueCount: cues.length,
      chapters,
      sizeBytes: fs.statSync(outputPath).size
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

/**
 * Export a Khmer សម្រាយរឿង video (either 1 full video or split cleanly into 3, 4, or 5 sequential parts).
 */
async function exportNovelRecapVideo(previewVideoPath, narrationScript, outputPath, options = {}) {
  if (!previewVideoPath || !fs.existsSync(previewVideoPath)) {
    throw new Error(`Preview video not found: ${previewVideoPath}`);
  }
  if (typeof options.synthesizeTts !== 'function') {
    throw new Error('TTS synthesizer function is required');
  }

  const requestedParts = Math.max(1, Math.min(5, Math.round(Number(options.partCount) || 1)));
  if (requestedParts <= 1) {
    return await renderSingleNovelPart(previewVideoPath, narrationScript, outputPath, options);
  }

  const media = await probeMediaInfo(previewVideoPath);
  const srcDur = Math.max(4, media.durationSec || 30);
  const groups = splitNarrationIntoBalancedParts(narrationScript, requestedParts);
  const totalParts = groups.length;
  const ext = path.extname(outputPath) || '.mp4';
  const stem = outputPath.slice(0, -ext.length);
  const baseBadge = (options.badge || 'សម្រាយរឿង').trim();
  const cleanSub = String(options.subtitle || '').replace(/\s*·.*$/, '').replace(/\s*[（(].*$/, '').trim().slice(0, 36);
  const baseCta = (options.cta || 'Follow ផេក The Donghua ដើម្បីមើលភាគបន្ត!').trim();
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  const parts = [];
  for (let i = 0; i < totalParts; i++) {
    const partIndex = i + 1;
    const partPath = `${stem}_Part${partIndex}of${totalParts}${ext}`;
    const khPart = `${toKhmerDigits(partIndex)}/${toKhmerDigits(totalParts)}`;
    const partOffset = totalParts > 1 ? ((srcDur * 0.75) * i) / (totalParts - 1) : 0;
    const res = await renderSingleNovelPart(previewVideoPath, groups[i], partPath, {
      ...options,
      videoStartOffsetSec: partOffset,
      questionCardText: i === 0 ? options.questionCardText : '',
      badge: `${baseBadge} · ${khPart}`,
      subtitle: `${cleanSub ? `${cleanSub} · ` : ''}PART ${partIndex}/${totalParts}`,
      cta: partIndex < totalParts ? `តភាគទី ${toKhmerDigits(partIndex + 1)} · ${baseCta}` : baseCta,
      onProgress: (p, msg) => onProgress(Math.round(((i + p / 100) / totalParts) * 100), `Part ${partIndex}/${totalParts}: ${msg}`)
    });
    parts.push({ partIndex, totalParts, ...res });
  }

  const totalDurationSec = Math.round(parts.reduce((s, p) => s + p.durationSec, 0) * 10) / 10;
  return {
    outputPath: parts[0].outputPath,
    fileName: parts[0].fileName,
    durationSec: totalDurationSec,
    cueCount: parts.reduce((s, p) => s + p.cueCount, 0),
    chapters: parts[0].chapters,
    sizeBytes: parts.reduce((s, p) => s + p.sizeBytes, 0),
    parts
  };
}

/**
 * Export a Khmer សម្រាយរឿង audio-only MP3 (no preview video upload required).
 * Supports single MP3 or split cleanly into 2-5 sequential MP3 parts.
 */
async function renderSingleNovelAudioPart(narrationScript, outputPath, options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel_recap_aud_'));
  try {
    const wavPath = path.join(tmpDir, 'narration.wav');
    const { cues, chapters, totalDurationSec } = await buildTimedNarrationTrack(
      narrationScript,
      options.synthesizeTts,
      wavPath,
      onProgress,
      options.narrationTempo
    );

    onProgress(78, 'Encoding Khmer narration MP3...');
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    await execFileAsync('ffmpeg', [
      '-y',
      '-i', wavPath,
      '-vn',
      '-c:a', 'libmp3lame',
      '-b:a', '192k',
      '-ar', '44100',
      '-ac', '2',
      outputPath
    ], { maxBuffer: 20 * 1024 * 1024 });

    onProgress(100, 'សម្រាយរឿង MP3 ready!');
    return {
      outputPath,
      fileName: path.basename(outputPath),
      durationSec: Math.round(totalDurationSec * 10) / 10,
      cueCount: cues.length,
      chapters,
      sizeBytes: fs.statSync(outputPath).size
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

async function exportNovelRecapAudio(narrationScript, outputPath, options = {}) {
  if (typeof options.synthesizeTts !== 'function') {
    throw new Error('TTS synthesizer function is required');
  }
  const requestedParts = Math.max(1, Math.min(5, Math.round(Number(options.partCount) || 1)));
  if (requestedParts <= 1) {
    return await renderSingleNovelAudioPart(narrationScript, outputPath, options);
  }

  const groups = splitNarrationIntoBalancedParts(narrationScript, requestedParts);
  const totalParts = groups.length;
  const ext = path.extname(outputPath) || '.mp3';
  const stem = outputPath.slice(0, -ext.length);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  const parts = [];
  for (let i = 0; i < totalParts; i++) {
    const partIndex = i + 1;
    const partPath = `${stem}_Part${partIndex}of${totalParts}${ext}`;
    const res = await renderSingleNovelAudioPart(groups[i], partPath, {
      ...options,
      onProgress: (p, msg) => onProgress(Math.round(((i + p / 100) / totalParts) * 100), `Part ${partIndex}/${totalParts}: ${msg}`)
    });
    parts.push({ partIndex, totalParts, ...res });
  }

  const totalDurationSec = Math.round(parts.reduce((s, p) => s + p.durationSec, 0) * 10) / 10;
  return {
    outputPath: parts[0].outputPath,
    fileName: parts[0].fileName,
    durationSec: totalDurationSec,
    cueCount: parts.reduce((s, p) => s + p.cueCount, 0),
    chapters: parts[0].chapters,
    sizeBytes: parts.reduce((s, p) => s + p.sizeBytes, 0),
    parts
  };
}

module.exports = {
  splitKhmerNarrationSentences,
  buildTimedNarrationTrack,
  formatMsToMmSs,
  exportNovelRecapVideo,
  exportNovelRecapAudio
};
