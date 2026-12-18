import './assert-isolated';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Checkpoints } from '../src/jobs/checkpoints';
import { TranslationService } from '../src/translation/translation.service';

const root = process.env.STUDIO_TEST_ROOT!;
function fixture(id:string) {
  return { id, fileName:id+'.srt', status:'completed', cues:[
    {index:9, startMs:0, endMs:1800, text:'再见', translatedText:'លាហើយ', humanApproved:true,
      revisionHistory:[{agent:'human',text:'លាហើយ'}]}
  ]};
}

test('raw test entry points refuse a missing suite token before application startup', () => {
  const sentinel = path.join(root,'backend/data/sentinel');
  fs.writeFileSync(sentinel,'untouched');
  const child = spawnSync(process.execPath, ['-r','ts-node/register/transpile-only','test/test_studio_v2.ts'],
    {encoding:'utf8',env:{...process.env,STUDIO_TEST_TOKEN:''}});
  assert.notEqual(child.status,0);
  assert.match(child.stderr,/Refusing unisolated tests/);
  assert.equal(fs.readFileSync(sentinel,'utf8'),'untouched');
  assert.throws(()=>new Checkpoints(path.join(root,'backend')),/temporary fixture/);
});

test('archive retains approved revisions, rejects corruption and restores a missing checkpoint', () => {
  const svc = new TranslationService({} as any,{broadcast(){},addLog(){}} as any);
  const job = fixture('archiveV3');
  svc.activeJobs.set(job.id,job);
  svc.checkpoints.save(job);
  svc.clearJobs();
  const store = new Checkpoints(root);
  assert.ok(!store.load(()=>{}).some(item=>item.id===job.id));
  assert.equal(store.archives().find(item=>item.id===job.id)?.backup,'verified');
  const file = path.join(store.folder(job.id),'archive.backup.json');
  const original = fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,original.replace('លាហើយ','changed'));
  assert.throws(()=>store.restore(job.id));
  assert.throws(()=>store.deleteRecord(job.id,'DELETE '+job.id));
  fs.writeFileSync(file,original);
  assert.throws(()=>store.deleteRecord(job.id,'yes'));
  store.deleteRecord(job.id,'DELETE '+job.id);
  assert.deepEqual(store.restore(job.id).cues,job.cues);
  assert.throws(()=>store.restore(job.id));
  assert.deepEqual(new Checkpoints(root).load(()=>{}).find(item=>item.id===job.id)?.cues,job.cues);
});

test('interrupted polishing reopens a completed draft without restarting translation', () => {
  const store = new Checkpoints(root);
  const job = {...fixture('polishingV3'),status:'running',phase:'polishing_khmer'};
  store.save(job);
  const recovered = store.load(()=>{}).find(item=>item.id===job.id);
  assert.equal(recovered.status,'completed');
  assert.deepEqual(recovered.cues,job.cues);
});

import { TranslationController } from '../src/translation/translation.controller';
test('archive HTTP commands require confirmation and restore without a browser handoff', () => {
  const svc = new TranslationService({} as any,{broadcast(){},addLog(){}} as any);
  const api = new TranslationController(svc);
  const job=fixture('archiveApi');
  svc.activeJobs.set(job.id,job);
  let triggered=false;
  svc.onJobProgressListeners.push(()=>{triggered=true;});
  assert.throws(()=>api.clearAllJobs({confirmation:''}));
  assert.ok(svc.getJob(job.id));
  api.clearAllJobs({confirmation:'ARCHIVE ALL'});
  assert.equal(api.archives().find(item=>item.id===job.id)?.approved,1);
  assert.throws(()=>api.deleteArchive(job.id,{confirmation:'yes'}));
  assert.equal(api.restoreArchive(job.id).jobId,job.id);
  assert.deepEqual(svc.getJob(job.id).cues,job.cues);
  assert.equal(triggered,false);
  assert.throws(()=>api.restoreArchive(job.id));
});
