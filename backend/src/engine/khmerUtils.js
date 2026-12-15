/**
 * Khmer Unicode Normalization, Sanitization & Translation Completeness Utilities
 * Prevents broken Unicode clusters (dotted circles, swapped vowels/shifters/coengs,
 * deprecated inherent vowels, zero-width noise, and Thai/Lao/CJK script leakage).
 */

const KHMER_CHAR_RE = /[\u1780-\u17FF]/;
const KHMER_LETTER_RE = /[\u1780-\u17B3]/;
const CJK_KANA_HANGUL_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF]/;
const FOREIGN_SE_ASIA_RE = /[\u0E00-\u0E7F\u0E80-\u0EFF\u1000-\u109F]/; // Thai, Lao, Myanmar
const CORRUPT_CHAR_RE = /[\uFFFD\u25CC\u17B4\u17B5]/;

// Consonants that take Triisap (៊ U+17CA) vs Muusikatoan (៉ U+17C9) when mistakenly typed with ុ (U+17BB)
const TRIISAP_BASE_CONSONANTS = 'កខចឆដឋណតថផសហឡអ';
const MUUSIKATOAN_BASE_CONSONANTS = 'បគឃងជឈញឌឍទធនពភមយរលវ';

const FAKE_U_TRIISAP_RE = new RegExp(
  `([${TRIISAP_BASE_CONSONANTS}](?:\\u17D2[\\u1780-\\u17A2])*)\\u17BB([\\u17B7\\u17B8\\u17B9\\u17BA\\u17BE])`,
  'g'
);
const FAKE_U_MUUSIKATOAN_RE = new RegExp(
  `([${MUUSIKATOAN_BASE_CONSONANTS}](?:\\u17D2[\\u1780-\\u17A2])*)\\u17BB([\\u17B7\\u17B8\\u17B9\\u17BA\\u17BE])`,
  'g'
);

/**
 * Repair invalid Khmer Unicode sequences while leaving valid Khmer words,
 * Latin/Romanized names, and punctuation completely intact.
 */
function normalizeKhmerUnicode(input) {
  if (input === null || input === undefined) return '';
  let text = String(input).normalize('NFC');

  // 1. Strip BOM, zero-width / soft-hyphen / replacement / dotted-circle / inherent vowel artifacts
  text = text
    .replace(/[\uFEFF\uFFFD\u25CC\u200B-\u200F\u2060\u00AD\u17B4\u17B5]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  // 2. Replace deprecated independent vowels (U+17A3 -> អ, U+17A4 -> អា)
  text = text.replace(/\u17A3/g, '\u17A2').replace(/\u17A4/g, '\u17A2\u17B6');

  // 3. Recompose split vowels written as two codepoints instead of canonical Unicode
  text = text
    .replace(/\u17C1\u17B6|\u17B6\u17C1/g, '\u17C4') // េ + ា -> ោ
    .replace(/\u17C1\u17B8|\u17B8\u17C1/g, '\u17BE') // េ + ី -> ើ
    .replace(/\u17C1\u17C1/g, '\u17C2'); // េ + េ -> ែ

  // 4. Repair common broken ុ + upper vowel typos (e.g. សុី -> ស៊ី, អុីចឹង -> អ៊ីចឹង, មុី -> ម៉ី)
  text = text
    .replace(FAKE_U_TRIISAP_RE, '$1\u17CA$2')
    .replace(FAKE_U_MUUSIKATOAN_RE, '$1\u17C9$2');

  // 5. Enforce canonical Khmer cluster ordering: Base -> Subscripts -> Shifter -> Vowel -> Signs
  for (let pass = 0; pass < 3; pass++) {
    const prev = text;
    // Move subscript coeng+consonant before any vowel/shifter/sign
    text = text.replace(/([\u17B6-\u17CA]+)(\u17D2[\u1780-\u17A2])/g, '$2$1');
    // Move register shifters (៉, ៊) before dependent vowels and final signs
    text = text.replace(/([\u17B6-\u17C8]+)(\u17C9|\u17CA)/g, '$2$1');
    // Move final signs (ំ, ះ, ៈ) after dependent vowels
    text = text.replace(/([\u17C6-\u17C8]+)([\u17B6-\u17C5])/g, '$2$1');
    // Collapse duplicate coengs and duplicate identical combining marks
    text = text
      .replace(/\u17D2{2,}/g, '\u17D2')
      .replace(/([\u17B6-\u17D1\u17D3\u17DD])\1+/g, '$1');
    if (text === prev) break;
  }

  // 6. Remove orphan coeng (U+17D2 not followed by a Khmer consonant, or not preceded by a Khmer base/coeng consonant)
  text = text.replace(/\u17D2(?![\u1780-\u17A2])/g, '');
  text = text.replace(/(^|[^\u1780-\u17B3])\u17D2(?=[\u1780-\u17A2])/g, '$1');

  // 7. Remove floating combining marks with no preceding Khmer base/cluster (prevents dotted circles ◌)
  text = text.replace(/(^|[^\u1780-\u17D3\u17DD])[\u17B6-\u17D1\u17D3\u17DD]+/g, '$1');

  // 8. Clean common unambiguous Khmer spelling glitches & spacing
  text = text
    .replace(/ចាក់សោរ/g, 'ចាក់សោ')
    .replace(/[ \t]+\u17D4/g, '\u17D4')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return text;
}

/**
 * Clean translated subtitle text returned by Gemini (strips leaked labels, citations, markdown,
 * stray quotes, and repairs Khmer Unicode when target is Khmer or text contains Khmer).
 */
function cleanTranslatedSubtitleText(rawText, targetLang = 'km') {
  if (!rawText) return '';
  let text = String(rawText)
    .replace(/\[cite:\s*\d+\]/gi, '')
    .replace(/```(?:srt|vtt|plaintext|text|json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  // Strip leaked wrapper prefixes (numeric batch IDs like [1] and TRANSLATION:/DRAFT:/KM: labels)
  text = text
    .split('\n')
    .map((line) => {
      let cleaned = line.trim();
      const batchIdRe = /^(?:\*{1,2})?\[\d{1,4}\](?:\*{1,2})?\s*[:\-–—]?\s*/;
      const metaLabelRe = /^(?:TRANSLATION|TRANSLATED|DRAFT|TARGET|KM|KHMER|SLASH|ORIGINAL|SOURCE|SRC|ZH|ORIG|RAW|CN)\s*:\s*/i;
      while (batchIdRe.test(cleaned) || metaLabelRe.test(cleaned)) {
        cleaned = cleaned.replace(batchIdRe, '').replace(metaLabelRe, '').trim();
      }
      return cleaned;
    })
    .filter(Boolean)
    .join('\n')
    .trim();

  // Remove wrapping markdown bold/italics or matching outer quotes
  if (/^\*\*[\s\S]+\*\*$/.test(text) && text.indexOf('**', 2) === text.length - 2) {
    text = text.slice(2, -2).trim();
  }
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”'))) {
    text = text.slice(1, -1).trim();
  }

  const code = String(targetLang || 'km').toLowerCase();
  if (code === 'km' || code.includes('khmer') || KHMER_CHAR_RE.test(text)) {
    text = text
      .split('\n')
      .map((l) => normalizeKhmerUnicode(l))
      .filter(Boolean)
      .join('\n');
  } else {
    text = text
      .replace(/[\uFEFF\uFFFD\u200B-\u200F\u2060\u00AD]/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  return text;
}

/**
/**
 * Detect whether a subtitle line is a non-dialogue sound effect or music cue
 * (e.g., "[雷声]", "（剑鸣）", "【轰隆】", "♪ ... ♪") that should not be translated as spoken dialogue.
 */
function isSoundEffectCue(rawText) {
  const t = String(rawText || '').trim();
  if (!t) return false;
  if (/^[♪♫🎵🎶].*[♪♫🎵🎶]$/.test(t)) return true;
  if (/^[\[（(【][^\]）)】]{1,24}[\]）)】]$/.test(t)) return true;
  return false;
}

const DEFAULT_ALLOWED_ENGLISH_TERMS = [
  'API',
  'AI',
  'MP4',
  'MKV',
  'SRT',
  'VTT',
  'FPS',
  'CPU',
  'GPU',
  'OK',
  'VIP',
  'Boss',
  'USB',
  'Wi-Fi',
  'WiFi',
  'URL',
  'ID',
  'HP',
  'MP',
  'XP',
  'NPC',
  'PVP',
  'GM',
  'CEO',
  'DNA',
  'TV',
  '4K',
  'HD',
  'UI',
  'UX',
  'QA',
  'JSON',
  'HTML',
  'CSS',
  'ChatGPT',
  'Gemini',
  'Chrome'
];

/**
 * Detect whether a translated cue is missing, untranslated, or contains foreign/broken Unicode.
 * Accepts optional:
 *  - options.allowedChineseTerms (array of intentional Chinese terms/names allowed verbatim)
 *  - options.allowedEnglishTerms (array of intentional English technical/glossary terms allowed verbatim)
 */
function detectTranslationIssues(sourceText, translatedText, targetLang = 'km', options = {}) {
  const src = String(sourceText || '').trim();
  const trans = String(translatedText || '').trim();
  const code = String(targetLang || 'km').toLowerCase();
  const allowedChineseTerms = Array.isArray(options?.allowedChineseTerms)
    ? options.allowedChineseTerms.filter((t) => typeof t === 'string' && t.trim().length > 0)
    : [];
  const customEnglishTerms = Array.isArray(options?.allowedEnglishTerms)
    ? options.allowedEnglishTerms.filter((t) => typeof t === 'string' && t.trim().length > 0)
    : [];
  const allowedEnglishTerms = [...new Set([...DEFAULT_ALLOWED_ENGLISH_TERMS, ...customEnglishTerms])];
  const reasons = [];

  if (!trans) {
    return { ok: false, reasons: ['empty'] };
  }

  if (/^(?:ORIGINAL|SOURCE|SRC|DRAFT|TRANSLATION|TRANSLATED)\s*:/im.test(trans)) {
    reasons.push('meta_leak');
  }
  if (CORRUPT_CHAR_RE.test(trans)) {
    reasons.push('corrupt_unicode');
  }

  // Strip explicitly allowed Chinese proper names/terms before checking for untranslated CJK
  let transForCjkCheck = trans;
  for (const term of allowedChineseTerms) {
    transForCjkCheck = transForCjkCheck.split(term).join('');
  }

  const isKhmerTarget = code === 'km' || code.includes('khmer');
  if (isKhmerTarget) {
    if (CJK_KANA_HANGUL_RE.test(transForCjkCheck)) {
      reasons.push('untranslated_cjk');
    }
    if (FOREIGN_SE_ASIA_RE.test(trans)) {
      reasons.push('foreign_script_leak');
    }
    if (/\u17D2(?![\u1780-\u17A2])/.test(trans)) {
      reasons.push('orphan_coeng');
    }
    if (/[，。！？；：（）《》【】「」『』]/.test(transForCjkCheck)) {
      reasons.push('cjk_punctuation_leak');
    }

    const hasKhmerLetters = KHMER_LETTER_RE.test(trans);
    const hasCjkSrc = CJK_KANA_HANGUL_RE.test(src);
    const latinTokens = trans.match(/[A-Za-z][A-Za-z'’\-]*/g) || [];
    // Strip intentional allowed English technical/glossary terms before checking Khmer+Latin touch typos
    let transForLatinCheck = trans;
    for (const term of allowedEnglishTerms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      transForLatinCheck = transForLatinCheck.replace(new RegExp(escaped, 'gi'), ' ');
    }
    if (/[\u1780-\u17FF][A-Za-z]|[A-Za-z][\u1780-\u17FF]/.test(transForLatinCheck)) {
      reasons.push('mixed_latin_typo');
    }
    // If source was non-trivial and translation has zero Khmer letters:
    // allow pure Romanized proper names (e.g. "Xu Mu!", "Bing'er, Meng'er", credit names),
    // intentional allowed Chinese names, and pure numeric/ellipsis lines.
    if (/^[\[(]?\s*SKIP\s*[\])]?$/i.test(trans)) {
      reasons.push('missing_khmer_translation');
    } else if (!hasKhmerLetters) {
      const onlyAllowedChinese =
        allowedChineseTerms.length > 0 && transForCjkCheck.replace(/[\s.,:;!?…\-()\[\]]/g, '') === '';
      const looksPureProperName =
        latinTokens.length >= 1 &&
        latinTokens.every((w) => /^[A-Z][a-zA-Z'’\-]*$/.test(w)) &&
        !/\d|[\u17E0-\u17E9]/.test(trans);
      const looksPureDigitsOrEllipsis = /^[\d\u17E0-\u17E9.,:;!?…\s\-]+$/.test(trans);

      if (!onlyAllowedChinese) {
        if (src && trans === src && (hasCjkSrc || latinTokens.length >= 2)) {
          reasons.push('identical_to_source');
        } else if (!looksPureProperName && !looksPureDigitsOrEllipsis) {
          reasons.push('missing_khmer_translation');
        }
      }
    }
  } else if (code !== 'zh' && code !== 'ja' && code !== 'ko') {
    if (CJK_KANA_HANGUL_RE.test(transForCjkCheck)) {
      reasons.push('untranslated_cjk');
    }
    if (src && trans === src && /[a-zA-Z]{4,}/.test(src)) {
      reasons.push('identical_to_source');
    }
  }

  return { ok: reasons.length === 0, reasons };
}

// Common on-screen piracy/QR/WeChat ad-banner fragments that appear inside bottom subtitle crops
const HARDSUB_AD_BANNER_RE =
  /(?:[^\s，。？！,!?]{0,3}保存\s*二维[码弱吗碼]|[打扫]开\s*[微楼機机][信售]\s*[扫日][一1日][扫日]|L?\s*免[费費]\s*[追进看][剧影劇][^\s]{0,14}|扫[码碼]\s*[关關]注[^\s]{0,12}|[微楼機机][信售]\s*[扫日][一1日][扫日]|首发[哲對对]|公众号[^\s]{0,12})/gu;

/**
 * Detect whether a raw hardsub OCR string contains an on-screen QR/WeChat/promo ad banner.
 */
function hasHardsubAdWatermark(rawText) {
  const t = String(rawText || '');
  if (!t) return false;
  HARDSUB_AD_BANNER_RE.lastIndex = 0;
  return HARDSUB_AD_BANNER_RE.test(t);
}

/**
 * Strip leading/trailing Vision OCR edge artifacts (stray arrows, bullets,孤 kana/digits)
 * and embedded QR/WeChat promo banners while preserving genuine CJK/Latin/Khmer dialogue text.
 */
function cleanHardsubOcrText(rawText) {
  let t = String(rawText || '').trim();
  if (!t) return '';
  // Strip embedded QR/WeChat/free-streaming promo banner clauses that sit beside subtitles
  if (hasHardsubAdWatermark(t)) {
    t = t
      .replace(HARDSUB_AD_BANNER_RE, ' ')
      .replace(/\s+(?:L|打开|扫一扫|免费|首发|二维[码弱]?)\b/gu, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
  // Remove leading punctuation/arrow/bullet clutter from stylized subtitle borders
  t = t.replace(/^[\s=+\-*•·→←↑↓:：;；.,，。|\\/()（）\[\]【】<>《》「」『』~～]+/u, '');
  // Remove isolated 1-2 char Vision edge misreads (e.g. "レA ", "1円 ", "三）") right before CJK dialogue
  if (CJK_KANA_HANGUL_RE.test(t)) {
    t = t
      .replace(/^(?:[\u3040-\u30FF]{1,2}[A-Za-z0-9]?\s+|[\d]+[円]\s*|[A-Za-z]\s+|[一二三四五六七八九十][）)]\s*)/u, '')
      .replace(/\s*-[A-Za-z0-9]$/u, '')
      .replace(/[\s=+\-*•·→←↑↓|\\/]+$/u, '');
  }
  return t.trim();
}

/**
 * Filter obvious non-dialogue OCR noise (e.g. "1y.", "1107", license stamps, staff credit walls)
 * from visual hardsub segments.
 */
function isLikelyOcrNoiseSegment(rawText) {
  const raw = String(rawText || '').trim();
  const t = hasHardsubAdWatermark(raw) ? cleanHardsubOcrText(raw) : raw;
  if (!t) return true;
  // Broadcast/registration stamp badges, copyright notices & production credit headers
  if (/^(?:发证机关|网络视听许可证|广播电视节目|发行许可证|备案号|登记号|版权声明|本故事纯属虚构|未成年观众请在)/i.test(t)) {
    return true;
  }
  if (/^(?:出品人|总制片人|总监制|总导演|联合出品|后期导演|声音总监|配音导演)[：:\s]*$/i.test(t)) {
    return true;
  }
  if (/(?:声音总监|后期制作|配音|音演员|音滨员|文化传|有限公|动画制作|承制|渲染合成|角色设计|场景设计|出品人|总制片|总监制|美术指导|特效制作)/.test(t) && t.length >= 4) {
    return true;
  }
  // Glowing VFX rune / credit symbol OCR sparks (e.g. "醬家 ★ゃ", "音滨员 ※ 孙 超")
  if (/[★☆■□◆◇●○▲△※]/.test(t)) {
    return true;
  }
  // Garbled Japanese Hiragana mixed into Chinese OCR (Chinese Donghua hardsubs never contain Hiragana)
  if (/[\u3040-\u309F]/.test(t) && /[\u4E00-\u9FFF]/.test(t)) {
    return true;
  }
  // Dense end-credits staff name walls (>= 8 space-separated name tokens, >= 24 chars, no sentence punctuation)
  const spaceTokens = t.split(/\s+/).filter(Boolean);
  if (spaceTokens.length >= 8 && t.length >= 24 && !/[，。？！?!,.;；：:]/.test(t)) {
    return true;
  }
  // Short multi-token CJK/Latin credit-name rows (e.g. "刘 瑶璇 向質", "1徐 晓琦", "玄 陈扬")
  if (
    spaceTokens.length >= 2 &&
    t.length <= 28 &&
    !/[，。？！?!,.;；：:]/.test(t) &&
    spaceTokens.every((tok) => tok.length <= 4 && /^[\u4E00-\u9FFFA-Za-z0-9]+$/.test(tok)) &&
    (spaceTokens.length >= 3 || /^\d/.test(spaceTokens[0]) || spaceTokens.every((tok) => tok.length <= 2))
  ) {
    return true;
  }
  // Pure ASCII digits/symbols or 1-2 digit+letter frame artifacts like "1y.", "1107", "1円", "今18"
  if (/^[\d\s.,:;!?'"/\\\-_=+*•→()\[\]]+$/.test(t)) return true;
  if (/^\d+[a-zA-Z円]{1,2}[.,:;!?]?$/.test(t)) return true;
  if (/^(?![第])\p{Script=Han}\d{1,3}[.,:;!?]?$/u.test(t)) return true;
  // Short garbled mixed Kana + ASCII/digit OCR sparks (e.g. "く1商", "TEnんr")
  if (t.length <= 6 && /[\u3040-\u30FF]/.test(t) && /[A-Za-z0-9]/.test(t)) {
    return true;
  }
  if (t.length <= 4 && !CJK_KANA_HANGUL_RE.test(t) && !KHMER_CHAR_RE.test(t) && !/^[A-Za-z]{2,4}$/.test(t)) {
    return true;
  }
  return false;
}

module.exports = {
  KHMER_CHAR_RE,
  KHMER_LETTER_RE,
  CJK_KANA_HANGUL_RE,
  FOREIGN_SE_ASIA_RE,
  normalizeKhmerUnicode,
  cleanTranslatedSubtitleText,
  detectTranslationIssues,
  isSoundEffectCue,
  cleanHardsubOcrText,
  hasHardsubAdWatermark,
  isLikelyOcrNoiseSegment
};
