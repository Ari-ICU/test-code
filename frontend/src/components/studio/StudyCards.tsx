import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Plus, X } from 'lucide-react';
import { pronunciation } from './pronunciation';
import { formatTimecode } from './types';

type Term = { chinese: string; khmer: string };
type Card = Term & { at: number; note?: string };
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

export function introductions({ cast = [], glossary = '', cues = [] }: StudyData): Card[] {
  const terms = new Map<string, Term>();
  for (const term of cast) if (term.chinese && term.khmer) terms.set(term.chinese, term);
  for (const pair of [...glossary.split('\n').map(line => line.split(/\s*(?:->|→)\s*/)), ...roles]) {
    const chinese = pair[0]?.trim(), khmer = pair[1]?.trim();
    if (/^\p{Script=Han}{2,16}$/u.test(chinese) && /\p{Script=Khmer}/u.test(khmer) && !terms.has(chinese))
      terms.set(chinese, { chinese, khmer });
  }
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const cue of cues) {
    if (!Number.isFinite(cue.startMs)) continue;
    const speaker = cast.find(c => c.id === cue.characterId);
    const term = speaker && !seen.has(speaker.chinese) ? speaker :
      Array.from(terms.values()).find(t => !seen.has(t.chinese) && cue.text.includes(t.chinese));
    if (term) {
      cards.push({ ...term, at: cue.startMs! });
      seen.add(term.chinese);
    }
  }
  return cards;
}

export function StudyCards({ videoRef, source, data, enabled }: {
  videoRef: React.RefObject<HTMLVideoElement | null>; source: string; data: StudyData; enabled: boolean;
}) {
  const key = 'studio.study.' + source;
  const [saved, setSaved] = useState<Card[]>([]);
  const [draft, edit] = useState<Card | null>(null);
  const [shown, show] = useState<Card | null>(null);
  const [seconds, setSeconds] = useState(3);
  const [storageError, setStorageError] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const automatic = useMemo(() => introductions(data), [data.cast, data.cues, data.glossary]);
  const cards = useMemo(() => [...saved, ...automatic.filter(a =>
    !saved.some(c => Math.abs(c.at - a.at) < 1000 || c.chinese === a.chinese))].sort((a,b) => a.at-b.at), [saved, automatic]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '[]');
      setSaved(Array.isArray(stored) ? stored.filter(c => Number.isFinite(c?.at) &&
        typeof c.chinese === 'string' && typeof c.khmer === 'string' && (!c.note || typeof c.note === 'string')) : []);
      const duration = Number(localStorage.getItem('studio.studySeconds') ?? 3);
      if ([0, 2, 3, 5].includes(duration)) setSeconds(duration);
    } catch { setStorageError(true); }
  }, [key]);

  function save(next: Card[]) {
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setStorageError(false); }
    catch { setStorageError(true); }
  }

  function cancelTimer() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }

  const latestCards = useRef(cards);
  useEffect(() => { latestCards.current = cards; }, [cards]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let previous = video.currentTime * 1000 - 1;
    function clear() { cancelTimer(); show(null); }
    function seek() { clear(); edit(null); previous = video.currentTime * 1000 - 1; }
    function playing() { clear(); edit(null); }
    function tick() {
      if (!enabled || !seconds || draft || video.paused || video.seeking || video.ended) return;
      const now = video.currentTime * 1000;
      const card = latestCards.current.find(c => c.at > previous && c.at <= now && now - c.at < 1200);
      previous = now;
      if (!card) return;
      video.pause();
      show(card);
      timer.current = setTimeout(() => {
        timer.current = null;
        if (video.paused && !video.seeking && !video.ended && !document.hidden)
          video.play().catch(() => {});
      }, seconds * 1000);
    }
    video.addEventListener('timeupdate', tick);
    video.addEventListener('seeking', seek);
    video.addEventListener('play', playing);
    video.addEventListener('ended', clear);
    return () => {
      cancelTimer();
      video.removeEventListener('timeupdate', tick);
      video.removeEventListener('seeking', seek);
      video.removeEventListener('play', playing);
      video.removeEventListener('ended', clear);
    };
  }, [videoRef, enabled, seconds, draft]);

  useEffect(() => {
    if (!enabled) { show(null); edit(null); }
  }, [enabled]);
  if (!enabled) return null;
  const reading = pronunciation((draft || shown)?.chinese || '');
  const button = 'rounded-lg border border-white/15 bg-black/75 px-2 py-1.5 text-xs text-amber-200 hover:bg-slate-800';
  return <>
    <div className="absolute top-3 right-3 z-20 flex gap-1">
      <select aria-label="Pause for Pinyin cards" className={button} value={seconds}
        onChange={e => {
          setSeconds(Number(e.target.value)); show(null);
          try { localStorage.setItem('studio.studySeconds', e.target.value); } catch { setStorageError(true); }
        }}>
        <option value={0}>Pause off</option>
        {[2,3,5].map(n => <option key={n} value={n}>Pause {n}s</option>)}
      </select>
      <button type="button" className={button} onClick={() => {
        const v = videoRef.current;
        if (!v) return;
        cancelTimer(); v.pause();
        const at = Math.round(v.currentTime * 1000);
        edit(shown || saved.find(c => Math.abs(c.at-at) < 500) || { at, chinese:'', khmer:'' });
        show(null);
      }}><Plus className="inline size-3"/> Pinyin</button>
    </div>
    {storageError && <span className="absolute top-14 right-3 bg-black text-amber-200">Session only</span>}
    {draft && <form className="absolute z-30 right-3 top-3 max-h-[94%] overflow-y-auto w-72 max-w-[95%] rounded-xl bg-slate-950/95 border border-white/20 p-3 grid gap-2 text-sm"
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') edit(null); }}
      onSubmit={e => {
        e.preventDefault();
        save([...saved.filter(c => c.at !== draft.at), draft]);
        show(draft); edit(null);
      }}>
      <div className="flex items-center justify-between">Pinyin · {formatTimecode(draft.at)}
        <button type="button" aria-label="Close" onClick={() => edit(null)}><X size={16}/></button>
      </div>
      <input className="rounded border border-white/20 bg-slate-900 px-2 py-1.5 text-white" autoFocus required maxLength={32} aria-label="Chinese name or title" placeholder="中文 · ឈ្មោះ ឬតួនាទី" value={draft.chinese}
        onChange={e => edit({...draft, chinese:e.target.value})}/>
      <div className="text-amber-200">{reading || 'Pinyin'}</div>
      <input className="rounded border border-white/20 bg-slate-900 px-2 py-1.5 text-white" required maxLength={80} aria-label="Khmer" placeholder="ឈ្មោះ ឬអត្ថន័យជាខ្មែរ" value={draft.khmer}
        onChange={e => edit({...draft, khmer:e.target.value})}/>
      <input className="rounded border border-white/20 bg-slate-900 px-2 py-1.5 text-white" maxLength={100} aria-label="Role or note" placeholder="តួនាទី ឬចំណាំ" value={draft.note || ''}
        onChange={e => edit({...draft, note:e.target.value})}/>
      <div className="flex gap-2">
        <button className={button} disabled={!reading || !/\p{Script=Khmer}/u.test(draft.khmer)}>Save card</button>
        {saved.some(c => c.at === draft.at) && <button type="button" onClick={() => {
          save(saved.filter(c => c.at !== draft.at)); edit(null);
        }}>Delete</button>}
      </div>
      {saved.map(c => <button key={c.at} type="button" className="text-left text-teal-200" onClick={() => edit(c)}>
        {formatTimecode(c.at)} · {c.chinese} · {c.khmer}
      </button>)}
    </form>}
    {shown && <div role="status" className="absolute top-[12%] left-[4%] z-20 max-w-[60%] rounded-xl border border-amber-200/30 bg-black/90 px-5 py-3 text-left shadow-xl">
      <div lang="zh" className="flex gap-2 items-center text-2xl text-white"><BookOpen size={18} className="text-teal-300"/>{shown.chinese}</div>
      <div lang="zh-Latn-pinyin" className="text-xl text-amber-200">{reading}</div>
      <div lang="km" className="font-khmer text-lg leading-loose text-white">{shown.khmer}</div>
      {shown.note && <div className="text-teal-200">{shown.note}</div>}
      <button type="button" className="text-xs text-slate-300" onClick={() => {cancelTimer(); show(null);}}>បន្តផ្អាក</button>
    </div>}
  </>;
}
