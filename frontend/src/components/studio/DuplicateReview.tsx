import {useState} from 'react';
import {Dropdown} from '../ui/dropdown';
import {pronunciation} from './pronunciation';
import {formatTimecode, type StudioCue} from './types';

type Pair={id:number;firstId:number;kind:'translation'|'repeat';gapMs:number};
type Report={version:number;pairs:Pair[]};
type Request=Partial<Pair> & {action:'report'|'suggest'|'apply';version?:number;targetId?:number;text?:string};
type Props={
  cues:StudioCue[];
  busy:boolean;
  count?:number;
  run:(input:Request)=>Promise<Report | {text?:string;unchanged?:boolean}>;
  jump:(cue:StudioCue,index:number)=>void;
};

export function DuplicateReview({cues,busy,count,run,jump}:Props) {
  const [report,setReport]=useState<Report>();
  const [selected,select]=useState(0);
  const [proposal,setProposal]=useState<{id:number;text:string}>();
  const [working,setWorking]=useState(false);
  const [message,setMessage]=useState('');
  const pair=report?.pairs[selected];
  const choose=(i:number)=>{
    select(i);
    setProposal(undefined);
    setMessage('');
  };
  async function request(action:Request['action'],targetId?:number) {
    setWorking(true);
    setMessage(action==='suggest'?'Checking meaning with Gemini…':'Checking draft…');
    try {
      const response=await run({...pair,action,version:report?.version,targetId,text:proposal?.text});
      setProposal(undefined);
      if ('pairs' in response) {
        setReport(response);
        choose(0);
        if (!response.pairs.length) setMessage('No duplicate candidates found.');
      } else if (action==='apply') {
        setReport(undefined);
        setMessage('Saved #'+targetId+'. Run Duplicates again to check the remaining lines.');
      } else if (response.text && targetId) {
        setProposal({id:targetId,text:response.text});
        setMessage('');
      } else setMessage('Gemini returned the same wording. Both lines were kept.');
    } catch (error) {
      setProposal(undefined);
      setMessage(error instanceof Error ? error.message : 'Check failed. Refresh the report.');
    } finally { setWorking(false); }
  }
  return <fieldset disabled={busy || working} className="text-xs px-3 py-2 border-b border-zinc-800 max-h-72 overflow-y-auto shrink-0 space-y-2">
    <div className="flex items-center gap-3">
      <button type="button" className="text-teal-300 disabled:text-zinc-500" onClick={()=>request('report')}>
        {report?'Refresh duplicates':'Duplicates'} {report?.pairs.length ?? count ?? ''}
      </button>
      {report && <button type="button" onClick={()=>{setReport(undefined);choose(0);}}>Close</button>}
    </div>
    {pair && report && <>
      <Dropdown
        size="sm"
        ariaLabel="Duplicate pair"
        value={selected}
        onChange={(val) => choose(Number(val))}
        options={report.pairs.map((row, i) => ({
          value: i,
          label: `#${row.firstId} + #${row.id} · ${row.kind === 'translation' ? 'Different Chinese, same Khmer' : 'Possible repeated dialogue'}`
        }))}
      />
      {[pair.firstId,pair.id].map(id=>{
        const index=cues.findIndex(c=>c.index===id);
        const cue=cues[index];
        if (!cue) return <p key={id}>Line changed. Refresh the report.</p>;
        return <div key={id} className="bg-zinc-900 rounded p-2 space-y-1">
          <div className="flex justify-between gap-2">
            <button type="button" className="text-teal-300" onClick={()=>jump(cue,index)}>
              #{id} · {formatTimecode(cue.startMs/1000)} {cue.speakerId || ''}
            </button>
            {cue.locked || cue.humanApproved ? <span>Protected</span> : pair.kind==='translation' &&
              <button type="button" className="text-teal-300" onClick={()=>request('suggest',id)}>Retranslate #{id}</button>}
          </div>
          <p>{cue.text} <span className="text-amber-200">{pronunciation(cue.text)}</span></p>
          <p className="font-khmer text-sm">{cue.translatedText}</p>
        </div>;
      })}
      {proposal && <div className="space-y-2">
        <p className="text-teal-200">Suggestion #{proposal.id} · {proposal.text}</p>
        <button type="button" className="rounded bg-teal-800 px-2 py-1" onClick={()=>request('apply',proposal.id)}>Apply to #{proposal.id}</button>
      </div>}
      <button type="button" className="text-zinc-300" onClick={()=>{
        if (selected+1<report.pairs.length) choose(selected+1);
        else {setReport(undefined);choose(0);}
      }}>Keep both · {selected+1<report.pairs.length?'Next':'Done'}</button>
    </>}
    <p role="status" className="text-amber-200">{message}</p>
  </fieldset>;
}
