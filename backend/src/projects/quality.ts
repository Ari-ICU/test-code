import { Project, Segment } from './store';
import { relevant, settings } from './knowledge';
const { detect } = require('./intelligence');
const { conflictsWithSource, readingUnits, isLikelyOcrNoiseSegment } = require('../engine/khmerUtils');

const numbers = (s: string) =>
  (s.replace(/[០-៩]/g, (n) => String(n.charCodeAt(0) - 0x17e0)).match(/\d+(?:\.\d+)?/g) || [])
    .sort()
    .join(',');
export function blockers(text: string, source = '') {
  const errors: string[] = [];
  if (conflictsWithSource(source, text)) errors.push('Khmer meaning conflicts with the Chinese source');
  if (!text.trim()) return ['Missing translation'];
  if (
    /[\uFFFD\u25CC\u0000-\u0008\u000B\u000C\u000E-\u001F]|\u17D2(?![\u1780-\u17A2])|(?:^|\s)[\u17B6-\u17D2]|\p{Cs}/u.test(
      text
    )
  )
    errors.push('Check broken Unicode');
  if (/\p{Script=Han}/u.test(text)) errors.push('Untranslated Chinese');
  if (!/[\u1780-\u17B3]/.test(text)) errors.push('Missing Khmer');
  return errors;
}
export function quality(p: Project) {
  const used = new Map<string, Segment>();
  return p.segments.map((s, i) => {
    const errors = blockers(s.target, s.source);
    const warnings: string[] = [];
    const previous = p.segments[i - 1];
    if ((previous && s.chapter < previous.chapter) || !p.chapters[s.chapter])
      errors.push('Check chapter order');
    if (s.status !== 'reviewed') warnings.push('Meaning unverified');
    if (s.startMs != null) {
      if (!(s.endMs > s.startMs) || s.startMs < 0 || previous?.startMs > s.startMs)
        errors.push('Invalid timing');
      if (previous?.endMs > s.startMs) warnings.push('Overlapping subtitles');
      const o = settings(p, s);
      const lines = s.target.split('\n');
      const duration = s.endMs - s.startMs;
      if (duration < (o.minMs ?? 400) || duration > (o.maxMs ?? 8000))
        warnings.push('Check display duration');
      if (lines.some((line) => readingUnits(line) > (o.maxUnits ?? 42))) warnings.push('Check line length');
      if (readingUnits(s.target) * 1000 > (o.speed ?? 18) * duration || lines.length > (o.maxLines ?? 2))
        warnings.push('Check reading speed or line breaks');
      if (isLikelyOcrNoiseSegment(s.source)) warnings.push('Possible OCR noise');
    }
    if (s.target) {
      if (numbers(s.source) !== numbers(s.target)) warnings.push('Check quantities');
      if (/[A-Za-z]{2,}|[\p{Script=Thai}\p{Script=Hangul}\p{Script=Hiragana}]/u.test(s.target))
        warnings.push('Check language mixing');
      const before = used.get(s.target);
      if (before && before.source !== s.source)
        warnings.push('Different source shares translation with ' + before.id);
      used.set(s.target, s);
      if (!p.knowledge.length) return { id: s.id, errors, warnings };
      const info = detect(s.source, settings(p, s));
      for (const k of relevant(p, s, [info.primary, ...info.secondary])) {
        if (
          ['term', 'character'].includes(k.type) &&
          s.source.includes(k.source) &&
          !s.target.includes(k.value)
        )
          warnings.push('Check ' + k.type + ' ' + k.source + ' → ' + k.value);
        if (
          k.pronouns &&
          /[你您我]/.test(s.source) &&
          !k.pronouns.split(/[,，]/).some((n) => s.target.includes(n.trim()))
        )
          warnings.push('Check address for ' + k.source + ' · ' + k.pronouns);
      }
    }
    return { id: s.id, errors, warnings };
  });
}
