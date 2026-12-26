'use client';

import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {apiRequest, jobsService} from '@/services';
import {JobArchives} from './JobArchives';
import {Library, X} from 'lucide-react';
import {Dropdown} from '../ui/dropdown';

interface Selection { seriesId: string; episodeId: string }
interface Props {
  selection: Selection;
  select: (selection: Selection) => void;
  currentId?: string;
  openJob: (id:string) => Promise<void>;
}
const field = 'block w-full mt-1 rounded border border-zinc-700 bg-[#121316] p-2 text-zinc-100 focus:border-amber-400 outline-none';
const button = 'rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 hover:border-amber-400 hover:text-amber-300 disabled:opacity-40';
const primary = 'rounded bg-amber-400 text-zinc-950 px-3 py-2 font-semibold hover:bg-amber-300';
const labels = {
  chinese:'Chinese name', khmer:'Approved Khmer name', aliases:'Other names', titles:'Titles',
  gender:'Gender', personality:'Personality', speakingStyle:'Speaking style', relationships:'Relationships',
  status:'Social status', level:'Cultivation rank', pronouns:'Preferred pronouns', honorifics:'Honorifics', previousAppearances:'Previous appearances'
};
function TermApproval({term,terms,saving,save}) {
  const [replacing,setReplacing] = useState(false);
  const prior = terms.find(t => t.status==='approved' && t.source===term.source &&
    t.scope===term.scope && t.episode===term.episode);
  const approve = () => save('approve',{termId:term.id,replace:prior?.khmer});
  if (!prior || !replacing) return (
    <button className={button} disabled={saving} onClick={() => prior ? setReplacing(true) : approve()}>Approve</button>
  );
  return <div className="flex items-center flex-wrap gap-2">
    <span>Replace {prior.khmer} with {term.khmer}?</span>
    <button className={button} onClick={()=>setReplacing(false)}>Cancel</button>
    <button className={primary} disabled={saving} onClick={approve}>Replace spelling</button>
  </div>;
}

export function SeriesLibrary({selection, select, currentId, openJob}: Props) {
  const [open,setOpen] = useState(false);
  const [list,setList] = useState<any[]>([]);
  const [series,setSeries] = useState<any>(null);
  const [jobs,setJobs] = useState<any[]>([]);
  const [episode,setEpisode] = useState('');
  const [error,setError] = useState('');
  const [tab,setTab] = useState('Series');
  const [person,setPerson] = useState<any>({});
  const [saving,setSaving] = useState(false);
  const fail = (e:any) => setError(e.message || 'Could not update the series');
  const reload = async () => setList(await apiRequest('/api/jobs/series'));
  const load = async (id:string, ep='') => {
    setError('');
    setSeries(id ? await apiRequest('/api/jobs/series/'+id) : null);
    setPerson({});
    setEpisode(ep);
    setTab('Series');
  };
  useEffect(()=>{
    if (!open) return;
    reload().catch(fail);
    jobsService.listJobs().then(r=>setJobs(r.jobs)).catch(fail);
    load(selection.seriesId,selection.episodeId).catch(fail);
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape') setOpen(false)};
    window.addEventListener('keydown',escape);
    return ()=>window.removeEventListener('keydown',escape);
  },[open,selection.seriesId,selection.episodeId]);

  async function save(action:string, data:Record<string,unknown>) {
    setSaving(true);
    setError('');
    try {
      const saved = await apiRequest('/api/jobs/series',{method:'POST',body:{
        action,id:series?.id,revision:series?.revision,...data
      }});
      setSeries(saved);
      setPerson({});
      await reload();
    } catch(e){fail(e)}
    finally {setSaving(false)}
  }
  const terms = series?.terms || [];
  const episodeInfo = series?.episodes.find((e:any)=>e.id===episode);
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({terms,history:series.history},null,2)],{type:'application/json'}));
    const a = document.createElement('a');
    a.href=url;
    a.download=series.title+'-glossary.json';
    a.click();
    URL.revokeObjectURL(url);
  };
  return <>
    <button className="inline-flex items-center gap-1.5 rounded border border-zinc-700 px-2 py-1 text-xs hover:text-amber-300" onClick={()=>setOpen(true)}>
      <Library size={15}/>Library{selection.seriesId && <span className="text-amber-300"> · {selection.episodeId || 'Selected'}</span>}
    </button>
    {open && typeof document !== 'undefined' && createPortal(<div className="fixed inset-0 z-[120] bg-black/70 flex items-center justify-center p-4 text-xs text-zinc-200 whitespace-normal">
      <section role="dialog" aria-modal="true" aria-label="Localization library" className="w-full max-w-4xl max-h-[90vh] overflow-auto bg-[#181a1f] border border-zinc-700 rounded-xl shadow-xl">
        <header className="flex justify-between items-center border-b border-zinc-700 p-4">
          <h2 className="text-base font-semibold">Localization library</h2>
          <button aria-label="Close library" onClick={()=>setOpen(false)}><X size={18}/></button>
        </header>
        <div className="grid md:grid-cols-[220px_1fr]">
          <aside className="bg-[#141519] p-4 space-y-3">
            <button className={button} onClick={()=>load('')}>+ New series or movie</button>
            {list.map(s=><button key={s.id} onClick={()=>load(s.id).catch(fail)} className={'block text-left break-all '+(series?.id===s.id?'text-amber-300':'text-zinc-300')}>{s.title} · v{s.version}</button>)}
            <h3 className="border-t border-zinc-700 pt-4 text-zinc-400 uppercase tracking-wide">Saved jobs</h3>
            {jobs.map(j=><button key={j.id} className={'block text-left w-full py-1 rounded hover:bg-zinc-800/60 px-1.5 '+(currentId===j.id?'text-amber-300':'text-zinc-200')} onClick={()=>openJob(j.id).then(()=>setOpen(false)).catch(fail)}>
              <span className="block truncate font-medium">{j.fileName || j.filename || j.id}</span>
              <small className="text-zinc-400">{[j.episodeId, j.status, `${j.percent ?? 0}%`].filter(Boolean).join(' · ')}</small>
            </button>)}
          </aside>
          <main className="p-5 min-w-0 space-y-4">
            <nav className="flex flex-wrap gap-2">
              {['Series','Characters','Glossary','Memory','Archives'].map(t=><button key={t} disabled={!series && t!=='Series' && t!=='Archives'} className={button+(tab===t?' text-amber-300 border-amber-400':'')} onClick={()=>setTab(t)}>{t}</button>)}
            </nav>
            {error && <p role="status" className="text-red-300">{error}</p>}
            <fieldset disabled={saving} key={series?.id || 'new'} className="space-y-3 min-w-0">
              {tab==='Archives' && <JobArchives openJob={async id=>{await openJob(id); setOpen(false)}}/>}
              {tab==='Series' && <form className="space-y-3" onSubmit={e=>{
                e.preventDefault();
                save('profile',{...Object.fromEntries(new FormData(e.currentTarget)),episodeId:episode});
              }}>
                <div className="grid grid-cols-2 gap-3">
                  <label>Series or movie title<input name="title" required className={field} defaultValue={series?.title}/></label>
                  <label>Genre<input name="genre" className={field} defaultValue={series?.genre}/></label>
                </div>
                <label className="block">Story summary<textarea name="summary" className={field} defaultValue={series?.summary}/></label>
                <label className="block">World, locations, sects, weapons and techniques<textarea name="world" className={field} defaultValue={series?.world}/></label>
                <div className="flex gap-2 flex-wrap">{series?.episodes.map((e:any)=><button type="button" key={e.id} className={button} onClick={()=>setEpisode(e.id)}>{e.id}</button>)}</div>
                <label className="block">Episode ID<input className={field} value={episode} onChange={e=>setEpisode(e.target.value)}/></label>
                {episode && <label className="block">Episode summary<textarea key={episode} name="episodeSummary" className={field} defaultValue={episodeInfo?.summary}/></label>}
                <button className={button}>Save details</button>
              </form>}
              {tab==='Characters' && <>
                <div className="flex flex-wrap gap-2">
                  <button className={button} onClick={()=>setPerson({})}>+ Character</button>
                  {series.characters.map((p:any)=><button className={button} key={p.id} onClick={()=>setPerson(p)}>{p.chinese} · {p.uncertain?'Needs review':p.khmer}</button>)}
                </div>
                <form key={person.id || 'add'} className="grid grid-cols-2 gap-3" onSubmit={e=>{
                  e.preventDefault();
                  const data=new FormData(e.currentTarget);
                  save('character',{character:{...Object.fromEntries(data),id:person.id,uncertain:data.has('uncertain'),relationshipsUncertain:data.has('relationshipsUncertain')}});
                }}>
                  {Object.entries(labels).map(([key,label])=><label key={key}>{label}<input required={key==='chinese'} className={field} name={key} defaultValue={person[key]}/></label>)}
                  <label><input name="uncertain" type="checkbox" defaultChecked={person.uncertain ?? true}/> Needs review</label>
                  <label><input name="relationshipsUncertain" type="checkbox" defaultChecked={person.relationshipsUncertain ?? false}/> Relationships need review</label>
                  <button className={button}>Save character</button>
                </form>
              </>}
              {tab==='Glossary' && <>
                <form className="grid grid-cols-2 gap-2" onSubmit={e=>{
                  e.preventDefault();
                  save('import',{terms:[{...Object.fromEntries(new FormData(e.currentTarget)),episode}]});
                }}>
                  <input name="source" required placeholder="Chinese term" className={field}/>
                  <input name="khmer" required placeholder="Khmer spelling" className={field}/>
                  <input name="category" placeholder="Category" className={field}/>
                  <Dropdown
                    size="sm"
                    ariaLabel="Glossary scope"
                    name="scope"
                    defaultValue="series"
                    options={[
                      { value: 'series', label: 'Series' },
                      { value: 'genre', label: 'Genre default' },
                      { value: 'episode', label: `Episode ${episode || ''}`.trim(), disabled: !episode }
                    ]}
                  />
                  <button className={button}>Propose term</button>
                  <button type="button" className={button} onClick={download}>Export JSON</button>
                </form>
                <label className="block">Import JSON for approval <input type="file" accept=".json" onChange={async e=>{
                  const file=e.target.files?.[0];
                  if(file) try {const data=JSON.parse(await file.text()); await save('import',{terms:data.terms || data})} catch(err){fail(err)}
                }}/></label>
                {terms.map((term:any)=><div key={term.id} className="border-t border-zinc-700 py-2 space-y-2">
                  <p>{term.source} → {term.khmer} · {term.category} · {term.episode || term.scope} · {term.status}</p>
                  {term.status==='pending' && <div className="flex flex-wrap gap-2">
                    {term.conflict && <span className="text-amber-300">Approved spelling · {term.conflict}</span>}
                    <TermApproval key={series.revision} term={term} terms={terms} saving={saving} save={save}/>
                    <button className={button} onClick={()=>save('reject',{termId:term.id})}>Reject</button>
                  </div>}
                </div>)}
                <details><summary>Version history</summary>{series.history.map((h:any,i:number)=><p key={i} className="py-2">v{h.version} · {h.source} → {h.khmer} · {h.status} · {h.updatedAt}</p>)}</details>
              </>}
              {tab==='Memory' && (series.memory.length ? series.memory.map((m:any,i:number)=><div className="border-b border-zinc-700 py-2" key={i}>
                <p className="text-zinc-400">{m.episodeId} · #{m.subtitleId} · v{m.glossaryVersion} · {m.emotion}</p>{m.chinese} → {m.khmer}
              </div>) : <p>Approved Chinese–Khmer pairs will appear here.</p>)}
            </fieldset>
            <footer className="flex gap-2 border-t border-zinc-700 pt-3">
              {series && <button className={primary} onClick={()=>{select({seriesId:series.id,episodeId:episode}); setOpen(false)}}>Use for next job</button>}
              <button className={button} onClick={()=>{select({seriesId:'',episodeId:''});setOpen(false)}}>Clear selection</button>
            </footer>
          </main>
        </div>
      </section>
    </div>, document.body)}
  </>;
}
