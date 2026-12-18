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
    if (k.listener && !mentions(k.listener)) continue;
    const { history, ...record } = k;
    chosen.set(JSON.stringify([k.type, k.source, k.listener, k.condition]), record);
  }
  return [...chosen.values()].sort((a, b) => rank(b) - rank(a));
}
