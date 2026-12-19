import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { normalizeLabel } from './NameReader';
import { pronunciation } from './pronunciation';

type Term = { chinese: string; khmer: string };
type Card = Term & { at: number; side?: string; note?: string };
export interface StudyData {
  cast?: (Term & { id: string })[];
  glossary?: string;
  cues?: { startMs?: number; text: string; characterId?: string }[];
}

const roles = [
  ['义父', 'ឪពុកចិញ្ចឹម'], ['義父', 'ឪពុកចិញ្ចឹម'], ['师父', 'លោកគ្រូ'],
  ['师兄', 'សិស្សច្បងប្រុស'], ['师姐', 'សិស្សច្បងស្រី'], ['将军', 'មេទ័ព'],
  ['长老', 'ព្រឹទ្ធាចារ្យ'], ['殿下', 'ព្រះអង្គម្ចាស់'], ['宗主', 'ប្រមុខបក្ស']
];

type Title = { at: number; candidates?: string[]; chinese?: string; khmer?: string; side?: string; note?: string };

export function introductions({ cast = [], glossary = '', cues = [] }: StudyData, titles: Title[] = [], namesOnly = false): Card[] {
  const terms = new Map<string, Term>();
  for (const term of cast) if (term.chinese && term.khmer) terms.set(term.chinese, term);
  for (const pair of [...glossary.split('\n').map(line => line.split(/\s*(?:->|→)\s*/)), ...roles]) {
    const chinese = pair[0]?.match(/\p{Script=Han}+/gu)?.at(-1) || '', khmer = pair[1]?.trim();
    if (/^\p{Script=Han}{2,16}$/u.test(chinese) && /\p{Script=Khmer}/u.test(khmer) && !terms.has(chinese))
      terms.set(chinese, { chinese, khmer });
  }
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const title of titles) {
    const chinese = title.chinese || title.candidates?.map(name =>
      terms.has(name) ? name : normalizeLabel(name)).find(name => terms.has(name));
    if (!chinese || seen.has(chinese)) continue;
    if (namesOnly && (roles.some(([role])=>role===chinese) ||
        /^(总监制|总策划|导演|监制|策划|编剧|出品人|制片人)/.test(normalizeLabel(chinese)))) continue;
    // Prefer the cast and curated title over the provisional episode glossary.
    const khmer = cast.find(c => c.chinese === chinese)?.khmer || title.khmer || terms.get(chinese)?.khmer;
    if (!khmer) continue;
    cards.push({ at:title.at, chinese, khmer, note:title.note, side:title.side });
    seen.add(chinese);
  }
  const ordered = (namesOnly ? [...cast] : Array.from(terms.values())).filter(t=>t.chinese && t.khmer).sort((a,b) => b.chinese.length - a.chinese.length);
  for (const cue of cues) {
    if (!Number.isFinite(cue.startMs)) continue;
    const speaker = cast.find(c => c.id === cue.characterId);
    const term = speaker && !seen.has(speaker.chinese) ? speaker :
      ordered.find(t => !seen.has(t.chinese) && cue.text.includes(t.chinese));
    if (term && !cards.some(c => Math.abs(c.at - cue.startMs!) < 2500)) {
      cards.push({ ...term, at: cue.startMs! });
      seen.add(term.chinese);
    }
  }
  return cards.sort((a,b) => a.at - b.at);
}

export function StudyCards({ videoRef, source, data, enabled, namesOnly }: {
  videoRef: React.RefObject<HTMLVideoElement | null>; source: string; data: StudyData; enabled: boolean; namesOnly?:boolean;
}) {
  const [titles, setTitles] = useState<Title[]>([]);
  const [shown, show] = useState<Card | null>(null);
  const cards = useMemo(() => introductions(data, titles, namesOnly), [data.cast, data.cues, data.glossary, titles, namesOnly]);
  const latest = useRef(cards);
  useEffect(() => { latest.current = cards; }, [cards]);

  useEffect(() => {
    if (!enabled) return;
    // Preserve cards created with the former manual editor.
    let saved: Title[] = [];
    try {
      const entries = JSON.parse(localStorage.getItem('studio.study.' + source) || '[]');
      if (Array.isArray(entries)) saved = entries.filter(c => Number.isFinite(c?.at) &&
        typeof c.chinese === 'string' && typeof c.khmer === 'string' && (!c.note || typeof c.note === 'string'));
    } catch { /* Local storage is optional. */ }
    setTitles(saved);
    if (!source.endsWith('/video-stream')) return;
    const request = new AbortController();
    apiRequest<Title[]>(source.replace(/video-stream$/, 'study-cards'), {signal: request.signal})
      .then(result => { if (!request.signal.aborted && Array.isArray(result)) setTitles([...saved, ...result]); })
      .catch(error => { if (!request.signal.aborted) console.warn('Using subtitle introductions only', error); });
    return () => request.abort();
  }, [enabled, source]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !enabled) return;
    let previous = video.currentTime * 1000 - 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function clear() {
      clearTimeout(timer);
      show(null);
    }
    function seek() {
      clear();
      previous = video.currentTime * 1000 - 1;
    }
    function tick() {
      if (video.paused || video.seeking || video.ended) return;
      const now = video.currentTime * 1000;
      const card = latest.current.find(c => c.at > previous && c.at <= now && now - c.at < 1200);
      previous = now;
      if (!card) return;
      video.pause();
      show(card);
      timer = setTimeout(() => {
        if (video.paused && !video.seeking && !video.ended && !document.hidden)
          video.play().catch(clear);
      }, 3000);
    }
    video.addEventListener('timeupdate', tick);
    video.addEventListener('seeking', seek);
    video.addEventListener('play', clear);
    video.addEventListener('ended', clear);
    return () => {
      clear();
      video.removeEventListener('timeupdate', tick);
      video.removeEventListener('seeking', seek);
      video.removeEventListener('play', clear);
      video.removeEventListener('ended', clear);
    };
  }, [videoRef, enabled, source, namesOnly]);

  if (!shown || !enabled) return null;
  return <div role="status" className="study-intro" data-side={shown.side || 'right'}>
    <button type="button" aria-label="បន្តចាក់" onClick={() => videoRef.current?.play().catch(() => {})}>
      <span lang="zh">{shown.chinese}</span>
      <span lang="zh-Latn-pinyin">{pronunciation(shown.chinese)}</span>
      <span lang="km">{shown.khmer}</span>
      {shown.note && <small lang="km">{shown.note}</small>}
    </button>
  </div>;
}
