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

test('OCR removes a 4K group badge without deleting the dialogue or genuine numbers', () => {
  const {isLikelyOcrNoiseSegment} = require('../src/engine/khmerUtils');
  assert.equal(cleanHardsubOcrText('4KQQ群：1234567890 唐家参战资格'), '唐家参战资格');
  assert.equal(cleanHardsubOcrText('4K00群：1234567890 我们走'), '我们走');
  assert.equal(cleanHardsubOcrText('我们走\n4KQQ群: 1234567890'), '我们走');
  assert.equal(isLikelyOcrNoiseSegment('4KQQ群：1234567890'), true);
  assert.equal(cleanHardsubOcrText('请加入QQ群：1234567890'), '请加入QQ群：1234567890');
  assert.equal(cleanHardsubOcrText('4KQQ群：1234567890 还有300人'), '还有300人');
});
