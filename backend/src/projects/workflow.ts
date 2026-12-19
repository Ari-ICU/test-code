const { dialogue } = require('../engine/dialogue');
import { blockers } from './quality';
import { Project, Segment, check, digest } from './store';
import { preferences, prepare } from './prompts';
import { memoryContext, settings } from './knowledge';
const { parseSubtitles } = require('../engine/subtitleParser');

export function segment(index: number, source: string, chapter = 0): Segment {
  return {
    id: 'seg_' + String(index + 1).padStart(6, '0'),
    source,
    target: '',
    chapter,
    status: 'unverified',
    stage: '101',
    history: []
  };
}
export function timed(raw: string) {
  const cues = parseSubtitles(raw);
  const windows = raw.match(/^\s*Dialogue:|^.*-->/gm) || [];
  check(cues.length && cues.length === windows.length, 'Check for missing dialogue or malformed timestamps');
  return cues.map((cue: any, i: number) => {
    check(cue.originalIndex == null || cue.originalIndex === cue.index, 'Duplicate or invalid source ID');
    check(
      Number.isSafeInteger(cue.index) &&
        cue.index > 0 &&
        cue.endMs > cue.startMs &&
        cue.startMs >= 0 &&
        (!i || cue.startMs >= cues[i - 1].startMs),
      'Invalid or unordered timing'
    );
    return { ...segment(i, dialogue(cue.text)), startMs: cue.startMs, endMs: cue.endMs, sourceId: cue.index };
  });
}
function record(s: Segment, action: string, provider: string) {
  const { stage, status, target, proposal, issues } = s;
  s.history.push({ stage, status, target, proposal, issues, action, provider, at: new Date().toISOString() });
}
function version(s: Segment, stage: string, target: string, provider: string) {
  (s.versions ??= {})[stage] = { target, provider, at: new Date().toISOString(), hash: digest(target) };
}
export function respond(
  p: Project,
  first: string,
  response: string,
  provider: string,
  strict = provider !== 'manual'
) {
  const batch = prepare(p, first);
  check(typeof response === 'string' && Buffer.byteLength(response) <= 512000, 'Response exceeds size limit');
  let data: any;
  try {
    data = JSON.parse(response.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ''));
  } catch {
    check(false, 'Expected a JSON object with items');
  }
  if (strict || data?.batchId !== undefined || data?.schemaVersion !== undefined)
    check(data?.schemaVersion === '4.0' && data.batchId === batch.batchId, 'Wrong batch identity');
  check(
    Array.isArray(data?.items) &&
      Object.keys(data).every((k) => ['schemaVersion', 'batchId', 'items'].includes(k)) &&
      data.items.length === batch.ids.length,
    'Missing or unexpected results'
  );
  const start = p.segments.findIndex((s) => s.id === first);
  const changes = batch.ids.map((id, i) => {
    const item = data.items[i];
    check(
      item?.id === id && Object.keys(item).every((k) => ['id', 'target', 'issues'].includes(k)),
      'Changed ID, order or protected field'
    );
    check(
      typeof item.target === 'string' && item.target.trim() && item.target.length <= 60000,
      'Invalid translation'
    );
    check(
      Array.isArray(item.issues) &&
        item.issues.length <= 20 &&
        item.issues.every((x) => typeof x === 'string' && x.length <= 1000),
      'Invalid issue list'
    );
    check(!blockers(item.target, p.segments[start + i].source).length, 'Invalid Khmer output');
    return { s: p.segments[start + i], target: item.target.trim(), issues: item.issues };
  });
  for (const { s, target, issues } of changes) {
    record(s, 'result', provider);
    version(s, s.stage, target, provider);
    s.issues = issues;
    if (s.stage === '103') {
      if (target === s.target) s.stage = 'human';
      else {
        s.proposal = target;
        s.stage = 'recheck';
      }
    } else {
      s.target = target;
      if (s.stage === '101') s.stage = '102';
      else {
        s.status =
          /\p{Script=Han}/u.test(s.source) && settings(p, s).sourceConfidence !== 'missing'
            ? 'reviewed'
            : 'unverified';
        s.stage = s.stage === 'recheck' ? 'human' : '103';
        delete s.proposal;
      }
    }
  }
}
export function human(p: Project, command: any) {
  const s = p.segments.find((x) => x.id === command.id);
  check(s, 'Unknown segment');
  if (command.action === 'reopen') {
    check(s.stage === 'approved' && command.confirm === true, 'Explicit unlock required');
    record(s, 'reopen', 'human');
    s.stage = 'human';
    return;
  }
  check(s.stage !== 'approved', 'Approved translation is locked');
  if (command.action === 'reject') {
    check(s.stage === 'human' || s.stage === 'recheck', 'No reviewable decision');
    record(s, 'reject', 'human');
    s.stage = '102';
    s.status = 'unverified';
    delete s.proposal;
    return;
  }
  if (command.action === 'review') {
    check(
      ['102', '103', 'recheck'].includes(s.stage) && s.target && !blockers(s.target, s.source).length,
      'Save a complete draft before reviewing'
    );
    check(
      typeof command.reviewer === 'string' && command.reviewer.trim() && command.reviewer.length <= 120,
      'Identify the human reviewer'
    );
    record(s, 'manual semantic and Khmer review', command.reviewer.trim());
    s.status =
      /\p{Script=Han}/u.test(s.source) && settings(p, s).sourceConfidence !== 'missing'
        ? 'reviewed'
        : 'unverified';
    s.stage = 'human';
    delete s.proposal;
    return;
  }
  if (command.action === 'approve') {
    check(s.stage === 'human' && !s.proposal, 'Finish review before approval');
    check(!blockers(s.target, s.source).length, 'Resolve Khmer errors before approval');
    record(s, 'approve', 'human');
    s.memoryContext = memoryContext(p, s);
    version(s, 'approved', s.target, 'human');
    s.stage = 'approved';
  } else {
    check(
      command.action === 'edit' &&
        typeof command.target === 'string' &&
        command.target.trim() &&
        command.target.length <= 60000,
      'Invalid edit'
    );
    record(s, 'edit', 'human');
    s.target = command.target.trim();
    version(s, 'human', s.target, 'human');
    s.stage = '102';
    s.status = 'unverified';
    delete s.issues;
    delete s.proposal;
  }
}
export function configure(p: Project, c: any) {
  const s = p.segments.find((x) => x.id === c.id);
  check(s, 'Unknown segment');
  const target = c.scope === 'project' ? p : c.scope === 'chapter' ? p.chapters[s.chapter] : s;
  if (target === s) check(s.stage !== 'approved', 'Approved segment is locked');
  target.settings = preferences(c.settings);
  if (c.scope === 'chapter') {
    check(typeof c.summary === 'string' && c.summary.length <= 4000, 'Invalid summary');
    p.chapters[s.chapter].summary = c.summary;
  }
}
