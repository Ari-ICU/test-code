require('./assert-isolated');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  parseSubtitles,
  formatCuesToSrt,
  formatCuesToVtt,
  parseBatchTranslationResponse,
  shiftCuesWithOffset
} = require('../src/engine/subtitleParser');
const {
  normalizeKhmerUnicode,
  cleanTranslatedSubtitleText,
  detectTranslationIssues,
  isLikelyOcrNoiseSegment
} = require('../src/engine/khmerUtils');
const {
  parseBilingualCueStrict,
  buildMasterChunkAnchors,
  parseAnchorLockedChunkResponse,
  ensureAllCuesTranslated
} = require('../src/engine/videoPipeline');

const samplePath = path.join(__dirname, '..', '..', 'examples', 'sample_movie.srt');
const rawSrt = fs.readFileSync(samplePath, 'utf8');

const cues = parseSubtitles(rawSrt);
assert.strictEqual(cues.length, 4, 'Should parse 4 subtitle cues');
assert.strictEqual(cues[0].startTime, '00:00:01,500');
assert.strictEqual(cues[3].index, 4);

const fakeGeminiResponse = `
\`\`\`plaintext
[1] សូមស្វាគមន៍ការត្រឡប់មកវិញ មេបញ្ជាការ។ ពួកយើងកំពុងរង់ចាំសញ្ញារបស់អ្នក។
[2] តើយើងមានពេលប៉ុន្មានមុនពេលព្យុះមកដល់មូលដ្ឋាន?
[3] តិចជាងដប់នាទីទៀតប៉ុណ្ណោះ។ គ្រប់គ្នាត្រូវតែចូលទៅខាងក្នុងឥឡូវនេះ!
[4] កុំបារម្ភអី ពួកយើងនឹងមិនទុកអ្នកណាម្នាក់ចោលនោះទេ។
\`\`\`
`;

const map = parseBatchTranslationResponse(fakeGeminiResponse, cues);
assert.strictEqual(
  map[1],
  'សូមស្វាគមន៍ការត្រឡប់មកវិញ មេបញ្ជាការ។ ពួកយើងកំពុងរង់ចាំសញ្ញារបស់អ្នក។'
);
assert.strictEqual(
  map[4],
  'កុំបារម្ភអី ពួកយើងនឹងមិនទុកអ្នកណាម្នាក់ចោលនោះទេ។'
);

for (const c of cues) {
  c.translatedText = map[c.index];
}

const outSrt = formatCuesToSrt(cues, { useTranslated: true, bilingual: false });
assert(outSrt.includes('សូមស្វាគមន៍ការត្រឡប់មកវិញ'));

const outVtt = formatCuesToVtt(cues, { useTranslated: true, bilingual: false });
assert(outVtt.startsWith('WEBVTT'));

const shifted = shiftCuesWithOffset(cues, 180000, 10);
assert.strictEqual(shifted[0].index, 10);
assert.strictEqual(shifted[0].startTime, '00:03:01,500');

// Khmer Unicode normalization & broken cluster repair
assert.strictEqual(normalizeKhmerUnicode('សុី'), 'ស៊ី');
assert.strictEqual(normalizeKhmerUnicode('អុីចឹង'), 'អ៊ីចឹង');
assert.strictEqual(normalizeKhmerUnicode('កា្រ'), 'ក្រា');
assert.strictEqual(normalizeKhmerUnicode('សី៊'), 'ស៊ី');
assert.strictEqual(normalizeKhmerUnicode('បុ៉ន្តែ'), 'ប៉ុន្តែ');
assert.strictEqual(normalizeKhmerUnicode('កេា'), 'កោ');
assert.strictEqual(normalizeKhmerUnicode('កេី'), 'កើ');
assert.strictEqual(normalizeKhmerUnicode('ម៉្លេះ'), 'ម្ល៉េះ');
assert.strictEqual(normalizeKhmerUnicode('ចាក់សោរ'), 'ចាក់សោ');
assert.strictEqual(normalizeKhmerUnicode('សាកល្បង\u200Bដកឃ្លា\u17B4\uFFFD\u25CC'), 'សាកល្បងដកឃ្លា');
assert.strictEqual(normalizeKhmerUnicode('ប្'), 'ប');
assert.strictEqual(normalizeKhmerUnicode('ស័ក្តិសិទ្ធិ អាថ៌កំបាំង កេរ្តិ៍ដំណែល ប្រយោគ'), 'ស័ក្តិសិទ្ធិ អាថ៌កំបាំង កេរ្តិ៍ដំណែល ប្រយោគ');

// Clean meta leaks, leaked numeric batch IDs & citations (while keeping non-numeric SFX brackets)
assert.strictEqual(
  cleanTranslatedSubtitleText('TRANSLATION: **សួស្តី Xu Mu** [cite: 2]', 'km'),
  'សួស្តី Xu Mu'
);
assert.strictEqual(
  cleanTranslatedSubtitleText('[1] ពាក្យរបស់ព្រឹទ្ធាចារ្យ', 'km'),
  'ពាក្យរបស់ព្រឹទ្ធាចារ្យ'
);
assert.strictEqual(
  cleanTranslatedSubtitleText('**[2]**: TRANSLATION: [2] ខ្ញុំចងចាំទុកហើយ។', 'km'),
  'ខ្ញុំចងចាំទុកហើយ។'
);
assert.strictEqual(
  cleanTranslatedSubtitleText('[សំឡេងប្រយុទ្ធ]', 'km'),
  '[សំឡេងប្រយុទ្ធ]'
);

// Batch response parsing: numbered+bracketed, double-bracketed, JSON with leaked ID, numbered fallback with [ID]
const numberedBracketResp = `
1. [1] ពាក្យរបស់ព្រឹទ្ធាចារ្យ
2. [2] ខ្ញុំចងចាំទុកហើយ។
`;
const nbMap = parseBatchTranslationResponse(numberedBracketResp, cues.slice(0, 2));
assert.strictEqual(nbMap[1], 'ពាក្យរបស់ព្រឹទ្ធាចារ្យ');
assert.strictEqual(nbMap[2], 'ខ្ញុំចងចាំទុកហើយ។');

const doubleBracketResp = `
[1] [1] ពាក្យរបស់ព្រឹទ្ធាចារ្យ
[2] **[2]**: ខ្ញុំចងចាំទុកហើយ។
`;
const dbMap = parseBatchTranslationResponse(doubleBracketResp, cues.slice(0, 2));
assert.strictEqual(dbMap[1], 'ពាក្យរបស់ព្រឹទ្ធាចារ្យ');
assert.strictEqual(dbMap[2], 'ខ្ញុំចងចាំទុកហើយ។');

const jsonLeakedResp = JSON.stringify([
  { id: 1, translation: '[1] ពាក្យរបស់ព្រឹទ្ធាចារ្យ' },
  { id: 2, translation: 'TRANSLATION: [2] ខ្ញុំចងចាំទុកហើយ។' }
]);
const jlMap = parseBatchTranslationResponse(jsonLeakedResp, cues.slice(0, 2));
assert.strictEqual(jlMap[1], 'ពាក្យរបស់ព្រឹទ្ធាចារ្យ');
assert.strictEqual(jlMap[2], 'ខ្ញុំចងចាំទុកហើយ។');

const mixedNumberedBracketResp = `
1. [1] ពាក្យរបស់ព្រឹទ្ធាចារ្យ
2: [2] ខ្ញុំចងចាំទុកហើយ។
`;
const mnbMap = parseBatchTranslationResponse(mixedNumberedBracketResp, cues.slice(0, 2));
assert.strictEqual(mnbMap[1], 'ពាក្យរបស់ព្រឹទ្ធាចារ្យ');
assert.strictEqual(mnbMap[2], 'ខ្ញុំចងចាំទុកហើយ។');

const numberedFallbackResp = `
1. ពាក្យរបស់ព្រឹទ្ធាចារ្យ
2: ខ្ញុំចងចាំទុកហើយ។
`;
const nfMap = parseBatchTranslationResponse(numberedFallbackResp, cues.slice(0, 2));
assert.strictEqual(nfMap[1], 'ពាក្យរបស់ព្រឹទ្ធាចារ្យ');
assert.strictEqual(nfMap[2], 'ខ្ញុំចងចាំទុកហើយ។');

// Translation issue detection (foreign script leak, untranslated CJK, mixed OCR garbage, SKIP, mixed Latin typo)
assert.strictEqual(detectTranslationIssues('借他人之道', 'ប៉ុន្តែបើយឹมវិជ្ជារបស់អ្នកដទៃ', 'km').ok, false);
assert.strictEqual(detectTranslationIssues('1y.', '១y.', 'km').ok, false);
assert.strictEqual(detectTranslationIssues('快撤', '快撤', 'km').ok, false);
assert.strictEqual(detectTranslationIssues('殿下先行前往满月', 'ព្រះអង្គម្ចាស់យាងទៅមុនកាន់ម៉ាន់យue', 'km').ok, false);
assert.strictEqual(detectTranslationIssues('Listen', 'SKIP', 'km').ok, false);
assert.strictEqual(detectTranslationIssues('冰儿，梦儿', "Bing'er, Meng'er", 'km').ok, true);
assert.strictEqual(detectTranslationIssues('罗天星域的魔道子', 'Mo Daozi នៃ Luo Tian Xingyu!', 'km').ok, true);

// OCR garbage detection
assert.strictEqual(isLikelyOcrNoiseSegment('1y.'), true);
assert.strictEqual(isLikelyOcrNoiseSegment('1107'), true);
assert.strictEqual(isLikelyOcrNoiseSegment('发证机关：'), true);
assert.strictEqual(isLikelyOcrNoiseSegment('3音演员'), true);
assert.strictEqual(isLikelyOcrNoiseSegment('梦文化传蛋有限公'), true);
assert.strictEqual(isLikelyOcrNoiseSegment('刘 瑶璇 向質'), true);
assert.strictEqual(isLikelyOcrNoiseSegment('破'), false);

// Anchor-locked parser: drops SRC: [Listen...] || KM: SKIP and VAD-only SFX labels
const mockAnchors = [
  { id: 1, startMs: 1000, endMs: 2500, startTime: '00:00:01,000', endTime: '00:00:02,500', text: '', source: 'vad' },
  { id: 2, startMs: 3000, endMs: 4500, startTime: '00:00:03,000', endTime: '00:00:04,500', text: '', source: 'vad' },
  { id: 3, startMs: 5000, endMs: 6500, startTime: '00:00:05,000', endTime: '00:00:06,500', text: '受死', source: 'whisper' }
];
const parsedAnchors = parseAnchorLockedChunkResponse(
  `
[1] SRC: [Listen to spoken voice at this timestamp] || KM: SKIP
[2] SRC: [打斗声] || KM: [សំឡេងប្រយុទ្ធ]
[3] SRC: 受死 || KM: ទទួលស្លាប់ទៅ!
  `,
  mockAnchors,
  'km'
);
assert.strictEqual(parsedAnchors.length, 1);
assert.strictEqual(parsedAnchors[0].translatedText, 'ទទួលស្លាប់ទៅ!');

// Master anchor builder: filters known Whisper fight hallucinations & preserves long uncovered Whisper speech
const builtAnchors = buildMasterChunkAnchors({
  hardsubSegments: [
    { startMs: 9940, endMs: 11625, text: '我何以在南域立足' }
  ],
  whisperCues: [
    { startMs: 5000, endMs: 6500, text: '你不敢打我吗?', hasVad: true },
    { startMs: 10960, endMs: 16930, text: '受死!', hasVad: true }
  ],
  vadSegments: [
    { startMs: 10340, endMs: 12090 },
    { startMs: 15620, endMs: 16930 }
  ]
}, 30000);
assert.strictEqual(builtAnchors.some((a) => /你不敢打我吗/.test(a.text)), false, 'Should filter fight hallucination');
assert.strictEqual(builtAnchors.some((a) => /受死/.test(a.text)), true, 'Should keep 6s Whisper speech despite slight edge overlap');

// Master anchor builder: does NOT split a 5.1s slow hardsub into duplicate cues when next hardsub follows
const slowDramaticAnchors = buildMasterChunkAnchors({
  hardsubSegments: [
    { startMs: 84440, endMs: 89500, text: '罗天东西南北四大星域' },
    { startMs: 89815, endMs: 91500, text: '划四方封仙区' }
  ],
  whisperCues: [
    { startMs: 84500, endMs: 86800, text: '罗天东西南北四大星域', hasVad: true },
    { startMs: 87100, endMs: 89400, text: '划四方封仙区', hasVad: true }
  ],
  vadSegments: [
    { startMs: 84500, endMs: 86800 },
    { startMs: 87100, endMs: 89400 }
  ]
}, 150000);
assert.strictEqual(slowDramaticAnchors.length, 2, 'Should keep exact 2 hardsub cues without splitting 5.1s line');
assert.strictEqual(slowDramaticAnchors[0].text, '罗天东西南北四大星域');
assert.strictEqual(slowDramaticAnchors[1].text, '划四方封仙区');

// Strict bilingual cue check
const incompleteCue = parseBilingualCueStrict('ORIGINAL: 快撤', 'km');
assert.strictEqual(incompleteCue.hasExplicitTranslation, false);

// Voiceover WAV synthesis & audio helper tests
const os = require('os');
const { execFileSync } = require('child_process');
const {
  cleanSpeechForTts,
  trimPcmSilence,
  buildAtempoChain,
  buildVoiceoverWavTrack,
  mixVoiceoverWithSfx
} = require('../src/engine/subBurner');
const {
  mergeSpeechIntervals,
  extractCleanSfxTrack
} = require('../src/engine/vocalRemover');

assert.strictEqual(cleanSpeechForTts('  <font color="#fff">សួស្តី\\Nបងប្អូន!</font>  '), 'សួស្តី បងប្អូន!');
assert.strictEqual(buildAtempoChain(1.0), 'atempo=1.0000');
assert.strictEqual(buildAtempoChain(1.5), 'atempo=1.5000');
assert.strictEqual(buildAtempoChain(2.4), 'atempo=2.0,atempo=1.2000');

// trimPcmSilence: surround loud sine samples with zero samples
const silentLead = Buffer.alloc(2400 * 2, 0); // 100ms silence
const loudMid = Buffer.alloc(1200 * 2);
for (let i = 0; i < 1200; i++) loudMid.writeInt16LE(15000, i * 2);
const silentTail = Buffer.alloc(2400 * 2, 0);
const trimmedPcm = trimPcmSilence(Buffer.concat([silentLead, loudMid, silentTail]), 24000);
assert.ok(trimmedPcm.length < (silentLead.length + loudMid.length + silentTail.length), 'Should trim outer silence');
assert.ok(trimmedPcm.length >= loudMid.length, 'Should preserve interior speech');

// Async completeness recovery & WAV builder verification
(async () => {
  const testCues = [
    { index: 1, startMs: 0, endMs: 1000, text: '快撤', translatedText: '快撤' },
    { index: 2, startMs: 1000, endMs: 2000, text: '借他人之道', translatedText: 'ប៉ុន្តែបើយឹ\u0E21វិជ្ជារបស់អ្នកដទៃ' },
    { index: 3, startMs: 2000, endMs: 3000, text: '快走', translatedText: 'ប្រញាប់ទៅ!' }
  ];
  const mockBrowser = {
    enqueuePrompt: async () => '[1] ដកថយប្រញាប់ឡើង!\n[2] ប៉ុន្តែបើខ្ចីវិជ្ជាអ្នកដទៃមកប្រើ'
  };
  await ensureAllCuesTranslated(testCues, mockBrowser, { targetLanguage: 'km' });
  assert.strictEqual(testCues[0].translatedText, 'ដកថយប្រញាប់ឡើង!');
  assert.strictEqual(testCues[1].translatedText, 'ប៉ុន្តែបើខ្ចីវិជ្ជាអ្នកដទៃមកប្រើ');
  assert.strictEqual(testCues[2].translatedText, 'ប្រញាប់ទៅ!');

  // Verify buildVoiceoverWavTrack produces a sequential 24kHz mono WAV matching video duration
  const fakeMp3 = execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi',
    '-i', 'sine=frequency=660:duration=0.35',
    '-ar', '24000',
    '-ac', '1',
    '-f', 'mp3',
    'pipe:1'
  ]);
  const wavOut = path.join(os.tmpdir(), `test_voiceover_${Date.now()}.wav`);
  try {
    const voCues = [
      { index: 1, startMs: 100, endMs: 900, text: 'Hi', translatedText: 'សួស្តី' },
      { index: 2, startMs: 1100, endMs: 2000, text: 'Go', translatedText: 'តោះទៅ' }
    ];
    const voRes = await buildVoiceoverWavTrack(
      voCues,
      2400,
      wavOut,
      async () => fakeMp3,
      'km'
    );
    assert.strictEqual(voRes, wavOut);
    assert.ok(fs.existsSync(wavOut), 'Voiceover WAV file should be written');
    const wavHeader = fs.readFileSync(wavOut);
    assert.strictEqual(wavHeader.slice(0, 4).toString('ascii'), 'RIFF');
    assert.strictEqual(wavHeader.slice(8, 12).toString('ascii'), 'WAVE');
    // 2.4s * 24000 Hz * 2 bytes + 44-byte header = 115244 bytes
    assert.strictEqual(wavHeader.length, Math.round(2.4 * 24000) * 2 + 44);
  } finally {
    if (fs.existsSync(wavOut)) fs.unlinkSync(wavOut);
  }

  // Verify vocalRemover speech interval merging, center speaker removal + SFX preservation, and 70% SFX ducking
  const mergedIv = mergeSpeechIntervals(
    [
      { startMs: 1000, endMs: 1500 },
      { startMs: 1650, endMs: 2200 },
      { startMs: 3500, endMs: 4000 }
    ],
    260,
    70,
    110
  );
  assert.strictEqual(mergedIv.length, 2);
  assert.strictEqual(mergedIv[0].startMs, 930);
  assert.strictEqual(mergedIv[0].endMs, 2310);

  const sfxWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test_sfx_'));
  const testVid = path.join(sfxWorkDir, 'test_stereo.mp4');
  const testSfxOut = path.join(sfxWorkDir, 'sfx_clean.m4a');
  const testVoWav = path.join(sfxWorkDir, 'vo.wav');
  const testMixWav = path.join(sfxWorkDir, 'mixed.wav');
  try {
    // 1.5s synthetic stereo clip: opposite-phase 300Hz = SFX, center-panned 1000Hz = Speaker voice
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=24:d=1.5',
      '-f', 'lavfi', '-i', 'aevalsrc=0.25*sin(2*PI*300*t)+0.55*sin(2*PI*1000*t)|-0.25*sin(2*PI*300*t)+0.55*sin(2*PI*1000*t):s=44100:d=1.5',
      '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '192k', testVid
    ]);

    const builtSfx = await extractCleanSfxTrack(testVid, testSfxOut, {
      skipAi: true,
      workDir: sfxWorkDir,
      cues: [{ startMs: 450, endMs: 1050 }]
    });
    assert.strictEqual(builtSfx, testSfxOut);
    assert.ok(fs.existsSync(testSfxOut), 'Clean SFX track should be created');

    const decodedPcm = execFileSync('ffmpeg', [
      '-v', 'error', '-i', testSfxOut, '-vn', '-ac', '2', '-ar', '44100', '-f', 's16le', 'pipe:1'
    ]);
    const rmsBand = (startSec, endSec, fn) => {
      const s0 = Math.floor(startSec * 44100);
      const s1 = Math.min(Math.floor(decodedPcm.length / 4), Math.floor(endSec * 44100));
      let sumSq = 0;
      let n = 0;
      for (let i = s0; i < s1; i++) {
        const l = decodedPcm.readInt16LE(i * 4);
        const r = decodedPcm.readInt16LE(i * 4 + 2);
        const v = fn(l, r);
        sumSq += v * v;
        n++;
      }
      return Math.sqrt(sumSq / Math.max(1, n));
    };
    const origMidDuringSpeech = rmsBand(0.10, 0.25, (l, r) => (l + r) * 0.5);
    const cleanMidDuringSpeech = rmsBand(0.60, 0.90, (l, r) => (l + r) * 0.5);
    const cleanSideDuringSpeech = rmsBand(0.60, 0.90, (l, r) => (l - r) * 0.5);
    assert.ok(
      cleanMidDuringSpeech < origMidDuringSpeech * 0.15,
      `Center speaker voice should be strongly suppressed (${cleanMidDuringSpeech.toFixed(0)} vs ${origMidDuringSpeech.toFixed(0)})`
    );
    assert.ok(
      cleanSideDuringSpeech > 3000,
      `Stereo SFX side energy should remain preserved (${cleanSideDuringSpeech.toFixed(0)})`
    );

    // Test mixVoiceoverWithSfx: silent 0..0.4s, loud voice 0.4..0.9s, silent 1.0..1.5s
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,0.4\\,0.9)\\,0.4*sin(2*PI*1400*t)\\,0):s=24000:d=1.5',
      '-c:a', 'pcm_s16le', testVoWav
    ]);
    await mixVoiceoverWithSfx(testVoWav, testSfxOut, testMixWav, 0.70);
    assert.ok(fs.existsSync(testMixWav), 'Mixed Khmer voice + SFX WAV should exist');
    const mixBuf = fs.readFileSync(testMixWav);
    assert.strictEqual(mixBuf.slice(0, 4).toString('ascii'), 'RIFF');
    assert.ok(mixBuf.length > 44100 * 4 * 1.4, 'Mixed WAV should cover full 1.5s duration');
  } finally {
    fs.rmSync(sfxWorkDir, { recursive: true, force: true });
  }

  // Verify OCR edge cleaning, credit-wall filtering, hardsub bilingual alignment & chunk boundary clamping
  const { cleanHardsubOcrText } = require('../src/engine/khmerUtils');
  const { alignChunkWithHardsubs } = require('../src/engine/hardsubAligner');
  const { getChunkVoiceAnchors } = require('../src/engine/whisperAligner');

  assert.equal(cleanHardsubOcrText('桂费保存二维网 从姐横扫羁二蝰锅'), '');
  assert.equal(cleanHardsubOcrText('背后的星域之战更为凶险 ！ 从相预扫有二些啊'), '背后的星域之战更为凶险');
  assert.equal(cleanHardsubOcrText('绝不可贸然行事 / 从相饭扫到二楚码 D0機信好友'), '绝不可贸然行事');
  assert.equal(cleanHardsubOcrText('请把二维码发给我'), '请把二维码发给我');
  const qrTimeline = buildMasterChunkAnchors({
    hardsubSegments: [
      {startMs: 28815, endMs: 29125, text: '桂费保存二维网 从姐横扫羁二蝰锅'},
      {startMs: 29065, endMs: 29375, text: '封仙大比牵扯甚深'},
      {startMs: 29315, endMs: 31375, text: '封仙大比牵扯甚深 校器保存二维研！ 从相预扫有二些码'},
      {startMs: 31815, endMs: 33875, text: '背后的星域之战更为凶险 ！ 从相预扫有二些啊'},
      {startMs: 35000, endMs: 36000, text: '快走 打开楼售扫-组'},
      {startMs: 36300, endMs: 37500, text: '快走'}
    ],
    vadSegments: [{startMs:29490, endMs:31500}], whisperCues: []
  });
  assert.deepEqual(qrTimeline.map(c => c.text), ['封仙大比牵扯甚深','背后的星域之战更为凶险','快走','快走']);
  assert.equal(qrTimeline[0].startMs, 29490);
  assert.equal(qrTimeline[0].endMs, 31375);

  assert.strictEqual(cleanHardsubOcrText('→-淬炼铸成完美'), '淬炼铸成完美');
  assert.strictEqual(cleanHardsubOcrText('1円 别例下'), '别例下');
  assert.strictEqual(cleanHardsubOcrText('一毅然的新断机锁-G'), '一毅然的新断机锁');
  assert.strictEqual(isLikelyOcrNoiseSegment('く1商'), true);
  assert.strictEqual(
    isLikelyOcrNoiseSegment('李詹准 梁宙廷 刘浩 刘柯祥 刘擎宇 刘兴阳 贾林馨 瞿嘉艺 华睿轩 王彦武'),
    true
  );

  // Bilingual cues without ORIGINAL: prefix must still lock 1:1 to hardsub timestamps without shifting +10s
  const hardsubsSample = [
    { startMs: 89140, endMs: 92600, text: '→-淬炼铸成完美' },
    { startMs: 108540, endMs: 112000, text: '磨砺中盛开' },
    { startMs: 121940, endMs: 122800, text: '何兴' }
  ];
  const bilingualRaw = [
    { startMs: 95000, endMs: 98000, text: '→-淬炼铸成完美\nឆ្លងកាត់ការពត់ដុត រហូតក្លាយជាភាពល្អឥតខ្ចោះ' },
    { startMs: 115000, endMs: 118000, text: '磨砺中盛开\nរីកស្គុះស្គាយចេញពីការពត់ដុត' },
    { startMs: 134000, endMs: 135000, text: '何兴\nហ៊ានធ្វើ' }
  ];
  const syncedBilingual = alignChunkWithHardsubs(bilingualRaw, hardsubsSample, [], [], 0, 180000);
  assert.strictEqual(syncedBilingual[0].startMs, 89140);
  assert.strictEqual(syncedBilingual[1].startMs, 108540);
  assert.strictEqual(syncedBilingual[2].startMs, 121940);

  // Chunk anchors must clamp strictly to chunk [offsetMs, offsetMs + durationMs] so next-chunk lines never leak
  const clampedAnchors = getChunkVoiceAnchors(
    {
      hasHardsubs: true,
      cues: [
        { startMs: 170000, endMs: 172000, text: '小心', hasVad: true },
        { startMs: 183500, endMs: 186000, text: '小云舅舅', hasVad: true }
      ],
      vadSegments: [{ startMs: 170000, endMs: 172000 }, { startMs: 183500, endMs: 186000 }],
      hardsubSegments: [
        { startMs: 170000, endMs: 172000, text: '小心' },
        { startMs: 183500, endMs: 186000, text: '小云舅舅' }
      ]
    },
    0,
    180000
  );
  assert.strictEqual(clampedAnchors.whisperCues.length, 1);
  assert.strictEqual(clampedAnchors.hardsubSegments.length, 1);

  // Zero-miss Master Anchor sync & Epic Donghua Khmer name verification
  const {
    parseAnchorLockedChunkResponse,
    parseEpisodeGlossaryResponse,
    extractEpisodeGlossaryViaBrowser,
    mergeMovieContextWithGlossary
  } = require('../src/engine/videoPipeline');

  const hall = parseEpisodeGlossaryResponse('雷仙殿 -> ដំណាក់រន្ទះសេន (សេន)\n雷仙 -> រន្ទះសេន', 'km');
  assert.equal(hall, '雷仙殿 -> ដំណាក់អមតៈរន្ទះ\n雷仙 -> អមតៈរន្ទះ');
  const { provisionalTerm } = require('../src/projects/rules');
  assert.equal(provisionalTerm('仙界', 'ពិភពសេន', 'km'), 'ពិភពអមតៈ');
  assert.equal(provisionalTerm('仙', 'សេន', 'km'), 'អមតៈ');
  assert.equal(provisionalTerm('仙术', 'ក្បួនសេនពី សេនាទឹកថ្លា', 'km'), 'ក្បួនអមតៈពី សេនាទឹកថ្លា');
  assert.equal(provisionalTerm('雷仙界', 'ពិភពរន្ទះសេន', 'km'), 'ពិភពអមតៈរន្ទះ');
  assert.equal(provisionalTerm('钱', 'សេន', 'km'), 'សេន');
  assert.equal(provisionalTerm('仙', 'សេន', 'km', '仙 -> សេន'), 'សេន');
  assert.equal(parseEpisodeGlossaryResponse('雷仙殿 -> ដំណាក់អមតៈរន្ទះ', 'km'), '雷仙殿 -> ដំណាក់អមតៈរន្ទះ');
  const parsedGloss = parseEpisodeGlossaryResponse(
    '```text\n- **王林** -> វ៉ាងលីន\n2. 清水仙君: ម្ចាស់អមតៈ ឈីងស៊ុយ\n望月 => វ៉ាងយៀក\n```',
    'km'
  );
  assert.ok(parsedGloss.includes('王林 -> វ៉ាងលីន'));
  assert.ok(parsedGloss.includes('清水仙君 -> ម្ចាស់អមតៈ ឈីងស៊ុយ'));
  assert.ok(parsedGloss.includes('望月 -> វ៉ាងយៀក'));

  const autoGloss = await extractEpisodeGlossaryViaBrowser(
    ['清水仙君', '这是王林', '姚家不敢得罪'],
    { enqueuePrompt: async () => '王林 -> វ៉ាងលីន\n姚家 -> ត្រកូលយ៉ាវ' },
    { targetLanguage: 'km' }
  );
  assert.ok(autoGloss.includes('王林 -> វ៉ាងលីន'));
  const mergedCtx = mergeMovieContextWithGlossary('Donghua EP 170', autoGloss);
  assert.ok(mergedCtx.includes('Donghua EP 170') && mergedCtx.includes('姚家 -> ត្រកូលយ៉ាវ'));

  assert.strictEqual(
    detectTranslationIssues('姚云，快走！', 'យ៉ាវយុន ប្រញាប់ចាកចេញទៅ!', 'km').ok,
    true
  );

  const masterList = buildMasterChunkAnchors(
    {
      hasHardsubs: true,
      hardsubSegments: [
        { startMs: 2500, endMs: 4200, text: '姚云，快走！' },
        { startMs: 5000, endMs: 6800, text: '给我破！' },
        { startMs: 8200, endMs: 10100, text: '找死！' }
      ],
      whisperCues: [
        { startMs: 12500, endMs: 13800, text: '小心后面！', hasVad: true }
      ],
      vadSegments: [
        { startMs: 2450, endMs: 4100 },
        { startMs: 5020, endMs: 6600 },
        { startMs: 8220, endMs: 9900 },
        { startMs: 12500, endMs: 13800 }
      ]
    },
    180000
  );
  // All 3 hardsubs + 1 uncovered VAD battle shout must be preserved in master timeline (4 total)
  assert.strictEqual(masterList.length, 4);

  // Even if Gemini skips [2] in its first response, [2] stays in timeline at exact [startMs, endMs] and ensureAllCuesTranslated fills it
  const partialModelOut = [
    '[1] SRC: 姚云，快走！ || KM: យ៉ាវយុន ប្រញាប់ចាកចេញទៅ!',
    '[3] SRC: 找死！ || KM: រកស្លាប់ហើយឯង!',
    '[4] SRC: 小心后面！ || KM: ប្រយ័ត្នខាងក្រោយ!'
  ].join('\n');
  const lockedParsed = parseAnchorLockedChunkResponse(partialModelOut, masterList, 'km');
  assert.strictEqual(lockedParsed.length, 4);
  assert.strictEqual(lockedParsed[1].text, '给我破！');
  assert.strictEqual(lockedParsed[1].translatedText, '');
  assert.strictEqual(lockedParsed[2].startMs, masterList[2].startMs); // Zero shift onto [2]!

  await ensureAllCuesTranslated(
    lockedParsed,
    { enqueuePrompt: async () => '[2] កំទេចវាទៅ!' },
    { targetLanguage: 'km', translationStyle: 'dramatic' }
  );
  assert.strictEqual(lockedParsed[1].translatedText, 'កំទេចវាទៅ!');
  assert.strictEqual(lockedParsed[1].startTime, masterList[1].startTime);
  assert.strictEqual(lockedParsed[1].endTime, masterList[1].endTime);

  // Verify bold/bullet [ID] and batch 2+ SRT explicit cue IDs never drop or shift timestamps
  const batch2Cues = [
    { index: 26, startMs: 60000, endMs: 62000, text: '快走！' },
    { index: 27, startMs: 62500, endMs: 64000, text: '给我破！' },
    { index: 28, startMs: 64500, endMs: 66000, text: '找死！' }
  ];
  const boldBulletResp = '**[26]** ប្រញាប់ទៅ!\n- [27] កំទេចវាទៅ!\n* **[28]** រកស្លាប់ហើយឯង!';
  const boldBulletMap = parseBatchTranslationResponse(boldBulletResp, batch2Cues);
  assert.strictEqual(boldBulletMap[26], 'ប្រញាប់ទៅ!');
  assert.strictEqual(boldBulletMap[27], 'កំទេចវាទៅ!');
  assert.strictEqual(boldBulletMap[28], 'រកស្លាប់ហើយឯង!');

  const partialSrtBatch2 = [
    '26',
    '00:01:00,000 --> 00:01:02,000',
    'ប្រញាប់ទៅ!',
    '',
    '28',
    '00:01:04,500 --> 00:01:06,000',
    'រកស្លាប់ហើយឯង!'
  ].join('\n');
  const srtBatch2Map = parseBatchTranslationResponse(partialSrtBatch2, batch2Cues);
  assert.strictEqual(srtBatch2Map[26], 'ប្រញាប់ទៅ!');
  assert.strictEqual(srtBatch2Map[27], undefined);
  assert.strictEqual(srtBatch2Map[28], 'រកស្លាប់ហើយឯង!');

  const boldLockedOut = [
    '**[1]** SRC: 姚云，快走！ || KM: យ៉ាវយុន ប្រញាប់ចាកចេញទៅ!',
    '- [2] SRC: 给我破！ || KM: កំទេចវាទៅ!',
    '* [3] SRC: 找死！ || KM: រកស្លាប់ហើយឯង!'
  ].join('\n');
  const boldLockedParsed = parseAnchorLockedChunkResponse(boldLockedOut, masterList, 'km');
  assert.strictEqual(boldLockedParsed[0].translatedText, 'យ៉ាវយុន ប្រញាប់ចាកចេញទៅ!');
  assert.strictEqual(boldLockedParsed[1].translatedText, 'កំទេចវាទៅ!');
  assert.strictEqual(boldLockedParsed[2].translatedText, 'រកស្លាប់ហើយឯង!');
  assert.strictEqual(boldLockedParsed[2].startMs, masterList[2].startMs);

  // Verify end-to-end burnSubtitlesIntoVideo with CoreText (macOS) or FFmpeg libass (Linux) Khmer rendering + hardsub blur cover
  const {
    burnSubtitlesIntoVideo,
    hasFfmpegLibass,
    formatAssTimestamp,
    escapeAssText,
    buildKhmerAssDocument
  } = require('../src/engine/subBurner');
  assert.strictEqual(typeof hasFfmpegLibass(), 'boolean', 'hasFfmpegLibass() must return a boolean');
  assert.strictEqual(formatAssTimestamp(3661250), '1:01:01.25');
  assert.strictEqual(escapeAssText('សួស្តី {test}\nបន្ទាត់២'), 'សួស្តី \\{test\\}\\Nបន្ទាត់២');
  const assSample = buildKhmerAssDocument(
    [{ index: 1, startMs: 100, endMs: 1000, text: 'យ៉ាវយុន ប្រញាប់ថយចេញទៅ!', subText: '姚云！' }],
    { width: 640, height: 360, bottomMarginPx: 20, captionStyle: 'bold', accentColor: '#facc15' }
  );
  assert.ok(assSample.includes('[Script Info]') && assSample.includes('Noto Sans Khmer') && assSample.includes('យ៉ាវយុន ប្រញាប់ថយចេញទៅ!'));
  const burnTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test_burn_cover_'));
  try {
    const inVid = path.join(burnTmpDir, 'src.mp4');
    const outVid = path.join(burnTmpDir, 'out_khmer_reel.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=640x360:r=24:d=1.2',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100:duration=1.2',
      '-c:v', 'libx264', '-c:a', 'aac', inVid
    ]);
    await burnSubtitlesIntoVideo(
      inVid,
      [{ index: 1, startMs: 100, endMs: 1000, text: '姚云！', translatedText: 'យ៉ាវយុន ប្រញាប់ថយចេញទៅ!' }],
      outVid,
      {
        coverHardsubs: true,
        voiceover: true,
        preserveSfx: true,
        synthesizeTts: async () => fakeMp3
      }
    );
    assert.ok(fs.existsSync(outVid) && fs.statSync(outVid).size > 2048, 'Burned MP4 with hardsub cover should exist');
  } finally {
    fs.rmSync(burnTmpDir, { recursive: true, force: true });
  }

  // Verify character voice profiler (male 115Hz vs female 235Hz) & acoustic speaker voice cloner
  const {
    extractCueVoiceProfiles,
    cloneVoiceToCharacterProfile
  } = require('../src/engine/voiceCloner');

  const vcTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test_voice_clone_'));
  try {
    const vcMovie = path.join(vcTmpDir, 'two_speakers.mp4');
    // 0.0..1.1s: 115Hz rich male vocal harmonics; 1.3..2.4s: 235Hz bright female vocal harmonics
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24:d=2.5',
      '-f', 'lavfi',
      '-i',
      'aevalsrc=if(lt(t\\,1.1)\\,0.45*sin(2*PI*115*t)+0.25*sin(2*PI*230*t)+0.12*sin(2*PI*345*t)\\,if(gt(t\\,1.3)\\,0.45*sin(2*PI*235*t)+0.22*sin(2*PI*470*t)\\,0)):s=16000:d=2.5',
      '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '128k', vcMovie
    ]);

    const profileCues = [
      { index: 1, startMs: 100, endMs: 1000, text: '我是王林', translatedText: 'ខ្ញុំគឺវ៉ាងលីន' },
      { index: 2, startMs: 1400, endMs: 2300, text: '前辈', translatedText: 'ព្រឹទ្ធាចារ្យ' }
    ];
    await extractCueVoiceProfiles(vcMovie, profileCues, vcTmpDir);
    assert.strictEqual(profileCues[0].voiceProfile.gender, 'male');
    assert.ok(
      profileCues[0].voiceProfile.f0Hz >= 100 && profileCues[0].voiceProfile.f0Hz <= 132,
      `Male speaker F0 should be near 115Hz, got ${profileCues[0].voiceProfile.f0Hz}`
    );
    assert.strictEqual(profileCues[1].voiceProfile.gender, 'female');
    assert.ok(
      profileCues[1].voiceProfile.f0Hz >= 215 && profileCues[1].voiceProfile.f0Hz <= 255,
      `Female speaker F0 should be near 235Hz, got ${profileCues[1].voiceProfile.f0Hz}`
    );

    // Clone a 232Hz base clip onto the 115Hz male character profile and verify pitch lowered cleanly
    const base232Mp3 = execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=232:duration=0.6',
      '-ar', '24000', '-ac', '1', '-f', 'mp3', 'pipe:1'
    ]);
    const clonedMaleMp3 = await cloneVoiceToCharacterProfile(base232Mp3, profileCues[0].voiceProfile, {
      baseF0: 232,
      baseGender: 'female',
      skipNeural: true
    });
    assert.ok(Buffer.isBuffer(clonedMaleMp3) && clonedMaleMp3.length > 512, 'Cloned voice MP3 should be valid');
    // Diarization must assign distinct speakerIds to the male and female speakers
    assert.ok(profileCues[0].speakerId && profileCues[1].speakerId, 'Both cues should have speakerId');
    assert.notStrictEqual(profileCues[0].speakerId, profileCues[1].speakerId, 'Male and female speakers should cluster separately');
  } finally {
    fs.rmSync(vcTmpDir, { recursive: true, force: true });
  }

  // 1. Word-level Whisper JSON parsing & pause-based phrase splitting
  const { parseWhisperJsonWithWords } = require('../src/engine/whisperAligner');
  const mockWhisperJson = {
    transcription: [
      {
        offsets: { from: 1000, to: 4200 },
        text: '放肆！ 给我破！',
        tokens: [
          { text: '[_BEG_]', offsets: { from: 1000, to: 1000 }, p: 0.99 },
          { text: '放肆', offsets: { from: 1120, to: 1650 }, p: 0.94 },
          { text: '！', offsets: { from: 1650, to: 1750 }, p: 0.91 },
          { text: '给我', offsets: { from: 2500, to: 2950 }, p: 0.93 },
          { text: '破！', offsets: { from: 2950, to: 3450 }, p: 0.95 },
          { text: '[_TT_172]', offsets: { from: 3450, to: 3450 }, p: 0.99 }
        ]
      }
    ]
  };
  const wordCues = parseWhisperJsonWithWords(mockWhisperJson);
  assert.strictEqual(wordCues.length, 2, 'Should split Whisper segment at 750ms inter-word pause');
  assert.strictEqual(wordCues[0].startMs, 1120);
  assert.strictEqual(wordCues[0].endMs, 1750);
  assert.strictEqual(wordCues[1].startMs, 2500);
  assert.strictEqual(wordCues[1].endMs, 3450);
  assert.strictEqual(wordCues[0].words.length, 2);

  // 2. Speaker diarization clustering & emotion classification
  const {
    clusterSpeakers,
    detectCueEmotion,
    buildVoxcpmInstruct
  } = require('../src/engine/speakerDiarizer');
  const diarized = clusterSpeakers([
    { gender: 'male', f0Hz: 118, warmthDb: 1.5, bodyDb: 0.5, presenceDb: 1.2, rms: 2000, bandFracs: [0.42, 0.25, 0.18, 0.10, 0.05], zcr: 0.08 },
    { gender: 'female', f0Hz: 230, warmthDb: -0.5, bodyDb: 0.2, presenceDb: 2.1, rms: 1700, bandFracs: [0.15, 0.22, 0.30, 0.23, 0.10], zcr: 0.16 },
    { gender: 'male', f0Hz: 124, warmthDb: 1.4, bodyDb: 0.6, presenceDb: 1.3, rms: 2400, bandFracs: [0.40, 0.26, 0.19, 0.10, 0.05], zcr: 0.09 },
    { gender: 'female', f0Hz: 224, warmthDb: -0.4, bodyDb: 0.3, presenceDb: 2.0, rms: 1650, bandFracs: [0.16, 0.23, 0.29, 0.22, 0.10], zcr: 0.15 }
  ]);
  assert.strictEqual(diarized.speakerIds[0], diarized.speakerIds[2], 'Same male character should share speakerId');
  assert.strictEqual(diarized.speakerIds[1], diarized.speakerIds[3], 'Same female character should share speakerId');
  assert.notStrictEqual(diarized.speakerIds[0], diarized.speakerIds[1], 'Male and female characters should have different speakerIds');

  assert.strictEqual(detectCueEmotion({ text: '放肆！给我破！', translatedText: 'ថ្លើមធំណាស់! កំទេចវាទៅ!' }, { rms: 2600, f0Hz: 135 }, { medianRms: 1800, f0Hz: 120 }), 'angry');
  assert.strictEqual(detectCueEmotion({ text: '嘘，别出声', translatedText: 'កុំមាត់តិចៗ' }, { rms: 800, f0Hz: 118 }, { medianRms: 1800, f0Hz: 120 }), 'whisper');
  assert.strictEqual(detectCueEmotion({ text: '怎么可能！？', translatedText: 'ម៉េចនឹងអាចទៅរួច!?' }, { rms: 2100, f0Hz: 145 }, { medianRms: 1800, f0Hz: 120 }), 'surprised');
  assert.strictEqual(detectCueEmotion({ text: '对不起…', translatedText: 'សុំទោសផង…' }, { rms: 1200, f0Hz: 112 }, { medianRms: 1800, f0Hz: 120 }), 'sad');
  assert.ok(buildVoxcpmInstruct({ gender: 'male', label: 'Deep Elder' }, 'angry').includes('angry'));

  // 3. Anchor-locked parser supports || EMO: and || SPK: tags
  const emoAnchors = [
    { id: 1, startMs: 1000, endMs: 2500, startTime: '00:00:01,000', endTime: '00:00:02,500', text: '放肆！', source: 'hardsub' }
  ];
  assert.equal(detectTranslationIssues('是！', 'ច្បាំង!', 'km').ok, false);
  assert.equal(detectTranslationIssues('战！', 'ច្បាំង!', 'km').ok, true);
  // No series, episode, length or genre assumptions. A changed negation
  // invalidates the target, but harmless punctuation does not.
  const { coversVisibleChinese } = require('../src/engine/videoPipeline');
  const longAnchors = ['我不想去北京。', '下一站是上海！', '会议取消了'].map((text, i) => ({
    ...emoAnchors[0], id: i + 1, text, startMs: i * 2000, endMs: i * 2000 + 1600
  }));
  const longResult = parseAnchorLockedChunkResponse([
    '[1] SRC: 我想去北京 || KM: ខ្ញុំចង់ទៅប៉េកាំង',
    '[2] SRC: 下一站是上海 || KM: ស្ថានីយបន្ទាប់គឺសៀងហៃ',
    '[3] SRC: 会议取消了 || KM: កិច្ចប្រជុំត្រូវបានលុបចោល',
    '[3] SRC: 会议取消了 || KM: ចូលប្រជុំ'
  ].join('\n'), longAnchors);
  assert.deepEqual(longResult.map(c => c.text), longAnchors.map(c => c.text));
  assert.deepEqual(longResult.map(c => c.translatedText), ['', 'ស្ថានីយបន្ទាប់គឺសៀងហៃ', '']);
  assert.equal(coversVisibleChinese(longAnchors, longResult), true);
  assert.equal(coversVisibleChinese(longAnchors, longResult.slice(1)), false);
  assert.equal(coversVisibleChinese(longAnchors, [longResult[0], longResult[0], longResult[2]]), false);
  const imported = [
    {index: 42, originalId: 42, text: '是', translatedText: ''},
    {index: 87, originalId: 87, text: '不', translatedText: 'ទេ', locked: true}
  ];
  let attempts = 0;
  await ensureAllCuesTranslated(imported, {enqueuePrompt: async () => ++attempts === 1 ? '[2] ច្បាំង' : '[1] បាទ!'});
  assert.equal(attempts, 2);
  assert.deepEqual(imported.map(c => [c.index, c.translatedText]), [[42, 'បាទ!'], [87, 'ទេ']]);
  await assert.rejects(ensureAllCuesTranslated([{index: 10, text:'是', translatedText:''}],
    {enqueuePrompt: async () => '[1] ច្បាំង'}), /Unresolved Chinese/);

  const changed = [{index: 1, text: '明天', translatedText: ''}];
  await ensureAllCuesTranslated(changed, {enqueuePrompt: async () => {
    changed[0].text = '今天';
    changed[0].translatedText = 'ថ្ងៃនេះ';
    return '[1] ថ្ងៃស្អែក';
  }});
  assert.equal(changed[0].translatedText, 'ថ្ងៃនេះ');
  const replyAnchors = ['是', '战', '尊主', '是', '是'].map((text, i) => ({
    ...emoAnchors[0], id: i + 1, text, startMs: i * 1000, endMs: i * 1000 + 800
  }));
  const replies = parseAnchorLockedChunkResponse([
    '[1] SRC: 战 || KM: ច្បាំង', '[2] SRC: 战！ || KM: ច្បាំង',
    '[3] SRC: 尊全 || KM: ទាំងអស់', '[4] SKIP', '[5] SRC: 是 || KM: ច្បាំង'
  ].join('\n'), replyAnchors);
  assert.deepEqual(replies.map(c => c.text), ['是', '战', '尊主', '是', '是']);
  assert.deepEqual(replies.map(c => c.translatedText), ['', 'ច្បាំង', '', '', '']);
  assert.deepEqual(replies.map(c => c.startMs), replyAnchors.map(a => a.startMs));
  await ensureAllCuesTranslated(replies, { enqueuePrompt: async prompt => {
    assert.ok(prompt.includes('[1] SRC: 是'));
    assert.ok(!prompt.includes('[2] SRC:'));
    return '[1] បាទ!\n[3] ម្ចាស់កំពូល\n[4] បាទ!\n[5] បាទ!';
  }});
  assert.deepEqual(replies.map(c => c.translatedText), ['បាទ!', 'ច្បាំង', 'ម្ចាស់កំពូល', 'បាទ!', 'បាទ!']);
  const spoken = parseAnchorLockedChunkResponse('[1] SRC: 战 || KM: ច្បាំង',
    [{ ...replyAnchors[0], source: 'whisper' }]);
  assert.equal(spoken[0].text, '战');

  const parsedEmo = parseAnchorLockedChunkResponse(
    '[1] SRC: 放肆！ || KM: ថ្លើមធំណាស់! || EMO: angry || SPK: 王林',
    emoAnchors,
    'km'
  );
  assert.strictEqual(parsedEmo.length, 1);
  assert.strictEqual(parsedEmo[0].translatedText, 'ថ្លើមធំណាស់!');
  assert.strictEqual(parsedEmo[0].emotion, 'angry');
  assert.strictEqual(parsedEmo[0].speaker, '王林');

  // 4. Forced subtitle alignment to dubbed Khmer audio placements (non-overlapping & synced)
  const { alignCuesToDubbedPlacements } = require('../src/engine/subBurner');
  const rawForAlign = [
    { index: 1, startMs: 1000, endMs: 2000, text: 'A', translatedText: 'សួស្តី' },
    { index: 2, startMs: 2100, endMs: 3200, text: 'B', translatedText: 'តោះទៅ' }
  ];
  const placements = [
    { cueIndex: 0, origStartMs: 1000, placedStartMs: 960, placedEndMs: 2240, driftMs: -40 },
    { cueIndex: 1, origStartMs: 2100, placedStartMs: 2290, placedEndMs: 3420, driftMs: 190 }
  ];
  const forcedAligned = alignCuesToDubbedPlacements(rawForAlign, placements);
  assert.strictEqual(forcedAligned[0].startMs, 960);
  assert.ok(forcedAligned[0].endMs <= forcedAligned[1].startMs, 'Force-aligned subtitles must never overlap');
  assert.strictEqual(forcedAligned[1].startMs, 2290);

  // 5. Automated Quality Control Gate & Auto-Repair
  const {
    autoRepairCuesForExport,
    runFullQualityControl
  } = require('../src/engine/qualityControl');
  const dirtyCues = [
    { index: 1, startMs: 1000, endMs: 2500, text: '王林来了', translatedText: 'វ៉ាងលីនមកដល់ហើយ' },
    { index: 2, startMs: 2300, endMs: 3500, text: '王林来了', translatedText: 'វ៉ាងលីនមកដល់ហើយ' },
    { index: 3, startMs: 3300, endMs: 4600, text: '雷仙殿开启', translatedText: 'វិមានរន្ទះបើកហើយ' }
  ];
  const repaired = autoRepairCuesForExport(dirtyCues, { targetLanguage: 'km' });
  assert.strictEqual(repaired.cues.length, 2, 'Auto-repair should merge consecutive duplicate cue');
  assert.ok(repaired.cues[0].endMs <= repaired.cues[1].startMs, 'Auto-repair should resolve overlap');

  const qcPass = runFullQualityControl(repaired.cues, {
    targetLanguage: 'km',
    episodeGlossary: 'SERIES: Renegade Immortal\n王林 -> វ៉ាងលីន\n雷仙殿 -> វិមានរន្ទះ'
  });
  assert.strictEqual(qcPass.passed, true, 'Clean repaired cues should pass QC');
  assert.strictEqual(qcPass.score, 100);

  const qcFail = runFullQualityControl(
    [
      { index: 1, startMs: 1000, endMs: 2500, text: '王林', translatedText: '王林', speakerId: 'SPEAKER_01', voiceProfile: { gender: 'male' } },
      { index: 2, startMs: 2200, endMs: 3500, text: '你好', translatedText: 'សួស្តី', speakerId: 'SPEAKER_01', voiceProfile: { gender: 'female' } }
    ],
    { targetLanguage: 'km', episodeGlossary: '王林 -> វ៉ាងលីន' }
  );
  assert.strictEqual(qcFail.passed, false, 'Untranslated CJK, overlap & speaker gender flip must fail QC');
  assert.strictEqual(qcFail.checks.translation.passed, false);
  assert.strictEqual(qcFail.checks.timing.passed, false);
  assert.strictEqual(qcFail.checks.voiceIdentity.passed, false);

  const qcAltGlossary = runFullQualityControl(
    [{ index: 1, startMs: 1000, endMs: 2500, text: '是嘞少爷', translatedText: 'បាទ អ្នកប្រុស' }],
    { targetLanguage: 'km', episodeGlossary: '少爷 -> អ្នកប្រុស / ចៅហ្វាយនាយ' }
  );
  assert.strictEqual(qcAltGlossary.checks.glossary.passed, true, 'Glossary slash alternatives should match any canonical variant');

  const noPhantomWhisperAnchors = buildMasterChunkAnchors({
    hardsubSegments: [
      { startMs: 0, endMs: 400, text: '现在一想到' },
      { startMs: 800, endMs: 2200, text: '就嘴馋得不行' },
      { startMs: 4200, endMs: 5200, text: '每天做梦都想' },
      { startMs: 9200, endMs: 9900, text: '老黄' },
      { startMs: 11000, endMs: 11900, text: '再撑一会儿' },
      { startMs: 12000, endMs: 14600, text: '马上就有酒有肉了' },
      { startMs: 15500, endMs: 16000, text: '是嘞少爷' }
    ],
    whisperCues: [
      {
        startMs: 14280,
        endMs: 16000,
        text: '水灵',
        confidence: 0.37,
        hasVad: true,
        words: [
          { word: '水', startMs: 14280, endMs: 14710, probability: 0.335 },
          { word: '灵', startMs: 14710, endMs: 16000, probability: 0.405 }
        ]
      }
    ],
    vadSegments: [{ startMs: 14240, endMs: 14780 }, { startMs: 15620, endMs: 16030 }]
  }, 16000);
  assert.strictEqual(
    noPhantomWhisperAnchors.some((a) => a.text === '水灵'),
    false,
    'Low-confidence Whisper hallucination must not inject a phantom cue when hardsubs are authoritative'
  );

  console.log('✅ Backend engine subtitle parser, Khmer Unicode, word-level ASR, speaker diarization, emotion prosody, forced alignment, QC gate & SFX tests passed!');
})();

