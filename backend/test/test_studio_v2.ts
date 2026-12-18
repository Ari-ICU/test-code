import './assert-isolated';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { TranslationService } from '../src/translation/translation.service';
import { Checkpoints } from '../src/jobs/checkpoints';
import { sanitizeJobForClient } from '../src/security/path-safety';
const pipeline = require('../src/engine/videoPipeline');

test('independent jobs, paused restart, stable IDs and non-destructive archive', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-v2-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const dir = path.join(root,'data','uploads');
  fs.mkdirSync(dir, {recursive:true});
  const filePath = path.join(dir,'one.srt');
  fs.writeFileSync(filePath,'42\n00:00:01,000 --> 00:00:03,000\n你好\n');
  const waiting: any[] = [];
  const service = new TranslationService({
    getStatus:()=>({status:'ready'}),
    getPoolRouter:()=>({enqueuePrompt:(_,o)=>new Promise((resolve,reject)=>{
      waiting.push(resolve);
      o.signal.addEventListener('abort',()=>reject(new Error('aborted')));
    })})
  } as any,{broadcast(){},addLog(){}} as any);
  const store = new Checkpoints(root);
  const outputsDir = path.join(root,'data','outputs');
  fs.mkdirSync(outputsDir);
  Object.assign(service,{checkpoints: store, outputsDir});
  service.activeJobs.clear();
  const start = () => service.createAndStartJob({filePath,fileName:'one.srt'});
  const a = start(), b = start();
  assert.notEqual(a.outputs.srtPath,b.outputs.srtPath);
  assert.equal(a.status,'running');
  service.cancelJob(b.id,true);
  const recovered = store.load(assert.fail);
  assert.equal(recovered.length,2);
  assert.ok(recovered.every(j=>j.status==='paused' && !j.abortController.signal.aborted));
  assert.ok(!JSON.stringify(sanitizeJobForClient(a)).includes(root));
  waiting[0]('[42] សួស្តី');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(a.status,'completed');
  assert.equal(a.cues[0].index,42);
  assert.ok(fs.readFileSync(a.outputs.srtPath,'utf8').startsWith('42\n'));
  assert.equal(a.cues[0].startMs,1000);
  service.resumeJob(b.id);
  assert.throws(()=>service.resumeJob(b.id));
  service.cancelJob(b.id);
  service.clearJobs();
  assert.ok(fs.existsSync(filePath));
  assert.equal(store.load(assert.fail).length,0);
  assert.throws(()=>store.save({id:'../outside'}));
});

test('only complete batch responses become resumable', async () => {
  const cues = [10,21].map(index=>({index, text:'你好', startMs:index*1000,endMs:index*1000+1500}));
  let calls=0;
  const router = {enqueuePrompt:async () => {
    calls++;
    if (calls===2) throw Object.assign(new Error('timeout after sending'),{promptSubmitted:true});
    return calls===1 ? '[10] សួស្តី' : '[21] សួស្តី';
  }};
  await assert.rejects(pipeline.translateSubtitleCuesViaBrowser(cues,router,{batchSize:1}));
  await pipeline.translateSubtitleCuesViaBrowser(cues,router,{batchSize:1});
  assert.equal(calls,3);
  assert.deepEqual(cues.map(c=>c.index),[10,21]);
});

import {Library, approvedGlossary, matches} from '../src/localization/library';
import {validateStructuredReviewOutput} from '../src/workforce/review-validator';

test('term conflicts require approval and memory stays scoped to context', t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'studio-library-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const lib = new Library(dir);
  let series = lib.change({action:'profile',title:'山门',genre:'Wuxia',episodeId:'1'});
  const change = (action:string,extra:any) => series=lib.change({action,id:series.id,revision:series.revision,...extra});
  change('import',{terms:[{source:'师父',khmer:'លោកគ្រូ'}]});
  change('approve',{termId:series.terms[0].id});
  change('import',{terms:[{source:'师父',khmer:'គ្រូ',status:'approved'}]});
  assert.equal(series.terms[1].conflict,'លោកគ្រូ');
  assert.throws(()=>change('approve',{termId:series.terms[1].id}));
  assert.equal(approvedGlossary(lib.get(series.id),'1'),'师父 -> លោកគ្រូ');
  const job = {id:'one',seriesId:series.id,episodeId:'1',glossaryVersion:series.version};
  const cue = {subtitleId:43,text:'师父，小心！',translatedText:'លោកគ្រូ ប្រយ័ត្ន!',characterId:'a',emotion:'fear'};
  lib.remember(job,cue);
  assert.equal(lib.get(series.id).memory.length,0);
  lib.remember(job,{...cue,humanApproved:true});
  series = new Library(dir).get(series.id);
  assert.equal(matches(series,cue)[0].similarity,1);
  assert.equal(matches(series,{...cue,text:'师父小心啊'}).length,1);
  assert.equal(matches(series,{...cue,emotion:'angry'}).length,0);
  assert.equal(matches(series,{...cue,characterId:'b'}).length,0);
  change('profile',{title:'山门',genre:'Wuxia',episodeId:'2',episodeSummary:'师父回来。'});
  assert.equal(matches(series,cue)[0].m.episodeId,'1');
  lib.remember({...job,id:'other',targetLanguage:'en'},{...cue,translatedText:'Watch out!',humanApproved:true});
  assert.equal(lib.get(series.id).memory.length,1);
  change('approve',{termId:series.terms[1].id,replace:'លោកគ្រូ'});
  assert.equal(matches(series,cue).length,0);
});

test('review dimensions and confidence estimates are validated',()=>{
  const item = {id:10,approved:false,correctedKhmer:'កុំទៅ!',reason:'Missing negation',
    severity:'error',category:'meaning',confidence:.92};
  const check = (review:any)=>validateStructuredReviewOutput(JSON.stringify({reviews:[review]}),[10]);
  assert.equal(check(item).reviewsById.get(10)?.confidence,.92);
  assert.equal(check({...item,confidence:2}).ok,false);
  assert.equal(check({...item,severity:'ok'}).ok,false);
});

import { createRelease } from '../src/localization/release';
const {autoRepairCuesForExport,runFullQualityControl} = require('../src/engine/qualityControl');
const {parseBatchTranslationResponse,formatCuesToSrt} = require('../src/engine/subtitleParser');

test('approved subtitles, timings and separate dialogue survive release',()=>{
  const cue = {index:81,subtitleId:81,startMs:500,endMs:2100,text:'快撤',translatedText:'ឆាប់ដកថយ!',dubbingText:'ដកថយ!',humanApproved:true};
  const copy = {...cue};
  const vtt = createRelease([cue],'vtt');
  assert.match(vtt,/81\n00:00:00.500 --> 00:00:02.100/);
  assert.ok(vtt.includes(cue.translatedText));
  assert.ok(createRelease([cue],'ass').includes(cue.translatedText));
  assert.equal(JSON.parse(createRelease([cue],'json'))[0].dialogue,cue.dubbingText);
  assert.equal(JSON.parse(createRelease([cue],'json'))[0].durationMs,1600);
  assert.deepEqual(cue,copy);
  assert.ok(formatCuesToSrt([cue],{stableIds:true}).startsWith('81\n'));
  const overlap = {...cue,index:82,subtitleId:82,startMs:1900,endMs:2000};
  assert.equal(autoRepairCuesForExport([cue,overlap]).cues[0].endMs,2100);
  assert.equal(autoRepairCuesForExport([cue,overlap]).cues[1].startMs,1900);
  assert.equal(runFullQualityControl([cue,cue]).passed,false);
  assert.equal(runFullQualityControl([{...cue,translatedText:'សួស្តី\u17d2'}]).passed,false);
  assert.deepEqual(parseBatchTranslationResponse('[81] ដកថយ!\n[81] ទៅ!',[cue],{strict:true}),{});
});

test('live corrections require evidence, bounded estimates and valid dimensions',()=>{
  const item={id:5,approved:false,correctedKhmer:'កុំទៅ!'};
  const validate = extra=>validateStructuredReviewOutput(JSON.stringify({reviews:[{...item,...extra}]}),[5],true);
  assert.equal(validate({}).ok,false);
  const detail={reason:'The speaker forbids leaving.',category:'negation',severity:'error',confidence:.91};
  assert.equal(validate({...detail,scores:{meaning:0}}).ok,false);
  assert.equal(validate({...detail,scores:{meaning:1}}).reviewsById.get(5)?.scores.meaning,1);
});

test('subtitle approval is durable and blocks subsequent writes and unapproved export',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-review-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const svc=new TranslationService({} as any,{broadcast(){},addLog(){}} as any);
  const library=new Library(path.join(root,'series'));
  const checkpoints=new Checkpoints(root);
  Object.assign(svc,{library,checkpoints,outputsDir:path.join(root,'data','outputs')});
  const series=library.change({action:'profile',title:'山门'});
  const job={id:'test-review',seriesId:series.id,episodeId:'4',glossaryVersion:series.version,
    fileName:'four.srt',status:'completed',targetLanguage:'km',cuesVersion:1,cues:[
      {index:33,subtitleId:33,originalId:33,startMs:1000,endMs:3000,text:'快撤',translatedText:'ឆាប់ដកថយ!'}]};
  svc.activeJobs.set(job.id,job);
  assert.throws(()=>svc.release(job.id,'vtt'));
  svc.reviewCue(job.id,33,{version:1,action:'approve'});
  assert.ok(svc.release(job.id,'vtt').includes(job.cues[0].translatedText));
  assert.throws(()=>svc.updateCues(job.id,[{...job.cues[0],translatedText:'ទៅ!'}]));
  assert.equal(library.get(series.id).memory.length,1);
  const loaded=checkpoints.load(assert.fail)[0];
  assert.equal(loaded.cues[0].humanApproved,true);
  assert.equal(loaded.cues[0].revisionHistory.at(-1).agent,'human');
});

test('meaning benchmark rejects always-accept and excludes unsigned references',()=>{
  const fixtures = require('./fixtures/meaning_contrasts.json');
  const {evaluateMeaning} = require('./meaning-evaluation');
  const decisions = fixtures.map(row=>({...row,judgments:[
    {text:row.reference,preservesMeaning:true},{text:row.contrast,preservesMeaning:true}
  ]}));
  assert.equal(evaluateMeaning(fixtures,decisions).accuracy,null);
  assert.equal(evaluateMeaning(fixtures,decisions,true).accuracy,0);
  decisions[0].judgments[1].preservesMeaning=false;
  assert.equal(evaluateMeaning(fixtures,decisions,true).correct,1);
});
