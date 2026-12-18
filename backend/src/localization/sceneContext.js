// A long silence suggests a cut. A new speaker alone usually continues the conversation.
function sceneBreak(previous, current) {
  if (!previous || !current) return true;
  return Boolean(current.sceneStart ||
    (previous.sceneId != null && current.sceneId != null && previous.sceneId !== current.sceneId) ||
    (Number.isFinite(current.startMs) && Number.isFinite(previous.endMs) && current.startMs - previous.endMs >= 4500));
}

// Prefer a cut in the latter half of a full batch. Keep short adjacent scenes together
// to avoid one prompt per shot. The returned ranges are inclusive and preserve source order.
function sceneBatches(cues, maxSize = 25) {
  const limit = Math.max(1, Math.min(100, Math.floor(Number(maxSize) || 25)));
  const ranges = [];
  for (let start = 0; start < cues.length;) {
    let end = Math.min(cues.length, start + limit);
    if (end < cues.length) {
      for (let cut = end; cut >= start + Math.ceil(limit / 2); cut--) {
        if (sceneBreak(cues[cut - 1], cues[cut])) {
          end = cut;
          break;
        }
      }
    }
    ranges.push({start, end: end - 1});
    start = end;
  }
  return ranges;
}

const markers = [
  [/旁白|解说/, 'narration'],
  [/心声|心想|内心独白/, 'internal monologue'],
  [/回忆|闪回|多年前/, 'flashback'],
  [/接招|受死|出剑|杀了|迎战|撤退/, 'combat'],
  [/话说回来|言归正传|另外一件事/, 'topic change']
];

function dialogue(cue) {
  return {
    source: String(cue.text || '').slice(0, 250),
    translation: cue.translatedText?.slice(0, 300) || undefined,
    approved: cue.humanApproved || undefined
  };
}

function sceneContext(cues, start = 0, end = cues.length - 1) {
  if (!cues.length || start > end) return '';
  let left = start, right = end;
  while (left > 0 && left > start - 3 && !sceneBreak(cues[left-1], cues[left])) left--;
  while (right + 1 < cues.length && right < end + 3 && !sceneBreak(cues[right], cues[right+1])) right++;
  const speaker = cue => cue?.characterId || cue?.speakerId || cue?.speaker;
  const notes = [];
  for (let i = start; i <= end; i++) {
    const cue = cues[i], previous = cues[i - 1];
    const hints = markers.filter(([regex]) => regex.test(cue.text || '')).map(([,label]) => label);
    if (previous && sceneBreak(previous, cue)) hints.push('scene change');
    else if (speaker(previous) && speaker(cue) && speaker(previous) !== speaker(cue)) hints.push('speaker change');
    const revisions = cue.revisionHistory || [];
    const protectedLine = cue.humanApproved || cue.locked;
    if (hints.length || speaker(cue) || cue.emotion || revisions.length || protectedLine) {
      notes.push({
        id: cue.subtitleId ?? cue.index ?? cue.id,
        speaker: speaker(cue), emotion: cue.emotion || undefined,
        hints: hints.length ? hints : undefined,
        revisions: revisions.length || undefined,
        lastEditor: revisions.at(-1)?.agent,
        protectedLine: protectedLine ? dialogue(cue) : undefined
      });
    }
  }
  return 'Reference only. Never output neighboring lines or change protected text. Treat inferred scenes, speakers and emotions as uncertain.\n' +
    JSON.stringify({previous: cues.slice(left,start).map(dialogue), next: cues.slice(end+1,right+1).map(dialogue), notes});
}

module.exports = {sceneBatches, sceneContext};
