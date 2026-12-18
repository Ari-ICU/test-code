'use client';

import {useEffect, useState} from 'react';
import {apiRequest} from '@/services';

type Archive = {
  id:string; fileName:string; episodeId?:string; cueCount:number; approved:number;
  archivedAt?:number; backupAt?:number; backup:'verified'|'missing'|'damaged';
  sourceAvailable:boolean; state:'archived'|'backup'|'damaged'; restorable:boolean;
};

export function JobArchives({openJob}:{openJob:(id:string)=>Promise<void>}) {
  const [items,setItems] = useState<Archive[]>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [deleting,setDeleting] = useState('');
  const [confirmation,setConfirmation] = useState('');
  const reload = async () => setItems(await apiRequest<Archive[]>('/api/jobs/archives',{cache:'no-store'}));
  useEffect(()=>{reload().catch(e=>setError(e.message))},[]);
  async function change(item:Archive, action:'restore'|'delete') {
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/jobs/archives/'+encodeURIComponent(item.id)+'/'+action,{method:'POST',body:{confirmation}});
      setDeleting('');
      setConfirmation('');
      await reload();
      if(action==='restore') await openJob(item.id);
    } catch(e) {setError(e instanceof Error ? e.message : 'Could not update archive')}
    finally {setBusy(false)}
  }
  return <section aria-label="Archived jobs" className="space-y-3">
    <p className="text-zinc-400">Restore a saved job without starting translation. Backups contain subtitle revisions and job settings. Keep a separate copy of the source media.</p>
    {error && <p role="status" className="text-red-300">{error}</p>}
    {!items && !error && <p>Loading archives…</p>}
    {items?.length===0 && <p>No archived jobs.</p>}
    {items?.map(item=><article key={item.id} className="p-3 rounded border border-zinc-700 space-y-2">
      <h3 className="text-sm font-semibold break-all">{item.fileName} {item.episodeId}</h3>
      <p>{item.state} · {item.cueCount} subtitles · {item.approved} approved · {item.archivedAt && new Date(item.archivedAt).toLocaleString()}</p>
      <p className={item.restorable?'text-zinc-300':'text-red-300'}>Backup {item.backup} {item.backupAt && new Date(item.backupAt).toLocaleString()}</p>
      {!item.sourceAvailable && <p className="text-amber-300">Source unavailable. Media processing requires the original file.</p>}
      <div className="flex items-center gap-4">
        <button className="rounded bg-amber-400 px-3 py-1.5 text-black disabled:opacity-40" disabled={busy || !item.restorable}
          onClick={()=>change(item,'restore')}>Restore job</button>
        {item.state==='archived' && item.backup==='verified' &&
          <button className="text-red-300" disabled={busy} onClick={()=>{setDeleting(item.id);setConfirmation('')}}>Delete archive record</button>}
      </div>
      {deleting===item.id && <div className="space-y-2">
        <label>Permanently remove this record and retain the verified recovery backup and media. Type <code>DELETE {item.id}</code>
          <input className="block w-full mt-2 bg-zinc-900 border border-zinc-600 rounded p-2" value={confirmation} onChange={e=>setConfirmation(e.target.value)}/>
        </label>
        <button disabled={busy} onClick={()=>setDeleting('')}>Cancel</button>
        <button className="ml-4 text-red-300 disabled:opacity-40" disabled={busy || confirmation!=='DELETE '+item.id} onClick={()=>change(item,'delete')}>Confirm deletion</button>
      </div>}
    </article>)}
  </section>
}
