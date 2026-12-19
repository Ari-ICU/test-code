import {validateTimestampProposal, CueLike} from '../workforce/timestamp-validator';
import {isSoundEffectCue, readingUnits} from './khmerUtils';
import {formatMsToSrtTime} from './subtitleParser';

type Span = {startMs:number; endMs:number};
type Word = Span & {word:string; probability:number};
type Timeline = {cues?: (Span & {words?:Word[]; text:string})[]; vadSegments?:Span[]};
const key = (s:string) => (s || '').normalize('NFC').replace(/[\s\p{P}]/gu,'');
const overlap = (a:Span,b:Span) => Math.min(a.endMs,b.endMs)-Math.max(a.startMs,b.startMs);

// Match entire phrases on word boundaries. A repeated phrase with two plausible
// locations is ambiguous, even when one location is slightly closer.
function matchWords(cue:CueLike, groups:Word[][], vad:Span[]) {
  const target = key(cue.text);
  if (target.length < 2) return;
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
        if (Math.abs(span.endMs-cue.endMs)<=750 && vad.some(v=>
          v.startMs<=startMs+100 && v.endMs>=span.endMs-100 && overlap(v,span)>0)) hits.push(span);
        break;
      }
    }
  }
  return hits.length===1 ? hits[0] : undefined;
}

export function speechSync(cues:CueLike[], timeline:Timeline, durationSec:number) {
  const vad = timeline.vadSegments || [];
  const speech = timeline.cues || [];
  const groups = speech.map(s=>s.words || []).filter(g=>g.length);
  const proposed = cues.slice();
  const findings:{at:number;message:string}[] = [];
  const changes:{index:number;at:number;message:string}[] = [];
  let matched = 0;
  for (const [i,c] of cues.entries()) {
    if (isSoundEffectCue(c.text)) continue;
    const label = '#' + (c.subtitleId ?? c.index ?? i+1);
    const warn = (message:string) => findings.push({at:c.startMs,message:label+' · '+message});
    const prev = cues[i-1];
    const repeated = (a:CueLike,b:CueLike) => a && b && key(a.text) && key(a.text)===key(b.text)
      && b.startMs-a.endMs < 150;
    if (repeated(prev,c)) warn('Possible repeated caption · compare audio before merging');
    if (c.endMs-c.startMs<500) warn('Short display · '+(c.endMs-c.startMs)+' ms');
    if (vad.length && !vad.some(v=>overlap(v,c)>0)) warn('No detected speech · check for screen text');
    if (repeated(prev,c) || repeated(c,cues[i+1])) continue;
    const hit = matchWords(c,groups,vad);
    if (!hit) continue;
    matched++;
    const ds = c.startMs-hit.startMs, de = c.endMs-hit.endMs;
    if (Math.max(Math.abs(ds),Math.abs(de))<=100) continue;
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
  // Detect uncovered portions even when one long speech interval spans many cues.
  for (const v of vad) {
    let cursor = Math.max(0,v.startMs);
    const end = Math.min(Math.round(durationSec*1000),v.endMs);
    const gap = (until:number) => {
      if (until-cursor<800) return;
      const line = speech.find(s=>overlap(s,{startMs:cursor,endMs:until})>=400);
      findings.push({at:cursor,message:'Possible missing speech · '+formatMsToSrtTime(until)+
        (line ? ' · ASR candidate '+line.text : ' · verify by ear')});
    };
    for (const c of cues) {
      if (cursor>=end || c.startMs>=end) break;
      if (c.endMs<=cursor) continue;
      gap(c.startMs);
      cursor = Math.max(cursor,c.endMs);
    }
    gap(end);
  }
  return {cues:proposed,changes,findings:findings.sort((a,b)=>a.at-b.at),matched,hasVad:!!vad.length};
}
