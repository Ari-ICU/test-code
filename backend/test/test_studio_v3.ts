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

test('CDP recovery reads the same Gemini turn only, without submitting or switching tabs', async () => {
  const {CdpPageSession} = require('../src/engine/geminiBrowser');
  const connect = CdpPageSession.prototype.connect;
  const modes = ['same', 'new-turn', 'different-account', 'abort', 'offline'];
  try {
    for (const mode of modes) {
      const ctrl = new GeminiBrowserController({googleAccountIndex:1});
      const target = {type:'page', id:'recovery-'+mode, url:'https://gemini.google.com/u/1/app/test',
        webSocketDebuggerUrl:'ws://localhost/fake-'+mode};
      let connects = 0;
      let polls = 0;
      const signal = new AbortController();
      const response = () => ({
        getAttribute: () => 'complete', querySelector: () => null,
        cloneNode: () => ({innerText: connects === 1 ? 'generating' : 'finished', querySelectorAll: () => []})
      });
      const original = response();
      const doc = {
        querySelectorAll: () => [mode === 'new-turn' && connects > 1 ? response() : original],
        querySelector: () => null
      };
      ctrl.fetchJson = async () => [target];
      CdpPageSession.prototype.connect = async function () {
        connects++;
        assert.equal(this.wsUrl, target.webSocketDebuggerUrl);
        if (connects > 1 && mode === 'offline') throw new Error('offline');
        if (connects > 1 && mode === 'abort') signal.abort();
        this.waitForTimeout = async () => {};
        this.evaluate = async (fn:Function,...args:any[]) => {
          if (++polls === 2) throw new Error('CDP session is not open');
          const location = new URL(target.url);
          if (mode === 'different-account' && connects > 1) location.pathname = '/u/0/app/test';
          return runInNewContext('(' + fn.toString() + ')(...args)', {args, document:doc, location});
        };
      };
      ctrl.page = await ctrl.findOrCreateGeminiTab();
      const result = ctrl._waitForResponseComplete(0,10000,null,{signal:signal.signal});
      if (mode === 'same') assert.equal(await result, 'finished');
      else if (mode === 'abort') await assert.rejects(result, {name:'AbortError'});
      else await assert.rejects(result, {promptSubmitted:true});
      assert.equal(connects, mode === 'offline' ? 4 : 2);
    }
  } finally { CdpPageSession.prototype.connect = connect; }
});

test('Glossary that grows at 179s can settle after 180s, with bounded overtime', async () => {
  const ctrl = new GeminiBrowserController();
  const now = Date.now;
  let elapsed = 0;
  let mode = 'late';
  const partial = 'a'.repeat(815);
  const answer = partial + '\n王林 -> វ៉ាង លីន';
  ctrl.page = {
    waitForTimeout: async (ms: number) => { elapsed += ms; },
    evaluate: async () => {
      if (mode === 'stream') return {totalContainers:1, isStopVisible:true, extractedText:String(elapsed)};
      if (mode === 'error' && elapsed > 180000) return {error:'Rate limit exceeded'};
      return {
        totalContainers:1, isStopVisible:elapsed < 179000 || mode === 'error',
        extractedText:elapsed < 174000 ? 'x'.repeat(9) : elapsed < 179000 ? 'x'.repeat(71) :
          elapsed < 181000 ? partial : answer
      };
    }
  };
  try {
    Date.now = () => elapsed;
    assert.equal(await ctrl._waitForResponseComplete(0,90000), answer);
    assert.ok(elapsed > 181000 && elapsed < 186000);
    elapsed = 0;
    mode = 'stream';
    await assert.rejects(ctrl._waitForResponseComplete(0,90000), /Timed out/);
    assert.ok(elapsed >= 270000 && elapsed < 271000);
    elapsed = 0;
    mode = 'error';
    await assert.rejects(ctrl._waitForResponseComplete(0,90000), /rate limit/i);
  } finally { Date.now = now; }
});

test('Gemini QA waits for review rows through a 9-character prelude on main and repair requests', async () => {
  const {reviewDeadline} = require('../src/workforce/adaptive-review');
  const ctrl = new GeminiBrowserController();
  const now = Date.now;
  let elapsed = 0;
  const log: string[] = [];
  ctrl.setStatus = (_: string, message: string) => log.push(message);
  const prefix = '{"reviews":[{"id":1';
  const reply = prefix + ',"approved":true}]}';
  let mode = 'late';
  ctrl.page = {
    waitForTimeout: async (ms: number) => { elapsed += ms; },
    evaluate: async () => {
      if (mode === 'blocked') return {error:'Rate limit exceeded'};
      if (mode === 'empty' || elapsed < 174000)
        return {totalContainers:1, isStopVisible:true, extractedText:'123456789'};
      if (mode === 'stalled' || elapsed < 182000)
        return {totalContainers:1, isStopVisible:true, extractedText:prefix};
      return {totalContainers:1, isStopVisible:false, turnSettled:true, extractedText:reply};
    }
  };
  const run = (count: number) => {
    elapsed = 0;
    log.length = 0;
    const options = reviewDeadline(count);
    return ctrl._waitForResponseComplete(0,options.timeoutMs,null,options);
  };
  try {
    Date.now = () => elapsed;
    for (const count of [15,1]) {
      assert.equal(await run(count),reply);
      assert.ok(elapsed >= 182000 && elapsed < 186000);
      assert.match(log[0], /waiting for first review row.*9 chars/);
      assert.ok(!log[0].includes('first text'));
    }
    mode = 'stalled';
    await assert.rejects(run(15), /Timed out.*generating/);
    assert.ok(elapsed >= 264000 && elapsed < 266000);
    mode = 'empty';
    await assert.rejects(run(11), /Timed out.*waiting for first review row/);
    assert.ok(elapsed >= 180000 && elapsed < 181000);
    mode = 'blocked';
    await assert.rejects(run(1), /rate limit/i);
    assert.ok(elapsed < 2000);
  } finally { Date.now = now; }
});

test('Gemini Pro active thinking extends past 180s and stuck Stop still returns complete JSON', async () => {
  const {reviewDeadline} = require('../src/workforce/adaptive-review');
  const ctrl = new GeminiBrowserController();
  const now = Date.now;
  let elapsed = 0;
  const reply = '{"reviews":[{"id":1,"approved":true}]}';
  let mode = 'thinking';
  ctrl.page = {
    waitForTimeout: async (ms: number) => { elapsed += ms; },
    evaluate: async () => {
      if (mode === 'thinking') {
        if (elapsed < 210000) {
          return {totalContainers:1, isStopVisible:true, thoughtsLength: Math.floor(elapsed / 100), extractedText:''};
        }
        return {totalContainers:1, isStopVisible:false, turnSettled:true, thoughtsLength: 2100, extractedText:reply};
      }
      // Complete valid JSON with Stop button stuck visible in Gemini Web DOM
      return {totalContainers:1, isStopVisible:true, turnSettled:false, extractedText:reply};
    }
  };
  try {
    Date.now = () => elapsed;
    const options = reviewDeadline(15);
    assert.equal(await ctrl._waitForResponseComplete(0, options.timeoutMs, null, options), reply);
    assert.ok(elapsed >= 210000 && elapsed < 215000);

    elapsed = 0;
    mode = 'stuck_stop';
    assert.equal(await ctrl._waitForResponseComplete(0, options.timeoutMs, null, options), reply);
    assert.ok(elapsed >= 15000 && elapsed < 20000);
  } finally { Date.now = now; }
});

test('Gemini reads a single JSON code block beside a status label in the current turn', async () => {
  const ctrl = new GeminiBrowserController();
  const answer = '[{"id":7,"approved":true}]';
  const block = {textContent:answer};
  const clone = {innerText:'123456789',
    querySelectorAll:(s:string) => s.startsWith('pre, code') ? [block] : []};
  const turn = {getAttribute:()=> 'complete',cloneNode:()=>clone};
  const doc = {querySelectorAll:()=>[turn], querySelector:()=>null};
  ctrl.page = {
    waitForTimeout:async()=>{},
    evaluate:async (fn:Function,...args:any[]) =>
      runInNewContext('('+fn.toString()+')(...args)',{document:doc,args})
  };
  assert.equal(await ctrl._waitForResponseComplete(0,3000,null,{expectReviewJson:true}),answer);
});

test('Only a confirmed Stop on the same subtitle turn allows automatic replay', async () => {
  const now = Date.now;
  try {
    for (const mode of ['confirmed','unknown','completed','switched']) {
      let elapsed = 0, clicks = 0;
      Date.now = () => elapsed;
      const ctrl = new GeminiBrowserController({googleAccountIndex:0});
      const stop = {hasAttribute:()=>false, matches:()=>true, click:()=>clicks++,
        getBoundingClientRect:()=>({width:20,height:20})};
      const turn = {
        getAttribute:()=> !clicks ? 'generating' : mode==='confirmed' ? 'cancelled' : 'complete',
        cloneNode:()=>({innerText:clicks && mode==='completed' ? '[1] ឆាប់ទៅ!' : '123456789',querySelectorAll:()=>[]})
      };
      const document = {
        querySelectorAll:()=>[mode==='switched' && elapsed>20000 ? {...turn, [Symbol.for('studio.pendingResponse')]:undefined} : turn],
        querySelector:(s:string)=>s.startsWith('button') && !clicks ? stop : null
      };
      ctrl.page = {
        waitForTimeout:async(ms:number)=>{elapsed+=ms;},
        evaluate:async(fn:Function,...args:any[])=>runInNewContext('('+fn.toString()+')(...args)', {
          document,args,location:{origin:'https://gemini.google.com',pathname:'/u/0/app'},
          window:{getComputedStyle:()=>({opacity:'1'})}
        })
      };
      const response = ctrl._waitForResponseComplete(0,90000,null,{stallTimeoutMs:45000,expectSubtitleRows:true});
      if (mode==='completed') assert.equal(await response,'[1] ឆាប់ទៅ!');
      else await assert.rejects(response,(e:any)=>e.promptSubmitted && !!e.retryable===(mode==='confirmed'));
      assert.equal(clicks,mode==='switched'?0:1);
      assert.ok(elapsed<53000);
    }
  } finally { Date.now = now; }
});

test('Gemini Pro collapsed thinking textContent extends past 180s and stalled preamble still clicks Stop', async () => {
  const {reviewDeadline} = require('../src/workforce/adaptive-review');
  const now = Date.now;
  try {
    // 1. Collapsed thought accordion: innerText stays "Show thinking" while textContent grows
    let elapsed = 0;
    Date.now = () => elapsed;
    const reply = '{"reviews":[{"id":1,"approved":true}]}';
    const ctrl1 = new GeminiBrowserController({googleAccountIndex: 0});
    ctrl1.page = {
      waitForTimeout: async (ms: number) => { elapsed += ms; },
      evaluate: async (fn: Function, ...args: any[]) => {
        const thoughtNode = {
          innerText: 'Show thinking',
          textContent: 't'.repeat(Math.floor(elapsed / 50)),
          remove: () => {}
        };
        const clone = {
          innerText: elapsed < 205000 ? '' : reply,
          querySelectorAll: (sel: string) => sel === 'model-thoughts' ? [thoughtNode] : []
        };
        const turn = {
          getAttribute: () => elapsed < 205000 ? 'generating' : 'complete',
          cloneNode: () => clone
        };
        const stop = {
          disabled: false, hasAttribute: () => false, matches: () => true, click: () => {},
          getBoundingClientRect: () => ({width: 20, height: 20})
        };
        const document = {
          querySelectorAll: () => [turn],
          querySelector: (s: string) => s.startsWith('button') && elapsed < 205000 ? stop : null
        };
        return runInNewContext('(' + fn.toString() + ')(...args)', {
          document, args, location: {origin: 'https://gemini.google.com', pathname: '/u/0/app'},
          window: {getComputedStyle: () => ({display: 'block', visibility: 'visible', opacity: '1'})}
        });
      }
    };
    const opts = reviewDeadline(15);
    assert.equal(await ctrl1._waitForResponseComplete(0, opts.timeoutMs, null, opts), reply);
    assert.ok(elapsed >= 205000 && elapsed < 210000);

    // 2. Stalled review with changing non-JSON preamble (47-429 chars) clicks Stop and confirms cancellation
    elapsed = 0;
    let stopClicks = 0;
    let preambleTick = 0;
    const turn2 = {
      getAttribute: () => stopClicks ? 'cancelled' : 'generating',
      cloneNode: () => ({
        innerText: stopClicks ? 'You stopped this response' : 'Analyzing batch ' + '.'.repeat(preambleTick % 20),
        querySelectorAll: () => []
      })
    };
    const stop2 = {
      disabled: false, hasAttribute: () => false, matches: () => true,
      click: () => { stopClicks++; },
      getBoundingClientRect: () => ({width: 20, height: 20})
    };
    const document2 = {
      querySelectorAll: () => [turn2],
      querySelector: (s: string) => s.startsWith('button') && !stopClicks ? stop2 : null
    };
    const ctrl2 = new GeminiBrowserController({googleAccountIndex: 0});
    ctrl2.page = {
      waitForTimeout: async (ms: number) => { elapsed += ms; },
      evaluate: async (fn: Function, ...args: any[]) => {
        preambleTick++;
        return runInNewContext('(' + fn.toString() + ')(...args)', {
          document: document2, args, location: {origin: 'https://gemini.google.com', pathname: '/u/0/app'},
          window: {getComputedStyle: () => ({display: 'block', visibility: 'visible', opacity: '1'})}
        });
      }
    };
    await assert.rejects(
      ctrl2._waitForResponseComplete(0, opts.timeoutMs, null, opts),
      (err: any) => err.stalled && err.stopConfirmed && err.retryable
    );
    assert.equal(stopClicks, 1);

    // 3. Gemini Web JSON Tree viewer ("Tree | Code") automatically clicks "Code" to expose raw JSON
    let codeTabActive = false;
    const rawJson = '{"reviews":[{"id":116,"approved":true,"scores":[5,5,5,5,5]}]}';
    const treeBtn = { innerText: 'Tree', getAttribute: () => codeTabActive ? 'false' : 'true', click: () => {} };
    const codeBtn = {
      innerText: 'Code',
      getAttribute: () => codeTabActive ? 'true' : 'false',
      click: () => { codeTabActive = true; }
    };
    const turn3 = {
      getAttribute: () => 'settled',
      querySelectorAll: () => [treeBtn, codeBtn],
      cloneNode: () => ({
        innerText: codeTabActive ? rawJson : 'JSON\nTree\nCode\nreviews\n:\n[\n0 : { id : 116 }',
        querySelectorAll: (s: string) => s.startsWith('pre, code') ? [{ textContent: codeTabActive ? rawJson : '' }] : []
      })
    };
    const doc3 = { querySelectorAll: () => [turn3], querySelector: () => null };
    const ctrl3 = new GeminiBrowserController({ googleAccountIndex: 0 });
    ctrl3.page = {
      waitForTimeout: async () => {},
      evaluate: async (fn: Function, ...args: any[]) =>
        runInNewContext('(' + fn.toString() + ')(...args)', { document: doc3, args })
    };
    assert.equal(await ctrl3._waitForResponseComplete(0, 5000, null, { expectReviewJson: true }), rawJson);
    assert.equal(codeTabActive, true);
  } finally { Date.now = now; }
});
