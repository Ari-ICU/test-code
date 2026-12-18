import { Project, Segment, check } from './store';
import { relevant, settings } from './knowledge';
const { rules, guidance, profiles } = require('./rules');

const roles = {
  '101': 'Translate each Chinese source into Khmer. Report ambiguous evidence.',
  '102':
    'Compare each draft to the original Chinese. Correct omissions, additions, numbers, names, relationships and meaning. Explain each correction.',
  '103':
    'Edit Khmer syntax, dialogue, register and literary flow. Preserve meaning exactly. Any changed text is a proposal for further verification.',
  recheck:
    'Compare the original Chinese, reviewed draft and proposal. Reject semantic changes. Return the faithful final text and explain the decision.'
};
export function preferences(input: any) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Invalid preferences');
  const out: any = {};
  for (const name of [
    'style',
    'genre',
    'contentType',
    'era',
    'world',
    'speaker',
    'listener',
    'emotion',
    'relationship',
    'rank',
    'register',
    'mode',
    'scene',
    'volume',
    'notes',
    'sourceConfidence'
  ]) {
    if (!input[name]) continue;
    check(typeof input[name] === 'string' && input[name].length < 800, 'Invalid ' + name);
    out[name] = input[name].trim();
  }
  if (out.style) check(Object.hasOwn(profiles, out.style), 'Unknown profile');
  for (const flag of [
    'characterIntelligence',
    'translationMemory',
    'terminologyConsistency',
    'strictSourceMeaning'
  ]) {
    if (typeof input[flag] === 'boolean') out[flag] = input[flag];
  }
  if (input.contextDepth !== undefined) {
    check(
      Number.isFinite(input.contextDepth) && input.contextDepth >= 0 && input.contextDepth <= 1,
      'Invalid depth'
    );
    out.contextDepth = input.contextDepth;
  }
  return out;
}
export function prepare(p: Project, first: string) {
  const start = p.segments.findIndex((s) => s.id === first);
  const head = p.segments[start];
  check(head && Object.hasOwn(roles, head.stage), 'Choose a pending segment');
  const opts = settings(p, head);
  const depth = Math.round((opts.contextDepth ?? 0.8) * 4);
  const promptHead = [
    rules(opts.style, head.startMs != null),
    roles[head.stage],
    opts.strictSourceMeaning === false
      ? 'Allow idiomatic reformulation.'
      : 'Keep ambiguity and all explicit details.',
    'If Chinese evidence is unavailable, report it as unverified. Check the dimension relevant to your role for each item.',
    'Return only JSON {"items":[{"id":"exact input ID","target":"Khmer","issues":["specific concern or correction"]}]}. Use [] for no issues. Same order. No extra fields. Never return context.',
    'Input data follows.'
  ].join('\n');
  const items: any[] = [];
  const payload = { preferences: opts, chapter: p.chapters[head.chapter].title, items, context: [] as any[] };
  const render = () => promptHead + '\n' + JSON.stringify(payload);
  const boundary = (i: number) => {
    const current = p.segments[i],
      previous = p.segments[i - 1];
    return (
      !previous ||
      !current ||
      previous.chapter !== current.chapter ||
      !!current.separator?.trim() ||
      (current.startMs != null && current.startMs - previous.endMs >= 4500)
    );
  };
  const selected: Segment[] = [];
  for (const s of p.segments.slice(start, start + 12)) {
    if (
      (selected.length > 0 && boundary(start + selected.length)) ||
      head.stage !== s.stage ||
      head.chapter !== s.chapter ||
      JSON.stringify(settings(p, s)) !== JSON.stringify(opts)
    )
      break;
    const { hints, advice } = guidance(s.source, opts);
    const item = {
      id: s.id,
      source: s.source,
      draft: s.target || undefined,
      proposal: s.proposal,
      kind: s.kind,
      durationMs: s.endMs == null ? undefined : s.endMs - s.startMs,
      hints,
      advice,
      knowledge: [] as any[]
    };
    items.push(item);
    if (render().length > 24000) {
      items.pop();
      break;
    }
    for (const k of relevant(p, s, [hints.primary, ...hints.secondary]).slice(0, 8)) {
      item.knowledge.push(k);
      if (render().length > 24000) {
        item.knowledge.pop();
        break;
      }
    }
    selected.push(s);
  }
  check(items.length, 'Segment exceeds the prompt budget. Use manual editing.');
  function add(record: any) {
    payload.context.push(record);
    if (render().length > 24000) payload.context.pop();
  }
  if (depth) {
    for (const c of p.chapters.slice(Math.max(0, head.chapter - depth), head.chapter + 1))
      if (c.summary) add({ chapter: c.title, summary: c.summary });
    const end = start + items.length;
    let left = start,
      right = end;
    while (left > start - depth && !boundary(left)) left--;
    while (right < end + depth && !boundary(right)) right++;
    for (const s of [...p.segments.slice(left, start), ...p.segments.slice(end, right)]) {
      add({ source: s.source, target: s.target || undefined });
    }
  }
  if (opts.translationMemory !== false) {
    const sources = new Set(selected.map((s) => s.source));
    const seen = new Set();
    for (const s of p.segments.slice(0, start))
      if (s.stage === 'approved' && s.status === 'reviewed' && sources.has(s.source) && !seen.has(s.source)) {
        add({ memory: s.source, approved: s.target });
        seen.add(s.source);
      }
  }
  return { prompt: render(), ids: selected.map((s) => s.id), stage: head.stage };
}
