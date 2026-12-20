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
