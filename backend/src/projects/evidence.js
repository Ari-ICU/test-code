const { isLikelyOcrNoiseSegment } = require('../engine/khmerUtils');
function evidence(timeline) {
  const audio = [...(timeline.cues || [])].sort((a, b) => a.startMs - b.startMs);
  let cursor = 0;
  return {
    timeline,
    observations: {
      audioCues: audio.length,
      screenText: timeline.hardsubSegments?.length || 0,
      speakerIdentity: 'unverified',
      relationship: 'unverified'
    },
    comparisons: [...(timeline.hardsubSegments || [])]
      .sort((a, b) => a.startMs - b.startMs)
      .map((h) => {
        while (cursor < audio.length && audio[cursor].endMs <= h.startMs) cursor++;
        const matches = [];
        for (let i = cursor; i < audio.length && audio[i].startMs < h.endMs; i++) {
          if (audio[i].endMs > h.startMs) matches.push(audio[i].text);
        }
        const normalize = (t) => String(t || '').replace(/[\s\p{P}]/gu, '');
        return {
          startMs: h.startMs,
          endMs: h.endMs,
          ocr: h.text,
          asr: matches,
          flag: isLikelyOcrNoiseSegment(h.text)
            ? 'possible noise'
            : !matches.length
              ? 'OCR only'
              : normalize(h.text) === normalize(matches.join(''))
                ? 'agreement'
                : 'check conflict'
        };
      })
  };
}
module.exports = { evidence };
