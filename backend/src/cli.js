#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const { GeminiBrowserController } = require('./engine/geminiBrowser');
const { parseSubtitles, formatCuesToSrt } = require('./engine/subtitleParser');
const {
  getLanguageName,
  translateSubtitleCuesViaBrowser,
  processVideoTranslationJob
} = require('./engine/videoPipeline');

function printUsage() {
  console.log(`
🎬 Gemini Browser Movie & Subtitle Translator CLI (No API Key Required)

Usage:
  npm run translate -- <input-video-or-subtitle-file> [options]

Options:
  --lang <code>        Target language (default: km for Khmer ភាសាខ្មែរ)
  --batch <size>       Subtitle lines per Gemini message (default: 25)
  --audio              Force audio transcription & translation via Gemini Chat upload
  --chunk <seconds>    Audio chunk duration in seconds for video mode (default: 180)
  --context <text>     Optional movie description / character notes
  --out <path>         Custom output .srt path

Examples:
  npm run translate -- ./movie.mp4 --lang km
  npm run translate -- ./english_subs.srt --lang km --batch 30
  `);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  const inputFile = path.resolve(args[0]);
  if (!fs.existsSync(inputFile)) {
    console.error(`❌ Input file not found: ${inputFile}`);
    process.exit(1);
  }

  let targetLanguage = 'km';
  let batchSize = 25;
  let forceAudioMode = false;
  let audioChunkDurationSec = 150;
  let movieContext = '';
  let outputFile = '';

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--lang' && args[i + 1]) {
      targetLanguage = args[++i];
    } else if (arg === '--batch' && args[i + 1]) {
      batchSize = Number(args[++i]) || 25;
    } else if (arg === '--audio') {
      forceAudioMode = true;
    } else if (arg === '--chunk' && args[i + 1]) {
      audioChunkDurationSec = Number(args[++i]) || 150;
    } else if (arg === '--context' && args[i + 1]) {
      movieContext = args[++i];
    } else if (arg === '--out' && args[i + 1]) {
      outputFile = path.resolve(args[++i]);
    }
  }

  const ext = path.extname(inputFile).toLowerCase();
  const isVideo = ['.mp4', '.mkv', '.mov', '.webm', '.avi', '.m4v', '.mp3', '.wav', '.m4a'].includes(ext);

  if (!outputFile) {
    const dir = path.dirname(inputFile);
    const base = path.basename(inputFile, ext);
    outputFile = path.join(dir, `${base}.${targetLanguage}.srt`);
  }

  console.log(`🚀 Starting Gemini Browser Controller...`);
  console.log(`📂 Input File       : ${inputFile}`);
  console.log(`🌐 Target Language  : ${getLanguageName(targetLanguage)}`);
  console.log(`💾 Output Subtitle  : ${outputFile}`);

  const geminiBrowser = new GeminiBrowserController();
  await geminiBrowser.launchBrowser({ headless: false });

  let cues = [];
  if (isVideo) {
    const result = await processVideoTranslationJob(inputFile, geminiBrowser, {
      targetLanguage,
      movieContext,
      batchSize,
      forceAudioMode,
      audioChunkDurationSec,
      startFreshChat: true,
      onProgress: (prog) => {
        console.log(`[${prog.percent || 0}%] ${prog.message}`);
      }
    });
    cues = result.cues;
  } else {
    const raw = fs.readFileSync(inputFile, 'utf8');
    cues = parseSubtitles(raw);
    if (cues.length === 0) {
      console.error('❌ No subtitle cues found in input file.');
      process.exit(1);
    }
    await translateSubtitleCuesViaBrowser(cues, geminiBrowser, {
      targetLanguage,
      movieContext,
      batchSize,
      startFreshChat: true,
      onProgress: (prog) => {
        console.log(`[${prog.percent || 0}%] ${prog.message}`);
      }
    });
  }

  const srtContent = formatCuesToSrt(cues, { useTranslated: true, bilingual: false });
  fs.writeFileSync(outputFile, srtContent, 'utf8');
  console.log(`\n✅ Done! Translated ${cues.length} subtitle lines to: ${outputFile}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(`\n❌ Error: ${err.message}`);
  process.exit(1);
});

