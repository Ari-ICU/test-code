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
