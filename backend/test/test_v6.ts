import './assert-isolated';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {TranslationService} from '../src/translation/translation.service';
import {captureTimeline,speechCoverage,timelineErrors} from '../src/engine/masterTimeline';
import {speechSync} from '../src/engine/speechSync';
import {parseBatchTranslationResponse} from '../src/engine/subtitleParser';
import {translateSubtitleCuesViaBrowser} from '../src/engine/videoPipeline';

const lines=()=>[10,24,31].map((index,i)=>({index,text:'你好',startMs:i*1000,endMs:i*1000+800,translatedText:''}));
test('Nonconsecutive IDs survive partial replies and only the omitted ID is requested again',async()=>{
  const cues=lines();
  const before=captureTimeline(cues);
  for (const bad of ['[10] a\n[10] b','[31] a\n[10] b','[99] test']) {
    assert.deepEqual(parseBatchTranslationResponse(bad,cues,{strict:true,allowGaps:true}),{});
  }
  const prompts:string[]=[];
  await translateSubtitleCuesViaBrowser(cues,{enqueuePrompt:async (p:string)=>{
    prompts.push(p);
    return prompts.length===1 ? '[10] សួស្តី\n[31] សួស្តី' : '[24] សួស្តី';
  }},{batchSize:25,autoGlossary:false});
  assert.equal(prompts.length,2);
  assert.deepEqual(JSON.parse(prompts[1].split('\n').at(-1)!).items,[{id:24,source:'你好'}]);
  assert.deepEqual(captureTimeline(cues),before);
  assert.ok(cues.every(c=>c.translatedText));
});

test('Speech coverage uses interval unions, excludes sound effects and reports unknown evidence',()=>{
  const cues=[...lines(),{index:42,text:'[music]',startMs:2800,endMs:3600},
    {index:43,text:'快走',startMs:200,endMs:1100}];
  const vad=[{startMs:0,endMs:3500},{startMs:2000,endMs:4000}];
  const result=speechCoverage(cues,vad,4);
  assert.equal(result.coverage,65);
  assert.deepEqual(result.gaps,[{startMs:2800,endMs:4000}]);
  assert.equal(speechCoverage(cues,[],4).coverage,null);
  assert.equal(speechSync(cues,{},4).metrics.meanDrift,null);
  const timed=speechSync(lines().slice(1,2),{vadSegments:vad,cues:[{startMs:1200,endMs:1900,text:'你好',
    words:[{word:'你好',startMs:1200,endMs:1900,probability:1}]}]},4);
  assert.equal(timed.metrics.early,1);
  assert.equal(timed.metrics.meanDrift,150);
  assert.equal(timed.metrics.within,0);
});

test('Gap decisions require a current preview, protect known timestamps and block incomplete release',async()=>{
  const service=new TranslationService({} as any,{broadcast(){},addLog(){}} as any);
  const temp=path.join(process.env.STUDIO_TEST_ROOT!,'data','temp');
  fs.mkdirSync(temp,{recursive:true});
  const workDir=fs.mkdtempSync(path.join(temp,'review-'));
  const filePath=path.join(workDir,'clip.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:r=5:d=3','-c:v','libx264',filePath]);
  const vad=[{startMs:0,endMs:3000}];
  fs.writeFileSync(path.join(workDir,'whisper_voice_timeline.json'),JSON.stringify({
    hardsubChecked:true,vadSegments:vad,cues:[{startMs:800,endMs:1700,text:'快走'}]}));
  const cues=lines().slice(0,1).map(c=>({...c,translatedText:'សួស្តី'}));
  const job:any={id:'job_gap',fileName:'clip.mp4',inputType:'video',status:'completed',filePath,workDir,
    cuesVersion:4,cues,masterTimeline:captureTimeline(cues),syncEvidence:{vad,durationSec:3}};
  service.activeJobs.set(job.id,job);
  assert.ok(service.evaluateJobExportSafety(job.id).exportGate.blockingReasons.some(r=>r.includes('speech gaps')));
  assert.throws(()=>service.updateCues(job.id,[{...cues[0],endMs:900}],{actor:'system'}),/timestamps/);
  const report=await service.alignJobWithVoice(job.id);
  const request={version:4,id:report.gaps[0].id,action:'insert',text:'快走',endMs:1700};
  await service.resolveSpeechGap(job.id,request);
  assert.deepEqual(job.cues.map(c=>c.index),[10,11]);
  assert.ok(timelineErrors(job).some(s=>s.includes('Missing translation IDs 11')));
  await assert.rejects(service.resolveSpeechGap(job.id,request),/latest draft/);
  const next=await service.alignJobWithVoice(job.id);
  await service.resolveSpeechGap(job.id,{version:5,id:next.gaps[0].id,action:'dismiss'});
  assert.deepEqual(timelineErrors(job),['Missing translation IDs 11']);
});

test('Delayed audio retains the video clock when converted to Whisper samples',async()=>{
  const {extractTimedAudio}=require('../src/engine/whisperAligner');
  const dir=fs.mkdtempSync(path.join(process.env.STUDIO_TEST_ROOT!,'pts-'));
  const file=path.join(dir,'delay.mkv'), wav=path.join(dir,'samples.wav');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:r=10:d=2',
    '-itsoffset','0.65','-f','lavfi','-i','sine=frequency=440:duration=1:sample_rate=16000',
    '-c:v','libx264','-c:a','pcm_s16le',file]);
  await extractTimedAudio(file,wav);
  const pcm=execFileSync('ffmpeg',['-v','error','-i',wav,'-f','s16le','-']);
  const firstMs=pcm.findIndex(byte=>byte!==0)/32;
  assert.ok(Math.abs(firstMs-650)<2,'unexpected onset '+firstMs);
});

test('Distinct voiced repeats and different speakers are preserved',()=>{
  const {refineWhisperCuesWithVad}=require('../src/engine/whisperAligner');
  const cues=lines().slice(0,2);
  assert.equal(refineWhisperCuesWithVad(cues,cues).length,2);
  const voices=cues.map((c,i)=>({...c,speakerId:String(i+1),startMs:0}));
  assert.equal(speechSync(voices,{},3).metrics.duplicates,0);
});

import {duplicateTranslations} from '../src/engine/duplicateTranslations';
import {runFullQualityControl} from '../src/engine/qualityControl';

function sharedDraft() {
  return [
    {index:23,startMs:147000,endMs:148000,text:'快走',translatedText:'ឆាប់ទៅ!',speakerId:'A'},
    {index:77,startMs:149000,endMs:150000,text:'好',translatedText:'បាន'},
    {index:24,startMs:151000,endMs:152000,text:'小心',translatedText:'ឆាប់ទៅ។',speakerId:'B'}
  ];
}

test('Full-track duplicate review matches normalized Khmer across clips without merging or renumbering',()=>{
  const cues=sharedDraft();
  const before=structuredClone(cues);
  const pair={firstId:23,id:24,kind:'translation',gapMs:3000};
  assert.deepEqual(duplicateTranslations([...cues].reverse()),[pair]);
  assert.deepEqual(runFullQualityControl(cues).checks.dialogueIntegrity.pairs,[pair]);
  assert.equal(speechSync(cues,{},200).metrics.duplicateTranslations,1);
  assert.deepEqual(before,cues);
  cues[2].text='[雷声]';
  assert.deepEqual(duplicateTranslations(cues),[]);
  cues[2].text='快走';
  cues[2].startMs=148050;
  assert.deepEqual(duplicateTranslations(cues),[]);
  cues[2].speakerId='A';
  assert.equal(duplicateTranslations(cues)[0].kind,'repeat');
  assert.deepEqual(duplicateTranslations(cues,[{startMs:147000,endMs:148000},{startMs:148100,endMs:149000}]),[]);
});

function duplicateFixture(enqueuePrompt:(p:string)=>Promise<string>) {
  const service=new TranslationService({getPoolRouter:()=>({enqueuePrompt})} as any,{broadcast(){},addLog(){}} as any);
  const cues=sharedDraft();
  const job:any={id:'job_dups',status:'completed',targetLanguage:'km',cuesVersion:3,cues,
    masterTimeline:captureTimeline(cues)};
  service.activeJobs.set(job.id,job);
  const request={firstId:23,id:24,targetId:24,version:3,action:'suggest'};
  return {job,request,review:(input:any)=>service.reviewDuplicates(job.id,input)};
}

test('Only a confirmed suggestion changes one ID and leaves all other lines and timestamps intact',async()=>{
  let calls=0;
  const {job,review,request}=duplicateFixture(async prompt=>{
    calls++;
    assert.ok(prompt.includes('single line [24]') && prompt.includes('小心') && prompt.includes('快走'));
    return '[24] ប្រយ័ត្ន!';
  });
  const before=structuredClone(job);
  assert.equal((await review({action:'report'})).pairs.length,1);
  const proposal=await review(request);
  assert.deepEqual(job,before);
  await assert.rejects(review({...request,action:'apply',text:'another'}),/Suggestion changed/);
  await review({...request,action:'apply',text:proposal.text});
  assert.equal(job.cues[2].translatedText,'ប្រយ័ត្ន!');
  assert.deepEqual(job.cues.slice(0,2),before.cues.slice(0,2));
  assert.deepEqual(captureTimeline(job.cues),before.masterTimeline);
  assert.equal(job.cuesVersion,4);
  assert.equal((await review({action:'report'})).pairs.length,0);
  assert.equal(calls,1);
});

test('No unsafe duplicate recovery on protected lines, invalid replies, stale jobs or simultaneous requests',async()=>{
  let reply='[23] ប្រយ័ត្ន!';
  const {job,review,request}=duplicateFixture(async()=>reply);
  job.cues[2].humanApproved=true;
  await assert.rejects(review(request),/Protected/);
  job.cues[2].humanApproved=false;
  await assert.rejects(review({...request,targetId:77}),/flagged/);
  await assert.rejects(review(request),/Invalid Khmer/);
  reply='[24] ឆាប់ទៅ!';
  assert.deepEqual(await review(request),{unchanged:true});
  reply='[24] ប្រយ័ត្ន!';
  const pending=review(request);
  const blocked=review(request);
  job.cuesVersion++;
  await assert.rejects(blocked,/already running/);
  await assert.rejects(pending,/Draft changed/);
  assert.deepEqual(job.cues.map(c=>c.translatedText),sharedDraft().map(c=>c.translatedText));
});

test('Duplicate comparison can repair the earlier draft across a long interval and keeps a protected partner',async()=>{
  const {job,review,request}=duplicateFixture(async()=>'[23] ឆាប់ទៅ!');
  job.cues[2].startMs=250000;
  job.cues[2].endMs=251000;
  job.cues[2].locked=true;
  job.cues[0].translatedText='ប្រយ័ត្ន។';
  job.cues[2].translatedText='ប្រយ័ត្ន!';
  job.masterTimeline=captureTimeline(job.cues);
  const partner=structuredClone(job.cues[2]);
  await assert.rejects(review(request),/Protected/);
  const target={...request,targetId:23};
  const {text}=await review(target);
  await review({...target,action:'apply',text});
  assert.equal(job.cues[0].translatedText,'ឆាប់ទៅ!');
  assert.deepEqual(job.cues[2],partner);
  assert.deepEqual(captureTimeline(job.cues),job.masterTimeline);
});

import {autoDuplicates} from '../src/engine/autoDuplicates';

const fixes=(overrides={})=>JSON.stringify([
  {id:23,source:'快走',action:'keep'},
  {id:24,source:'小心',action:'fix',translation:'ប្រយ័ត្ន!',confidence:0.99,...overrides}
]);

test('A completed SRT automatically contains the correction without any duplicate review endpoint',async()=>{
  const dir=path.join(process.env.STUDIO_TEST_ROOT!,'data','uploads');
  fs.mkdirSync(dir,{recursive:true});
  const filePath=path.join(dir,'automatic.srt');
  fs.writeFileSync(filePath,'23\n00:00:01,000 --> 00:00:02,000\n快走\n\n24\n00:00:02,500 --> 00:00:04,000\n小心\n');
  const requests:string[]=[];
  const router={enqueuePrompt:async(prompt:string,opts:any)=>{
    requests.push(opts.idempotencyKey);
    if (opts.idempotencyKey.startsWith('auto-duplicates:')) return fixes();
    return '[23] ឆាប់ទៅ!\n[24] ឆាប់ទៅ!';
  }};
  const service=new TranslationService({getStatus:()=>({status:'ready'}),getPoolRouter:()=>router} as any,
    {broadcast(){},addLog(){}} as any);
  const job:any=service.createAndStartJob({fileName:'automatic.srt',filePath,targetLanguage:'km'});
  for (let n=0;n<100 && job.status==='running';n++) await new Promise(r=>setTimeout(r,10));
  assert.equal(job.status,'completed',job.message);
  assert.equal(requests.length,2);
  assert.deepEqual(job.duplicateCheck,{checked:2,fixed:[24],unavailable:false});
  assert.deepEqual(job.cues.map(c=>c.translatedText),['ឆាប់ទៅ!','ប្រយ័ត្ន!']);
  assert.equal(job.cues[1].originalTranslation,'ឆាប់ទៅ!');
  assert.ok(!job.cues[1].humanApproved);
  assert.match(fs.readFileSync(job.outputs.srtPath,'utf8'),/24\n00:00:02,500 --> 00:00:04,000\nប្រយ័ត្ន!/);
});

test('Automatic duplicate checks keep unsafe or uncertain answers and continue after a provider failure',async()=>{
  const cues=sharedDraft();
  const job={id:'auto',cues};
  const options={job,cues,signal:new AbortController().signal,context:()=>''};
  for (const answer of [fixes({id:23}),fixes({source:'快走'}),fixes({confidence:0.5}),
    fixes({translation:'小心'}),fixes({translation:'ប្រយ័ត្ន ១២'}),'bad response']) {
    const result=await autoDuplicates({...options,send:async()=>answer});
    assert.equal(result.cues,cues);
    assert.deepEqual(result.fixed,[]);
  }
  const failed=await autoDuplicates({...options,send:async()=>{throw new Error('unavailable')}});
  assert.equal(failed.unavailable,true);
  assert.equal(failed.cues,cues);
  const controller=new AbortController();
  await assert.rejects(autoDuplicates({...options,signal:controller.signal,send:async()=>{
    controller.abort();
    return fixes();
  }}),/abort/i);
});

test('Auto correction respects locks, manual revisions, retry scope, and stale cue timing',async()=>{
  for (const flag of [{locked:true},{humanApproved:true},{revisionHistory:[{agent:'human'}]}]) {
    const cues=sharedDraft();
    Object.assign(cues[2],flag);
    const result=await autoDuplicates({job:{},cues,signal:new AbortController().signal,context:()=>'',send:async()=>fixes()});
    assert.equal(result.cues,cues);
  }
  const cues=sharedDraft();
  const options={job:{},cues,signal:new AbortController().signal,context:()=>''};
  assert.equal((await autoDuplicates({...options,eligible:new Set([23]),send:async()=>fixes()})).cues,cues);
  const stale=await autoDuplicates({...options,send:async()=>{cues[2].endMs++;return fixes()}});
  assert.equal(stale.cues,cues);
  assert.equal(stale.unavailable,true);
});

test('Auto-check never submits intentional repeated speech, including different speaker labels',async()=>{
  const cues=sharedDraft();
  cues[0].text='តួអង្គ1 快走';
  cues[2].text='តួអង្គ2 快走';
  let calls=0;
  const result=await autoDuplicates({job:{},cues,signal:new AbortController().signal,context:()=>'',
    send:async()=>{calls++;return '[]'}});
  assert.equal(calls,0);
  assert.equal(result.cues,cues);
});

test('Ambiguous duplicate IDs in one group cannot block correction of the next group',async()=>{
  const cues=Array.from({length:11},(_,i)=>({index:i+1,text:'你好'+'天地玄黄宇宙洪荒日月星'[i],
    translatedText:'សួស្តី',startMs:2000*i,endMs:2000*i+1600}));
  let requests=0;
  const result=await autoDuplicates({job:{},cues,signal:new AbortController().signal,context:()=>'',
    send:async prompt=>{
      const rows=JSON.parse(prompt.split('\n').at(-1)!).lines;
      if (++requests===1) return 'malformed';
      return JSON.stringify(rows.map(row=>({id:row.id,source:row.source,action:row.id===11?'fix':'keep',
        translation:'ជម្រាបសួរ!',confidence:0.98})));
    }});
  assert.equal(result.unavailable,true);
  assert.deepEqual(result.fixed,[11]);
  assert.deepEqual(captureTimeline(result.cues),captureTimeline(cues));
});
