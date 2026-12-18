import { randomUUID } from 'crypto';
import { check, Project, Segment } from './store';
const scopes = ['global', 'genre', 'project', 'volume', 'chapter', 'segment'];
const fields = [
  'source',
  'value',
  'provenance',
  'aliases',
  'titles',
  'personality',
  'gender',
  'rank',
  'speech',
  'pronouns',
  'historyNote',
  'listener',
  'domain',
  'sense',
  'excludedContexts',
  'effectiveFrom',
  'effectiveUntil',
  'ageGroup',
  'familiarity',
  'seniority',
  'emotion',
  'evidenceIds',
  'condition'
];
export function put(p: Project, raw: any) {
  const old = p.knowledge.find((k) => k.id === raw.id);
  check(!raw.id || old, 'Unknown record');
  check(
    scopes.includes(raw.scope) && ['term', 'character', 'relationship', 'rule', 'memory'].includes(raw.type),
    'Invalid record type or scope'
  );
  check(
    typeof raw.key === 'string' &&
      raw.key.length < 120 &&
      (['project', 'global'].includes(raw.scope) || raw.key.trim()),
    'Scope needs a key'
  );
  check(
    Number.isFinite(raw.confidence) && raw.confidence >= 0 && raw.confidence <= 1,
    'Confidence must be between 0 and 1'
  );
  const entry: any = {
    id: old?.id || randomUUID(),
    scope: raw.scope,
    key: raw.key.trim(),
    type: raw.type,
    confidence: raw.confidence,
    approved: raw.approved === true,
    updated: new Date().toISOString(),
    revision: (old?.revision || 0) + 1
  };
  for (const k of fields) {
    if (raw[k] === undefined) continue;
    check(typeof raw[k] === 'string' && raw[k].length <= 2000, 'Invalid ' + k);
    if (raw[k].trim()) entry[k] = raw[k].trim();
  }
  check(entry.source && entry.value && entry.provenance, 'Provide the source, Khmer or rule, and provenance');
  if (entry.type === 'relationship' && entry.approved)
    check(entry.listener, 'Provide the listener for an approved relationship');
  for (const k of ['effectiveFrom', 'effectiveUntil'])
    if (entry[k]) check(/^\d+$/.test(entry[k]) && Number(entry[k]) >= 1, 'Use positive chapter numbers');
  check(
    !entry.effectiveUntil || Number(entry.effectiveUntil) >= Number(entry.effectiveFrom || 1),
    'Invalid chapter range'
  );
  if (entry.approved)
    check(
      !p.knowledge.some(
        (k) =>
          k.approved &&
          k.id !== entry.id &&
          [
            'type',
            'source',
            'scope',
            'key',
            'listener',
            'sense',
            'condition',
            'effectiveFrom',
            'effectiveUntil'
          ].every((f) => k[f] === entry[f]) &&
          k.value !== entry.value
      ),
      'Conflicting approved entry. Edit the existing record or specify a different sense or range.'
    );
  const { history = [], ...prior } = old || {};
  entry.history = old ? [...history, prior] : [];
  if (old) p.knowledge[p.knowledge.indexOf(old)] = entry;
  else p.knowledge.push(entry);
}
export function settings(p: Project, s: Segment) {
  return { ...p.settings, ...p.chapters[s.chapter].settings, ...s.settings };
}
export function relevant(p: Project, s: Segment, genres: string[]) {
  const o = settings(p, s);
  const names = [o.speaker, o.listener].filter(Boolean);
  const mentions = (name: string) => s.source.includes(name) || names.includes(name);
  const rank = (k: any) => scopes.indexOf(k.scope);
  const chosen = new Map();
  for (const k of p.knowledge.filter((k) => k.approved).sort((a, b) => rank(a) - rank(b))) {
    if (
      (k.scope === 'genre' && !genres.includes(k.key)) ||
      (k.scope === 'volume' && k.key !== o.volume) ||
      (k.scope === 'chapter' && k.key !== String(s.chapter + 1)) ||
      (k.scope === 'segment' && k.key !== s.id)
    )
      continue;
    if (
      ((k.type === 'relationship' || k.type === 'character') && o.characterIntelligence === false) ||
      (k.type === 'term' && o.terminologyConsistency === false) ||
      (k.type === 'memory' && o.translationMemory === false)
    )
      continue;
    if (
      k.type !== 'rule' &&
      ![k.source, ...(k.aliases || '').split(/[,，]/)].some((n) => n.trim() && mentions(n.trim()))
    )
      continue;
    if (
      (k.effectiveFrom && s.chapter + 1 < Number(k.effectiveFrom)) ||
      (k.effectiveUntil && s.chapter + 1 > Number(k.effectiveUntil))
    )
      continue;
    if (k.type === 'relationship' && (o.speaker !== k.source || !k.listener || o.listener !== k.listener))
      continue;
    if (k.listener && !mentions(k.listener)) continue;
    const matches = (label: string) =>
      genres.includes(label) ||
      [o.scene, o.world, o.contentType, o.mode].includes(label) ||
      s.source.includes(label);
    if (k.condition && !matches(k.condition)) continue;
    if (k.domain && !matches(k.domain)) continue;
    if (k.excludedContexts?.split(/[,，]/).some((x) => x.trim() && matches(x.trim()))) continue;
    if (k.type === 'memory' && (!o.speaker || !o.listener || k.listener !== o.listener)) continue;
    const { history, ...record } = k;
    chosen.set(JSON.stringify([k.type, k.source, k.listener, k.sense, k.condition]), record);
  }
  return [...chosen.values()].sort((a, b) => rank(b) - rank(a) || b.confidence - a.confidence);
}

// Capture the profile when a human approves, so later changes cannot rewrite its context.
export function memoryContext(p: Project, s: Segment) {
  const o = settings(p, s);
  const profile = require('./intelligence').detect(s.source, o);
  const records = relevant(p, s, [profile.primary, ...profile.secondary]);
  return {
    genre: profile.primary,
    speaker: o.speaker,
    listener: o.listener,
    emotion: o.emotion,
    relationship: o.relationship,
    register: o.register,
    style: o.style,
    era: o.era,
    mode: profile.mode,
    terms: records.map((k) => k.id + '@' + k.revision).sort()
  };
}
const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '');
export function recall(p: Project, selected: Segment[], start: number) {
  const wanted = new Map(selected.map((s) => [normalize(s.source), s]));
  const matches: any[] = [];
  const seen = new Set<string>();
  for (let i = start - 1; i >= 0 && matches.length < 8; i--) {
    const prior = p.segments[i];
    if (prior.stage !== 'approved' || prior.status !== 'reviewed' || !prior.memoryContext) continue;
    const key = normalize(prior.source),
      current = wanted.get(key);
    if (!current || seen.has(key)) continue;
    const profile = memoryContext(p, current);
    if (JSON.stringify(profile) !== JSON.stringify(prior.memoryContext)) continue;
    if ((profile.mode === 'dialogue' || /[你您我他她]/.test(key)) && (!profile.speaker || !profile.listener))
      continue;
    if (!profile.speaker && profile.genre === 'unknown' && !profile.terms.length) continue;
    matches.push({
      memory: prior.source,
      approved: prior.target,
      from: prior.id,
      chapter: prior.chapter + 1,
      exact: prior.source === current.source,
      approval: prior.versions?.approved?.at
    });
    seen.add(key);
  }
  return matches.sort((a, b) => Number(b.exact) - Number(a.exact));
}
