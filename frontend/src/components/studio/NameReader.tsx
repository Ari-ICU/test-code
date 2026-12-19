import React, {useEffect, useRef, useState} from 'react';
import {apiRequest} from '../../services/apiClient';
import {pronunciation} from './pronunciation';
import type {StudyData} from './StudyCards';

const credits:Record<string,string> = {
  '总监制':'អ្នកត្រួតពិនិត្យការផលិតទាំងមូល', '总策划':'អ្នកទទួលខុសត្រូវរៀបចំផែនការរួម',
  '总导演':'ប្រធានអ្នកដឹកនាំរឿង', '导演':'អ្នកដឹកនាំរឿង', '编剧':'អ្នកនិពន្ធសាច់រឿង',
  '出品人':'អ្នកទទួលខុសត្រូវលើការផលិត', '制片人':'ផលិតករ', '监制':'អ្នកត្រួតពិនិត្យការផលិត',
  '策划':'អ្នករៀបចំផែនការ', '配音':'អ្នកបញ្ចូលសំឡេង', '原著':'ស្នាដៃដើម'
};
const roles:Record<string,string> = {
  '义父':'ឪពុកចិញ្ចឹម','师父':'លោកគ្រូ','师兄':'សិស្សច្បងប្រុស','师姐':'សិស្សច្បងស្រី',
  '将军':'មេទ័ព','殿下':'ព្រះអង្គម្ចាស់','长老':'ព្រឹទ្ធាចារ្យ','宗主':'ប្រមុខបក្ស','世子':'កូនប្រុសដែលនឹងស្នងឋានៈពីបិតា'
};
export function normalizeLabel(text:string) {
  const simplified:Record<string,string> = {總:'总',監:'监',製:'制',劃:'划',導:'导',編:'编',劇:'剧',黃:'黄',義:'义',師:'师',將:'将',軍:'军',長:'长',鳳:'凤',祿:'禄',驍:'骁'};
  return text.replace(/\s/g,'').replace(/./gu,c=>simplified[c] || c);
}
export function explainLabel(raw:string, data:StudyData) {
  const text = normalizeLabel(raw);
  const credit = Object.keys(credits).find(k=>text.startsWith(k));
  if (credit) return 'ក្រុមផលិត · '+credits[credit];
  if (!text) return '';
  const member = data.cast?.find(c=>normalizeLabel(c.chinese)===text);
  if (member?.khmer) return 'តួអង្គ · '+member.khmer;
  if (Object.hasOwn(roles,text)) return roles[text];
  for (const line of (data.glossary || '').split('\n')) {
    const [name,meaning] = line.split(/\s*(?:->|→)\s*/);
    if (name.match(/\p{Script=Han}+/gu)?.some(n=>normalizeLabel(n)===text) && /\p{Script=Khmer}/u.test(meaning || ''))
      return meaning;
  }
  return '';
}

type Point = {x:number;y:number};
export function cropArea(a:Point,b:Point,w:number,h:number,vw:number,vh:number) {
  const scale = Math.min(w/vw,h/vh);
  const x = (n:number)=>Math.max(0,Math.min(vw,(n-(w-vw*scale)/2)/scale));
  const y = (n:number)=>Math.max(0,Math.min(vh,(n-(h-vh*scale)/2)/scale));
  return {x:Math.min(x(a.x),x(b.x)),y:Math.min(y(a.y),y(b.y)),
    width:Math.abs(x(a.x)-x(b.x)),height:Math.abs(y(a.y)-y(b.y))};
}

// Reassemble vertical glyphs left to right, keeping each glyph upright.
function stripsFor(video:HTMLVideoElement, box:ReturnType<typeof cropArea>) {
  const vertical = box.height > box.width*1.3;
  const counts = vertical ? [2,3,4].sort((a,b)=>Math.abs(a-box.height/box.width)-Math.abs(b-box.height/box.width)) : [1];
  return counts.map(count=>{
    const canvas = document.createElement('canvas');
    canvas.width=480;
    canvas.height=96;
    const ctx=canvas.getContext('2d')!;
    ctx.fillStyle='black';
    ctx.fillRect(0,0,480,96);
    const width=vertical ? 84 : Math.min(460,84*box.width/box.height);
    for(let i=0;i<count;i++) ctx.drawImage(video,box.x,box.y+i*box.height/count,box.width,box.height/count,
      (480-count*width)/2+i*width,6,width,84);
    const rgba=ctx.getImageData(0,0,480,96).data;
    let pixels='';
    for(let i=0;i<rgba.length;i+=4) pixels+=String.fromCharCode((rgba[i]+2*rgba[i+1]+rgba[i+2])>>2);
    return btoa(pixels);
  });
}

export function NameReader({videoRef,data,close}:{videoRef:React.RefObject<HTMLVideoElement|null>;data:StudyData;close:()=>void}) {
  const start=useRef<Point|null>(null);
  const [rect,setRect]=useState<React.CSSProperties>();
  const [text,setText]=useState('');
  const [options,setOptions]=useState<string[]>([]);
  const [message,setMessage]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>{
    const v=videoRef.current;
    v?.pause();
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape') close();};
    window.addEventListener('keydown',escape);
    v?.addEventListener('play',close);
    v?.addEventListener('seeking',close);
    return ()=>{
      request.current?.abort();
      window.removeEventListener('keydown',escape);
      v?.removeEventListener('play',close);
      v?.removeEventListener('seeking',close);
    };
  },[videoRef,close]);
  const point=(e:React.PointerEvent<HTMLDivElement>)=>{
    const r=e.currentTarget.getBoundingClientRect();
    return {x:e.clientX-r.left,y:e.clientY-r.top};
  };
  async function read(e:React.PointerEvent<HTMLDivElement>) {
    const v=videoRef.current, a=start.current;
    start.current=null;
    if(!v?.videoWidth || !a) return;
    const box=cropArea(a,point(e),e.currentTarget.clientWidth,e.currentTarget.clientHeight,v.videoWidth,v.videoHeight);
    if(box.width<6 || box.height<8) {setMessage('សូមអូសជុំវិញអក្សរ');return;}
    const controller=new AbortController();
    request.current=controller;
    setMessage('កំពុងអាន…');
    try {
      const labels=await apiRequest<string[]>('/api/jobs/read-selection',{method:'POST',
        body:{strips:stripsFor(v,box)},signal:controller.signal});
      if(controller.signal.aborted) return;
      labels.sort((a,b)=>Number(!!explainLabel(b,data))-Number(!!explainLabel(a,data)));
      setText(labels[0] || '');
      setOptions(labels);
      setMessage(labels.length ? '' : 'អានមិនច្បាស់ សូមជ្រើសម្ដងទៀត ឬវាយអក្សរ');
    } catch {
      if(!controller.signal.aborted) setMessage('មិនអាចអានដោយស្វ័យប្រវត្តិ សូមវាយអក្សរចិន');
    }
  }
  const explanation=explainLabel(text,data);
  return <>
    <div className="absolute inset-0 z-30 cursor-crosshair touch-none select-none"
      onPointerDown={e=>{
        request.current?.abort();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current=point(e);
        setRect(undefined);setText('');setOptions([]);setMessage('');
      }}
      onPointerMove={e=>{
        const a=start.current,b=point(e);
        if(a) setRect({left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
      }} onPointerCancel={()=>{start.current=null;}} onPointerUp={read}>
      {rect && <div className="absolute border-2 border-teal-300 bg-teal-300/10" style={rect}/>}
    </div>
    <div className="absolute z-40 top-2 left-1/2 -translate-x-1/2 rounded-xl border border-teal-400/40 bg-slate-950/95 text-white p-3 text-sm max-h-[65%] overflow-y-auto font-khmer">
      <div className="flex gap-4 items-center"><span>អូសជ្រើសតែឈ្មោះ ឬតួនាទីមួយជួរ</span>
        <button type="button" onClick={close} aria-label="បិទ" className="text-lg ml-auto">×</button></div>
      <div className="flex items-center gap-2 my-1">
        <input aria-label="Chinese name or title" lang="zh" className="bg-slate-800 rounded px-2 py-1 text-xl w-36" value={text}
          placeholder="中文" maxLength={16} onChange={e=>{request.current?.abort();setText(e.target.value);setMessage('');}}/>
        <span className="text-amber-200 text-lg" lang="zh-Latn-pinyin">{pronunciation(text)}</span>
      </div>
      <div role="status" className="text-teal-200 leading-6">{message || explanation || (text && 'មិនទាន់មានន័យក្នុងបញ្ជីពាក្យ')}</div>
      {options.length>1 && options.map(s=><button type="button" key={s} className="mr-2 underline" onClick={()=>setText(s)}>{s}</button>)}
    </div>
  </>;
}
