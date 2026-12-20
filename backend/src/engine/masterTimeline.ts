import {getStableCueId} from '../workforce/review-validator';
import {isSoundEffectCue} from './khmerUtils';

export type WindowMs = {startMs:number; endMs:number};
export const gapId = (v:WindowMs) => v.startMs+'-'+v.endMs;

function union(input:WindowMs[], limit:number) {
  const out:WindowMs[]=[];
  for (const item of [...input].sort((a,b)=>a.startMs-b.startMs)) {
    const startMs=Math.max(0,Math.round(item.startMs));
    const endMs=Math.min(limit,Math.round(item.endMs));
    if (!(endMs>startMs)) continue;
    const prev=out.at(-1);
    if (prev && startMs<=prev.endMs) prev.endMs=Math.max(prev.endMs,endMs);
    else out.push({startMs,endMs});
  }
  return out;
}

// Subtract merged caption windows from merged VAD regions. Simultaneous
// speakers cover a single interval of wall-clock time.
export function speechCoverage(
  cues:any[],
  vad:WindowMs[],
  durationSec:number,
  options:{minGapMs?:number; shortGapMinMs?:number} = {}
) {
  const minGapMs = Number.isFinite(options.minGapMs) ? Math.max(1, Math.round(options.minGapMs!)) : 300;
  const shortGapMinMs = Number.isFinite(options.shortGapMinMs)
    ? Math.max(1, Math.round(options.shortGapMinMs!))
    : 150;
  const limit=Math.round(durationSec*1000);
  const lines=cues.filter(c=>!isSoundEffectCue(c.text));
  const captions=union(lines,limit);
  const gaps:WindowMs[]=[];
  const shortGaps:WindowMs[]=[];
  let total=0,uncovered=0,i=0;
  for (const voice of union(vad,limit)) {
    total+=voice.endMs-voice.startMs;
    let cursor=voice.startMs;
    const gap=(endMs:number)=>{
      if (endMs<=cursor) return;
      const spanMs = endMs-cursor;
      uncovered+=spanMs;
      if (spanMs>=minGapMs) gaps.push({startMs:cursor,endMs});
      else if (spanMs>=shortGapMinMs) shortGaps.push({startMs:cursor,endMs});
    };
    while (i<captions.length && captions[i].endMs<=cursor) i++;
    for (let j=i;j<captions.length && captions[j].startMs<voice.endMs;j++) {
      gap(captions[j].startMs);
      cursor=Math.max(cursor,captions[j].endMs);
    }
    gap(voice.endMs);
  }
  const missing=lines.filter(c=>!c.translatedText?.trim()).map(c=>getStableCueId(c));
  return {gaps,shortGaps,missing,spoken:lines.length,translated:lines.length-missing.length,
    coverage:total ? Math.round((total-uncovered)*1000/total)/10 : null};
}

export function captureTimeline(cues:any[]) {
  return cues.map((c,i)=>({id:getStableCueId(c,i+1),startMs:c.startMs,endMs:c.endMs}));
}

export function timelineErrors(job:any) {
  const errors:string[]=[];
  const current=captureTimeline(job.cues);
  if (new Set(current.map(c=>c.id)).size!==current.length) errors.push('Duplicate subtitle IDs');
  if (job.masterTimeline && JSON.stringify(current)!==JSON.stringify(job.masterTimeline))
    errors.push('Subtitle IDs or timing differ from the approved timeline');
  const missing=current.filter((_,i)=>!isSoundEffectCue(job.cues[i].text) && !job.cues[i].translatedText?.trim());
  if (missing.length) errors.push('Missing translation IDs '+missing.map(c=>c.id).join(', '));
  if (job.syncEvidence) {
    const {durationSec,vad}=job.syncEvidence;
    const late=current.find(c=>c.endMs>Math.round(durationSec*1000));
    if (late) errors.push('Subtitle #'+late.id+' exceeds media duration');
    const {gaps}=speechCoverage(job.cues,vad,durationSec);
    const checked=new Set(job.reviewedGaps || []);
    const pending=gaps.filter(g=>!checked.has(gapId(g)));
    if (pending.length) errors.push('Open Sync Subtitles to review '+pending.length+' possible speech gaps');
  }
  return errors;
}
