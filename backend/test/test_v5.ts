import './assert-isolated';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {TranslationService} from '../src/translation/translation.service';
import {WorkforceController} from '../src/workforce/workforce.controller';
import {auditCuesTimestampQa, validateTimestampProposal} from '../src/workforce/timestamp-validator';
const {probeVideoFile} = require('../src/engine/videoPipeline');
const {autoRepairCuesForExport,runFullQualityControl} = require('../src/engine/qualityControl');
const {validateSrtContent} = require('../src/engine/subtitleParser');
const {isProjectDevProcess} = require('../../scripts/dev');
const root = process.env.STUDIO_TEST_ROOT!;

test('A sibling checkout is never a restart target',()=>{
  const cwd = root+'-backup/frontend';
  assert.equal(isProjectDevProcess({command:'node',args:'node '+cwd+'/node_modules/.bin/next dev',cwd},root),false);
});
test('Media end applies to deterministic proposals and direct edits',()=>{
  const cues = [{index:1,startMs:9800,endMs:9700,text:'快走'}];
  assert.deepEqual(auditCuesTimestampQa(cues,{maxDurationSec:10}).proposals,[]);
  assert.equal(validateTimestampProposal(cues,0,9600,10001,{reason:'test',maxDurationSec:10}).valid,false);
});
test('Background review has a short receipt and rejects duplicate jobs',async()=>{
  let finish;
  const svc = new WorkforceController({runWorkforcePipeline:()=>new Promise(resolve=>{finish=resolve})} as any);
  const {runId} = svc.submit('job1','review',{});
  assert.equal(svc.runStatus('job1',runId).status,'running');
  assert.throws(()=>svc.submit('job1','retry',{}));
  assert.throws(()=>svc.runStatus('other',runId));
  finish({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(svc.runStatus('job1',runId).status,'finished');
});
test('Splitting after a softsub MKV burns visible Khmer into each MP4',async()=>{
  const service = new TranslationService({} as any,{broadcast(){},addLog(){}} as any);
  const filePath = path.join(service.uploadsDir,'v5black.mp4');
  fs.mkdirSync(service.uploadsDir,{recursive:true});
  const {cues}=autoRepairCuesForExport([1,2].map((id,i)=>({
    index:id,subtitleId:id,originalId:id,text:'快走',translatedText:'ឆាប់ទៅ!',startMs:1000+i*6000,endMs:3000+i*6000,humanApproved:true
  })),{targetLanguage:'km'});
  assert.ok(runFullQualityControl(cues,{targetLanguage:'km'}).passed);
  assert.deepEqual(auditCuesTimestampQa(cues,{maxDurationSec:12}).issues,[]);
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=320x180:r=10:d=12','-f','lavfi','-i','anullsrc=d=12','-c:v','libx264','-c:a','aac',filePath]);
  const srtPath=path.join(service.outputsDir,'v5.srt');
  const job={id:'job_v5',filePath,fileName:'black.mp4',inputType:'video',status:'completed',targetLanguage:'km',cues,cuesVersion:1,outputs:{srtPath}};
  service.activeJobs.set(job.id,job);
  const out=await service.muxVideo(job.id,'mkv',{burnSubtitles:false});
  assert.ok(validateSrtContent(fs.readFileSync(srtPath,'utf8')).valid);
  const mkv=await probeVideoFile(out.muxedVideoPath);
  assert.ok(mkv.hasVideo && mkv.audioStreams.length && mkv.subtitleStreams.length && Math.abs(mkv.durationSec-12)<0.2);
  assert.equal(service.getMuxedVideoDownload(job.id,'missing'),null);
  const cached = await service.muxVideo(job.id,'mkv',{burnSubtitles:false});
  assert.equal(cached.status,'ready');
  fs.writeFileSync(out.muxedVideoPath,Buffer.alloc(4096));
  await assert.rejects(service.muxVideo(job.id,'mkv'), /Cached video failed verification/);
  assert.equal(service.getMuxedVideoDownload(job.id,out.key),null);
  assert.equal(service.getMuxedVideoDownload(job.id),null);
  const restored = await service.muxVideo(job.id,'mkv');
  assert.equal(restored.status,'ready');
  const originalEnd = cues[1].endMs;
  cues[1].endMs = 12001;
  await assert.rejects(service.muxVideo(job.id,'mkv'), /Subtitle #2 exceeds media duration/);
  await assert.rejects(service.exportEpisodeParts(job.id,{}), /Subtitle #2 exceeds media duration/);
  assert.equal(cues[1].endMs,12001);
  cues[1].endMs = originalEnd;
  const split=await service.exportEpisodeParts(job.id,{partCount:2,aspect:'16:9'});
  assert.equal(split.parts.length,2);
  for(const part of split.parts){
    const media=await probeVideoFile(part.outputPath);
    assert.ok(media.hasVideo && media.audioStreams.length && Math.abs(media.durationSec-part.durationSec)<0.5);
    const frame=execFileSync('ffmpeg',['-v','error','-ss',String(part.partIndex===1?2:3),'-i',part.outputPath,'-frames:v','1','-vf','scale=320:180','-pix_fmt','gray','-f','rawvideo','-']);
    assert.ok(frame.some(value=>value>80),'missing visible subtitles on black frame');
  }
});

import {ProjectStore} from '../src/projects/store';
import {contextFor, Library} from '../src/localization/library';
import {readWaveform} from '../src/engine/waveform';
const {buildVoiceoverWavTrack,mixVoiceoverWithSfx} = require('../src/engine/subBurner');
const {validateAudioSegments,analyzeWavClipping} = require('../src/engine/qualityControl');

test('Optional SQLite migration preserves live and previous revisions without changing JSON',()=>{
  const dir=path.join(root,'projects-v5');
  const store=new ProjectStore(dir);
  const project=store.create({title:'First',format:'txt',settings:{},knowledge:[],segments:[],chapters:[]});
  const second=store.change(project.id,1,p=>{p.title='Second'});
  const file=path.join(dir,project.id+'.json');
  const original=fs.readFileSync(file);
  assert.equal(store.migrateToSqlite(),1);
  assert.throws(()=>store.migrateToSqlite(),/already exist/);
  assert.deepEqual(store.read(project.id),second);
  assert.equal(store.read(project.id,true).title,'First');
  store.change(project.id,2,p=>{p.title='Third'});
  store.close();
  const reopened=new ProjectStore(dir);
  assert.equal(reopened.read(project.id).title,'Third');
  assert.throws(()=>reopened.change(project.id,2,()=>{}),/changed/);
  assert.equal(reopened.recover(project.id).title,'Second (recovered)');
  assert.deepEqual(fs.readFileSync(file),original);
  reopened.close();
});

test('Series recall ranks only eligible memories and excludes future episodes and same-job edits',()=>{
  const lib=new Library(path.join(root,'series-v5'));
  let s=lib.change({action:'profile',title:'Test',episodeId:'1'});
  for(const episodeId of ['2','3']) s=lib.change({action:'profile',title:'Test',id:s.id,revision:s.revision,episodeId});
  const cue={text:'快走',subtitleId:4,humanApproved:true};
  for(const [id,episodeId,translatedText] of [['later','3','FUTURE'],['now','2','CURRENT'],['past','1','ឆាប់ទៅ!']]){
    lib.remember({id,episodeId,seriesId:s.id,glossaryVersion:s.version},{...cue,translatedText});
  }
  const context=contextFor(lib.get(s.id),'2',[{text:cue.text}],'now');
  assert.match(context,/ឆាប់ទៅ/);
  assert.doesNotMatch(context,/FUTURE|CURRENT/);
});

test('Check quantities without penalizing Khmer digits or editing the line',()=>{
  const cue={index:42,text:'第１２层',translatedText:'ជាន់ទី១២',startMs:0,endMs:2200};
  const check = c=>runFullQualityControl([c]).issues.filter(i=>i.category==='quantity');
  assert.equal(check(cue).length,0);
  assert.equal(check({...cue,translatedText:'ជាន់ទី២១'})[0].severity,'warning');
});

test('Dubbing checks missing speech, placement, signal, waveform and mixed PCM',async()=>{
  const mp3=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=700:duration=0.4','-f','mp3','pipe:1']);
  const voice=path.join(root,'voice-v5.wav');
  const mix=path.join(root,'mix-v5.wav');
  const cues=[{index:1,text:'快走',translatedText:'ឆាប់ទៅ!',startMs:100,endMs:800},
    {index:2,text:'[雷声]',startMs:820,endMs:990},
    {index:3,text:'你好',translatedText:'សួស្តី',startMs:1100,endMs:1800}];
  await assert.rejects(buildVoiceoverWavTrack(cues,2000,voice,async(_,lang,c)=>c.index===3?null:mp3),/subtitle #3/);
  const placements=[];
  await buildVoiceoverWavTrack(cues,2000,voice,async()=>mp3,'km',()=>{},placements);
  assert.deepEqual(placements.map(p=>p.cueIndex),[0,2]);
  assert.ok(validateAudioSegments(cues,placements,{minGapMs:45,requireAllSegments:true,durationMs:2000}).passed);
  assert.ok(!validateAudioSegments(cues,placements,{durationMs:1000}).passed);
  assert.ok(!validateAudioSegments(cues,[placements[0],{...placements[1],placedStartMs:placements[0].placedEndMs+10}],{minGapMs:45}).passed);
  await mixVoiceoverWithSfx(voice,voice,mix);
  for(const file of [voice,mix]){
    const audio=analyzeWavClipping(file);
    assert.ok(audio.passed && audio.peakRatio>0 && audio.clippedSamples===0);
  }
  const peaks=await readWaveform(voice);
  assert.equal(peaks.length,20);
  assert.ok(peaks.some(p=>p>0));
});

test('WAV checks ignore metadata, scan later chunks and reject truncated PCM', () => {
  const file = path.join(root, 'silent-v5.wav');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','anullsrc=r=24000:cl=mono:d=2',
    '-metadata','title=metadata is not audio','-c:a','pcm_s16le',file]);
  const quiet = analyzeWavClipping(file);
  assert.equal(quiet.totalSamples,48000);
  assert.equal(quiet.peakRatio,0);
  const pcm = fs.readFileSync(file);
  for (let i=1; i<=64; i++) pcm.writeInt16LE(32767,pcm.length-i*2);
  fs.writeFileSync(file,pcm);
  const clipped = analyzeWavClipping(file);
  assert.equal(clipped.clippedSamples,64);
  assert.equal(clipped.passed,false);
  fs.truncateSync(file,pcm.length-2);
  assert.equal(analyzeWavClipping(file).readable,false);
});

import {speechSync} from '../src/engine/speechSync';
const {buildMasterChunkAnchors} = require('../src/engine/videoPipeline');

test('Bilingual OCR tails do not create another caption or remove separate speech',()=>{
  const hardsubSegments = [
    {startMs:6315,endMs:8250,text:'现在一想到'},
    {startMs:8190,endMs:8625,text:'Now, whenever lthink about them，'},
    {startMs:8610,endMs:10165,text:'就嘴馋得不行'},
    {startMs:12000,endMs:13200,text:'Hello there'}
  ];
  const anchors = buildMasterChunkAnchors({hardsubSegments,vadSegments:[{startMs:3620,endMs:10460}]});
  assert.deepEqual(anchors.map(a=>a.text),['现在一想到','就嘴馋得不行','Hello there']);
  const separate = buildMasterChunkAnchors({hardsubSegments,vadSegments:[{startMs:8200,endMs:8620}]});
  assert.equal(separate.length,4);
});

test('Sync proposals require unambiguous word timing, VAD, bounds and editable lines',()=>{
  const cue = {index:1,subtitleId:55,text:'快走！',translatedText:'ឆាប់ទៅ!',startMs:1300,endMs:2300};
  const speech = {text:'快走',startMs:1000,endMs:2100,words:[
    {word:'快',startMs:1000,endMs:1450,probability:0.95},
    {word:'走',startMs:1450,endMs:2100,probability:0.92}]};
  const t = {cues:[speech],vadSegments:[{startMs:990,endMs:2150}]};
  const r = speechSync([cue],t,3);
  assert.equal(r.changes.length,1);
  assert.equal(r.cues[0].startMs,1000);
  assert.equal(r.cues[0].endMs,2100);
  assert.equal(r.cues[0].subtitleId,55);
  assert.equal(cue.startMs,1300);
  for (const flags of [{locked:true},{humanApproved:true},{startMs:1100,endMs:2200}])
    assert.equal(speechSync([{...cue,...flags}],t,3).changes.length,0);
  assert.equal(speechSync([cue],{...t,vadSegments:[]},3).changes.length,0);
  assert.equal(speechSync([cue],{...t,cues:[speech,speech]},3).changes.length,0);
  assert.equal(speechSync([cue],t,2).changes.length,0);
  assert.equal(speechSync([{text:'等等',startMs:0,endMs:1200},cue],t,3).changes.length,0);
});

test('Repeated lines and missing dialogue inside continuous speech are review-only',()=>{
  const cues = [{index:2,startMs:6315,endMs:8165,text:'现在一想到'},
    {index:3,startMs:8190,endMs:8590,text:'现在一想到'}];
  const r = speechSync(cues,{vadSegments:[{startMs:6300,endMs:10460}]},11);
  assert.equal(r.changes.length,0);
  assert.deepEqual(r.cues,cues);
  assert.ok(r.findings.some(f=>f.message.includes('repeated')));
  assert.ok(r.findings.some(f=>f.at===8590 && f.message.includes('missing speech')));
});

test('Sync reads cached speech, verifies media and leaves the original job untouched', async()=>{
  const service = new TranslationService({} as any,{broadcast(){},addLog(){}} as any);
  const workDir = fs.mkdtempSync(path.join(root,'sync-'));
  const filePath = path.join(workDir,'clip.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:r=5:d=3','-c:v','libx264',filePath]);
  const timeline = {hardsubChecked:true,vadSegments:[{startMs:1000,endMs:2200}],
    cues:[{startMs:1000,endMs:2200,text:'快走',words:[{word:'快走',probability:0.9,startMs:1000,endMs:2200}]}]};
  fs.writeFileSync(path.join(workDir,'whisper_voice_timeline.json'),JSON.stringify(timeline));
  const job = {id:'job_sync',fileName:'clip.mp4',inputType:'video',status:'completed',filePath,workDir,
    cuesVersion:4,cues:[{index:1,text:'快走',startMs:1270,endMs:2200,translatedText:'ឆាប់ទៅ!'}]};
  service.activeJobs.set(job.id,job);
  const original = structuredClone(job);
  const review = await service.alignJobWithVoice(job.id);
  assert.equal(review.version,4);
  assert.equal(review.cues[0].startMs,1000);
  assert.equal(review.changes.length,1);
  assert.deepEqual(job,original);
  job.status='running';
  await assert.rejects(service.alignJobWithVoice(job.id),/Wait until translation/);
});

test('An independent VAD and word match recovers an otherwise suppressed repeated line',()=>{
  const anchors = buildMasterChunkAnchors({
    hardsubSegments:[{startMs:1100,endMs:2000,text:'快走'}],
    vadSegments:[{startMs:1050,endMs:2050},{startMs:4030,endMs:5100}],
    whisperCues:[{text:'快走',hasVad:true,startMs:4050,endMs:5040,
      words:[{word:'快走',startMs:4050,endMs:5040,probability:0.97}]}]
  });
  assert.equal(anchors.filter(a=>a.text==='快走').length,2);
});

import {TranslationController} from '../src/translation/translation.controller';
test('Name reader accepts fixed-size grayscale strips only and preserves vertical order',async()=>{
  const api = new TranslationController({} as any);
  const strip = Buffer.alloc(480*96);
  strip[0]=123;
  strip[480*95]=87;
  const {bitmap} = require('../src/engine/selectedText');
  const bmp = bitmap(strip);
  assert.equal(bmp[54],87);
  assert.equal(bmp[54+480*95*3],123);
  for(const strips of [[],['file:///tmp/input'],['!'.repeat(61440)],Array(4).fill(strip.toString('base64'))])
    await assert.rejects(api.readSelection({strips}),/Invalid text selection/);
});

test('Gemini waits for Send and never double-clicks an uncertain submission',async()=>{
  const {submitOnce}=require('../src/engine/geminiBrowser');
  let clicks=0;
  const page={waitForTimeout:async()=>{}, evaluate:async()=>true, clickAt:async()=>{clicks++;}};
  const opts:any={};
  await assert.rejects(submitOnce(page,async()=>({found:true,enabled:false}),'draft',opts),/unsent/);
  assert.equal(opts.submissionAttempted,undefined);
  assert.equal(clicks,0);
  await assert.rejects(submitOnce(page,async()=>({found:true,enabled:true,x:1,y:1}),'draft',opts),
    e=>e.promptSubmitted===true);
  assert.equal(clicks,1);
});

test('70 + 39 locked lines: isolate a failed worker, fail over unsent work and resume only pending groups',async()=>{
  const {processVideoTranslationJob}=require('../src/engine/videoPipeline');
  const workDir=fs.mkdtempSync(path.join(root,'v52-clips-'));
  const movie=path.join(workDir,'episode.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:r=1:d=120',
    '-f','lavfi','-i','anullsrc=r=16000:cl=mono:d=120','-c:v','libx264','-c:a','aac',movie]);
  const cues=Array.from({length:109},(_,n)=>{
    const startMs=(n<70?n*800:60000+(n-70)*800)+100;
    return {startMs,endMs:startMs+600,text:'快走',hasVad:true};
  });
  fs.writeFileSync(path.join(workDir,'whisper_voice_timeline.json'),JSON.stringify({
    cues,hardsubChecked:true,hasHardsubs:true,hardsubSegments:cues,vadSegments:[]
  }));
  const calls:string[]=[];
  let resume=false;
  const router={
    getReadyWorkers:()=>[{id:'A'},{id:'B'},{id:'C',provider:'chatgpt'}],
    enqueuePrompt:async(prompt,opts)=>{
      if (!opts.filePath) throw Object.assign(new Error('Unexpected '+opts.statusLabel),{promptSubmitted:true});
      const clip=opts.filePath.endsWith('000.mp3')?1:2;
      const count=Number(prompt.match(/EXACT (\d+) frame/)[1]);
      const start=Number(opts.statusLabel.match(/lines (\d+)/)[1]);
      calls.push([opts.accountId,clip,start,count].join('/'));
      if (!resume && clip===1 && start===26)
        throw Object.assign(new Error('Uncertain submission'),{promptSubmitted:true});
      if (!resume && clip===2) await new Promise(done=>setTimeout(done,20));
      if (resume && start===26 && opts.accountId==='A') throw new Error('message remained unsent');
      return Array.from({length:count},(_,n)=>'['+(n+1)+'] SRC: 快走 || KM: ឆាប់ទៅ! || EMO: neutral').join('\n');
    }
  };
  const options={workDir,videoMode:'audio',audioChunkDurationSec:60,autoGlossary:false,batchSize:25};
  await assert.rejects(processVideoTranslationJob(movie,router,options),/Unfinished clips 1 · 1\/2 saved/);
  assert.deepEqual(calls.slice().sort(),['A/1/1/25','A/1/26/25','B/2/1/25','B/2/26/14']);
  assert.ok(fs.existsSync(path.join(workDir,'audio_chunks','chunk_001.km.srt')));
  resume=true;
  calls.length=0;
  const recovered=await processVideoTranslationJob(movie,router,options);
  assert.deepEqual(calls,['A/1/26/25','B/1/26/25','A/1/51/20']);
  assert.deepEqual(recovered.cues.map(c=>[c.startMs,c.endMs]),cues.map(c=>[c.startMs,c.endMs]));
});

test('An interrupted text repair resumes from the saved media reply without another upload', async()=>{
  const {processVideoTranslationJob}=require('../src/engine/videoPipeline');
  const workDir=fs.mkdtempSync(path.join(root,'v52-repair-'));
  const movie=path.join(workDir,'sample.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:r=2:d=4',
    '-f','lavfi','-i','anullsrc=r=16000:cl=mono:d=4','-c:v','libx264','-c:a','aac',movie]);
  const cues=[{text:'快走',startMs:100,endMs:1500,hasVad:true},{text:'你好',startMs:1800,endMs:3000,hasVad:true}];
  fs.writeFileSync(path.join(workDir,'whisper_voice_timeline.json'),JSON.stringify({
    cues,hardsubChecked:true,hasHardsubs:true,hardsubSegments:cues,vadSegments:[]
  }));
  let uploads=0, repairs=0;
  const router={getReadyWorkers:()=>[{id:'A'}],enqueuePrompt:async(prompt,opts)=>{
    if (opts.filePath) { uploads++; return '[1] SRC: 快走 || KM: ឆាប់ទៅ!'; }
    repairs++;
    if (repairs===1) throw Object.assign(new Error('Uncertain submission'),{promptSubmitted:true});
    return '[2] សួស្តី';
  }};
  const options={workDir,videoMode:'audio',autoGlossary:false};
  await assert.rejects(processVideoTranslationJob(movie,router,options),/Unfinished clips 1/);
  const result=await processVideoTranslationJob(movie,router,options);
  assert.deepEqual(result.cues.map(c=>c.translatedText),['ឆាប់ទៅ!','សួស្តី']);
  assert.deepEqual([uploads,repairs],[1,2]);
});

test('A delayed subtitle worker commits its batch before failure is reported',async()=>{
  const {translateSubtitleCuesViaBrowser}=require('../src/engine/videoPipeline');
  const cues=[1,2].map(index=>({index,text:'你好',startMs:index*1000,endMs:index*1000+700}));
  const calls:string[]=[];
  let resume=false;
  const router={getReadyWorkers:()=>[{id:'A'},{id:'B'}],enqueuePrompt:async(_,opts)=>{
    calls.push(opts.accountId);
    if (opts.accountId==='B') {
      await new Promise(resolve=>setTimeout(resolve,15));
      return '[2] សួស្តី';
    }
    if (!resume) throw Object.assign(new Error('Check chat'),{promptSubmitted:true});
    return '[1] សួស្តី';
  }};
  await assert.rejects(translateSubtitleCuesViaBrowser(cues,router,{batchSize:1}),/Check chat/);
  assert.equal(cues[1].translatedText,'សួស្តី');
  resume=true;
  await translateSubtitleCuesViaBrowser(cues,router,{batchSize:1});
  assert.deepEqual(calls,['A','B','A']);
});

test('Project memory recall matches high-similarity Chinese variants while enforcing context guards',()=>{
  const {memoryContext,recall}=require('../src/projects/knowledge');
  const baseSettings={speaker:'林风',listener:'师父',genre:'xianxia',mode:'dialogue'};
  const p:any={
    id:'project_00000000-0000-0000-0000-000000000001',
    title:'Test',
    format:'txt',
    settings:baseSettings,
    knowledge:[],
    chapters:[{id:'c1',title:'Ch 1',settings:{}}],
    segments:[
      {id:'s1',chapter:0,source:'师父，弟子一定会突破金丹境界！',target:'លោកគ្រូ សិស្សពិតជានឹងទម្លុះដល់កម្រិតជីនតាន!',stage:'approved',status:'reviewed',settings:{},versions:{approved:{at:'2026-12-26T00:00:00Z'}}},
      {id:'s2',chapter:0,source:'师父，弟子一定会突破金丹境界的',target:'',stage:'draft',status:'pending',settings:{}},
      {id:'s3',chapter:0,source:'今天天气真不错啊',target:'',stage:'draft',status:'pending',settings:{}}
    ]
  };
  p.segments[0].memoryContext=memoryContext(p,p.segments[0]);
  const found=recall(p,[p.segments[1],p.segments[2]],1);
  assert.equal(found.length,1);
  assert.equal(found[0].from,'s1');
  assert.equal(found[0].exact,false);
  assert.ok(found[0].similarity>=0.65);

  const mismatched={...p.segments[1],settings:{speaker:'外人'}};
  assert.equal(recall(p,[mismatched],1).length,0);
});

test('External alert dispatcher deduplicates repeated alerts and skips cleanly when unconfigured',async()=>{
  const {shouldDispatchAlert,clearAlertDeduplicationForTest,dispatchExternalAlert}=require('../src/events/notifier');
  clearAlertDeduplicationForTest();
  assert.equal(shouldDispatchAlert('job_completed:j1:Done',1000),true);
  assert.equal(shouldDispatchAlert('job_completed:j1:Done',5000),false);
  assert.equal(shouldDispatchAlert('job_completed:j1:Done',35000),true);
  const prevTok=process.env.TELEGRAM_BOT_TOKEN, prevChat=process.env.TELEGRAM_CHAT_ID, prevHook=process.env.STUDIO_NOTIFICATION_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  delete process.env.STUDIO_NOTIFICATION_WEBHOOK_URL;
  try {
    assert.equal(await dispatchExternalAlert({event:'job_completed',title:'Done',message:'ok',jobId:'j1'}),false);
  } finally {
    if (prevTok!==undefined) process.env.TELEGRAM_BOT_TOKEN=prevTok;
    if (prevChat!==undefined) process.env.TELEGRAM_CHAT_ID=prevChat;
    if (prevHook!==undefined) process.env.STUDIO_NOTIFICATION_WEBHOOK_URL=prevHook;
  }
});

test('Translation rules explicitly prohibit literal meaning-translation of character and place proper nouns',()=>{
  const {rules}=require('../src/projects/rules');
  const text=rules('natural',true);
  assert.match(text,/NEVER translate Chinese character names or place/i);
  assert.match(text,/清水/);
  assert.match(text,/ឈីងស៊ួយ/);
});

test('autoRepairCuesForExport merges truncated OCR prefix duplicates and adopts accurate timing',()=>{
  const {autoRepairCuesForExport}=require('../src/engine/qualityControl');
  const res=autoRepairCuesForExport([
    {index:202,subtitleId:202,startMs:749090,endMs:749340,text:'如今有了',translatedText:'ឥឡូវមាន...'},
    {index:203,subtitleId:203,startMs:750000,endMs:751000,text:'如今有了身孕',translatedText:'ឥឡូវមានផ្ទៃពោះហើយ'}
  ],'km',{allowDuplicateMerge:true});
  assert.equal(res.cues.length,1);
  assert.equal(res.cues[0].text,'如今有了身孕');
  assert.equal(res.cues[0].translatedText,'ឥឡូវមានផ្ទៃពោះហើយ');
  assert.equal(res.cues[0].startMs,750000);
  assert.equal(res.cues[0].endMs,751000);
});
