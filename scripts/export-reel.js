#!/usr/bin/env node
/**
 * Daily 9:16 Facebook Reels Exporter CLI for gemini-router
 *
 * Usage:
 *   npm run reel -- "<video.mp4>" --start 14:40 --duration 75 \
 *     --title "វ៉ាង លីន ប៉ះស្តេចបិសាច!" \
 *     --badge "រឿងគំនូរជីវចលចិន • ភាគ ១៧០" \
 *     --subtitle "RENEGADE IMMORTAL | WANG LIN" \
 *     --cta "Follow ផេក The Donghua ដើម្បីមើលភាគបន្ត!"
 *
 * Auto-split an episode into multiple daily Reels (e.g. 3 Reels):
 *   npm run reel -- "<video.mp4>" --parts 3 --duration 65 \
 *     --title "វ៉ាង លីន ប៉ះស្តេចបិសាច!" --badge "រឿងគំនូរជីវចលចិន • ភាគ ១៧០"
 */
const fs = require('fs');
const path = require('path');
const {
  exportVerticalReel,
  probeMediaInfo,
  parseTimestampToSeconds,
  formatSecondsToClock
} = require('../backend/src/engine/reelExporter');

function parseArgs(argv) {
  const opts = {
    input: '',
    output: '',
    start: '01:30',
    duration: 75,
    parts: 1,
    badge: 'រឿងគំនូរជីវចលចិន',
    title: 'ឈុតប្រយុទ្ធពិសេស!',
    subtitle: '',
    cta: 'Follow ផេក The Donghua ដើម្បីមើលភាគបន្ត!',
    pageName: 'The Donghua',
    hw: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--') && !opts.input) {
      opts.input = arg;
    } else if (arg === '--input' || arg === '-i') {
      opts.input = argv[++i] || '';
    } else if (arg === '--output' || arg === '-o') {
      opts.output = argv[++i] || '';
    } else if (arg === '--start' || arg === '-s') {
      opts.start = argv[++i] || '0';
    } else if (arg === '--duration' || arg === '-d') {
      opts.duration = Number(argv[++i]) || 75;
    } else if (arg === '--parts' || arg === '-p') {
      opts.parts = Math.max(1, Math.min(10, parseInt(argv[++i], 10) || 1));
    } else if (arg === '--badge') {
      opts.badge = argv[++i] ?? '';
    } else if (arg === '--title') {
      opts.title = argv[++i] ?? '';
    } else if (arg === '--subtitle') {
      opts.subtitle = argv[++i] ?? '';
    } else if (arg === '--cta') {
      opts.cta = argv[++i] ?? '';
    } else if (arg === '--page') {
      opts.pageName = argv[++i] || 'The Donghua';
    } else if (arg === '--hw') {
      opts.hw = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    }
  }
  return opts;
}

function printHelp() {
  console.log(`
🎬 gemini-router 9:16 Facebook Reels Exporter

Usage:
  npm run reel -- "<input-video.mp4>" [options]

Options:
  --start, -s <MM:SS>     Start timestamp (default: 01:30)
  --duration, -d <sec>    Reel length in seconds (default: 75)
  --parts, -p <N>         Auto-cut N evenly spaced Reels from one episode (default: 1)
  --badge "<text>"        Top crimson pill badge (Khmer/English)
  --title "<text>"        Main bold gold Khmer hook title
  --subtitle "<text>"     Secondary subtitle line right above video
  --cta "<text>"          Bottom call-to-action pill
  --output, -o <path>     Custom output path (defaults to data/outputs/)
  --hw                    Try macOS VideoToolbox hardware encoder first

Examples:
  npm run reel -- "2026-12-06 19.23.38.km.subtitled.mp4" \\
    --start 14:40 --duration 75 \\
    --badge "រឿងគំនូរជីវចលចិន • ភាគ ១៧០" \\
    --title "វ៉ាង លីន ប៉ះស្តេចបិសាច!" \\
    --subtitle "RENEGADE IMMORTAL | WANG LIN"

  npm run reel -- "2026-12-06 19.23.38.km.subtitled.mp4" --parts 3 --duration 65 \\
    --badge "រឿងគំនូរជីវចលចិន • ភាគ ១៧០" \\
    --title "វ៉ាង លីន ប៉ះស្តេចបិសាច!"
`);
}

(async () => {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  const inputPath = path.resolve(opts.input);
  if (!fs.existsSync(inputPath)) {
    console.error(`❌ Input video not found: ${inputPath}`);
    process.exit(1);
  }

  const rootDir = path.resolve(__dirname, '..');
  const outputsDir = path.join(rootDir, 'data', 'outputs');
  fs.mkdirSync(outputsDir, { recursive: true });

  const media = await probeMediaInfo(inputPath);
  const baseName = path
    .basename(inputPath, path.extname(inputPath))
    .replace(/\.km\.subtitled$/i, '')
    .replace(/[^a-zA-Z0-9_\-]/g, '_');

  const jobs = [];
  if (opts.parts > 1 && media.durationSec > 180) {
    // Skip ~95s Chinese copyright/intro and ~75s ending credits
    const usableStart = Math.min(95, Math.floor(media.durationSec * 0.1));
    const usableEnd = Math.max(usableStart + opts.duration, media.durationSec - 75 - opts.duration);
    const span = Math.max(0, usableEnd - usableStart);
    for (let k = 0; k < opts.parts; k++) {
      const startSec = opts.parts === 1 ? usableStart : Math.round(usableStart + (span * k) / (opts.parts - 1));
      const outPath = path.join(outputsDir, `${baseName}_Reel_Part${k + 1}_9x16.mp4`);
      jobs.push({
        part: k + 1,
        startSec,
        outPath,
        badge: opts.parts > 1 ? `${opts.badge} • ឈុតទី ${k + 1}` : opts.badge
      });
    }
  } else {
    const startSec = parseTimestampToSeconds(opts.start);
    const outPath = opts.output
      ? path.resolve(opts.output)
      : path.join(outputsDir, `${baseName}_Reel_${formatSecondsToClock(startSec).replace(/:/g, 'm')}s_9x16.mp4`);
    jobs.push({ part: 1, startSec, outPath, badge: opts.badge });
  }

  console.log(`🎬 Exporting ${jobs.length} vertical 9:16 Reel(s) from ${path.basename(inputPath)}...`);

  for (const job of jobs) {
    console.log(
      `\n▶ Part ${job.part}/${jobs.length}: start=${formatSecondsToClock(job.startSec)}, duration=${opts.duration}s`
    );
    const res = await exportVerticalReel(inputPath, job.outPath, {
      startSec: job.startSec,
      durationSec: opts.duration,
      badge: job.badge,
      title: opts.title,
      subtitle: opts.subtitle,
      cta: opts.cta,
      pageName: opts.pageName,
      useHardwareEncoder: opts.hw,
      onProgress: (pct, msg) => {
        process.stdout.write(`\r   [${String(pct).padStart(3)}%] ${msg.padEnd(42)}`);
      }
    });
    process.stdout.write('\n');
    const sizeMb = (res.sizeBytes / (1024 * 1024)).toFixed(1);
    console.log(`✅ Saved: ${res.outputPath} (${sizeMb} MB, ${res.durationSec}s)`);
    console.log('\n📋 Ready-to-copy Facebook Caption:\n----------------------------------------');
    console.log(res.caption);
    console.log('----------------------------------------');
  }
})().catch((err) => {
  console.error(`\n❌ Export failed: ${err.message}`);
  process.exit(1);
});
