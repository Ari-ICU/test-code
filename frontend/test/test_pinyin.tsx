import { ReelPreview } from '../src/components/studio/ReelPreview';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { pronunciation } from '../src/components/studio/pronunciation';
import { StudioSubtitleEditor } from '../src/components/studio/StudioSubtitleEditor';
import { StudioVideoPlayer } from '../src/components/studio/StudioVideoPlayer';

assert.equal(pronunciation('雷仙殿'), 'léi xiān diàn');
assert.equal(pronunciation('重庆银行！'), 'chóng qìng yín háng！');
assert.equal(pronunciation('ពិភពអមតៈ'), '');
const cue = Object.freeze({index: 1, text: 'Immortal realm\n仙界', translatedText: 'ពិភពអមតៈ\nImmortal realm',
  startMs: 0, endMs: 2000, startTime: '00:00:00,000', endTime: '00:00:02,000'});
const noop = () => {};
const editor = (query: string, show = true, review?: React.ComponentProps<typeof StudioSubtitleEditor>['review']) => renderToStaticMarkup(
  <StudioSubtitleEditor cuesVersion={3} review={review} cast={[]} onReview={noop} busy={false} cueListRef={{current:null}} cues={[cue]}
    activeCueIndex={0} retranslatingIndex={null} subtitleSearch={query} showPinyin={show}
    onTogglePinyin={noop} autoFollowCues={false} onSearchChange={noop} onToggleAutoFollow={noop}
    onJumpToCue={noop} onCueTextChange={noop} onOriginalTextChange={noop} onCueTimestampChange={noop}
    onRetranslateCue={noop} onDeleteCue={noop} />
);
const pausedReview = {jobId:'test', fileName:'test', approvalStatus:'pending', cuesVersion:3,
  translationFindings:[],timestampIssues:[],timestampProposals:[],batches:[{
    batchIndex:4,totalBatches:5,startCueIndex:0,endCueIndex:0,stage:'failed',cueIds:[1],
    translatedCount:1,approvedCount:0,rejectedCount:0,correctedCount:0,timestampIssuesCount:0,
    lastError:'Not submitted: Gemini QA paused',geminiReview:{status:'failed' as const,retries:0}
  }]};
assert.match(editor('',true,pausedReview),/មិនទាន់ផ្ញើទៅ Gemini/);
assert.match(editor('',true,pausedReview),/Issues \(1\)/);
assert.doesNotMatch(editor('',true,{...pausedReview,cuesVersion:2}),/មិនទាន់ផ្ញើទៅ Gemini/);
for (const query of ['xian jie', 'XIANJIE', 'xiān jiè', '仙界', 'ពិភព']) {
  assert.match(editor(query), /仙界.*xiān jiè.*ពិភពអមតៈ/);
}
assert.doesNotMatch(editor('missing'), /xiān jiè/);
assert.doesNotMatch(editor('', false), /xiān jiè/);
const player = (show: boolean, bilingual: boolean) => renderToStaticMarkup(
  <StudioVideoPlayer videoRef={{current:null}} hasVideo isPlaying={false} currentTimeSec={0} durationSec={2}
    activeSubtitle={cue} showPinyin={show} showBilingualOverlay={bilingual} onToggleBilingual={noop}
    onTimeUpdate={noop} onSeeked={noop} onPlay={noop} onPause={noop} onLoadedMetadata={noop} onSeek={noop} />
);
assert.match(player(true, true), /ពិភពអមតៈ.*仙界.*xiān jiè/);
assert.doesNotMatch(player(false, true), /xiān jiè/);
assert.doesNotMatch(player(true, false), /xiān jiè/);

const reel = (showPinyin: boolean, start = 0) => renderToStaticMarkup(
  <ReelPreview cues={[cue]} start={start} duration={5} showPinyin={showPinyin}
    badge="" title="" subtitle="" cta="" onPlay={noop} />
);
assert.match(reel(true), /ពិភពអមតៈ.*仙界.*xiān jiè/);
assert.doesNotMatch(reel(false), /xiān jiè/);
assert.doesNotMatch(reel(true, 2), /xiān jiè/);

assert.equal(pronunciation('是 | Yes'), 'shì');
assert.equal(pronunciation('Hello!\n你好！'), 'nǐ hǎo！');
for (const view of [editor(''), player(true, true), reel(true)]) {
  assert.doesNotMatch(view, /Immortal realm/);
}

import { introductions } from '../src/components/studio/StudyCards';
assert.equal(pronunciation('Adoptive father! 义父'), 'yì fù');
assert.deepEqual(introductions({
  cast: [{id:'1',chinese:'王林', khmer:'វ៉ាងលីន'}],
  glossary: '王林 -> ផ្សេង\n仙界 -> ពិភពអមតៈ',
  cues: [
    {startMs: 30, text:'你好', characterId:'1'},
    {startMs: 80, text:'王林'},
    {startMs: 5000, text:'Adoptive father! 义父'},
    {startMs: 9000, text:'仙界'}
  ]
}).map(c => [c.at,c.chinese,c.khmer]), [
  [30,'王林','វ៉ាងលីន'], [5000,'义父','ឪពុកចិញ្ចឹម'], [9000,'仙界','ពិភពអមតៈ']
]);

const highlighted = introductions({
  glossary: 'Old Huang (老黄) -> ឡៅហ័ង\nGeneral / 将军 -> មេទ័ព',
  cues: [{startMs:200, text:'老黄'}, {startMs:4100, text:'将军'}]
}, [
  {at:5200, candidates:['将军']},
  {at:9000, candidates:['错字']},
  {at:12000, chinese:'褚禄山', khmer:'ឈូ លូសាន'}
]);
assert.deepEqual(highlighted.map(c => [c.at,c.chinese]), [[200,'老黄'],[5200,'将军'],[12000,'褚禄山']]);
assert.equal(pronunciation('Attack！ 杀'), 'shā');
assert.equal(pronunciation('To unify the realm， 便可一统江山'), pronunciation('便可一统江山'));

assert.equal(pronunciation('徐凤年'), 'xú fèng nián');
assert.deepEqual(introductions({glossary:'Xu Xiao / 徐骁 -> ស៊ូ សៀវ\nWu Su / 吴素 -> អ៊ូ ស៊ូ'}, [
  {at:1000, chinese:'徐骁', khmer:'ស្យូ សៀវ'}, {at:8000, candidates:['吴素']}
]).map(c => c.khmer), ['ស្យូ សៀវ', 'អ៊ូ ស៊ូ']);

import {cropArea,explainLabel} from '../src/components/studio/NameReader';
const characters = {cast:[{id:'1',chinese:'老黄',khmer:'ឡាវហ័ង'}],
  glossary:'仙界 -> ពិភពអមតៈ\n总监制 -> អ្នកត្រួតពិនិត្យ',
  cues:[{startMs:100,text:'仙界'},{startMs:3100,text:'义父'},{startMs:6000,text:'老黄'}]};
assert.deepEqual(introductions(characters,[{at:500,candidates:['总监制']},{at:5800,candidates:['老黃']}],true)
  .map(c=>[c.chinese,c.at]),[['老黄',5800]]);
assert.match(explainLabel('總監製',characters),/ក្រុមផលិត/);
assert.match(explainLabel('总策划',characters),/ផែនការ/);
assert.match(explainLabel('老黃',characters),/ឡាវហ័ង/);
assert.equal(explainLabel('未知',characters),'');
assert.deepEqual(cropArea({x:300,y:250},{x:250,y:150},800,500,1600,800),{x:500,y:200,width:100,height:200});
const nameView = renderToStaticMarkup(<StudioVideoPlayer videoRef={{current:null}} hasVideo isPlaying={false}
  currentTimeSec={0} durationSec={2} activeSubtitle={cue} study={characters} namesOnly showPinyin showBilingualOverlay
  onToggleBilingual={noop} onTimeUpdate={noop} onSeeked={noop} onPlay={noop} onPause={noop} onLoadedMetadata={noop} onSeek={noop}/>);
assert.doesNotMatch(nameView,/xiān jiè/);
assert.match(nameView,/អានឈ្មោះ/);

import {SyncDashboard} from '../src/components/studio/SyncDashboard';
const simultaneous=renderToStaticMarkup(
  <StudioVideoPlayer videoRef={{current:null}} hasVideo isPlaying={false} currentTimeSec={0} durationSec={2}
    activeSubtitles={[cue,{...cue,index:2,text:'你好',translatedText:'សួស្តី'}]}
    showPinyin showBilingualOverlay onToggleBilingual={noop} onTimeUpdate={noop} onSeeked={noop}
    onPlay={noop} onPause={noop} onLoadedMetadata={noop} onSeek={noop}/>
);
assert.match(simultaneous,/ពិភពអមតៈ.*仙界.*សួស្តី.*你好/);
const reportPanel=renderToStaticMarkup(<SyncDashboard jobId="test" seek={noop} onSaved={noop}
  report={{version:1,changes:[],findings:[],matched:0,hasVad:true,
    gaps:[{id:'300-800',startMs:300,endMs:800,candidate:'仙界'}],
    metrics:{spoken:3,translated:2,missing:[17],coverage:75,within:0,early:0,late:0,duplicates:0,meanDrift:null}}}/>);
assert.match(reportPanel,/Speech covered 75%/);
assert.match(reportPanel,/Missing translations · 17/);
assert.match(reportPanel,/xiān jiè/);
assert.match(reportPanel,/Mean absolute drift —/);

import {DuplicateReview} from '../src/components/studio/DuplicateReview';
const duplicates=renderToStaticMarkup(<DuplicateReview cues={[cue,{...cue,index:2}]}
  count={1} busy={false} run={async()=>({version:1,pairs:[]})} jump={noop}/>);
assert.match(duplicates,/Duplicates 1/);
assert.doesNotMatch(duplicates,/Apply to/);
