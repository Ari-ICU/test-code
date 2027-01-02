import {duplicateTranslations,separateSpeech} from './duplicateTranslations';
import {speechCoverage,gapId} from './masterTimeline';
import {validateTimestampProposal, CueLike} from '../workforce/timestamp-validator';
import {isSoundEffectCue, readingUnits} from './khmerUtils';
import {formatMsToSrtTime} from './subtitleParser';

type Span = {startMs:number; endMs:number};
type Word = Span & {word:string; probability:number};
type Timeline = {hardsubSegments?:(Span & {text:string})[]; cues?: (Span & {words?:Word[]; text:string})[]; vadSegments?:Span[]};
const key = (s:string) => (s || '').normalize('NFC').replace(/[\s\p{P}]/gu,'');
const overlap = (a:Span,b:Span) => Math.min(a.endMs,b.endMs)-Math.max(a.startMs,b.startMs);

function levenshtein(a:string, b:string) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

// Match entire phrases on word boundaries. A repeated phrase with two plausible
// locations is ambiguous, even when one location is slightly closer.
// Pass 1 requires exact normalized text; Pass 2 allows high-similarity fuzzy CJK
// matching (>= 0.75) for 3+ char lines so 1-2 Whisper homophone/name typos still align.
function matchWords(cue:CueLike, groups:Word[][], vad:Span[]) {
  const target = key(cue.text);
  if (target.length < 2) return;
  const inVad = (span:Span) =>
    vad.some(v => v.startMs <= span.startMs + 100 && v.endMs >= span.endMs - 100 && overlap(v, span) > 0);

  // Pass 1: exact normalized match
  const hits:Span[] = [];
  for (const words of groups) {
    if (words[0].startMs>cue.startMs+750 || words[words.length-1].endMs<cue.startMs-750) continue;
    for (let i=0; i<words.length; i++) {
      const startMs = words[i].startMs;
      if (Math.abs(startMs-cue.startMs)>750) continue;
      let phrase = '';
      for (let j=i; j<words.length; j++) {
        const w = words[j];
        if (!(w.probability >= 0.65) || w.endMs <= w.startMs ||
            (j>i && w.startMs-words[j-1].endMs>450)) break;
        phrase += key(w.word);
        if (!target.startsWith(phrase)) break;
        if (phrase !== target) continue;
        const span = {startMs,endMs:w.endMs};
        if (Math.abs(span.endMs-cue.endMs)<=750 && inVad(span)) hits.push(span);
        break;
      }
    }
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1 || target.length < 3) return undefined;

  // Pass 2: high-similarity fuzzy CJK match (tolerates minor Whisper homophone/name typos)
  const maxLenDiff = Math.max(1, Math.floor(target.length * 0.25));
  const fuzzy:Array<Span & {score:number; dist:number}> = [];
  for (const words of groups) {
    if (words[0].startMs > cue.startMs + 1000 || words[words.length - 1].endMs < cue.startMs - 1000) continue;
    for (let i = 0; i < words.length; i++) {
      const startMs = words[i].startMs;
      if (Math.abs(startMs - cue.startMs) > 1000) continue;
      let phrase = '';
      for (let j = i; j < words.length; j++) {
        const w = words[j];
        if (!(w.probability >= 0.5) || w.endMs <= w.startMs ||
            (j > i && w.startMs - words[j - 1].endMs > 500)) break;
        phrase += key(w.word);
        if (phrase.length > target.length + maxLenDiff) break;
        if (Math.abs(phrase.length - target.length) > maxLenDiff) continue;
        const span = {startMs, endMs: w.endMs};
        if (Math.abs(span.endMs - cue.endMs) > 1000 || !inVad(span)) continue;
        const sim = 1 - levenshtein(phrase, target) / Math.max(phrase.length, target.length);
        if (sim >= 0.75) {
          fuzzy.push({...span, score: sim, dist: Math.abs(startMs - cue.startMs) + Math.abs(span.endMs - cue.endMs)});
        }
      }
    }
  }
  if (!fuzzy.length) return undefined;
  fuzzy.sort((a, b) => b.score - a.score || a.dist - b.dist);
  const best = fuzzy[0];
  // Reject ambiguous competing matches at a different location
  const competing = fuzzy.slice(1).find(
    (c) => (Math.abs(c.startMs - best.startMs) > 250 || Math.abs(c.endMs - best.endMs) > 250) && c.score >= best.score - 0.05
  );
  if (competing) return undefined;
  return {startMs: best.startMs, endMs: best.endMs};
}

export function speechSync(cues:CueLike[], timeline:Timeline, durationSec:number, reviewed:string[] = []) {
  const vad = timeline.vadSegments || [];
  const translationPairs=duplicateTranslations(cues,vad).filter(p=>p.kind==='translation');
  const speech = timeline.cues || [];
  const groups = speech.map(s=>s.words || []).filter(g=>g.length);
  const proposed = cues.slice();
  const findings:{at:number;message:string}[] = [];
  const changes:{index:number;at:number;message:string}[] = [];
  let matched=0, early=0, late=0, within=0, drift=0, duplicates=0;
  const {gaps,...coverage}=speechCoverage(cues,vad,durationSec);
  for (const [i,c] of cues.entries()) {
    if (isSoundEffectCue(c.text)) continue;
    const label = '#' + (c.subtitleId ?? c.index ?? i+1);
    const warn = (message:string) => findings.push({at:c.startMs,message:label+' · '+message});
    const prev = cues[i-1];
    const repeated = (a:CueLike & {speakerId?:string},b:CueLike & {speakerId?:string}) => a && b && key(a.text) && key(a.text)===key(b.text)
      && b.startMs-a.endMs < 150
      && !separateSpeech(a,b,vad);
    if (repeated(prev,c)) {
      duplicates++;
      warn('Possible repeated caption · compare audio before merging');
    }
    if (readingUnits(c.translatedText || '')*1000>28*(c.endMs-c.startMs)) warn('Fast reading · over 28 units/s');
    if (c.endMs-c.startMs<500) warn('Short display · '+(c.endMs-c.startMs)+' ms');
    if (vad.length && !vad.some(v=>overlap(v,c)>0)) warn('No detected speech · check for screen text');
    if (repeated(prev,c) || repeated(c,cues[i+1])) continue;
    const hit = matchWords(c,groups,vad);
    if (!hit) continue;
    matched++;
    const ds = c.startMs-hit.startMs, de = c.endMs-hit.endMs;
    drift+=Math.abs(ds)+Math.abs(de);
    if (ds < -100) early++;
    if (ds > 100) late++;
    if (Math.max(Math.abs(ds),Math.abs(de))<=100) {within++;continue;}
    const detail = 'Whisper + VAD · start '+ds+' ms · end '+de+' ms (+ late, − early)';
    const startMs = Math.abs(ds)>100 ? hit.startMs : c.startMs;
    const endMs = Math.abs(de)>100 ? hit.endMs : c.endMs;
    const protectedCue = c as CueLike & {locked?:boolean;humanApproved?:boolean};
    if (protectedCue.locked || protectedCue.humanApproved ||
        endMs-startMs < Math.max(500,readingUnits(c.translatedText || '')*1000/28) ||
        !validateTimestampProposal(proposed,i,startMs,endMs,{evidence:detail,maxDurationSec:durationSec}).valid) {
      warn(detail+' · manual review');
      continue;
    }
    const startTime = formatMsToSrtTime(startMs), endTime = formatMsToSrtTime(endMs);
    proposed[i] = {...c,startMs,endMs,startTime,endTime};
    changes.push({
      index:i, at:Math.min(startMs,c.startMs),
      message:label+' · '+formatMsToSrtTime(c.startMs)+' – '+formatMsToSrtTime(c.endMs)+
        ' → '+startTime+' – '+endTime+' · '+detail
    });
  }
  const pending=gaps.filter(g=>!reviewed.includes(gapId(g))).map(g=>{
    const fits=(s:Span & {text:string})=>s.startMs>=g.startMs-100 && s.endMs<=g.endMs+100 &&
      overlap(s,g)>=Math.min(200,g.endMs-g.startMs) && /\p{Script=Han}/u.test(s.text);
    const ocr=timeline.hardsubSegments?.find(fits)?.text;
    const asr=speech.find(fits)?.text;
    const candidate=ocr || asr || '';
    findings.push({at:g.startMs,message:'Possible missing speech · '+formatMsToSrtTime(g.endMs)+
      (candidate ? ' · '+candidate : ' · verify by ear')});
    return {...g,id:gapId(g),candidate,ocr,asr};
  });
  const metrics={...coverage,early,late,within,duplicates,duplicateTranslations:translationPairs.length,
    meanDrift:matched ? Math.round(drift/(2*matched)) : null};
  return {cues:proposed,gaps:pending,metrics,changes,findings:findings.sort((a,b)=>a.at-b.at),matched,hasVad:!!vad.length};
}

/**
 * V7 Automatic Timestamp Correction: applies only unambiguous Whisper + VAD
 * word-boundary timing fixes (never touching locked/human-approved cues or
 * proposals that violate reading-speed or overlap constraints).
 */
export function autoFixTimestamps(
  cues: CueLike[],
  timeline: Timeline,
  durationSec: number,
  reviewed: string[] = []
) {
  const report = speechSync(cues, timeline, durationSec, reviewed);
  if (!report.changes.length) {
    return {...report, cues, appliedChanges: [] as typeof report.changes};
  }
  // Re-evaluate metrics after clear-evidence fixes are applied so within/meanDrift reflect the final timeline.
  const after = speechSync(report.cues, timeline, durationSec, reviewed);
  return {
    ...after,
    cues: report.cues,
    appliedChanges: report.changes
  };
}

/**
 * Extract overlapping original-speech evidence (Whisper ASR + Apple Vision OCR)
 * for a subtitle cue so AI reviewers can verify meaning against the actual audio.
 */
export function audioEvidenceForCue(cue: Span, timeline?: Timeline | null) {
  if (!timeline) return null;
  const matches = (seg: Span & {text?: string}) =>
    Boolean(seg?.text?.trim()) && overlap(seg, cue) > 0;
  const asr = (timeline.cues || []).filter(matches).map((s) => s.text.trim()).join(' ');
  const ocr = (timeline.hardsubSegments || []).filter(matches).map((s) => s.text.trim()).join(' ');
  if (!asr && !ocr) return null;
  return {asr: asr || undefined, ocr: ocr || undefined};
}
