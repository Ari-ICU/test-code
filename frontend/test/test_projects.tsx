import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import Context from '../src/app/projects/Context';
import { Profile, Create } from '../src/app/projects/Forms';
const previous = {
  chapter: 0,
  id: 'one',
  source: '<script>你好</script>',
  target: 'ខ្ញុំស្គាល់អ្នក។',
  stage: 'approved'
};
const selected = { ...previous, id: 'two', settings: { listener: '乙' } };
const p = {
  settings: { speaker: '甲', listener: '丙' },
  chapters: [{}],
  segments: [previous, selected, { ...previous, id: 'three', source: 'spoiler' }]
};
const view = renderToStaticMarkup(<Context p={p} s={selected} />);
assert(view.includes('甲 → 乙'));
assert(view.includes(previous.target) && view.includes('lang="km"'));
assert(!view.includes('<script>') && !view.includes('spoiler'));
const form = renderToStaticMarkup(<Profile p={p} s={selected} save={() => {}} />);
for (const name of ['budget', 'batchSize', 'maxLines', 'timeoutSec'])
  assert(form.includes('name="' + name + '"'));
assert(renderToStaticMarkup(<Create create={() => {}} busy={false} />).includes('.docx'));
console.log('Project settings, context direction, Khmer text and escaped source rendering passed');
