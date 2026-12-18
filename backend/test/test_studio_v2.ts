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
});

test('review dimensions and confidence estimates are validated',()=>{
  const item = {id:10,approved:false,correctedKhmer:'កុំទៅ!',reason:'Missing negation',
    severity:'error',category:'meaning',confidence:.92};
  const check = (review:any)=>validateStructuredReviewOutput(JSON.stringify({reviews:[review]}),[10]);
  assert.equal(check(item).reviewsById.get(10)?.confidence,.92);
  assert.equal(check({...item,confidence:2}).ok,false);
  assert.equal(check({...item,severity:'ok'}).ok,false);
});
