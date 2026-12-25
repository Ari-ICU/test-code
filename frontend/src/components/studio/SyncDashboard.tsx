import {useState} from 'react';
import {Dropdown} from '../ui/dropdown';
import {apiRequest} from '@/services';
import {pronunciation} from './pronunciation';
import type {StudioCue} from './types';

type Gap = {id:string; startMs:number; endMs:number; candidate:string; asr?:string; ocr?:string};
export type SyncReport = {
  version:number;
  findings:{at:number;message:string}[];
  changes:{index:number;at:number;message:string}[];
  matched:number;
  hasVad:boolean;
  gaps:Gap[];
  metrics:{
    spoken:number; translated:number; missing:number[]; coverage:number|null;
    within:number; early:number; late:number; duplicates:number; duplicateTranslations?:number; meanDrift:number|null;
  };
};

export function SyncDashboard({report, jobId, seek, onSaved}:{
  report:SyncReport; jobId:string; seek:(seconds:number)=>void;
  onSaved:(result:{cues:StudioCue[];cuesVersion:number})=>void;
}) {
  const {metrics:m,gaps,matched}=report;
  const [gap,setGap]=useState(gaps[0]);
  return <div className="space-y-2 pb-2">
    <div className="flex flex-wrap gap-x-4 text-teal-200">
      <span>Translated {m.translated}/{m.spoken}</span>
      <span>Speech covered {m.coverage===null?'—':m.coverage+'%'}</span>
      <span>Both ends ±100 ms {matched ? m.within+'/'+matched : '—'}</span>
      <span>Early starts {m.early} · Late starts {m.late}</span>
      <span>Mean absolute drift {m.meanDrift===null?'—':m.meanDrift+' ms'}</span>
      <span>Possible spoken repeats {m.duplicates}</span>
      {!!m.duplicateTranslations && <span className="text-amber-200">Shared Khmer translations {m.duplicateTranslations} · Details in Subtitles → Duplicates</span>}
    </div>
    {!!m.missing.length && <p className="text-amber-300">Missing translations · {m.missing.join(', ')}</p>}
    {gap && <>
      <div className="flex items-center gap-2">
        <span>{gaps.length} possible speech gaps</span>
        <Dropdown
          size="sm"
          ariaLabel="Speech gap"
          className="!w-44"
          value={gap.id}
          onChange={(val) => {
            const next = gaps.find((g) => g.id === val);
            if (!next) return;
            setGap(next);
            seek(next.startMs / 1000);
          }}
          options={gaps.map((g) => ({ value: g.id, label: `${g.startMs / 1000} – ${g.endMs / 1000} s` }))}
        />
      </div>
      <GapReview key={gap.id} gap={gap} version={report.version} jobId={jobId}
        onSaved={onSaved} seek={()=>seek(gap.startMs/1000)}/>
    </>}
  </div>;
}

function GapReview({gap,version,jobId,seek,onSaved}:{
  gap:Gap; version:number; jobId:string; seek:()=>void;
  onSaved:(result:{cues:StudioCue[];cuesVersion:number})=>void;
}) {
  const [text,setText]=useState(gap.candidate);
  const [translation,setTranslation]=useState('');
  const limit=Math.min(12000,gap.endMs-gap.startMs);
  const [duration,setDuration]=useState(limit);
  const [evidence,setEvidence]=useState({ocr:gap.ocr,asr:gap.asr});
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  async function submit(action:'scan'|'dismiss'|'insert') {
    setBusy(true);
    setStatus('Working…');
    try {
      const url='/api/jobs/'+encodeURIComponent(jobId)+'/sync-gap';
      const options={method:'POST',body:{action,id:gap.id,version,text,translation,endMs:gap.startMs+duration}};
      if (action==='scan') {
        const result=await apiRequest<{ocr:string;asr:string}>(url,options);
        setEvidence(result);
        setText(value=>value || result.ocr || result.asr);
        setStatus(result.ocr || result.asr ? 'Verify the suggested text by ear.' : 'No Chinese text detected.');
      } else {
        onSaved(await apiRequest<{cues:StudioCue[];cuesVersion:number}>(url,options));
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Review failed. Run Sync Subtitles again.');
    } finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="flex flex-wrap gap-2 items-center disabled:opacity-70">
    <button onClick={seek}>Go to gap</button>
    <button onClick={()=>submit('scan')}>Rescan {limit/1000}s</button>
    <button onClick={()=>submit('dismiss')}>No dialogue in entire gap</button>
    <label>Duration (ms) <input className="w-20 bg-zinc-800" type="number" min={250} max={limit}
      value={duration} onChange={e=>setDuration(Number(e.target.value))}/></label>
    <input className="p-1 bg-zinc-800" placeholder="Source dialogue" aria-label="Source dialogue"
      value={text} onChange={e=>setText(e.target.value)}/>
    <input className="p-1 bg-zinc-800" placeholder="Translation (optional)" aria-label="Translation"
      value={translation} onChange={e=>setTranslation(e.target.value)}/>
    <button disabled={!text.trim()} onClick={()=>submit('insert')}>Add subtitle</button>
    <span className="text-amber-200">{pronunciation(text)}</span>
    {evidence.ocr && <span>OCR · {evidence.ocr}</span>}
    {evidence.asr && <span>Whisper · {evidence.asr}</span>}
    <span role="status">{status}</span>
  </fieldset>;
}
