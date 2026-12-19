const test = require('node:test');
const assert = require('node:assert/strict');
const { dialogue, studyCue, trackPriority } = require('../src/engine/dialogue');
const { cleanHardsubOcrText } = require('../src/engine/khmerUtils');

test('Chinese captions take priority without changing FFmpeg indexes', () => {
  const tracks = ['eng','und','zh-Hans'].map((language,subIndex) => ({ language, subIndex }));
  tracks.sort((a,b) => trackPriority(a)-trackPriority(b));
  assert.deepEqual(tracks.map(t => t.subIndex), [2,1,0]);
});

test('retain Chinese, timing, short replies and separate Khmer from mixed captions', () => {
  const text = 'Yes!\n是\nបាទ!';
  const cue = Object.freeze({index:71,startMs:150,endMs:540,text,translatedText:text});
  assert.deepEqual(studyCue(cue), {...cue,text:'是',translatedText:'បាទ!'});
  assert.equal(cleanHardsubOcrText('是 Yes!'), '是');
  assert.equal(dialogue('你好\\NHello'), '你好');
  assert.equal(dialogue('一\n二\nOne two'), '一\n二');
  assert.equal(dialogue('第2集'), '第2集');
  assert.equal(dialogue('Hello'), 'Hello');
});

test('English captions cannot stand in for a Khmer translation', () => {
  const { parseBilingualCueStrict } = require('../src/engine/videoPipeline');
  assert.deepEqual(parseBilingualCueStrict('是\nYes'), {
    text: '是', translatedText: '', hasExplicitTranslation: false
  });
  assert.deepEqual(parseBilingualCueStrict('Yes\n是\nបាទ!'), {
    text: '是', translatedText: 'បាទ!', hasExplicitTranslation: true
  });
});
