import assert from 'node:assert/strict';
import { dragWindow, TimingAction } from '../src/components/studio/timelineTiming';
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
