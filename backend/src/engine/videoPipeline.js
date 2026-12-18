const {sceneBatches, sceneContext} = require('../localization/sceneContext');
const { execFile } = require('child_process');
const util = require('util');
const fs = require('fs');
const path = require('path');
const {
  parseSubtitles,
  formatCuesToSrt,
  formatCuesToVtt,
  parseBatchTranslationResponse,
  shiftCuesWithOffset,
  formatMsToSrtTime
} = require('./subtitleParser');
const {
  extractVoiceTimeline,
  getChunkVoiceAnchors,
  snapChunkCuesToVoiceAnchors
} = require('./whisperAligner');
const { burnSubtitlesIntoVideo } = require('./subBurner');
const {
  cleanTranslatedSubtitleText,
  detectTranslationIssues,
  cleanHardsubOcrText,
  hasHardsubAdWatermark,
  isLikelyOcrNoiseSegment
} = require('./khmerUtils');
const { normalizeEmotionTag } = require('./speakerDiarizer');

const execFileAsync = util.promisify(execFile);

const LANGUAGE_LABELS = {
  km: 'Khmer (ភាសាខ្មែរ - Cambodian)',
  en: 'English',
  zh: 'Simplified Chinese (简体中文)',
  vi: 'Vietnamese (Tiếng Việt)',
  ja: 'Japanese (日本語)',
  ko: 'Korean (한국어)',
  fr: 'French (Français)',
  es: 'Spanish (Español)',
  id: 'Indonesian (Bahasa Indonesia)'
};

function getLanguageName(codeOrName) {
  if (!codeOrName) return LANGUAGE_LABELS.km;
  return LANGUAGE_LABELS[codeOrName.toLowerCase()] || codeOrName;
}

const TRANSLATION_STYLES = {
  natural: 'Natural everyday Cambodian speech. Choose pronouns by relationship and seniority.',
  movie: 'Professional film subtitles. Preserve subtext, idioms, jokes and emotion with concise readable phrasing.',
  historical: 'Historical drama. Respect court rank, social distance and period-appropriate Khmer honorifics.',
  fantasy: 'Xianxia, Xuanhuan and Wuxia. Distinguish cultivation ranks, techniques, schools and martial titles.',
  dubbing: 'Voice dubbing. Use speakable rhythm and natural pauses within the allotted time. Preserve meaning.',
  modern: 'Modern Conversational (natural everyday Cambodian)',
  simple: 'Simple & Clear (short easy-to-read lines)',
  dramatic: 'Cinema Dubbing (vivid emotional movie dialogue)'
};

/**
 * Shared style guide so batch translation, chunk transcription, polishing, and single-line
 * re-translation all produce consistent, natural, modern interactive Khmer dialogue.
 */
function getTranslationStyleGuide(targetLangCode = 'km', style = 'modern') {
  const code = (targetLangCode || 'km').toLowerCase();
  if (code !== 'km' && !code.includes('khmer')) {
    return `Translate into natural, conversational, easy-to-understand ${getLanguageName(targetLangCode)} suitable for spoken Donghua / movie dialogue. Keep proper names, place names, and technical terms consistent.`;
  }

  const principles = 'Translate directly from Chinese into Cambodian Khmer. Preserve negation, agency, relationships, sarcasm, humor and emotion. Never invent facts or smooth away meaning. Follow approved names over examples. Respect intentional foreign dialogue and approved brands. Choose Khmer address and pronouns from who speaks to whom, rank, period and emotion. Never mechanically map Chinese pronouns. Consider ខ្ញុំ, ខ្ញុំបាទ, ខ្ញុំម្ចាស់, អ្នក, លោក, នាង, គាត់, ឯង, អញ, យើង or ពួកយើង as appropriate.';
  if (['natural','movie','historical','modern','dubbing'].includes(style)) {
    return principles + ' ' + TRANSLATION_STYLES[style] + ' Match the scene and genre. Preserve every subtitle ID and timing.';
  }
  const presetNote =
    style === 'simple'
      ? `TONE (Simple & Crisp): Short, natural spoken Khmer that fits cleanly inside the subtitle duration without extra filler words.`
      : style === 'modern'
      ? `TONE (Modern Spoken Donghua): Crisp, lively, natural Cambodian Donghua dubbing — sounds like real Cambodian voice actors, never like stiff Google Translate.`
      : `TONE (Epic Cambodian Donghua / Xianxia Dub): Powerful, dramatic Cambodian martial-arts / cultivation cinema cadence — strong emotional weight, sharp battle cries, and tight spoken rhythm matching the speaker's mouth.`;

  return (
    `=== CAMBODIAN DONGHUA / XIANXIA DUBBING GUIDE (FOLLOW STRICTLY) ===\n` +
    `${principles} ${presetNote}\n\n` +
    `1. NATURAL SPOKEN KHMER (NO LITERAL WORD-FOR-WORD TRANSLATION):\n` +
    `   - Always check WHO is speaking to WHOM (senior/master vs disciple, enemy vs ally, anger vs respect) and pick natural Khmer pronouns:\n` +
    `     * Supreme elder/master/boss ("本座 / 本尊 / 老夫 / 本宗") -> "យើង" / "តា" / "ម្ចាស់..." addressing juniors/enemies as "ឯង" / "ពួកឯង" / "ក្មេងតូច"\n` +
    `     * Respectful junior/disciple ("晚辈 / 在下 / 弟子") -> "ខ្ញុំបាទ" / "សិស្ស" / "ក្មេងជំនាន់ក្រោយ" addressing elders as "ព្រឹទ្ធាចារ្យ" / "លោកគ្រូ" / "ម្ចាស់និកាយ"\n` +
    `     * Peer/rival ("道友 / 阁下 / 师兄 / 师姐 / 长老") -> "មិត្តរួមមាគ៌ា" / "លោក" / "សិស្សច្បង" / "បងស្រី" / "ព្រឹទ្ធាចារ្យ"\n` +
    `   - Keep every line punchy and speakable aloud in Khmer.\n\n` +
    `2. 100% KHMER SCRIPT FOR ALL NAMES & PLACES (ZERO LATIN PINYIN):\n` +
    `   - Transliterate ALL Chinese names, clans, sects, and places into smooth Khmer phonetic script (for seamless Khmer voiceover):\n` +
    `     "王林"->"វ៉ាងលីន", "许木"->"ស៊ូមូ", "李慕婉"->"លីមូវ៉ាន់", "司徒南"->"ស៊ីធូណាន់", "清水"->"ឈីងស៊ួយ", "姚云"->"យ៉ាវយុន", "冰云"->"ពីងយុន", "梦云"->"ម៉ឹងយុន", "小云舅舅"->"លោកពូសៀវយុន", "姚家"->"ត្រកូលយ៉ាវ", "东临向家"->"ត្រកូលសៀង តុងលីន", "罗天星域"->"ដែនផ្កាយលួធាន", "寒冰星"->"ភពទឹកកកហានពីង", "雷仙殿"->"វិមានរន្ទះ" (NEVER "សៀនរន្ទះ"), "雷仙界"->"ពិភពវិមានរន្ទះ", "雷仙使者"->"បេសកជនវិមានរន្ទះ", "雷仙"->"អមតៈរន្ទះ".\n` +
    `   - NEVER output Latin Pinyin names like "Wang Lin", "Xu Mu", "Dao Nian", or "Qihun" inside Khmer lines.\n\n` +
    `3. DONGHUA / CULTIVATION GLOSSARY (USE AUTHENTIC KHMER TERMS):\n` +
    `   - Core: "仙"->"អមតៈ" (NEVER "សៀន": "仙界"->"ពិភពអមតៈ", "真仙"->"អមតៈពិត", "仙术"->"វិជ្ជាអមតៈ", "封仙大比"->"ការប្រកួតតែងតាំងអមតៈ"), "独获一星"->"ទទួលបានភពមួយតែម្នាក់ឯង", "山雨欲来"->"ព្យុះភ្លៀងជិតមកដល់ហើយ", "X胜" (tournament win)->"X ឈ្នះ!", "尊主"->"លោកម្ចាស់", "天罡"->"ធានកាង", "心禁"->"វិជ្ជាចិត្តចំណង", "啸傲星空"->"ហោះហើរដោយសេរីពេញលំហតារា", "自欺欺人"->"បោកបញ្ឆោតខ្លួនឯង", "修士"->"អ្នកហាត់វិជ្ជា" (NEVER "អ្នកបួស"), "修炼/修行"->"ការហ្វឹកហាត់", "修为/境界"->"កម្រិតហ្វឹកហាត់", "灵力"->"ថាមពលទិព្វ", "仙力"->"ថាមពលអមតៈ", "神识"->"ញាណស្មារតី", "道/天道"->"មាគ៌ាឋានសួគ៌/ច្បាប់ធម្មជាតិ", "道念"->"ឆន្ទៈមាគ៌ាទេព", "领域"->"ដែនច្បាប់ធម្មជាតិ", "因果"->"កម្មផល", "威压"->"សម្ពាធអំណាច".\n` +
    `   - Gear & Sects: "法宝"->"អាវុធទិព្វ", "本命法宝"->"អាវុធទិព្វប្រចាំជីវិត", "器魂"->"ព្រលឹងអាវុធទិព្វ", "禁术"->"វិជ្ជាហាមឃាត់", "闭神仙术"->"មន្តទិព្វបិទស្មារតី", "丹药"->"ថ្នាំទិព្វ", "阵法"->"យ័ន្តអាគម", "秘境"->"ដែនអាថ៌កំបាំង", "宗门"->"និកាយ", "魔修/妖兽"->"អ្នកហាត់វិជ្ជាបិសាច/សត្វបិសាច", "天劫/雷劫"->"គ្រោះរន្ទះឋានសួគ៌", "闭关/突破"->"បិទទ្វារហាត់វិជ្ជា/ទម្លុះកម្រិត", "元神"->"ព្រលឹងវិញ្ញាណ", "灵石"->"ថ្មថាមពលទិព្វ", "老祖"->"លោកតាបុព្វការី".\n` +
    `   - Renegade Immortal (仙逆) Realms: Step 1 (ជំហានទី១) "凝气"->"កម្រិតប្រមូលផ្តុំថាមពល" (层->"កម្រិតទី១..១៥", NEVER "ជំហាន"), "筑基"->"កម្រិតសាងមូលដ្ឋានគ្រឹះ", "结丹"->"កម្រិតកកើតស្នូលមាស", "元婴"->"កម្រិតព្រលឹងទារក", "化神"->"កម្រិតកកើតព្រលឹង", "婴变"->"កម្រិតបំប្លែងព្រលឹង", "问鼎"->"កម្រិតកំពូលព្រលឹង"; Transition 1 "阴虚/阳实"->"កម្រិតយិននិម្មិត/យ៉ាងពិតប្រាកដ"; Step 2 (ជំហានទី២) "窥涅"->"កម្រិតសម្លឹងនិព្វាន", "净涅"->"កម្រិតជម្រះនិព្វាន", "碎涅"->"កម្រិតបំបែកនិព្វាន"; Transition 2 "天人五衰"->"គ្រោះមហន្តរាយទាំង៥" (ទី១..ទី៥); Step 3 (ជំហានទី៣) "空涅/空灵/空玄/空劫"->"កម្រិតទទេរនិព្វាន/ព្រលឹង/អាថ៌កំបាំង/មហន្តរាយ", "天尊"->"ព្រះតេជគុណឋានសួគ៌"; Step 4 (ជំហានទី៤) "踏天"->"កម្រិតជាន់ឈ្លីឋានសួគ៌" ("踏天九桥"->"ស្ពានទី១..ទី៩"); Ancient God "古神"->"ទេវៈបុរាណ" ("一星..九星"->"ផ្កាយទី១..ទី៩", NEVER "ជំហាន").\n\n` +
    `4. DONGHUA DIALOGUE EXAMPLES (IMPROVE LIKE THIS — NEVER TRANSLATE LITERALLY):\n` +
    `   - "放肆！区区元婴修士，也敢在本座面前造次？"\n` +
    `     BAD ❌: ធ្វើតាមចិត្ត! តំបន់អ្នកបួសព្រលឹងទារក ក៏ហ៊ាននៅមុខកៅអីនេះ?\n` +
    `     GOOD ✅: ថ្លើមធំណាស់! គ្រាន់តែជាអ្នកហាត់វិជ្ជាកម្រិតព្រលឹងទារកប៉ុណ្ណឹងសោះ ហ៊ានមកអួតអាងនៅចំពោះមុខយើងផង?\n` +
    `   - "找死！给我破！"\n` +
    `     BAD ❌: ស្វែងរកសេចក្តីស្លាប់! ឱ្យខ្ញុំបំបែក!\n` +
    `     GOOD ✅: រកស្លាប់ហើយឯង! កំទេចវាទៅ!\n` +
    `   - "许木，你休想逃走！"\n` +
    `     BAD ❌: Xu Mu អ្នកកុំគិតថារត់គេច!\n` +
    `     GOOD ✅: ស៊ូមូ ឯងកុំសង្ឃឹមថារត់រួចឱ្យសោះ!\n` +
    `   - "此子绝不能留，受死吧！"\n` +
    `     BAD ❌: កូននេះដាច់ខាតមិនអាចទុក ទទួលសេចក្តីស្លាប់ចុះ!\n` +
    `     GOOD ✅: ក្មេងនេះទុកមិនបានទេ ត្រៀមខ្លួនស្លាប់ទៅ!\n` +
    `   - "多谢前辈救命之恩，晚辈没齿难忘！"\n` +
    `     BAD ❌: អរគុណមនុស្សជំនាន់មុនជួយជីវិត មនុស្សជំនាន់ក្រោយធ្មេញមិនភ្លេច!\n` +
    `     GOOD ✅: អរគុណព្រឹទ្ធាចារ្យដែលបានជួយសង្គ្រោះជីវិត គុណនេះខ្ញុំបាទគ្មានថ្ងៃបំភ្លេចឡើយ!\n` +
    `   - "滚！不自量力的东西！"\n` +
    `     BAD ❌: រមៀល! របស់ដែលមិនវាស់កម្លាំងខ្លួនឯង!\n` +
    `     GOOD ✅: ថយចេញឱ្យឆ្ងាយទៅ! អាមនុស្សមិនចេះប្រមាណខ្លួន!\n\n` +
    `5. CLEAN KHMER UNICODE ONLY:\n` +
    `   - Use standard Cambodian spelling ("ចាក់សោ", "ខ្ចី", "ស៊ី", "អ៊ីចឹង", "ប៉ុន្តែ", "ហ៊ាន", "ឱ្យ").\n` +
    `   - NEVER leak Chinese, Thai, Lao, Latin Pinyin, [cite: N], or ORIGINAL:/TRANSLATION: labels into the Khmer text.`
  );
}

/**
 * Inspect video file streams (duration, audio tracks, embedded subtitle streams) using ffprobe
 */
async function probeVideoFile(videoPath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    videoPath
  ]);

  const info = JSON.parse(stdout);
  const streams = info.streams || [];
  const durationSec = parseFloat(info.format?.duration || '0');

  const subtitleStreams = streams
    .filter((s) => s.codec_type === 'subtitle')
    .map((s, idx) => ({
      streamIndex: s.index,
      subIndex: idx,
      codec: s.codec_name,
      language: s.tags?.language || 'und',
      title: s.tags?.title || `Subtitle Track #${idx + 1}`
    }));

  const audioStreams = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s, idx) => ({
      streamIndex: s.index,
      audioIndex: idx,
      codec: s.codec_name,
      language: s.tags?.language || 'und',
      title: s.tags?.title || `Audio Track #${idx + 1}`
    }));

  return {
    durationSec,
    hasVideo: streams.some(s=>s.codec_type==='video'),
    subtitleStreams,
    audioStreams,
    formatName: info.format?.format_name || ''
  };
}

/**
 * Extract an embedded subtitle track from a video container into an SRT file
 */
async function extractEmbeddedSubtitle(videoPath, outputSrtPath, subStreamIndex = 0) {
  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    videoPath,
    '-map',
    `0:s:${subStreamIndex}`,
    '-c:s',
    'srt',
    outputSrtPath
  ]);
  return fs.readFileSync(outputSrtPath, 'utf8');
}

/**
 * Split movie into lightweight MP3 audio chunks or 360p MP4 video chunks for uploading into Gemini Web Chat
 */
async function splitVideoMediaIntoChunks(videoPath, tempDir, chunkDurationSec = 150, mediaType = 'audio') {
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  const probe = await probeVideoFile(videoPath);
  const totalDuration = Math.ceil(probe.durationSec || 0);
  if (totalDuration <= 0) {
    throw new Error('Could not determine video duration via ffprobe.');
  }

  const chunks = [];
  let index = 0;

  for (let startSec = 0; startSec < totalDuration; startSec += chunkDurationSec) {
    const duration = Math.min(chunkDurationSec, totalDuration - startSec);
    if (duration < 1) break;

    if (mediaType === 'video') {
      const chunkFile = path.join(tempDir, `video_chunk_${String(index).padStart(3, '0')}.mp4`);
      if (!fs.existsSync(chunkFile) || fs.statSync(chunkFile).size < 1000) {
        await execFileAsync('ffmpeg', [
          '-y',
          '-ss',
          String(startSec),
          '-i',
          videoPath,
          '-t',
          String(duration),
          '-avoid_negative_ts',
          'make_zero',
          '-vf',
          'scale=-2:360',
          '-r',
          '10',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '30',
          '-c:a',
          'aac',
          '-ac',
          '1',
          '-ar',
          '24000',
          '-b:a',
          '96k',
          chunkFile
        ]);
      }

      chunks.push({
        index,
        startSec,
        durationSec: duration,
        offsetMs: startSec * 1000,
        filePath: chunkFile,
        mediaType: 'video'
      });
    } else {
      const chunkFile = path.join(tempDir, `audio_chunk_${String(index).padStart(3, '0')}.mp3`);
      if (!fs.existsSync(chunkFile) || fs.statSync(chunkFile).size < 1000) {
        await execFileAsync('ffmpeg', [
          '-y',
          '-ss',
          String(startSec),
          '-i',
          videoPath,
          '-t',
          String(duration),
          '-vn',
          '-ac',
          '1',
          '-ar',
          '24000',
          '-b:a',
          '96k',
          chunkFile
        ]);
      }

      chunks.push({
        index,
        startSec,
        durationSec: duration,
        offsetMs: startSec * 1000,
        filePath: chunkFile,
        mediaType: 'audio'
      });
    }
    index++;
  }

  return chunks;
}

/**
 * Build the prompt sent to Gemini Web Chat to translate a batch of subtitle cues
 */
function buildSubtitleBatchPrompt(batchCues, options = {}) {
  const targetLangCode = options.targetLanguage || 'km';
  const targetLang = getLanguageName(targetLangCode);
  const styleGuide = getTranslationStyleGuide(targetLangCode, options.translationStyle || 'modern');
  const movieContext = options.movieContext
    ? `\nMovie / Video Context & Style Guide: ${options.movieContext}\n`
    : '';
  const prevContextLines =
    options.previousCues && options.previousCues.length > 0
      ? `\nPrevious dialogue context (FOR CONVERSATIONAL CONTINUITY ONLY - DO NOT TRANSLATE THESE):\n` +
        options.previousCues
          .map((c) => `[${c.index}] ${c.text} => ${c.translatedText || ''}`)
          .join('\n') +
        '\n'
      : '';
  const nextContextLines =
    options.nextCues && options.nextCues.length > 0
      ? `\nFollowing dialogue context (FOR CONVERSATIONAL CONTINUITY ONLY - DO NOT TRANSLATE THESE):\n` +
        options.nextCues
          .map((c) => `[${c.index}] ${c.text}`)
          .join('\n') +
        '\n'
      : '';

  const linesToTranslate = batchCues
    .map((cue) => `[${cue.index}] ${cue.text.replace(/\n/g, ' ')}`)
    .join('\n');

  return (
    `You are a professional movie and Donghua subtitle editor translating into natural ${targetLang}.\n` +
    `Translate every numbered line in the specified register.\n\n` +
    `${styleGuide}\n\n` +
    `STRICT OUTPUT FORMAT (DO NOT BREAK):\n` +
    `1. Keep the EXACT bracketed ID [ID] at the start of EVERY line — 1-to-1 sync, never skip, split, or merge IDs.\n` +
    `2. Output ONLY "[ID] translated text" inside one \`\`\`text code block. No notes, no SRC:/TRANSLATION: labels, no explanations.\n` +
    `Example:\n` +
    `\`\`\`text\n` +
    `[1] ថ្លើមធំណាស់! ឯងហ៊ានរារាំងផ្លូវយើងផង?\n` +
    `[2] ស៊ូមូ ប្រញាប់ថយចេញទៅ!\n` +
    `\`\`\`\n` +
    movieContext +
    prevContextLines +
    `\nSubtitle lines to translate:\n` +
    linesToTranslate +
    nextContextLines
  );
}

/**
 * Build a batch polishing prompt that upgrades existing translations into modern, interactive,
 * easy-to-understand spoken Khmer using both the source dialogue and neighboring lines.
 */
function buildPolishTranslationPrompt(batchCues, options = {}) {
  const targetLangCode = options.targetLanguage || 'km';
  const targetLang = getLanguageName(targetLangCode);
  const styleGuide = getTranslationStyleGuide(targetLangCode, options.translationStyle || 'modern');
  const movieContext = options.movieContext
    ? `\nMovie / Video Context & Character Notes: ${options.movieContext}\n`
    : '';
  const prevContextLines =
    options.previousCues && options.previousCues.length > 0
      ? `\nPrevious polished lines (MATCH THIS TONE & PRONOUN FLOW - DO NOT OUTPUT THESE):\n` +
        options.previousCues
          .map((c) => `[${c.index}] ${c.text || ''} => ${c.translatedText || ''}`)
          .join('\n') +
        '\n'
      : '';

  const linesToPolish = batchCues
    .map((cue) => {
      const orig = (cue.text || '').replace(/\n/g, ' ').trim();
      const draft = (cue.translatedText || '').replace(/\n/g, ' ').trim();
      return `[${cue.index}] SRC: ${orig} | DRAFT: ${draft}`;
    })
    .join('\n');

  return (
    `You are an elite Cambodian Donghua / Xianxia film dubbing director polishing subtitles into epic, dramatic, natural ${targetLang} (matching top Cambodian Donghua Reels).\n` +
    `Rewrite EVERY numbered subtitle below so it sounds 100% authentic, powerful, smooth for Khmer voiceover, and effortless to understand while preserving exact meaning from SRC.\n\n` +
    `${styleGuide}\n\n` +
    `OUTPUT RULES:\n` +
    `1. Keep the exact bracketed ID [ID] for EVERY item — never skip or shift an ID.\n` +
    `2. Transliterate ALL Chinese/Asian character, clan, sect, and place names into smooth Khmer phonetic script (e.g. "Wang Lin"/"王林" -> "វ៉ាងលីន", "Xu Mu" -> "ស៊ូមូ", "Yao Yun" -> "យ៉ាវយុន", "Bingyun" -> "ពីងយុន", "Mengyun" -> "ម៉ឹងយុន", "ត្រកូល Yao" -> "ត្រកូលយ៉ាវ") so Khmer voiceover speaks seamlessly with zero English pauses.\n` +
    `3. Replace any literal calques or raw Pinyin concepts ("Dao Nian" -> "ឆន្ទៈមាគ៌ាទេព", "Qihun" -> "ព្រលឹងអាវុធទិព្វ", "Bishen Xian Shu" -> "មន្តទិព្វបិទស្មារតី", "អ្នកបួស" -> "អ្នកហាត់វិជ្ជា") and fix any Thai/foreign script leaks or broken Khmer Unicode.\n` +
    `4. Output ONLY "[ID] improved Khmer dubbing line" lines inside a single code block. Do NOT include SRC:, DRAFT:, ORIGINAL:, quotes, or explanations.\n` +
    movieContext +
    prevContextLines +
    `\nSubtitles to polish:\n` +
    linesToPolish
  );
}

/**
 * Parse a cue's text into source + translated lines while reporting whether an explicit translation exists.
 */
function parseBilingualCueStrict(rawText, targetLang = 'km') {
  if (!rawText) return { text: '', translatedText: '', hasExplicitTranslation: false };
  const lines = String(rawText)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let orig = '';
  let trans = '';
  for (const line of lines) {
    if (/^(?:ORIGINAL|SOURCE|ZH|ORIG|RAW|CN)\s*:\s*/i.test(line)) {
      orig = line.replace(/^(?:ORIGINAL|SOURCE|ZH|ORIG|RAW|CN)\s*:\s*/i, '').trim();
    } else if (/^(?:TRANSLATION|TRANSLATED|TARGET|KM|KHMER|SLASH)\s*:\s*/i.test(line)) {
      trans = line.replace(/^(?:TRANSLATION|TRANSLATED|TARGET|KM|KHMER|SLASH)\s*:\s*/i, '').trim();
    }
  }

  if (trans) {
    trans = cleanTranslatedSubtitleText(trans, targetLang);
  }

  if (orig || trans) {
    return {
      text: cleanHardsubOcrText(orig || trans) || orig || trans,
      translatedText: trans,
      hasExplicitTranslation: Boolean(trans)
    };
  }

  // If two lines where one is Khmer and one is non-Khmer
  if (lines.length >= 2) {
    const hasKhmer0 = /[\u1780-\u17FF]/.test(lines[0]);
    const hasKhmer1 = /[\u1780-\u17FF]/.test(lines[1]);
    if (!hasKhmer0 && hasKhmer1) {
      return {
        text: cleanHardsubOcrText(lines[0]) || lines[0],
        translatedText: cleanTranslatedSubtitleText(lines.slice(1).join('\n'), targetLang),
        hasExplicitTranslation: true
      };
    }
    if (hasKhmer0 && !hasKhmer1) {
      const rawSrc = lines.slice(1).join('\n');
      return {
        text: cleanHardsubOcrText(rawSrc) || rawSrc,
        translatedText: cleanTranslatedSubtitleText(lines[0], targetLang),
        hasExplicitTranslation: true
      };
    }
    return {
      text: cleanHardsubOcrText(lines[0]) || lines[0],
      translatedText: cleanTranslatedSubtitleText(lines.slice(1).join('\n'), targetLang),
      hasExplicitTranslation: true
    };
  }

  return { text: cleanHardsubOcrText(rawText) || String(rawText).trim(), translatedText: '', hasExplicitTranslation: false };
}

/**
 * Parse a cue's text that may contain ORIGINAL and TRANSLATION labels or multiple language lines
 */
function parseBilingualCueText(rawText, targetLang = 'km') {
  const strict = parseBilingualCueStrict(rawText, targetLang);
  return {
    text: strict.text,
    translatedText: strict.translatedText || strict.text
  };
}

/**
 * Build a 100% complete, frame-locked master anchor list for [0, chunkDurationMs] by combining
 * Vision OCR hardsub timestamps with any uncovered Whisper/Silero VAD speech bursts.
 */
function buildMasterChunkAnchors(chunkVoiceAnchors, chunkDurationMs = 180000) {
  if (!chunkVoiceAnchors) return [];
  const vadList = chunkVoiceAnchors.vadSegments || [];
  const hardsubs = (chunkVoiceAnchors.hardsubSegments || [])
    .map((h) => ({
      ...h,
      hadAdWatermark: hasHardsubAdWatermark(h?.text),
      text: cleanHardsubOcrText(h?.text)
    }))
    .filter((h) => h.text && !isLikelyOcrNoiseSegment(h.text));

  const WHISPER_HALLUCINATION_RE = /^(?:你不敢打我吗|请订阅|感谢观看|谢谢观看|字幕由|优优独播剧场)[?？!！。.\s]*$/i;
  const whisperValid = (chunkVoiceAnchors.whisperCues || []).filter((w) => {
    const t = String(w?.text || '').trim();
    if (!t || /^\[(?:MUSIC|APPLAUSE|LAUGHTER|BLANK_AUDIO)\]$/i.test(t) || /♪/.test(t)) return false;
    if (WHISPER_HALLUCINATION_RE.test(t)) return false;
    return !isLikelyOcrNoiseSegment(t);
  });

  const calcOverlapMs = (startMs, endMs, list) =>
    list.reduce(
      (sum, it) => sum + Math.max(0, Math.min(endMs, it.endMs) - Math.max(startMs, it.startMs)),
      0
    );

  const charOverlapScore = (a, b) => {
    const sa = new Set(String(a || '').replace(/\s+/g, '').split(''));
    const sb = String(b || '').replace(/\s+/g, '').split('');
    if (sa.size === 0 || sb.length === 0) return 0;
    let hits = 0;
    for (const ch of sb) if (sa.has(ch)) hits++;
    return hits / Math.max(sa.size, sb.length);
  };

  const items = [];
  if (hardsubs.length > 0) {
    for (let hi = 0; hi < hardsubs.length; hi++) {
      const h = hardsubs[hi];
      const hDur = h.endMs - h.startMs;
      const srcLen = Math.max(2, String(h.text || '').replace(/\s+/g, '').length);
      const maxDur = Math.min(6500, Math.max(2100, srcLen * 390 + 950));
      const insideVadWhisper = whisperValid.filter((w) => {
        if (!w.hasVad || w.endMs - w.startMs < 350) return false;
        const ov = Math.max(0, Math.min(h.endMs, w.endMs) - Math.max(h.startMs, w.startMs));
        return ov >= Math.min(450, (w.endMs - w.startMs) * 0.5);
      });

      // If an on-screen QR/ad watermark or merged hardsub spans multiple distinct spoken Whisper+VAD cues
      // (e.g. a 2.7s hardsub "申公兄" swallowing "奈何不了尊主" + "申公兄"), expand it into the distinct spoken cues.
      const hasDistinctUnmatchedWhisper = insideVadWhisper.some(
        (w) => charOverlapScore(h.text, w.text) < 0.25
      );
      const isRunawayMerged =
        insideVadWhisper.length >= 2 &&
        (
          ((h.hadAdWatermark || hDur > Math.max(7000, maxDur + 2000)) &&
            insideVadWhisper[insideVadWhisper.length - 1].endMs - insideVadWhisper[0].startMs >= 3200) ||
          (hDur >= 1800 &&
            hasDistinctUnmatchedWhisper &&
            insideVadWhisper[insideVadWhisper.length - 1].endMs - insideVadWhisper[0].startMs >= 1500)
        );

      if (isRunawayMerged) {
        const neighbors = [hardsubs[hi - 1], hardsubs[hi + 1], hardsubs[hi + 2]].filter(Boolean);
        const nonDupWhisper = insideVadWhisper.filter((w) =>
          !neighbors.some((nb) => charOverlapScore(w.text, nb.text) >= 0.45)
        );
        if (nonDupWhisper.length >= 2) {
          let bestIdx = -1;
          let bestScore = 0;
          for (let wi = 0; wi < nonDupWhisper.length; wi++) {
            const sc = charOverlapScore(h.text, nonDupWhisper[wi].text);
            if (sc > bestScore) {
              bestScore = sc;
              bestIdx = wi;
            }
          }
          const insideVad = vadList.filter(
            (v) => v.endMs > h.startMs + 100 && v.startMs < h.endMs - 100 && v.endMs - v.startMs >= 250
          );
          let vadCursor = 0;
          for (let wi = 0; wi < nonDupWhisper.length; wi++) {
            const w = nonDupWhisper[wi];
            let snapStart = w.startMs;
            let snapEnd = w.endMs;
            if (insideVad.length >= 2 && vadCursor < insideVad.length) {
              if (insideVad.length === nonDupWhisper.length) {
                snapStart = insideVad[wi].startMs;
                snapEnd = insideVad[wi].endMs;
              } else {
                let bestVadIdx = vadCursor;
                let bestDist = Infinity;
                const wMid = (w.startMs + w.endMs) / 2;
                const maxLook = Math.min(insideVad.length - 1, vadCursor + 2);
                for (let vi = vadCursor; vi <= maxLook; vi++) {
                  const v = insideVad[vi];
                  const ov = Math.max(0, Math.min(w.endMs, v.endMs) - Math.max(w.startMs, v.startMs));
                  const vMid = (v.startMs + v.endMs) / 2;
                  const dist = ov > 0 ? -ov : Math.abs(vMid - wMid);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestVadIdx = vi;
                  }
                }
                snapStart = insideVad[bestVadIdx].startMs;
                snapEnd = insideVad[bestVadIdx].endMs;
                vadCursor = bestVadIdx + 1;
              }
            }
            items.push({
              startMs: snapStart,
              endMs: snapEnd,
              text: wi === bestIdx && bestScore >= 0.3 ? h.text : w.text,
              source: wi === bestIdx && bestScore >= 0.3 ? 'hardsub' : 'whisper'
            });
          }
          continue;
        }
      }

      // Pre-cap runaway hardsub endMs BEFORE checking uncovered Whisper+VAD cues
      // so a capped hardsub never masks a following spoken line and leaves a gap.
      let cappedEnd = h.endMs;
      if (hDur > maxDur) {
        const ovVad = vadList.filter((v) => v.endMs > h.startMs + 200 && v.startMs < h.startMs + maxDur);
        const vadEnd = ovVad.length > 0 ? ovVad[ovVad.length - 1].endMs + 240 : h.startMs + maxDur;
        cappedEnd = Math.max(h.startMs + 1100, Math.min(h.endMs, Math.max(vadEnd, h.startMs + maxDur)));
      }
      items.push({ startMs: h.startMs, endMs: cappedEnd, text: h.text, source: 'hardsub' });
    }
    // When frame-locked hardsubs are present in this chunk (>= 5 hardsubs), hardsubs are authoritative:
    // allow uncovered VAD-backed Whisper lines (e.g. brief lines like "姚家" missed by OCR on bright VFX),
    // but strictly reject any drifted homophone duplicate of a hardsub within +-20s (prevents -10s..-15s Whisper drift ghosts).
    const hasAuthoritativeHardsubs = hardsubs.length >= 5;
    for (const w of whisperValid) {
      const dur = w.endMs - w.startMs;
      if (!w.hasVad || dur < 350) continue;
      const overlapMs = calcOverlapMs(w.startMs, w.endMs, items);
      const covered = overlapMs >= Math.min(1200, Math.max(350, dur * 0.45));
      if (covered) continue;

      const dupWindowMs = hasAuthoritativeHardsubs ? 20000 : 12000;
      const dupScoreMin = hasAuthoritativeHardsubs ? 0.25 : 0.45;
      const isNearbyDuplicate = items.some(
        (it) =>
          it.source === 'hardsub' &&
          (Math.abs(w.startMs - it.startMs) <= dupWindowMs || Math.abs(w.endMs - it.endMs) <= dupWindowMs) &&
          charOverlapScore(w.text, it.text) >= dupScoreMin
      );
      if (!isNearbyDuplicate) {
        items.push({ startMs: w.startMs, endMs: w.endMs, text: w.text, source: 'whisper' });
      }
    }
    // Also include any >=350ms Silero VAD speech burst missed by both hardsub OCR and Whisper
    // (captures short 1-word dramatic shouts like "碎"/"破" on bright VFX frames)
    for (const v of vadList) {
      const dur = v.endMs - v.startMs;
      if (dur < 350) continue;
      const overlapMs = calcOverlapMs(v.startMs, v.endMs, items);
      const covered = overlapMs >= Math.min(250, dur * 0.35);
      if (!covered) {
        items.push({ startMs: v.startMs, endMs: v.endMs, text: '', source: 'vad' });
      }
    }
  } else if (whisperValid.length > 0 || vadList.length > 0) {
    for (const w of whisperValid) {
      items.push({ startMs: w.startMs, endMs: w.endMs, text: w.text, source: 'whisper' });
    }
    // Capture any >=350ms human speech burst detected by Silero VAD that Whisper missed
    for (const v of vadList) {
      const dur = v.endMs - v.startMs;
      if (dur < 350) continue;
      const overlapMs = calcOverlapMs(v.startMs, v.endMs, items);
      const covered = overlapMs >= Math.min(250, dur * 0.35);
      if (!covered) {
        items.push({ startMs: v.startMs, endMs: v.endMs, text: '', source: 'vad' });
      }
    }
  }

  if (items.length === 0) return [];
  items.sort((a, b) => a.startMs - b.startMs);

  // Tighten speech onset and cap runaway spans using Silero VAD, keeping strict non-overlap
  for (let i = 0; i < items.length; i++) {
    const prevEnd = i > 0 ? items[i - 1].endMs + 25 : 0;
    const nextStart = i + 1 < items.length ? items[i + 1].startMs - 25 : chunkDurationMs + 1500;
    let s = Math.max(prevEnd, items[i].startMs);
    let e = Math.max(s + 350, items[i].endMs);

    const nearVad = vadList.find((v) => Math.abs(v.startMs - s) <= 240 && v.startMs >= prevEnd);
    if (nearVad && nearVad.startMs < e - 350) {
      s = Math.round(s * 0.5 + nearVad.startMs * 0.5);
    }

    const srcLen = Math.max(2, String(items[i].text || '').replace(/\s+/g, '').length);
    const maxDur = Math.min(6500, Math.max(2100, srcLen * 390 + 950));
    if (e - s > maxDur) {
      const ov = vadList.filter((v) => v.endMs > s + 200 && v.startMs < s + maxDur);
      const vadEnd = ov.length > 0 ? ov[ov.length - 1].endMs + 240 : s + maxDur;
      e = Math.max(s + 1100, Math.min(e, Math.max(vadEnd, s + maxDur)));
    }
    // Always clamp end before nextStart so tight back-to-back cues never push the next subtitle's startMs forward
    if (e > nextStart) {
      e = Math.max(s + 250, nextStart);
    }
    items[i].startMs = Math.max(0, Math.round(s));
    items[i].endMs = Math.max(items[i].startMs + 250, Math.round(e));
  }

  return items.map((it, idx) => ({
    id: idx + 1,
    startMs: it.startMs,
    endMs: it.endMs,
    startTime: formatMsToSrtTime(it.startMs),
    endTime: formatMsToSrtTime(it.endMs),
    text: it.text,
    source: it.source
  }));
}

/**
 * Build a strict 1-to-1 ID-locked prompt where Gemini hears the attached audio/video clip
 * and translates every master anchor [1..K] without ever drifting timestamps or dropping lines.
 */
function buildAnchorLockedChunkPrompt(chunk, totalChunks, masterAnchors, options = {}) {
  const targetLangCode = options.targetLanguage || 'km';
  const targetLang = getLanguageName(targetLangCode);
  const styleGuide = getTranslationStyleGuide(targetLangCode, options.translationStyle || 'dramatic');
  const movieContext = options.movieContext ? `\nMovie / Character Notes: ${options.movieContext}\n` : '';
  const prevContextBlock =
    Array.isArray(options.previousCues) && options.previousCues.length > 0
      ? `\nPREVIOUS SCENE DIALOGUE (FOR CONTINUITY ONLY — DO NOT REPEAT):\n` +
        options.previousCues
          .slice(-4)
          .map((c) => `- ${c.text || ''} => ${c.translatedText || ''}`)
          .join('\n') +
        '\n'
      : '';
  const clipKind = chunk.mediaType === 'video' ? 'video scene clip' : 'audio clip';

  const anchorLines = masterAnchors
    .map((a) => `[${a.id}] (${a.startTime} --> ${a.endTime}) ${a.text || '[Listen to spoken voice at this timestamp]'}`)
    .join('\n');

  return (
    `CRITICAL 100% SYNCHRONIZED DUBBING INSTRUCTION:\n` +
    `You are an elite Cambodian Donghua / Xianxia film dubbing adapter translating Part ${chunk.index + 1}/${totalChunks} (${chunk.durationSec}s ${clipKind}) into ${targetLang}.\n` +
    `Below are the EXACT ${masterAnchors.length} frame-locked dialogue timestamps [1]..[${masterAnchors.length}] detected in this clip.\n\n` +
    `MANDATORY ZERO-MISS & SYNC RULES:\n` +
    `1. Listen carefully to the attached ${clipKind} while reading each numbered [ID] line so you hear speaker gender, character identity, emotional delivery, combat intensity, and fix any minor OCR homophone typos.\n` +
    `2. Output EVERY SINGLE [ID] from [1] to [${masterAnchors.length}] in exact 1-to-1 order — NEVER skip, merge, split, or renumber any [ID]!\n` +
    `3. Only if an [ID] marked "[Listen to spoken voice...]" has zero human dialogue (pure music, battle SFX, grunts, or screams), write "[ID] SKIP" — NEVER output bracketed SFX descriptions like "[សំឡេងប្រយុទ្ធ]". Never skip real spoken dialogue lines!\n` +
    `4. Format EVERY line strictly inside one code block as:\n` +
    `   [ID] SRC: <exact spoken source text> || KM: <natural ${targetLang} dubbing line> || EMO: <angry|sad|excited|surprised|whisper|serious|neutral>\n\n` +
    `${styleGuide}\n` +
    movieContext +
    prevContextBlock +
    `\nFRAME-LOCKED DIALOGUE LINES TO TRANSLATE (1 TO ${masterAnchors.length}):\n` +
    anchorLines +
    `\n\nOutput ONLY a single code block in this exact format (no extra commentary):\n` +
    `\`\`\`text\n` +
    `[1] SRC: 姚云，快走！ || KM: យ៉ាវយុន ប្រញាប់ចាកចេញទៅ! || EMO: excited\n` +
    `[2] SRC: 放肆！给我破！ || KM: ថ្លើមធំណាស់! កំទេចវាទៅ! || EMO: angry\n` +
    `[3] SRC: 多谢前辈出手相助！ || KM: អរគុណព្រឹទ្ធាចារ្យដែលបានចេញមុខជួយ! || EMO: serious\n` +
    `\`\`\``
  );
}

/**
 * Parse Gemini's ID-locked response and bind every translation back onto its exact master anchor timestamp.
 */
function parseAnchorLockedChunkResponse(rawText, masterAnchors, targetLang = 'km') {
  const cleaned = String(rawText || '')
    .replace(/```(?:text|plaintext|srt|vtt)?/gi, '')
    .replace(/```/g, '')
    .replace(/\[cite:\s*\d+\]/gi, '')
    .trim();

  const byId = new Map();
  const lineRegex = /(?:^|\n)\s*(?:[-*•]\s*|\d+[.):]\s+)?(?:\*{1,2})?\[(\d+)\](?:\*{1,2})?\s*[:\-–—]?\s*([\s\S]*?)(?=\n\s*(?:[-*•]\s*|\d+[.):]\s+)?(?:\*{1,2})?\[\d+\](?:\*{1,2})?|\s*$)/g;
  let m;
  while ((m = lineRegex.exec(cleaned)) !== null) {
    const id = parseInt(m[1], 10);
    const body = m[2].trim();
    if (!isNaN(id) && body) {
      byId.set(id, body);
    }
  }

  // Fallback if model returned numbered list (e.g. "1. SRC: ... || KM: ...") without brackets
  if (byId.size === 0) {
    const numRegex = /(?:^|\n)\s*(?:[-*•]\s*)?(?:\*{1,2})?(\d+)[.):](?:\*{1,2})?\s+([\s\S]*?)(?=\n\s*(?:[-*•]\s*)?(?:\*{1,2})?\d+[.):](?:\*{1,2})?\s+|\s*$)/g;
    while ((m = numRegex.exec(cleaned)) !== null) {
      const id = parseInt(m[1], 10);
      const body = m[2].trim();
      if (!isNaN(id) && id >= 1 && id <= masterAnchors.length && body) {
        byId.set(id, body);
      }
    }
  }

  // Fallback if model returned SRT blocks instead of [ID] lines
  if (byId.size === 0) {
    const srtFallback = parseSubtitles(cleaned);
    for (const sc of srtFallback) {
      const p = parseBilingualCueStrict(sc.text, targetLang);
      const candidateId = sc.originalIndex ?? sc.index;
      if (candidateId >= 1 && candidateId <= masterAnchors.length) {
        byId.set(candidateId, `SRC: ${p.text} || KM: ${p.translatedText}`);
      }
    }
  }

  const SKIP_MARKER_RE = /^[\[(]?\s*(?:SKIP|N\/A)\s*[\])]?$/i;
  const SFX_LABEL_RE = /^\s*[\[(][^\]\)]*(?:សំឡេង|sound|sfx|music|打斗|惨叫|嘶吼)[^\]\)]*[\])]\s*$/i;
  const outCues = [];
  for (const anchor of masterAnchors) {
    const rawEntry = byId.get(anchor.id) || '';
    const isHardsubAnchor = anchor.source === 'hardsub' || Boolean(anchor.text && anchor.text.trim());
    // Only allow SKIP for textless VAD-only speech-burst slots; never drop a real on-screen hardsub line!
    if (SKIP_MARKER_RE.test(rawEntry) && !isHardsubAnchor) {
      continue;
    }

    let srcText = anchor.text || '';
    let kmText = '';
    let emotion = null;
    let speaker = null;

    // Extract optional trailing || EMO: ... and || SPK: ... metadata fields before parsing SRC/KM
    let coreEntry = rawEntry;
    const emoMatch = coreEntry.match(/\s*\|\|\s*(?:EMO|EMOTION)\s*:\s*([a-zA-Z\u1780-\u17FF_\-\s]+?)(?=\s*\|\||$)/i);
    if (emoMatch) {
      emotion = normalizeEmotionTag(emoMatch[1].trim());
      coreEntry = coreEntry.replace(emoMatch[0], '').trim();
    }
    const spkMatch = coreEntry.match(/\s*\|\|\s*(?:SPK|SPEAKER)\s*:\s*([^|\n]+?)(?=\s*\|\||$)/i);
    if (spkMatch) {
      speaker = spkMatch[1].trim();
      coreEntry = coreEntry.replace(spkMatch[0], '').trim();
    }

    const pipeMatch = coreEntry.match(/(?:SRC|ORIGINAL)\s*:\s*([\s\S]*?)\s*\|\|\s*(?:KM|TRANSLATION|TARGET)\s*:\s*([\s\S]*)$/i);
    if (pipeMatch) {
      srcText = cleanHardsubOcrText(pipeMatch[1].trim()) || srcText;
      kmText = cleanTranslatedSubtitleText(pipeMatch[2].trim(), targetLang);
    } else if (coreEntry) {
      const p = parseBilingualCueStrict(coreEntry, targetLang);
      if (p.hasExplicitTranslation) {
        srcText = p.text || srcText;
        kmText = p.translatedText;
      } else {
        kmText = cleanTranslatedSubtitleText(
          coreEntry.replace(/^(?:KM|TRANSLATION|TARGET)\s*:\s*/i, ''),
          targetLang
        );
      }
    }

    if (SKIP_MARKER_RE.test(kmText)) continue;
    if (anchor.source === 'vad' && SFX_LABEL_RE.test(kmText)) continue;
    if (!srcText && !kmText) continue;
    outCues.push({
      index: outCues.length + 1,
      startMs: anchor.startMs,
      endMs: anchor.endMs,
      startTime: anchor.startTime,
      endTime: anchor.endTime,
      text: srcText || kmText,
      translatedText: kmText,
      ...(emotion ? { emotion } : {}),
      ...(speaker ? { speaker } : {}),
      _anchorLocked: true
    });
  }
  return outCues;
}

/**
 * Build the prompt sent to Gemini Web Chat when an audio or video chunk from a movie is uploaded
 */
function buildMediaChunkTranscribeAndTranslatePrompt(chunk, totalChunks, options = {}) {
  const targetLangCode = options.targetLanguage || 'km';
  const targetLang = getLanguageName(targetLangCode);
  const styleGuide = getTranslationStyleGuide(targetLangCode, options.translationStyle || 'modern');
  const movieContext = options.movieContext
    ? `\nMovie / Video Context: ${options.movieContext}\n`
    : '';
  const clipKind = chunk.mediaType === 'video' ? 'video scene clip' : 'audio clip';

  const hardsubLines = (options.voiceAnchors?.hardsubSegments || [])
    .map((s) => ({ ...s, text: cleanHardsubOcrText(s?.text) }))
    .filter((s) => s.text && !isLikelyOcrNoiseSegment(s.text));
  const voiceLines = options.voiceAnchors?.whisperCues || [];
  const primaryAnchors = hardsubLines.length > 0 ? hardsubLines : voiceLines;
  const anchorHeader =
    hardsubLines.length > 0
      ? `AUTHORITATIVE ON-SCREEN SUBTITLES & EXACT TIMESTAMPS (CRITICAL — use these exact lines and timestamps as your primary script; use the audio only to fix minor OCR homophone typos or capture unsubtitled spoken shouts, NEVER replace clear on-screen words like "小云舅舅"/"滚吧" with misheard guesses):`
      : `ACOUSTIC VOICE ANCHORS (detected exact speech timestamps in this clip — align every subtitle strictly to these times):`;
  const anchorBlock =
    primaryAnchors.length > 0
      ? `\n${anchorHeader}\n` +
        primaryAnchors
          .slice(0, 100)
          .map((a) => `- [${a.startTime} --> ${a.endTime}] ${a.text}`)
          .join('\n') +
        '\n'
      : '';

  return (
    `CRITICAL INSTRUCTION: You are an elite movie dialogue transcriber and modern ${targetLang} film adapter.\n` +
    `Carefully examine this attached ${clipKind} (${chunk.durationSec}s, Part ${chunk.index + 1}/${totalChunks}).\n` +
    `Transcribe ALL spoken dialogue and translate it directly into modern, natural, conversational ${targetLang} movie subtitles in standard SRT format.\n\n` +
    `MANDATORY ACCURACY & COMPLETENESS RULES:\n` +
    `1. NEVER skip any speaker! Transcribe every character voice, shout, murmur, whisper, spell incantation, and conversation. Capture 100% of the dialogue.\n` +
    `2. In combat or action scenes with loud background music (BGM) and explosions, listen carefully through the music and capture every dialogue line.\n` +
    (chunk.mediaType === 'video'
      ? `3. Look at the on-screen subtitles/hardsubs (e.g. Chinese 简体中文) carefully. Capture every real dialogue line accurately and ignore license stamps or screen watermarks (e.g. 发证机关, 许可证, 1y., 1107).\n`
      : `3. Capture every spoken phrase and combat reaction, ignoring non-dialogue broadcast stamps or OCR artifacts (e.g. 发证机关, 1y., 1107).\n`) +
    `4. For EVERY subtitle cue, output BOTH:\n` +
    `   - ORIGINAL: The verbatim spoken/on-screen dialogue in the original source language (e.g. Chinese 简体中文)\n` +
    `   - TRANSLATION: Complete, clean, natural ${targetLang} spoken dialogue (NEVER leave TRANSLATION untranslated in Chinese, NEVER mix Thai/Lao letters or broken Unicode)\n` +
    `5. STRICT TIMESTAMPS: Measure every timestamp strictly from the VERY START of this clip (00:00:00,000), including any initial silence or background music before speech begins! NEVER add or subtract an artificial offset, and tighten start/end timestamps within 0.2s of when speech actually begins and ends (between 00:00:00,000 and ${formatMsToSrtTime(chunk.durationSec * 1000)}).\n\n` +
    `${styleGuide}\n` +
    anchorBlock +
    `\nDO NOT explain. DO NOT output conversational text, analysis, bullet points, or English introductions.\n` +
    `You MUST output ONLY a valid \`\`\`srt code block in this exact format:\n` +
    `\`\`\`srt\n` +
    `1\n` +
    `00:00:02,500 --> 00:00:05,200\n` +
    `ORIGINAL: 抢先一步！\n` +
    `TRANSLATION: ដណ្តើមមុនមួយជំហានទៅ!\n\n` +
    `2\n` +
    `00:00:06,000 --> 00:00:09,500\n` +
    `ORIGINAL: 许木，你休想逃走！\n` +
    `TRANSLATION: ស៊ូមូ ឯងកុំសង្ឃឹមថារត់រួចឱ្យសោះ!\n` +
    `\`\`\`\n\n` +
    `If there is completely no speech, dialogue, or subtitles throughout this entire clip, output an empty srt block:\n` +
    `\`\`\`srt\n` +
    `\`\`\`\n` +
    movieContext
  );
}

/**
 * Select ONLY Gemini Free Translator accounts (excluding ChatGPT and reserving acc_primary Pro for Stage 2 QA Review).
 * Falls back to all ready Gemini accounts only when no secondary Free translator accounts are available.
 */
function selectTranslatorWorkers(geminiBrowser) {
  const all = typeof geminiBrowser?.getReadyWorkers === 'function' ? geminiBrowser.getReadyWorkers() : [];
  const geminiOnly = all.filter((w) => w && w.provider !== 'chatgpt');
  const freeTranslators = geminiOnly.filter((w) => w.id !== 'acc_primary');
  if (freeTranslators.length > 0) return freeTranslators;
  if (geminiOnly.length > 0) return geminiOnly;
  return [{ id: 'acc_primary' }];
}

/**
 * Helper to retry a browser prompt up to maxAttempts times on transient failure
 */
function saveChunk(file, contents) {
  const tmp = file + '.part';
  try {
    fs.writeFileSync(tmp,contents,{mode:0o600,flush:true});
    fs.renameSync(tmp,file);
  } catch (error) {
    error.checkpointFailed = true;
    throw error;
  }
}

function requiresManualRetry(error) {
  return !!error?.checkpointFailed || !!error?.promptSubmitted || /captcha|challenge|verification|sign[ -]?in|login|quota|cooldown|rate.?limit|too many requests|timed? ?out|session expired|duplicate prompt/i.test(error?.message);
}

async function enqueuePromptWithRetry(geminiBrowser, prompt, promptOptions, maxAttempts = 3) {
  let lastErr;
  const workers = selectTranslatorWorkers(geminiBrowser);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (promptOptions.signal?.aborted) {
      throw new Error('Translation job cancelled by user');
    }
    try {
      const currentOptions = {
        ...promptOptions,
        newChat: attempt > 1 ? true : promptOptions.newChat
      };
      if (attempt > 1 && workers.length > 1) {
        const otherWorkers = workers.filter((w) => w.id !== currentOptions.accountId);
        if (otherWorkers.length > 0) {
          const fallbackWorker = otherWorkers[(attempt - 2) % otherWorkers.length];
          currentOptions.accountId = fallbackWorker.id;
          currentOptions.statusLabel = `[Failover to ${fallbackWorker.email || fallbackWorker.id}] ${promptOptions.statusLabel || ''}`;
        }
      }
      return await geminiBrowser.enqueuePrompt(prompt, currentOptions);
    } catch (err) {
      if (requiresManualRetry(err)) throw err;
      lastErr = err;
      if (promptOptions.signal?.aborted) {
        throw new Error('Translation job cancelled by user');
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
  throw lastErr;
}

/**
 * Shared multi-worker batch runner used by both subtitle translation and Modern Khmer polishing.
 */
async function runBatchedCuePass(cues, geminiBrowser, options, promptBuilder, statusPrefix) {
  const batchSize = Math.max(1, Math.min(100,Math.floor(Number(options.batchSize) || 25)));
  const ranges = sceneBatches(cues,batchSize);
  const totalBatches = ranges.length;
  const targetLang = options.targetLanguage || 'km';
  const onProgress = options.onProgress || (() => {});

  const workerList = selectTranslatorWorkers(geminiBrowser);

  let nextBatchIndex = 0;
  let completedBatches = 0;
  let completedCues = 0;

  async function runBatchWorker(worker) {
    while (nextBatchIndex < totalBatches) {
      if (options.signal?.aborted) {
        throw new Error('Translation job cancelled by user');
      }

      const b = nextBatchIndex++;
      const {start:startIdx,end} = ranges[b];
      const batchCues = cues.slice(startIdx, end+1).filter(c=>!c.humanApproved && !c.locked);
      if (!batchCues.length) {completedBatches++;completedCues+=end-startIdx+1;continue;}
      if (options.phaseName === 'translating_subtitles' && batchCues.every(c => c.batchVerified && c.translatedText)) {
        completedBatches++;
        completedCues+=end-startIdx+1;
        continue;
      }
      const prompt = promptBuilder(batchCues, {
        targetLanguage: targetLang,
        translationStyle: options.translationStyle || 'modern',
        movieContext: [options.batchContext ? options.batchContext(batchCues) : options.movieContext,
          sceneContext(cues,startIdx,end)].filter(Boolean).join('\n')
      });

      onProgress({
        phase: options.phaseName || 'translating_subtitles',
        batchIndex: b + 1,
        totalBatches,
        completedCues,
        totalCues: cues.length,
        percent: Math.round((completedBatches / totalBatches) * 100),
        message: `[${worker.email || worker.id}] ${statusPrefix} batch ${b + 1}/${totalBatches} (lines ${batchCues[0].index}–${batchCues[batchCues.length - 1].index})...`,
        cues
      });

      const responseText = await enqueuePromptWithRetry(geminiBrowser, prompt, {
        model: options.model,
        accountId: worker.id,
        statusLabel: `[${worker.email || worker.id}] ${statusPrefix} batch ${b + 1}/${totalBatches} (${getLanguageName(targetLang)})...`,
        newChat: b === 0 ? Boolean(options.startFreshChat ?? true) : true,
        signal: options.signal,
        onStreamUpdate: (partialText) => {
          if (options.signal?.aborted) return;
          const partialMap = parseBatchTranslationResponse(partialText, batchCues);
          let updated = false;
          for (const cue of batchCues) {
            if (partialMap[cue.index]) {
              const cleanedPartial = cleanTranslatedSubtitleText(partialMap[cue.index], targetLang);
              if (cleanedPartial) {
                cue.translatedText = cleanedPartial;
                updated = true;
              }
            }
          }
          if (updated) {
            onProgress({
              phase: 'streaming_batch',
              batchIndex: b + 1,
              totalBatches,
              completedCues,
              totalCues: cues.length,
              percent: Math.round(((completedBatches + 0.5) / totalBatches) * 100),
              message: `Streaming ${statusPrefix.toLowerCase()} batch ${b + 1}/${totalBatches}...`,
              cues
            });
          }
        }
      });

      options.signal?.throwIfAborted();
      const translatedMap = parseBatchTranslationResponse(responseText, batchCues, {strict: true});
      if (Object.keys(translatedMap).length !== batchCues.length || batchCues.some(c => !translatedMap[c.index]?.trim())) {
        throw new Error('Batch ' + (b + 1) + ' has missing or unexpected subtitle IDs. Resume to retry.');
      }
      for (const cue of batchCues) {
        if (translatedMap[cue.index]) {
          cue.translatedText = cleanTranslatedSubtitleText(translatedMap[cue.index], targetLang);
          cue.batchVerified = !!cue.translatedText;
        }
      }

      completedBatches++;
      completedCues+=end-startIdx+1;
      onProgress({
        phase: 'batch_complete',
        batchIndex: b + 1,
        totalBatches,
        completedCues,
        totalCues: cues.length,
        percent: Math.round((completedBatches / totalBatches) * 100),
        message: `[${worker.email || worker.id}] Completed ${statusPrefix.toLowerCase()} batch ${b + 1}/${totalBatches}`,
        cues
      });

      if (completedBatches < totalBatches) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  await Promise.all(workerList.map((w) => runBatchWorker(w)));
  await ensureAllCuesTranslated(cues, geminiBrowser, options);
  return cues;
}

/**
 * Final cleanliness & completeness pass:
 * - Sanitizes Khmer Unicode and strips any leaked labels/citations across every cue
 * - Finds any cues that are still empty, untranslated (CJK/source echoed), or contaminated (Thai/Lao/broken Unicode)
 * - Automatically re-translates only those faulty cues via Gemini so 100% of cues are clean and translated
 */
async function ensureAllCuesTranslated(cues, geminiBrowser, options = {}) {
  if (!Array.isArray(cues) || cues.length === 0) return cues;
  const targetLang = options.targetLanguage || 'km';
  const onProgress = options.onProgress || (() => {});

  const collectFaultyIndices = () => {
    const bad = [];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      if (cue.humanApproved || cue.locked) continue;
      cue.index ??= i + 1;
      cue.translatedText = cleanTranslatedSubtitleText(cue.translatedText || '', targetLang);
      const chk = detectTranslationIssues(cue.text, cue.translatedText, targetLang);
      if (!chk.ok && !isLikelyOcrNoiseSegment(cue.text)) {
        bad.push(i);
      }
    }
    return bad;
  };

  let faultyIndices = collectFaultyIndices();
  for (let round = 1; round <= 3 && faultyIndices.length > 0; round++) {
    if (options.signal?.aborted) break;

    onProgress({
      phase: 'verifying_translations',
      percent: 96,
      message: `Verifying & repairing ${faultyIndices.length} incomplete or mixed-script subtitle line(s) (pass ${round}/2)...`,
      cues
    });

    const workers = selectTranslatorWorkers(geminiBrowser);
    const workerId = workers.length > 0 ? workers[round % workers.length].id : undefined;

    for (let off = 0; off < faultyIndices.length; off += 20) {
      if (options.signal?.aborted) break;
      const sliceIdx = faultyIndices.slice(off, off + 20);
      const batchCues = sliceIdx.map((idx) => {
        const c = cues[idx];
        const prevC = idx > 0 ? cues[idx - 1] : null;
        const nextC = idx + 1 < cues.length ? cues[idx + 1] : null;
        return {
          ...c,
          index: idx + 1,
          _ctxPrev: prevC ? `${prevC.text} => ${prevC.translatedText || ''}` : '',
          _ctxNext: nextC ? `${nextC.text} => ${nextC.translatedText || ''}` : ''
        };
      });

      const styleGuide = getTranslationStyleGuide(targetLang, options.translationStyle || 'modern');
      const targetName = getLanguageName(targetLang);
      const linesBlock = batchCues
        .map((c) => {
          const ctxParts = [c._ctxPrev ? `prev: ${c._ctxPrev}` : '', c._ctxNext ? `next: ${c._ctxNext}` : '']
            .filter(Boolean)
            .join(' | ');
          const srcClean = String(c.text || '').replace(/\n/g, ' ').trim();
          const badDraft = String(c.translatedText || '').replace(/\n/g, ' ').trim();
          return `[${c.index}] SRC: ${srcClean}${badDraft && badDraft !== srcClean ? ` | FIX_BROKEN: ${badDraft}` : ''}${ctxParts ? ` (${ctxParts})` : ''}`;
        })
        .join('\n');

      const repairPrompt =
        `CRITICAL CLEANUP & TRANSLATION RECOVERY (${targetName}):\n` +
        `The lines below were either left untranslated, missed, or contained broken Unicode / foreign characters (e.g. Thai/Chinese leaked into Khmer).\n` +
        `Translate or repair EVERY [ID] cleanly into pure, natural, modern ${targetName} dialogue.\n\n` +
        `${styleGuide}\n${options.movieContext || ""}\n\n` +
        `OUTPUT ONLY "[ID] clean translated text" lines inside a single code block. Keep every [ID] exact.\n\n` +
        linesBlock;

      try {
        const raw = await enqueuePromptWithRetry(geminiBrowser, repairPrompt, {
          model: options.model,
          accountId: workerId,
          statusLabel: `Cleaning & completing ${sliceIdx.length} subtitle line(s) in ${targetName}...`,
          newChat: true,
          signal: options.signal
        });
        const parsedMap = parseBatchTranslationResponse(raw, batchCues);
        for (const c of batchCues) {
          if (parsedMap[c.index]) {
            cues[c.index - 1].translatedText = cleanTranslatedSubtitleText(parsedMap[c.index], targetLang);
          }
        }
      } catch (err) {
        if (options.signal?.aborted || requiresManualRetry(err)) throw err;
      }
    }

    faultyIndices = collectFaultyIndices();
  }

  // Final deterministic fallback cleanup: never leave empty translatedText, missing timestamps, or leaked prefixes
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].humanApproved || cues[i].locked) continue;
    cues[i].index ??= i + 1;
    if (typeof cues[i].startMs === 'number') {
      cues[i].startTime = formatMsToSrtTime(cues[i].startMs);
    }
    if (typeof cues[i].endMs === 'number') {
      cues[i].endTime = formatMsToSrtTime(cues[i].endMs);
    }
    const cleaned = cleanTranslatedSubtitleText(cues[i].translatedText || '', targetLang);
    cues[i].translatedText = cleaned || cleanTranslatedSubtitleText(cues[i].text || '', targetLang);
  }
  return cues;
}

/**
 * Parse & sanitize Gemini's episode glossary response into clean "SOURCE -> KHMER" lines.
 */
function parseEpisodeGlossaryResponse(rawText, targetLang = 'km') {
  if (!rawText) return '';
  let cleaned = String(rawText).trim();
  const fenceMatch = cleaned.match(/```(?:text|plaintext|markdown|md)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1].trim().length > 5) {
    cleaned = fenceMatch[1].trim();
  }
  cleaned = cleaned
    .replace(/```(?:text|plaintext|markdown|md)?/gi, '')
    .replace(/```/g, '')
    .replace(/\[cite:\s*\d+\]/gi, '')
    .trim();

  const seen = new Set();
  const entries = [];
  let seriesLine = '';
  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.replace(/^\s*(?:[-*•]|\d+[.):])\s*/, '').trim();
    if (!line || line.length > 160) continue;
    const seriesMatch = line.match(/^SERIES\s*[:=\-–—]\s*(.+)$/i);
    if (seriesMatch && !seriesLine) {
      seriesLine = `SERIES: ${seriesMatch[1].replace(/[*`"'“”]/g, '').trim()}`;
      continue;
    }
    const m = line.match(/^([^:=→\->]{1,40}?)\s*(?:->|=>|→|=|:)\s*(.+)$/);
    if (!m) continue;
    const src = m[1].replace(/[*`"'“”]/g, '').trim();
    const dst = cleanTranslatedSubtitleText(m[2].replace(/[*`"'“”]/g, '').trim(), targetLang);
    if (!src || !dst || src === dst) continue;
    const key = src.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(`${src} -> ${dst}`);
    if (entries.length >= 45) break;
  }
  return [seriesLine, ...entries].filter(Boolean).join('\n');
}

/**
 * Automatically analyze the full episode dialogue BEFORE translating chunks to build a unified
 * Character Names / Clans / Skills / Realms glossary so every chunk uses identical Khmer spellings.
 */
async function extractEpisodeGlossaryViaBrowser(sourceLines, geminiBrowser, options = {}) {
  if (options.autoGlossary === false || !geminiBrowser) return '';
  const targetLang = options.targetLanguage || 'km';
  const targetName = getLanguageName(targetLang);

  const uniqueLines = [];
  const seenLine = new Set();
  let totalChars = 0;
  for (const raw of sourceLines || []) {
    const txt = cleanHardsubOcrText(raw) || String(raw || '').trim();
    if (!txt || txt.length < 2 || isLikelyOcrNoiseSegment(txt)) continue;
    if (seenLine.has(txt)) continue;
    seenLine.add(txt);
    uniqueLines.push(txt);
    totalChars += txt.length + 1;
    if (uniqueLines.length >= 260 || totalChars >= 6500) break;
  }

  if (uniqueLines.length < 3) return '';

  const glossaryCacheFile = options.workDir
    ? path.join(options.workDir, `episode_glossary.${targetLang}.txt`)
    : null;
  if (glossaryCacheFile && !options.clearChunkCache && fs.existsSync(glossaryCacheFile)) {
    try {
      const cached = fs.readFileSync(glossaryCacheFile, 'utf8').trim();
      if (cached) return cached;
    } catch (_) {}
  }

  const userNotes = options.movieContext
    ? `\nExisting user notes (preserve these spellings):\n${options.movieContext}\n`
    : '';
  const fileHint = options.fileName ? `\nVideo / Episode File Name: ${options.fileName}\n` : '';

  const prompt =
    `NOVEL / DONGHUA / MOVIE CHARACTER & GLOSSARY ANALYZER (${targetName}):\n` +
    `1. Use an explicit title if known, otherwise label UNKNOWN. Do not guess the series. Possible genres include Donghua / Chinese Novel / Movie series from the filename and episode dialogue below (e.g. Renegade Immortal / 仙逆, Battle Through the Heavens / 斗破苍穹, Perfect World / 完美世界, Swallowed Star / 吞噬星空, Soul Land / 斗罗大陆, Mortal's Journey / 凡人修仙传, etc.).\n` +
    `2. Extract only names, titles, places, ranks and techniques evidenced in the sample. Skip uncertain facts.\n` +
    `3. Propose a provisional glossary for THIS episode so every subtitle chunk uses 100% consistent, accurate ${targetName} names:\n` +
    `   - First line: SERIES: <Identified Novel / Movie Title>\n` +
    `   - Following lines: SOURCE -> KHMER (character names, titles, clans/sects, places, realms, signature skills)\n\n` +
    `RULES:\n` +
    `- Write every target name in 100% PURE, natural Khmer Unicode phonetic script (e.g. 王林 -> វ៉ាងលីន, 清水仙君 -> ម្ចាស់អមតៈ ឈីងស៊ុយ, 望月 -> វ៉ាងយៀក, 姚家 -> ត្រកូលយ៉ាវ, 呼风 -> វិជ្ជាហៅខ្យល់, 雷仙殿 -> វិមានរន្ទះ, 雷仙界 -> ពិភពវិមានរន្ទះ, 雷仙使者 -> បេសកជនវិមានរន្ទះ, 雷仙 -> អមតៈរន្ទះ). NEVER transliterate "仙" as "សៀន" — always translate "仙" as "អមតៈ" (e.g. 封仙大比 -> ការប្រកួតតែងតាំងអមតៈ, 仙界 -> ពិភពអមតៈ, 真仙 -> អមតៈពិត, 仙玉 -> ត្បូងអមតៈ), NEVER use "សៀនរន្ទះ" or "ដំណាក់សៀនរន្ទះ", and NEVER leave partial Pinyin or Latin typos (e.g. NEVER "វ៉ាងយue").\n` +
    `- Output ONLY the SERIES line + compact "SOURCE -> KHMER" lines inside one code block (max 40 most important entries). No explanations.\n` +
    fileHint +
    userNotes +
    `\nEPISODE DIALOGUE SAMPLE:\n` +
    uniqueLines.join('\n') +
    `\n\nOutput ONLY:\n\`\`\`text\nSERIES: Renegade Immortal (仙逆)\n王林 -> វ៉ាងលីន\n清水仙君 -> ម្ចាស់អមតៈ ឈីងស៊ុយ\n姚家 -> ត្រកូលយ៉ាវ\n雷仙殿 -> វិមានរន្ទះ\n雷仙界 -> ពិភពវិមានរន្ទះ\n雷仙 -> អមតៈរន្ទះ\n封仙大比 -> ការប្រកួតតែងតាំងអមតៈ\n\`\`\``;

  try {
    const raw = await enqueuePromptWithRetry(
      geminiBrowser,
      prompt,
      {
        model: options.model,
        statusLabel: `Analyzing episode character names & glossary (${uniqueLines.length} lines)...`,
        newChat: true,
        timeoutMs: 90000,
        signal: options.signal
      },
      2
    );
    const glossary = parseEpisodeGlossaryResponse(raw, targetLang);
    if (glossary && glossaryCacheFile) {
      try {
        fs.mkdirSync(options.workDir, {recursive:true});
        fs.writeFileSync(glossaryCacheFile, glossary, 'utf8');
      } catch (_) {}
    }
    return glossary;
  } catch (err) {
    if (options.signal?.aborted || requiresManualRetry(err)) throw err;
    return '';
  }
}

function mergeMovieContextWithGlossary(baseContext, glossary) {
  const base = String(baseContext || '').trim();
  const gloss = String(glossary || '').trim();
  if (!gloss) return base;
  const block = `EPISODE CHARACTER NAMES & GLOSSARY (MANDATORY — USE THESE EXACT SPELLINGS CONSISTENTLY):\n${gloss}`;
  return base ? `${base}\n\n${block}` : block;
}

/**
 * Translate an array of parsed subtitle cues in batches via Gemini Browser across the account pool
 */
async function translateSubtitleCuesViaBrowser(cues, geminiBrowser, options = {}) {
  let effectiveContext = options.movieContext || '';
  if (options.autoGlossary !== false && Array.isArray(cues) && cues.length >= 6) {
    const onProgress = options.onProgress || (() => {});
    onProgress({
      phase: 'analyzing_glossary',
      percent: 4,
      message: `Analyzing character names & glossary across ${cues.length} subtitle lines...`,
      cues
    });
    let glossary = await extractEpisodeGlossaryViaBrowser(
      cues.map((c) => c.text),
      geminiBrowser,
      options
    );
    if (glossary && options.resolveGlossary) glossary = options.resolveGlossary(glossary);
    if (glossary) {
      effectiveContext = mergeMovieContextWithGlossary(effectiveContext, glossary);
      const count = glossary.split('\n').filter(Boolean).length;
      onProgress({
        phase: 'glossary_ready',
        percent: 8,
        message: `Detected ${count} episode character names & glossary terms — starting translation...`,
        glossary,
        cues
      });
    }
  }
  return runBatchedCuePass(
    cues,
    geminiBrowser,
    { ...options, movieContext: effectiveContext, phaseName: 'translating_subtitles' },
    buildSubtitleBatchPrompt,
    'Translating subtitle'
  );
}

/**
 * Polish existing translated cues into modern, interactive, easy-to-understand Khmer dialogue
 * across the account pool while keeping original timestamps & source text intact.
 */
async function polishSubtitlesViaBrowser(cues, geminiBrowser, options = {}) {
  cues.forEach((c, i) => { c.index ??= i + 1; });
  return runBatchedCuePass(
    cues,
    geminiBrowser,
    { ...options, batchSize: Number(options.batchSize) || 35, phaseName: 'polishing_khmer' },
    buildPolishTranslationPrompt,
    'Modernizing Khmer'
  );
}

/**
 * Full pipeline for translating a video/movie file (.mp4, .mkv, .mov, .webm)
 * Modes:
 * - 'auto': Extract embedded subtitles if available; otherwise upload audio clips to Gemini Chat
 * - 'audio': Split movie audio into MP3 clips & upload to Gemini Chat
 * - 'video': Split movie into lightweight 360p MP4 video clips & upload to Gemini Chat so Gemini watches & listens
 */
async function processVideoTranslationJob(videoPath, geminiBrowser, options = {}) {
  const targetLang = options.targetLanguage || 'km';
  const videoMode = options.videoMode || (options.forceAudioMode ? 'audio' : 'auto');
  const safeBase = path
    .basename(videoPath, path.extname(videoPath))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 40);
  const workDir =
    options.workDir || path.join(process.cwd(), 'data', 'jobs', `movie_${safeBase}`);
  fs.mkdirSync(workDir, { recursive: true });

  const onProgress = options.onProgress || (() => {});

  onProgress({
    phase: 'probing',
    percent: 2,
    message: `Inspecting movie file (${path.basename(videoPath)}) with FFprobe...`
  });

  const probe = await probeVideoFile(videoPath);

  // Path A: Use embedded subtitle track if present and mode is 'auto'
  if (probe.subtitleStreams.length > 0 && videoMode === 'auto') {
    onProgress({
      phase: 'extracting_subtitles',
      percent: 8,
      message: `Found ${probe.subtitleStreams.length} embedded subtitle tracks. Extracting via FFmpeg...`
    });

    for (let s = 0; s < probe.subtitleStreams.length; s++) {
      let started = false;
      try {
        const streamInfo = probe.subtitleStreams[s];
        const extractedSrtPath = path.join(workDir, `extracted_track_${s}.srt`);
        const rawSrt = fs.existsSync(extractedSrtPath) && fs.statSync(extractedSrtPath).size
          ? fs.readFileSync(extractedSrtPath, 'utf8') : await extractEmbeddedSubtitle(videoPath, extractedSrtPath, s);
        const cues = parseSubtitles(rawSrt);

        if (cues.length > 0) {
          onProgress({
            phase: 'translating_subtitles',
            percent: 10,
            message: `Extracted ${cues.length} subtitle lines from embedded track #${s + 1} (${streamInfo.language} / ${streamInfo.title}). Auto-translating via Gemini...`
          });

          started = true;
          if (options.resumeCues?.length === cues.length && cues.every((c,i) =>
            c.index === options.resumeCues[i].index && c.text === options.resumeCues[i].text)) {
            cues.splice(0, cues.length, ...options.resumeCues);
          }
          await translateSubtitleCuesViaBrowser(cues, geminiBrowser, {
            ...options,
            workDir,
            fileName: path.basename(videoPath),
            onProgress
          });

          // Never blindly trust embedded subtitle timestamps: analyze actual speech (Whisper + Silero VAD)
          // and independently re-synchronize translated dialogue to spoken boundaries.
          let finalEmbeddedCues = cues;
          if (options.alignToVoice === true) {
            try {
              onProgress({
                phase: 'aligning_to_speech',
                percent: 94,
                message: 'Synchronizing translated subtitles to actual spoken dialogue (Whisper + Silero VAD)...',
                cues: finalEmbeddedCues
              });
              const aligned = await alignMovieCuesWithVoice(videoPath, workDir, finalEmbeddedCues, {
                targetLanguage: targetLang,
                sourceLanguage: options.sourceAudioLanguage || 'auto'
              });
              if (aligned?.matched && Array.isArray(aligned.cues) && aligned.cues.length === finalEmbeddedCues.length) {
                finalEmbeddedCues = aligned.cues;
              }
            } catch (_) {}
          }

          return {
            mode: 'embedded_subtitles',
            cues: finalEmbeddedCues,
            workDir
          };
        }
      } catch (err) {
        if (started || options.signal?.aborted) throw err;
      }
    }
  }

  // Path B: Audio or Video Clip Upload into Gemini Web Chat
  const mediaType = videoMode === 'video' ? 'video' : 'audio';
  const chunkDurationSec = Number(options.audioChunkDurationSec) || 150;
  onProgress({
    phase: 'splitting_media',
    percent: 5,
    message: `Splitting movie into ${chunkDurationSec}s ${mediaType} segments with FFmpeg...`
  });

  const chunks = await splitVideoMediaIntoChunks(
    videoPath,
    path.join(workDir, `${mediaType}_chunks`),
    chunkDurationSec,
    mediaType
  );

  let voiceTimeline = null;
  if (options.alignToVoice !== false) {
    try {
      onProgress({
        phase: 'extracting_voice_timeline',
        percent: 8,
        message: 'Detecting exact voice speech timestamps across movie (Whisper + Silero VAD)...'
      });
      voiceTimeline = await extractVoiceTimeline(videoPath, workDir, {
        sourceLanguage: options.sourceAudioLanguage || 'auto'
      });
    } catch (_) {}
  }

  // Pre-Translation Episode Glossary Analysis: extract consistent Khmer character names, clans & skills once for all chunks
  let effectiveMovieContext = options.movieContext || '';
  let episodeGlossary = '';
  if (options.autoGlossary !== false && voiceTimeline && !options.signal?.aborted) {
    const sampleLines = [
      ...(voiceTimeline.hardsubSegments || []).map((h) => h?.text),
      ...(voiceTimeline.cues || []).map((w) => w?.text)
    ].filter(Boolean);
    if (sampleLines.length >= 3) {
      onProgress({
        phase: 'analyzing_glossary',
        percent: 9,
        message: `Analyzing episode character names & glossary (${sampleLines.length} lines) before translating...`
      });
      episodeGlossary = await extractEpisodeGlossaryViaBrowser(sampleLines, geminiBrowser, {
        ...options,
        fileName: path.basename(videoPath),
        workDir,
        targetLanguage: targetLang
      });
      if (episodeGlossary && options.resolveGlossary) episodeGlossary = options.resolveGlossary(episodeGlossary);
      if (episodeGlossary) {
        effectiveMovieContext = mergeMovieContextWithGlossary(effectiveMovieContext, episodeGlossary);
        const termCount = episodeGlossary.split('\n').filter(Boolean).length;
        onProgress({
          phase: 'glossary_ready',
          percent: 10,
          message: `Locked ${termCount} episode character names & glossary terms for consistent Khmer translation!`,
          glossary: episodeGlossary
        });
      }
    }
  }

  function alignAndShiftChunkCues(rawChunkCues, offsetMs, durationMs) {
    if (!Array.isArray(rawChunkCues) || rawChunkCues.length === 0) return [];
    const chunkIdx = Math.round(offsetMs / (chunkDurationSec * 1000));
    const chunkEndAbs = offsetMs + durationMs;
    const isLastChunk = offsetMs + durationMs >= chunks[chunks.length - 1].offsetMs + chunks[chunks.length - 1].durationSec * 1000 - 500;

    // Master-anchor locked cues already carry exact frame/VAD timestamps and separated source + translatedText
    if (rawChunkCues.every((c) => c._anchorLocked)) {
      return shiftCuesWithOffset(rawChunkCues, offsetMs, 1)
        .map((sc) => ({
          ...sc,
          text: cleanHardsubOcrText(sc.text) || sc.text,
          translatedText: sc.translatedText ? cleanTranslatedSubtitleText(sc.translatedText, targetLang) : '',
          _chunkIdx: chunkIdx
        }))
        .filter((c) => !isLikelyOcrNoiseSegment(c.text) && (isLastChunk || (c.startMs ?? 0) < chunkEndAbs + 350));
    }

    // Filter out ghost cues hallucinated past the clip duration before running DP alignment
    const inRangeRaw = isLastChunk
      ? rawChunkCues
      : rawChunkCues.filter((c) => (c.startMs ?? 0) < durationMs + 450);

    let aligned = inRangeRaw;
    if (voiceTimeline) {
      const anchors = getChunkVoiceAnchors(voiceTimeline, offsetMs, durationMs);
      if (anchors.whisperCues.length > 0 || (anchors.hardsubSegments && anchors.hardsubSegments.length > 0)) {
        aligned = snapChunkCuesToVoiceAnchors(inRangeRaw, anchors.whisperCues, anchors.vadSegments);
      }
    }
    const shifted = shiftCuesWithOffset(aligned, offsetMs, 1);
    return shifted
      .map((sc) => {
        const p = parseBilingualCueStrict(sc.text, targetLang);
        const cleanedTrans = p.translatedText
          ? cleanTranslatedSubtitleText(p.translatedText, targetLang)
          : '';
        return {
          ...sc,
          text: p.text,
          translatedText: cleanedTrans,
          _chunkIdx: chunkIdx
        };
      })
      .filter((c) => {
        if (isLikelyOcrNoiseSegment(c.text)) return false;
        if (!isLastChunk && (c.startMs ?? 0) >= chunkEndAbs + 350) return false;
        return true;
      });
  }

  function cleanModelSrt(raw) {
    let cleaned = String(raw || '').trim();
    const fenceMatch = cleaned.match(/```(?:srt|vtt|plaintext|text)?\s*([\s\S]*?)```/i);
    if (fenceMatch) cleaned = fenceMatch[1].trim();
    return cleaned
      .replace(/```(?:srt|vtt|plaintext|text)?/gi, '')
      .replace(/```/g, '')
      .replace(/\[cite:\s*\d+\]/gi, '')
      .trim();
  }

  function assessChunkCompleteness(cleanedSrt, parsedCues, anchors) {
    if (!cleanedSrt) return { incomplete: true, reason: 'empty response', missingAnchors: [] };
    if (/\n\s*TRANSLATION\s*:?\s*$/i.test(cleanedSrt)) {
      return { incomplete: true, reason: 'truncated mid-cue', missingAnchors: [] };
    }
    const lastParsed = parsedCues[parsedCues.length - 1];
    if (lastParsed) {
      const p = parseBilingualCueStrict(lastParsed.text, targetLang);
      if (p.text && !p.hasExplicitTranslation && /^ORIGINAL\s*:/i.test(lastParsed.text)) {
        return { incomplete: true, reason: 'missing final translation line', missingAnchors: [] };
      }
    }

    if (parsedCues.length > 0) {
      const untranslatedCount = parsedCues.filter((c) => {
        const p = parseBilingualCueStrict(c.text, targetLang);
        return !p.hasExplicitTranslation || !detectTranslationIssues(p.text, p.translatedText, targetLang).ok;
      }).length;
      if (untranslatedCount > 0) {
        return {
          incomplete: true,
          reason: `${untranslatedCount}/${parsedCues.length} cues untranslated or contaminated`,
          missingAnchors: []
        };
      }
    }

    const mergedExpected = anchors ? buildMasterChunkAnchors(anchors) : [];
    const expected =
      mergedExpected.length > 0
        ? mergedExpected.filter((a) => a.source !== 'vad')
        : anchors?.hardsubSegments?.length > 0
          ? anchors.hardsubSegments.filter((h) => !isLikelyOcrNoiseSegment(cleanHardsubOcrText(h.text)))
          : (anchors?.whisperCues || []).filter((w) => w.hasVad && !isLikelyOcrNoiseSegment(w.text));

    if (expected.length >= 2) {
      // Tight +-400ms / overlap anchor check so individual skipped dialogue lines are caught
      const missingAnchors = expected.filter((a) => {
        const aMid = (a.startMs + a.endMs) / 2;
        return !parsedCues.some(
          (c) =>
            (Math.min(c.endMs, a.endMs) - Math.max(c.startMs, a.startMs) >= 200) ||
            (aMid >= c.startMs - 400 && aMid <= c.endMs + 400)
        );
      });
      if (parsedCues.length < Math.ceil(expected.length * 0.92) || missingAnchors.length >= 1) {
        return {
          incomplete: true,
          reason: `only ${parsedCues.length}/${expected.length} expected anchor lines covered (${missingAnchors.length} missing)`,
          missingAnchors
        };
      }
    }
    return { incomplete: false, reason: null, missingAnchors: [] };
  }

  // Clear stale cached chunk SRTs when starting a fresh translation / re-translation job
  if (options.clearChunkCache) {
    try {
      const chunkDir = path.dirname(chunks[0]?.filePath || '');
      if (chunkDir && fs.existsSync(chunkDir)) {
        for (const f of fs.readdirSync(chunkDir)) {
          if (/^chunk_\d+\..*\.srt$/i.test(f)) {
            try { fs.unlinkSync(path.join(chunkDir, f)); } catch (_) {}
          }
        }
      }
    } catch (_) {}
  }

  const workerList = selectTranslatorWorkers(geminiBrowser);

  const chunkResults = new Array(chunks.length);
  let nextChunkIndex = 0;
  let completedCount = 0;

  function assembleCurrentCues() {
    const list = [];
    const stripPunct = (s) => String(s || '').replace(/[^\p{L}\p{N}]/gu, '');
    const boundarySim = (a, b) => {
      if (!a || !b) return 0;
      if (a === b) return 1;
      const setA = new Set([...a]);
      let hit = 0;
      for (const ch of b) if (setA.has(ch)) hit++;
      return hit / Math.max(a.length, b.length);
    };
    for (let c = 0; c < chunks.length; c++) {
      if (chunkResults[c]) {
        for (const cue of chunkResults[c]) {
          // Deduplicate exact boundary echoes across consecutive FFmpeg chunk cuts without dropping distinct short lines
          const curNorm = stripPunct(cue.text);
          const isBoundaryEcho =
            curNorm !== '' &&
            list.slice(-5).some((prev) => {
              if (cue._chunkIdx === prev._chunkIdx) return false;
              const dt = Math.abs((cue.startMs ?? 0) - (prev.startMs ?? 0));
              const prevNorm = stripPunct(prev.text);
              return dt <= 2500 && prevNorm === curNorm;
            });
          // Retain both detections for review. Repeated lines can be intentional.
          if (isBoundaryEcho) cue.possibleBoundaryEcho = true;
          const { _chunkIdx, ...cleanCue } = cue;
          list.push({ ...cleanCue, _chunkIdx });
        }
      }
    }
    return list.map(({ _chunkIdx, ...cue }, idx) => ({ ...cue, index: idx + 1 }));
  }

  const failedChunkMap = new Map();

  async function processSingleChunk(i, worker) {
      const chunk = chunks[i];
      const chunkSrtFile = path.join(
        path.dirname(chunk.filePath),
        `chunk_${String(i).padStart(3, '0')}.${targetLang}.srt`
      );

      const chunkVoiceAnchors = voiceTimeline
        ? getChunkVoiceAnchors(voiceTimeline, chunk.offsetMs, chunk.durationSec * 1000)
        : null;

      const masterAnchors = buildMasterChunkAnchors(chunkVoiceAnchors, chunk.durationSec * 1000);

      // 1. Check if this chunk was already translated in a previous run and cached completely on disk
      let cachedCues = [];
      if (fs.existsSync(chunkSrtFile)) {
        let isCached = false;
        try {
          const cachedContent = fs.readFileSync(chunkSrtFile, 'utf8').trim();
          if (cachedContent) {
            cachedCues = parseSubtitles(cachedContent);
            const check = assessChunkCompleteness(cachedContent, cachedCues, chunkVoiceAnchors);
            isCached = !check.incomplete;
          } else {
            // Never treat an empty cached SRT as valid if this chunk has detected dialogue/hardsub anchors
            isCached = masterAnchors.filter((a) => a.text).length === 0;
          }
        } catch (_) {}

        if (isCached) {
          // Preserve already-aligned cached timestamps instead of re-snapping onto noisy Whisper cues
          const restoredCues = cachedCues.map((c) => {
            const p = parseBilingualCueStrict(c.text, targetLang);
            return {
              ...c,
              text: p.text,
              translatedText: p.translatedText || '',
              _anchorLocked: Boolean(chunkVoiceAnchors?.hasHardsubs || (chunkVoiceAnchors?.whisperCues?.length > 0))
            };
          });
          chunkResults[i] = alignAndShiftChunkCues(restoredCues, chunk.offsetMs, chunk.durationSec * 1000);
          completedCount++;
          const currentCues = assembleCurrentCues();
          onProgress({
            phase: 'chunk_complete',
            chunkIndex: completedCount,
            totalChunks: chunks.length,
            percent: Math.round(10 + (completedCount / chunks.length) * 85),
            message: `Restored ${mediaType} segment ${i + 1}/${chunks.length} from cache`,
            cues: currentCues
          });
          if (typeof options.onIntermediateSave === 'function') {
            try {
              options.onIntermediateSave(currentCues);
            } catch (_) {}
          }
          return;
        }
      }

      onProgress({
        phase: 'transcribing_media_chunk',
        chunkIndex: completedCount + 1,
        totalChunks: chunks.length,
        percent: Math.round(10 + (completedCount / chunks.length) * 85),
        message: `[Account: ${worker.email || worker.id}] Translating ${mediaType} clip ${i + 1}/${chunks.length} (${masterAnchors.length > 0 ? `${masterAnchors.length} locked sync anchors` : formatMsToSrtTime(chunk.offsetMs)})...`,
        cues: assembleCurrentCues()
      });

      let chunkCues = [];
      let cleanedSrt = '';

      if (masterAnchors.length > 0) {
        // 1-to-1 Frame-Locked Master Anchor Mode: zero dropped lines, zero timestamp drift
        const prevChunkCues = i > 0 && Array.isArray(chunkResults[i - 1]) ? chunkResults[i - 1].slice(-4) : [];
        const lockedPrompt = buildAnchorLockedChunkPrompt(chunk, chunks.length, masterAnchors, {
          targetLanguage: targetLang,
          translationStyle: options.translationStyle || 'dramatic',
          movieContext: effectiveMovieContext,
          previousCues: prevChunkCues
        });

        let mediaLockedOk = false;
        try {
          const responseText = await enqueuePromptWithRetry(geminiBrowser, lockedPrompt, {
            filePath: chunk.filePath,
            model: options.model,
            accountId: worker.id,
            statusLabel: `[${worker.email || worker.id}] Synchronized dubbing clip ${i + 1}/${chunks.length} (${masterAnchors.length} lines)...`,
            newChat: true,
            timeoutMs: 240000,
            signal: options.signal
          });

          chunkCues = parseAnchorLockedChunkResponse(responseText, masterAnchors, targetLang);
          mediaLockedOk = chunkCues.length > 0;
        } catch (mediaErr) {
          if (options.signal?.aborted || requiresManualRetry(mediaErr)) throw mediaErr;
          // Fall back to text-only anchor translation if we already have OCR/Whisper anchor text
          const textAnchors = masterAnchors.filter((a) => a.text && a.text.trim());
          if (textAnchors.length > 0) {
            onProgress({
              phase: 'transcribing_media_chunk',
              chunkIndex: completedCount + 1,
              totalChunks: chunks.length,
              percent: Math.round(10 + (completedCount / chunks.length) * 85),
              message: `[Fallback] Media upload failed for clip ${i + 1}/${chunks.length} (${mediaErr.message}); translating ${textAnchors.length} locked timestamp anchors in text-only mode so zero timestamps are lost...`,
              cues: assembleCurrentCues()
            });
            chunkCues = textAnchors.map((a, idx) => ({
              index: idx + 1,
              startMs: a.startMs,
              endMs: a.endMs,
              startTime: a.startTime,
              endTime: a.endTime,
              text: a.text,
              translatedText: '',
              _anchorLocked: true
            }));
            mediaLockedOk = true;
          } else {
            throw mediaErr;
          }
        }

        // If media response returned 0 cues despite known text anchors, seed directly from masterAnchors
        if (!mediaLockedOk || chunkCues.length === 0) {
          const textAnchors = masterAnchors.filter((a) => a.text && a.text.trim());
          if (textAnchors.length > 0) {
            chunkCues = textAnchors.map((a, idx) => ({
              index: idx + 1,
              startMs: a.startMs,
              endMs: a.endMs,
              startTime: a.startTime,
              endTime: a.endTime,
              text: a.text,
              translatedText: '',
              _anchorLocked: true
            }));
          }
        }

        // Immediately recover any single skipped or untranslated anchor line in this chunk
        const hasMissing = chunkCues.some(
          (c) => !c.translatedText || !detectTranslationIssues(c.text, c.translatedText, targetLang).ok
        );
        if (hasMissing) {
          await ensureAllCuesTranslated(chunkCues, geminiBrowser, {
            ...options,
            translationStyle: options.translationStyle || 'dramatic',
            targetLanguage: targetLang
          });
        }

        if (chunkCues.length > 0) {
          const srtBlocks = chunkCues.map(
            (c, idx) =>
              `${idx + 1}\n${c.startTime} --> ${c.endTime}\nORIGINAL: ${c.text}\nTRANSLATION: ${c.translatedText || ''}`
          );
          cleanedSrt = srtBlocks.join('\n\n') + '\n';
          saveChunk(chunkSrtFile,cleanedSrt);
        }
      } else {
        const prompt = buildMediaChunkTranscribeAndTranslatePrompt(chunk, chunks.length, {
          targetLanguage: targetLang,
          translationStyle: options.translationStyle || 'dramatic',
          movieContext: effectiveMovieContext,
          voiceAnchors: chunkVoiceAnchors
        });

        const responseText = await enqueuePromptWithRetry(geminiBrowser, prompt, {
          filePath: chunk.filePath,
          model: options.model,
          accountId: worker.id,
          statusLabel: `[${worker.email || worker.id}] Translating movie clip ${i + 1}/${chunks.length} to ${getLanguageName(targetLang)}...`,
          newChat: true,
          timeoutMs: 240000,
          signal: options.signal
        });

        cleanedSrt = cleanModelSrt(responseText);
        chunkCues = parseSubtitles(cleanedSrt);

        // Clean trailing incomplete cue if truncated mid-stream, and recover any skipped/truncated anchor ranges automatically
        chunkCues = chunkCues.filter((c) => {
          const p = parseBilingualCueStrict(c.text);
          if (isLikelyOcrNoiseSegment(p.text)) return false;
          return !(p.text && !p.hasExplicitTranslation && /^ORIGINAL\s*:/i.test(c.text));
        });
        const check = assessChunkCompleteness(cleanedSrt, chunkCues, chunkVoiceAnchors);
        if (check.incomplete) {
          const expected =
            chunkVoiceAnchors?.hardsubSegments?.length > 0
              ? chunkVoiceAnchors.hardsubSegments
              : (chunkVoiceAnchors?.whisperCues || []).filter((w) => w.hasVad);
          const missingList =
            check.missingAnchors.length > 0
              ? check.missingAnchors
              : expected.filter((a) => !chunkCues.some((c) => Math.abs(c.startMs - a.startMs) <= 2500));

          try {
            const allWorkers = selectTranslatorWorkers(geminiBrowser);
            const retryWorker = allWorkers.find((w) => w.id !== worker.id) || worker;
            const recoveryAnchors = missingList.length > 0 ? missingList : expected;
            const recoveryPrompt =
              missingList.length > 0 && chunkCues.length > 0
                ? `CRITICAL CONTINUATION: The previous transcription of this clip missed or cut off these exact segments. Translate EVERY ONE of the lines below cleanly in standard SRT format with ORIGINAL + TRANSLATION (${getLanguageName(targetLang)}):\n\n` +
                  `${getTranslationStyleGuide(targetLang, options.translationStyle || 'dramatic')}\n\n` +
                  `MISSING LINES TO TRANSLATE:\n` +
                  recoveryAnchors.map((a, idx) => `${idx + 1}. [${a.startTime} --> ${a.endTime}] ${a.text}`).join('\n') +
                  `\n\nOutput ONLY a single valid \`\`\`srt block covering these timestamps cleanly.`
                : prompt + `\n\nIMPORTANT: Output 100% of every line from start to finish without truncating or skipping!`;

            const recoveryRaw = await enqueuePromptWithRetry(geminiBrowser, recoveryPrompt, {
              filePath: missingList.length > 0 && chunkCues.length > 0 ? undefined : chunk.filePath,
              model: options.model,
              accountId: retryWorker.id,
              statusLabel: `[${retryWorker.email || retryWorker.id}] Recovering missing dialogue in clip ${i + 1}/${chunks.length}...`,
              newChat: true,
              timeoutMs: 240000,
              signal: options.signal
            });
            const recCleaned = cleanModelSrt(recoveryRaw);
            const recCues = parseSubtitles(recCleaned).filter((c) => {
              const p = parseBilingualCueStrict(c.text);
              if (isLikelyOcrNoiseSegment(p.text)) return false;
              return !(p.text && !p.hasExplicitTranslation && /^ORIGINAL\s*:/i.test(c.text));
            });
            if (missingList.length > 0 && chunkCues.length > 0 && recCues.length > 0) {
              const merged = [...chunkCues];
              for (const rc of recCues) {
                const dup = merged.some((ec) => Math.abs(ec.startMs - rc.startMs) < 1200);
                if (!dup) merged.push(rc);
              }
              merged.sort((a, b) => a.startMs - b.startMs);
              chunkCues = merged.map((c, idx) => ({ ...c, index: idx + 1 }));
              cleanedSrt = formatCuesToSrt(chunkCues, { useTranslated: false, bilingual: false });
            } else if (recCues.length > chunkCues.length) {
              chunkCues = recCues;
              cleanedSrt = recCleaned;
            }
          } catch (error) {
            if (requiresManualRetry(error) || options.signal?.aborted) throw error;
          }
        }

        const normalizedToSave = chunkCues.length > 0 ? formatCuesToSrt(chunkCues, { useTranslated: false, bilingual: false }) : cleanedSrt;
        saveChunk(chunkSrtFile,normalizedToSave);
      }

      chunkResults[i] = alignAndShiftChunkCues(chunkCues, chunk.offsetMs, chunk.durationSec * 1000);
      completedCount++;
      const currentCues = assembleCurrentCues();

      if (typeof options.onIntermediateSave === 'function') {
        try {
          options.onIntermediateSave(currentCues);
        } catch (_) {}
      }

      onProgress({
        phase: 'chunk_complete',
        chunkIndex: completedCount,
        totalChunks: chunks.length,
        percent: Math.round(10 + (completedCount / chunks.length) * 85),
        message: `[${worker.email || worker.id}] Translated segment ${i + 1}/${chunks.length} (${currentCues.length} subtitle lines so far)`,
        cues: currentCues
      });
  }

  async function runChunkWorker(worker) {
    while (nextChunkIndex < chunks.length) {
      if (options.signal?.aborted) {
        throw new Error('Translation job cancelled by user');
      }
      const i = nextChunkIndex++;
      try {
        await processSingleChunk(i, worker);
        failedChunkMap.delete(i);
      } catch (err) {
        if (options.signal?.aborted) {
          throw new Error('Translation job cancelled by user');
        }
        if (requiresManualRetry(err)) throw err;
        failedChunkMap.set(i, err);
        onProgress({
          phase: 'transcribing_media_chunk',
          chunkIndex: completedCount,
          totalChunks: chunks.length,
          percent: Math.round(10 + (completedCount / chunks.length) * 85),
          message: `Segment ${i + 1}/${chunks.length} failed on [${worker.email || worker.id}] (${err.message}); queued for automatic rescue pass...`,
          cues: assembleCurrentCues()
        });
      }
    }
  }

  await Promise.all(workerList.map((w) => runChunkWorker(w)));

  // Automatic Rescue Pass: retry any failed chunks sequentially across all accounts so no 3-minute hole is ever left behind
  for (let rescueRound = 1; rescueRound <= 2 && failedChunkMap.size > 0; rescueRound++) {
    const pendingIndices = Array.from(failedChunkMap.keys()).sort((a, b) => a - b);
    for (let k = 0; k < pendingIndices.length; k++) {
      if (options.signal?.aborted) {
        throw new Error('Translation job cancelled by user');
      }
      const chunkIdx = pendingIndices[k];
      const rescueWorker = workerList[(rescueRound + k) % workerList.length];
      onProgress({
        phase: 'transcribing_media_chunk',
        chunkIndex: completedCount,
        totalChunks: chunks.length,
        percent: Math.round(10 + (completedCount / chunks.length) * 85),
        message: `[Rescue Round ${rescueRound}/2 -> ${rescueWorker.email || rescueWorker.id}] Retrying missing segment ${chunkIdx + 1}/${chunks.length}...`,
        cues: assembleCurrentCues()
      });
      await new Promise((r) => setTimeout(r, 2500));
      try {
        await processSingleChunk(chunkIdx, rescueWorker);
        failedChunkMap.delete(chunkIdx);
      } catch (err) {
        if (options.signal?.aborted) {
          throw new Error('Translation job cancelled by user');
        }
        if (requiresManualRetry(err)) throw err;
        failedChunkMap.set(chunkIdx, err);
      }
    }
  }

  if (failedChunkMap.size > 0) {
    const missingSummary = Array.from(failedChunkMap.keys())
      .sort((a, b) => a - b)
      .map((idx) => {
        const ch = chunks[idx];
        const startStr = formatMsToSrtTime(ch.offsetMs);
        const endStr = formatMsToSrtTime(ch.offsetMs + ch.durationSec * 1000);
        return `Part ${idx + 1} (${startStr}–${endStr})`;
      })
      .join(', ');
    const firstErr = failedChunkMap.values().next().value;
    throw new Error(
      `Incomplete translation — failed to recover ${missingSummary} after rescue retries: ${firstErr?.message || 'unknown error'}`
    );
  }

  let allCues = assembleCurrentCues();

  // Whole-Movie Missing-Timestamp Audit & Auto-Patch:
  // Catch any individual hardsub or VAD-backed Whisper line missed across all chunks and translate+splice it back in.
  if (voiceTimeline) {
    const calcOverlap = (s, e, cuesList) =>
      cuesList.reduce((sum, c) => sum + Math.max(0, Math.min(e, c.endMs) - Math.max(s, c.startMs)), 0);

    const expectedAll = [];
    const hsAll = (voiceTimeline.hardsubSegments || [])
      .map((h) => ({ startMs: h.startMs, endMs: h.endMs, text: cleanHardsubOcrText(h?.text), source: 'hardsub' }))
      .filter((h) => h.text && !isLikelyOcrNoiseSegment(h.text));
    expectedAll.push(...hsAll);

    const hasFullHardsubs = hsAll.length >= 20;
    if (!hasFullHardsubs) {
      for (const w of voiceTimeline.cues || []) {
        const txt = String(w?.text || '').trim();
        if (!w.hasVad || !txt || (w.endMs - w.startMs) < 350) continue;
        if (/^\[(?:MUSIC|APPLAUSE|LAUGHTER|BLANK_AUDIO)\]$/i.test(txt) || /♪/.test(txt) || isLikelyOcrNoiseSegment(txt)) continue;
        const dur = w.endMs - w.startMs;
        const ov = calcOverlap(w.startMs, w.endMs, expectedAll);
        if (ov < Math.min(450, dur * 0.4)) {
          expectedAll.push({ startMs: w.startMs, endMs: w.endMs, text: txt, source: 'whisper' });
        }
      }
    }

    const missingAnchors = expectedAll.filter((a) => {
      const aMid = (a.startMs + a.endMs) / 2;
      return !allCues.some(
        (c) =>
          (Math.min(c.endMs, a.endMs) - Math.max(c.startMs, a.startMs) >= 150) ||
          (aMid >= c.startMs - 350 && aMid <= c.endMs + 350)
      );
    });

    if (missingAnchors.length > 0 && !options.signal?.aborted) {
      onProgress({
        phase: 'translating_subtitles',
        chunkIndex: chunks.length,
        totalChunks: chunks.length,
        percent: 96,
        message: `Recovering ${missingAnchors.length} missing timestamp line(s) detected in final audit...`,
        cues: allCues
      });
      const patchCues = missingAnchors.map((a, idx) => ({
        index: idx + 1,
        startMs: a.startMs,
        endMs: Math.max(a.startMs + 350, a.endMs),
        startTime: formatMsToSrtTime(a.startMs),
        endTime: formatMsToSrtTime(Math.max(a.startMs + 350, a.endMs)),
        text: a.text,
        translatedText: ''
      }));
      try {
        await ensureAllCuesTranslated(patchCues, geminiBrowser, {
          ...options,
          targetLanguage: targetLang
        });
        const validPatches = patchCues.filter((c) => c.translatedText && c.translatedText.trim());
        if (validPatches.length > 0) {
          allCues = [...allCues, ...validPatches].sort((a, b) => a.startMs - b.startMs);
          if (typeof options.onIntermediateSave === 'function') {
            try {
              options.onIntermediateSave(allCues);
            } catch (_) {}
          }
        }
      } catch (_) {}
    }
  }

  // Guarantee every cue across all chunks has clean Unicode and complete target translation
  await ensureAllCuesTranslated(allCues, geminiBrowser, {
    ...options,
    targetLanguage: targetLang
  });

  // Smooth boundary overlaps across adjacent chunks without altering synced dialogue inside chunks
  for (let i = 0; i < allCues.length; i++) {
    allCues[i].endMs = Math.max(allCues[i].startMs + 400, allCues[i].endMs);
    if (i > 0 && allCues[i].startMs < allCues[i - 1].endMs) {
      if (allCues[i].startMs >= allCues[i - 1].startMs + 420) {
        allCues[i - 1].endMs = allCues[i].startMs - 20;
        allCues[i - 1].endTime = formatMsToSrtTime(allCues[i - 1].endMs);
      } else {
        allCues[i].startMs = allCues[i - 1].endMs + 20;
        if (allCues[i].endMs <= allCues[i].startMs + 400) {
          allCues[i].endMs = allCues[i].startMs + 600;
        }
      }
    }
    // Chunk-local identities are unique only inside the source clip.
    allCues[i].index = allCues[i].originalId = allCues[i].subtitleId = i + 1;
    allCues[i].startTime = formatMsToSrtTime(allCues[i].startMs);
    allCues[i].endTime = formatMsToSrtTime(allCues[i].endMs);
  }

  // Prune heavy temporary media chunk files once subtitle extraction & translation succeeded;
  // keep lightweight chunk SRTs and voice timeline JSON for instant Align Voice / Modernize re-use.
  try {
    const tempChunkDir = path.dirname(chunks[0]?.filePath || '');
    if (tempChunkDir && fs.existsSync(tempChunkDir)) {
      for (const f of fs.readdirSync(tempChunkDir)) {
        if (/^(audio_chunk_|video_chunk_).*\.(mp3|mp4|wav|m4a)$/i.test(f)) {
          try { fs.unlinkSync(path.join(tempChunkDir, f)); } catch (_) {}
        }
      }
    }
  } catch (_) {}

  return {
    mode: `${mediaType}_transcription_translation`,
    cues: allCues,
    workDir,
    episodeGlossary
  };
}

/**
 * Re-align an existing translated cue list across all movie chunks using Whisper + Silero VAD.
 * Preserves existing translations and user edits while fixing timestamps per chunk.
 */
async function alignMovieCuesWithVoice(filePath, workDir, existingCues, options = {}) {
  const voiceTimeline = await extractVoiceTimeline(filePath, workDir, {
    sourceLanguage: options.sourceLanguage || 'auto',
    force: Boolean(options.force)
  });
  const hasWhisper = Array.isArray(voiceTimeline?.cues) && voiceTimeline.cues.length > 0;
  const hasHardsubs = Array.isArray(voiceTimeline?.hardsubSegments) && voiceTimeline.hardsubSegments.length > 0;
  if (!voiceTimeline || (!hasWhisper && !hasHardsubs)) {
    return { cues: existingCues, matched: false };
  }

  const chunkDurationSec = Number(options.chunkDurationSec) || 150;
  const chunkDurationMs = chunkDurationSec * 1000;
  const targetLang = options.targetLanguage || 'km';
  const chunksDir = path.join(workDir, 'audio_chunks');
  const maxStartMs = (existingCues || []).reduce((m, c) => Math.max(m, c.startMs || 0), 0);
  const numChunks = Math.max(1, Math.ceil((maxStartMs + 1) / chunkDurationMs));

  let chunkRawGroups = [];
  let totalCachedCount = 0;
  for (let i = 0; i < numChunks; i++) {
    const chunkSrt = path.join(chunksDir, `chunk_${String(i).padStart(3, '0')}.${targetLang}.srt`);
    if (fs.existsSync(chunkSrt)) {
      const parsed = parseSubtitles(fs.readFileSync(chunkSrt, 'utf8'));
      chunkRawGroups.push({ offsetMs: i * chunkDurationMs, rawCues: parsed });
      totalCachedCount += parsed.length;
    } else {
      chunkRawGroups = [];
      break;
    }
  }

  const alignedAll = [];
  if (chunkRawGroups.length > 0 && totalCachedCount === existingCues.length) {
    let cursor = 0;
    for (const grp of chunkRawGroups) {
      const n = grp.rawCues.length;
      if (n === 0) continue;
      const sliceExisting = existingCues.slice(cursor, cursor + n);
      cursor += n;
      const anchors = getChunkVoiceAnchors(voiceTimeline, grp.offsetMs, chunkDurationMs);
      const snapped = snapChunkCuesToVoiceAnchors(grp.rawCues, anchors.whisperCues, anchors.vadSegments);
      const shifted = shiftCuesWithOffset(snapped, grp.offsetMs, 1);
      for (let k = 0; k < n; k++) {
        alignedAll.push({
          ...sliceExisting[k],
          startMs: shifted[k].startMs,
          endMs: shifted[k].endMs,
          startTime: shifted[k].startTime,
          endTime: shifted[k].endTime
        });
      }
    }
  } else {
    for (let i = 0; i < numChunks; i++) {
      const off = i * chunkDurationMs;
      const nextOff = (i + 1) * chunkDurationMs;
      const sliceExisting = existingCues.filter((c) => {
        const s = c.startMs || 0;
        if (numChunks === 1) return true;
        if (i === 0) return s < nextOff;
        if (i === numChunks - 1) return s >= off;
        return s >= off && s < nextOff;
      });
      if (sliceExisting.length === 0) continue;
      const relInput = sliceExisting.map((c) => ({
        ...c,
        startMs: Math.max(0, (c.startMs || 0) - off),
        endMs: Math.max(200, (c.endMs || 0) - off)
      }));
      const anchors = getChunkVoiceAnchors(voiceTimeline, off, chunkDurationMs);
      const snapped = snapChunkCuesToVoiceAnchors(relInput, anchors.whisperCues, anchors.vadSegments);
      const shifted = shiftCuesWithOffset(snapped, off, 1);
      for (let k = 0; k < sliceExisting.length; k++) {
        alignedAll.push({
          ...sliceExisting[k],
          startMs: shifted[k].startMs,
          endMs: shifted[k].endMs,
          startTime: shifted[k].startTime,
          endTime: shifted[k].endTime
        });
      }
    }
  }

  for (let i = 0; i < alignedAll.length; i++) {
    alignedAll[i].endMs = Math.max(alignedAll[i].startMs + 400, alignedAll[i].endMs);
    if (i > 0 && alignedAll[i].startMs < alignedAll[i - 1].endMs) {
      if (alignedAll[i].startMs >= alignedAll[i - 1].startMs + 420) {
        alignedAll[i - 1].endMs = alignedAll[i].startMs - 20;
        alignedAll[i - 1].endTime = formatMsToSrtTime(alignedAll[i - 1].endMs);
      } else {
        alignedAll[i].startMs = alignedAll[i - 1].endMs + 20;
        if (alignedAll[i].endMs <= alignedAll[i].startMs + 400) {
          alignedAll[i].endMs = alignedAll[i].startMs + 600;
        }
      }
    }
    alignedAll[i].index ??= i + 1;
    alignedAll[i].startTime = formatMsToSrtTime(alignedAll[i].startMs);
    alignedAll[i].endTime = formatMsToSrtTime(alignedAll[i].endMs);
  }

  return { cues: alignedAll, matched: true, voiceTimeline };
}

/**
 * Mux soft subtitles (.srt) into an output .mkv or .mp4 video file using FFmpeg
 */
async function muxSubtitlesIntoVideo(videoPath, srtPath, outputVideoPath, languageCode = 'khm') {
  const ext = path.extname(outputVideoPath).toLowerCase();
  const subtitleCodec = ext === '.mkv' ? 'srt' : 'mov_text';
  const langIso = languageCode === 'km' ? 'khm' : languageCode;

  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    videoPath,
    '-i',
    srtPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-map',
    '1:0',
    '-c:v',
    'copy',
    '-c:a',
    'copy',
    '-c:s',
    subtitleCodec,
    '-metadata:s:s:0',
    `language=${langIso}`,
    '-metadata:s:s:0',
    `title=${getLanguageName(languageCode)}`,
    '-disposition:s:0',
    'default',
    outputVideoPath
  ], { maxBuffer: 20 * 1024 * 1024 });

  return outputVideoPath;
}

module.exports = {
  LANGUAGE_LABELS,
  TRANSLATION_STYLES,
  getLanguageName,
  getTranslationStyleGuide,
  probeVideoFile,
  extractEmbeddedSubtitle,
  splitVideoMediaIntoChunks,
  translateSubtitleCuesViaBrowser,
  polishSubtitlesViaBrowser,
  processVideoTranslationJob,
  alignMovieCuesWithVoice,
  muxSubtitlesIntoVideo,
  burnSubtitlesIntoVideo,
  formatCuesToSrt,
  formatCuesToVtt,
  parseBilingualCueText,
  parseBilingualCueStrict,
  buildMasterChunkAnchors,
  parseAnchorLockedChunkResponse,
  ensureAllCuesTranslated,
  parseEpisodeGlossaryResponse,
  extractEpisodeGlossaryViaBrowser,
  mergeMovieContextWithGlossary
};
