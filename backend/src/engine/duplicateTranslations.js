const {normalizeKhmerUnicode,isSoundEffectCue} = require('./khmerUtils');
const {resolveStableSubtitleId} = require('./subtitleParser');

function comparisonKey(text) {
  return normalizeKhmerUnicode(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
}

function speaker(c) {
  return c.characterId || c.speakerId || c.speaker || '';
}

function separateSpeech(a,b,vad) {
  if (speaker(a) && speaker(b) && speaker(a)!==speaker(b)) return true;
  if (a.endMs>b.startMs) return false;
  const first=vad.find(v=>v.startMs<a.endMs && v.endMs>a.startMs && v.endMs<=b.startMs);
  return !!first && vad.some(v=>v.startMs>=first.endMs && v.startMs<b.endMs && v.endMs>b.startMs);
}

// Scan the assembled track, independent of clip boundaries or numeric ID order.
// Index the latest occurrence of each normalized translation, including
// non-adjacent lines. A match is evidence for review, never for deletion.
function duplicateTranslations(cues, vad=[]) {
  const recent=new Map();
  const pairs=[];
  const ordered=cues.map((cue,i)=>({cue,id:resolveStableSubtitleId(cue,i+1)}))
    .sort((a,b)=>a.cue.startMs-b.cue.startMs);
  for (const {cue,id} of ordered) {
    if (!cue.text || isSoundEffectCue(cue.text)) continue;
    const source=comparisonKey(cue.text);
    const key=comparisonKey(cue.translatedText);
    if (!source || !key) continue;
    const last=recent.get(key);
    recent.set(key,{cue,id,source});
    if (!last) continue;
    const same=last.source===source;
    const gap=cue.startMs-last.cue.endMs;
    if (same && gap<=2000 && !separateSpeech(last.cue,cue,vad)) {
      pairs.push({firstId:last.id,id,kind:'repeat',gapMs:gap});
      continue;
    }
    if (same) continue;
    const chinese=/\p{Script=Han}/u.test(cue.text) && /\p{Script=Han}/u.test(last.cue.text);
    const khmer=/[\u1780-\u17B3]/.test(key);
    // Common acknowledgements can legitimately recur throughout a film.
    if (chinese && khmer ? (gap<=8000 || key.length>=4) : gap<=2000 && key.length>=4)
      pairs.push({firstId:last.id,id,kind:chinese && khmer ? 'translation' : 'repeat',gapMs:gap});
  }
  return pairs;
}

module.exports={duplicateTranslations,comparisonKey,separateSpeech,speaker};
