import assert from 'node:assert/strict';
import { buildCueIndex, dragWindow, TimingAction } from '../src/components/studio/timelineTiming';
import { StudioCue } from '../src/components/studio/types';

const cues = [
  { startMs: 100, endMs: 1000 },
  { startMs: 1500, endMs: 3500 },
  { startMs: 4500, endMs: 5300 }
] as StudioCue[];
function check(action: TimingAction, px: number, startMs: number, endMs: number, index = 1) {
  assert.deepEqual(dragWindow(cues, index, action, px, 20, 6), { startMs, endMs });
}
check('move', 5, 1750, 3750);
check('move', -100, 1000, 3000);
check('move', 100, 2500, 4500);
check('start', -100, 1000, 3500);
check('start', 100, 3300, 3500);
check('end', -100, 1500, 1700);
check('end', 100, 1500, 4500);
check('move', -20, 0, 900, 0);
check('end', 100, 4500, 6000, 2);
assert.deepEqual(dragWindow(cues, 1, 'start', 1, 80, 0), { startMs: 1513, endMs: 3500 });
cues[1].locked = true;
check('move', 5, 1500, 3500);
cues[1].locked = false;
cues[1].humanApproved = true;
check('end', 5, 1500, 3500);
console.log('Timeline move, resize, media bounds, neighboring cues, zoom and protection passed');

import { cueAtTime, followScroll } from '../src/components/studio/timelineTiming';
const x = 179.92 * 18;
const left = followScroll(x, 112 * 18, 720, 20000);
assert(left < x && left + 720 > x);
assert.equal(followScroll(x, left, 720, 20000), left);
assert.equal(followScroll(10, left, 720, 20000), 0);
assert.equal(followScroll(19999, left, 720, 20000), 19280);
assert.equal(followScroll(100, 0, 800, 720), 0);
assert.equal(cueAtTime(cues, 999), 0);
assert.equal(cueAtTime(cues, 1000), null);
assert.equal(cueAtTime(cues, 1499), null);
assert.equal(cueAtTime(cues, 1500), 1);
assert.equal(cueAtTime([{startMs:0,endMs:500},{startMs:500,endMs:800}], 500), 1);

import {followVideoFrames} from '../src/components/studio/timelineTiming';
let frame: VideoFrameRequestCallback;
let cancelled = 0;
const movie = {
  currentTime: 1.6, seeking:false,
  requestVideoFrameCallback(cb: VideoFrameRequestCallback) { frame = cb; return 7; },
  cancelVideoFrameCallback(id:number) { cancelled = id; }
};
const shown: (number|null)[] = [];
const stop = followVideoFrames(movie as HTMLVideoElement,t=>shown.push(cueAtTime(cues,t*1000)));
const render = (mediaTime:number) => frame(0,{mediaTime} as VideoFrameCallbackMetadata);
render(0.999);
render(1);
movie.seeking=true;
render(1.52);
movie.seeking=false;
render(1.5);
stop();
render(2);
assert.deepEqual(shown,[0,null,1]);
assert.equal(cancelled,7);

const lookup = buildCueIndex([{startMs:400,endMs:600},{startMs:0,endMs:1000},{startMs:600,endMs:800}]);
assert.deepEqual(lookup(400),[1,0]);
assert.deepEqual(lookup(600),[1,2]);
assert.deepEqual(lookup(999),[1]);
assert.deepEqual(lookup(1000),[]);
assert.deepEqual(lookup(0),[1]);
