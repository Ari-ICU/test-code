// Use script boundaries before generating Pinyin. Never filter the generated reading.
const han = /\p{Script=Han}/u;
const khmer = /\p{Script=Khmer}/u;
function dialogue(text = '', script = han) {
  if (!text || !script.test(text)) return text;
  if (!/[a-z]/i.test(text) && !(han.test(text) && khmer.test(text))) return text;
  return text.split(/\r?\n|\\N|\s*[|｜]\s*|\s+\/\s+/u)
    .filter(part => script.test(part) || !/\p{L}/u.test(part))
    .map(part => part.trim()
      .replace(/^[A-Za-z][A-Za-z'’.,!?…:！？，。： \t-]*\s+(?=[\p{Script=Han}\p{Script=Khmer}])/u, '')
      .replace(/\s+[A-Za-z][A-Za-z'’.,!?…:！？，。： \t-]*$/u, '')
      .trim())
    .filter(Boolean).join('\n') || text;
}

function studyCue(cue) {
  if (!cue) return cue;
  const text = dialogue(cue.text);
  let translatedText = cue.translatedText;
  if (khmer.test(translatedText)) translatedText = dialogue(translatedText, khmer);
  else if (han.test(text) && translatedText === cue.text) translatedText = '';
  return text === cue.text && translatedText === cue.translatedText ? cue : { ...cue, text, translatedText };
}

function trackPriority(track) {
  const label = track.language + ' ' + track.title;
  if (/\b(?:zh|chi|zho|cmn|yue|chinese|mandarin|chs|cht)\b|中文|汉语|漢語|简体|繁體|简中|繁中/i.test(label)) return 0;
  return /\b(?:en|eng|english)\b/i.test(label) ? 2 : 1;
}

module.exports = { dialogue, studyCue, trackPriority };
