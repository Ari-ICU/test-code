'use client';
import React, {useEffect, useState} from 'react';
import {apiRequest} from '@/services/apiClient';

export const AudioWaveform = React.memo(function AudioWaveform({jobId,scale}:{jobId:string;scale:number}) {
  const [data,setData] = useState<number[]>();
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    setFailed(false);
    setData(undefined);
    apiRequest<number[]>('/api/jobs/'+encodeURIComponent(jobId)+'/waveform',{signal:controller.signal})
      .then(setData).catch(()=>{if (!controller.signal.aborted) setFailed(true)});
    return ()=>controller.abort();
  },[jobId]);
  if (!data) return <span className="ml-2 text-[10px] text-slate-400">{failed?'Source audio unavailable':'Reading audio…'}</span>;
  const path = data.map((p,i)=>{
    const h=Math.sqrt(p/128)*12;
    return 'M'+i+' '+(12-h).toFixed(1)+'V'+(12+h).toFixed(1);
  }).join('');
  return <svg aria-label="Original audio waveform" role="img" className="shrink-0 text-teal-400"
      width={data.length*scale/10} height="24" viewBox={'0 0 '+data.length+' 24'} preserveAspectRatio="none">
    <path d={path} stroke="currentColor" strokeWidth="0.95" />
  </svg>;
});
