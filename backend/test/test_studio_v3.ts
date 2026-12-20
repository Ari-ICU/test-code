import './assert-isolated';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRelease,verifyText} from '../src/localization/release';
const {evaluate,weights} = require('../benchmark/evaluate');
const fixtures = require('../benchmark/cases.json');
const {sceneBatches,sceneContext} = require('../src/localization/sceneContext');
const {GeminiBrowserController} = require('../src/engine/geminiBrowser');
const {runFullQualityControl} = require('../src/engine/qualityControl');
const {readingUnits} = require('../src/engine/khmerUtils');
const {translateSubtitleCuesViaBrowser} = require('../src/engine/videoPipeline');

test('paired benchmark separates independent evidence and refuses to invent approval',()=>{
  assert.equal(new Set(fixtures.map(f=>f.id)).size,110);
  assert.equal(new Set(fixtures.map(f=>f.category)).size,11);
  assert.ok(fixtures.every(f=>f.referenceStatus==='ai_draft' && !f.reviewedBy));
  const row = {id:fixtures[0].id,text:fixtures[0].reference};
  const rating = n=>({reviewer:'test',scores:Object.fromEntries(Object.keys(weights).map(k=>[k,n]))});
  const rows = [{...row,stage:'room101',ai:rating(2)},{...row,stage:'room102',ai:rating(3)}];
  const report = evaluate({rows});
  assert.equal(report.comparisons['room101 → room102'].ai.meanChange,25);
  assert.equal(report.summary.room102.human.mean,null);
  assert.equal(report.approvedReferences,0);
  assert.throws(()=>evaluate({rows:[{...row,stage:'humanFinal'}]}));
  assert.throws(()=>evaluate({rows:rows.concat(rows)}));
  assert.throws(()=>evaluate({rows,weights:{meaning:-1}}));
});

test('scene cuts keep coverage, exclude adjacent scenes and preserve approved lines',async()=>{
  const cues = [0,1200,9000,11000,13000].map((startMs,i)=>({index:i+1,startMs,endMs:startMs+1000,text:'第'+i+'句'}));
  assert.deepEqual(sceneBatches(cues,4),[{start:0,end:1},{start:2,end:4}]);
  assert.doesNotMatch(sceneContext(cues,2,3),/第1句/);
  const approved = {...cues[0],humanApproved:true,translatedText:'ជំរាបសួរ'};
  await translateSubtitleCuesViaBrowser([approved,cues[1]],{enqueuePrompt:async prompt=>{
    assert.doesNotMatch(prompt,/\[1\] 第0句/);
    return '[2] សួស្តី';
  }},{batchSize:2});
  assert.equal(approved.translatedText,'ជំរាបសួរ');
});

test('one Gemini task per key, partial output fails closed and manual recovery rechecks availability',async()=>{
  const ctrl = new GeminiBrowserController();
  let finish;
  ctrl._executePromptInternal=()=>new Promise(resolve=>{finish=resolve});
  ctrl.page={isClosed:()=>false,getUrl:async()=>'https://gemini.google.com/app',
    waitForTimeout:async()=>{},evaluate:async()=>({hasTextbox:true})};
  const first=ctrl.enqueuePrompt('test',{idempotencyKey:'one'});
  await assert.rejects(ctrl.enqueuePrompt('test',{idempotencyKey:'one'}),/Duplicate/);
  finish('done');
  assert.equal(await first,'done');
  ctrl.page.evaluate=async()=>({error:'Rate limit exceeded'});
  await assert.rejects(ctrl._waitForResponseComplete(0,50),/rate limit/);
  await assert.rejects(ctrl.enqueuePrompt('test'),/rate limit/);
  ctrl.page.evaluate=async()=>({hasTextbox:true,blocked:'challenge_required'});
  assert.equal(await ctrl.refreshAuthStatus(true),false);
  ctrl.page.evaluate=async()=>({hasTextbox:true});
  assert.equal(await ctrl.refreshAuthStatus(),false);
  assert.equal(await ctrl.refreshAuthStatus(true),true);
  ctrl.page.evaluate=async()=>({totalContainers:1,extractedText:'this incomplete answer is long enough to fool a length check',isStopVisible:true});
  const now = Date.now;
  let elapsed = 0;
  try {
    Date.now = () => elapsed;
    ctrl.page.waitForTimeout = async ms => { elapsed += ms; };
    await assert.rejects(ctrl._waitForResponseComplete(0,2000),/Timed out/);
    assert.ok(elapsed >= 92000 && elapsed < 95000);
  } finally { Date.now = now; }
});

test('Khmer graphemes, protected text, serialization, and independent dubbing adaptation',()=>{
  const cue={index:19,subtitleId:19,text:'你好',startMs:500,endMs:2700,
    humanApproved:true,translatedText:'សួស្តី',approvedCorrection:'សួស្តី',dubbingText:'ជំរាបសួរ'};
  assert.ok(readingUnits(cue.translatedText)<cue.translatedText.length);
  assert.equal(runFullQualityControl([{...cue,index:42}]).passed,false);
  assert.equal(runFullQualityControl([{...cue,translatedText:'ទៅ!'}]).passed,false);
  const vtt=createRelease([cue],'vtt');
  for(const text of [vtt.replace('19','21'),vtt.replace('សួស្តី','ទៅ!'),vtt.replace('00.500','00.900')])
    assert.throws(()=>verifyText(text,'vtt',1,[cue]));
  const entry=JSON.parse(createRelease([cue],'json'))[0];
  assert.equal(entry.originalChinese,cue.text);
  assert.equal(entry.approvedKhmer,cue.translatedText);
  assert.equal(entry.dialogue,cue.dubbingText);
});
test('Gemini accepts stable complete and settled turns but respects a visible stop button', async () => {
  const ctrl = new GeminiBrowserController();
  const now = Date.now;
  let elapsed = 0;
  let status = 'complete';
  let stop = false;
  const reply = '{"reviews":[]}';
  const container = {
    getAttribute: () => status, querySelector: () => null,
    cloneNode: () => ({innerText: reply, querySelectorAll: () => []})
  };
  const doc = {
    querySelectorAll: () => [container],
    querySelector: (selector: string) => stop && selector.includes('Stop response')
      ? {hasAttribute: () => false, getBoundingClientRect: () => ({width: 10, height: 10})}
      : null
  };
  ctrl.page = {
    waitForTimeout: async (ms: number) => { elapsed += ms; },
    evaluate: async (fn: Function, count: number) =>
      runInNewContext('(' + fn.toString() + ')(count)', {
        document: doc, window: {getComputedStyle: () => ({opacity: '1'})}, count
      })
  };
  try {
    Date.now = () => elapsed;
    for (status of ['complete', 'settled']) {
      elapsed = 0;
      assert.equal(await ctrl._waitForResponseComplete(0, 600000), reply);
      assert.ok(elapsed < 5000);
    }
    stop = true;
    const messages: string[] = [];
    ctrl.setStatus = (_: string, message: string) => messages.push(message);
    await assert.rejects(ctrl._waitForResponseComplete(0, 5000, null, {statusLabel: 'QA Batch 1'}), /Timed out.*generating/);
    assert.match(messages[0], /QA Batch 1.*first text.*unchanged/);
    assert.ok(messages.every(message => !message.includes(reply)));
    stop = false;
    status = 'streaming';
    await assert.rejects(ctrl._waitForResponseComplete(0, 5000), /Timed out/);
  } finally { Date.now = now; }
});

test('V8 review deadlines stop idle replies and allow fresh output beyond the estimate', async () => {
  const ctrl = new GeminiBrowserController();
  const originalNow = Date.now;
  let elapsed = 0;
  let generating = true;
  ctrl.page = {
    waitForTimeout: async (ms: number) => { elapsed += ms; },
    evaluate: async () => ({
      totalContainers:1, turnSettled:true,
      extractedText:generating ? 'partial' : elapsed < 8000 ? String(elapsed) : 'complete',
      isStopVisible:generating || elapsed < 8000
    })
  };
  try {
    Date.now = () => elapsed;
    await assert.rejects(ctrl._waitForResponseComplete(0,60000,null,{reviewIdleMs:5000}), /Timed out/);
    assert.ok(elapsed < 8000);
    generating = false;
    elapsed = 0;
    assert.equal(await ctrl._waitForResponseComplete(0,5000,null,{reviewIdleMs:5000}), 'complete');
    assert.ok(elapsed > 8000);
  } finally { Date.now = originalNow; }
});
