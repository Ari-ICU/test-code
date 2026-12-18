import { check, digest } from './store';
import * as fs from 'fs';
import * as path from 'path';
import { atomicWrite } from '../jobs/checkpoints';

export const weights = {
  semantic: 35,
  naturalness: 25,
  context: 15,
  terminology: 10,
  completeness: 10,
  format: 5
};
export const rooms = ['baseline', '101', '102', '103', 'human'];
const critical = [
  'reversal',
  'negation',
  'agency',
  'omission',
  'invention',
  'identity',
  'number',
  'relationship',
  'corruption'
];
const metrics = Object.keys(weights);
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const text = (v: any) => typeof v === 'string' && v.trim() && v.length <= 60000;
const validId = (v: any) => text(v) && /^[\w.-]{1,100}$/.test(v);
const round = (v: number) => (v == null ? null : Math.round(v * 100) / 100);
const home = path.resolve(__dirname, '../../data/evaluation');
export function evaluate(input: any) {
  check(
    Array.isArray(input?.cases) && input.cases.length && Array.isArray(input.ratings),
    'Supply cases and ratings arrays'
  );
  const cases = new Map<string, any>(),
    stories = new Map<string, string>(),
    sources = new Map<string, string>();
  const held: any[] = [];
  for (const c of input.cases) {
    check(
      validId(c?.id) && !cases.has(c.id) && validId(c.story) && ['dev', 'heldout'].includes(c.split),
      'Invalid case, duplicate ID or missing story split'
    );
    check(
      c.authorized === true &&
        text(c.provenance) &&
        c.verificationStatus === 'human_verified' &&
        text(c.verifiedBy),
      'Missing authorization or human verification'
    );
    check(
      text(c.sourceChinese) &&
        /\p{Script=Han}/u.test(c.sourceChinese) &&
        Array.isArray(c.referenceKhmer) &&
        c.referenceKhmer.length &&
        c.referenceKhmer.every((k) => text(k) && /[ក-អ]/.test(k)),
      'Chinese and verified Khmer required'
    );
    check(
      ['subtitle', 'novel'].includes(c.contentType) &&
        text(c.genre) &&
        c.genre.length <= 80 &&
        text(c.difficulty) &&
        Array.isArray(c.evaluationTags) &&
        c.evaluationTags.every(text) &&
        c.context &&
        typeof c.context === 'object' &&
        !Array.isArray(c.context),
      'Missing context or classification'
    );
    const norm = c.sourceChinese.normalize('NFKC').replace(/[\s\p{P}]/gu, '');
    for (const [map, key] of [
      [stories, c.story.trim().toLowerCase()],
      [sources, norm]
    ] as const) {
      check(!map.has(key) || map.get(key) === c.split, 'Story or normalized source crosses evaluation split');
      map.set(key, c.split);
    }
    cases.set(c.id, c);
    if (c.split === 'heldout') held.push(c);
  }
  const candidates = new Map<string, any>();
  for (const r of input.ratings) {
    const c = cases.get(r?.id);
    check(
      c &&
        rooms.includes(r.room) &&
        text(r.candidate) &&
        text(r.reviewer) &&
        r.human === true &&
        r.comparedWithChinese === true,
      'Ratings require a human reviewer and original Chinese comparison'
    );
    check(r.room !== 'human' || text(r.approvedBy), 'Final approval attribution missing');
    check(
      metrics.every((k) => Number.isInteger(r.scores?.[k]) && r.scores[k] >= 0 && r.scores[k] <= 5) &&
        Array.isArray(r.critical) &&
        r.critical.every((k) => critical.includes(k)),
      'Invalid 0–5 metric or critical error'
    );
    for (const k of ['latencyMs', 'retries', 'validationFailures'])
      check(r[k] == null || (Number.isSafeInteger(r[k]) && r[k] >= 0), 'Invalid measurement');
    const key = r.id + ':' + r.room;
    const a = candidates.get(key) || { c, room: r.room, candidate: r.candidate, rows: [], errors: new Set() };
    check(a.rows.length < 50, 'Too many raters per case');
    check(
      a.candidate === r.candidate &&
        !a.rows.some((x) => x.reviewer.trim().toLowerCase() === r.reviewer.trim().toLowerCase()),
      'Conflicting candidate or duplicate rater'
    );
    r.critical.forEach((k) => a.errors.add(k));
    a.rows.push(r);
    candidates.set(key, a);
  }
  const items = [...candidates.values()].filter((a) => a.c.split === 'heldout');
  for (const a of items) {
    a.metrics = Object.fromEntries(metrics.map((k) => [k, mean(a.rows.map((r) => r.scores[k])) * 20]));
    a.score = metrics.reduce((sum, k) => sum + (a.metrics[k] * weights[k]) / 100, 0);
  }
  function summary(list: any[]) {
    const differences: number[] = [];
    for (const a of list)
      a.rows.forEach((r, i) => {
        for (const other of a.rows.slice(i + 1))
          for (const k of metrics) differences.push(Math.abs(r.scores[k] - other.scores[k]));
      });
    const measure = (k) => round(mean(list.map((a) => a.rows[0][k]).filter(Number.isFinite)));
    return {
      count: list.length,
      score: round(mean(list.map((a) => a.score))),
      metrics: Object.fromEntries(metrics.map((k) => [k, round(mean(list.map((a) => a.metrics[k])))])),
      critical: list.length ? list.filter((a) => a.errors.size).length : null,
      errors: Object.fromEntries(critical.map((k) => [k, list.filter((a) => a.errors.has(k)).length])),
      agreement: differences.length ? round(100 - 20 * mean(differences)) : null,
      latencyMs: measure('latencyMs'),
      retries: measure('retries'),
      validationFailures: measure('validationFailures')
    };
  }
  const results = rooms.map((room, i) => {
    const list = items.filter((a) => a.room === room);
    const paired = list.filter((a) => i && candidates.has(a.c.id + ':' + rooms[i - 1]));
    const diff = paired.map((a) => a.score - candidates.get(a.c.id + ':' + rooms[i - 1]).score);
    const by = (field: string) =>
      [...new Set(list.map((a) => a.c[field]))].map((name) => ({
        name,
        ...summary(list.filter((a) => a.c[field] === name))
      }));
    return {
      room,
      ...summary(list),
      genre: by('genre'),
      content: by('contentType'),
      paired: diff.length,
      improved: round(mean(diff.map((n) => (n > 0 ? 100 : 0)))),
      regressed: round(mean(diff.map((n) => (n < 0 ? 100 : 0))))
    };
  });
  const coverage =
    held.filter((c) => c.contentType === 'subtitle').length >= 300 &&
    held.filter((c) => c.contentType === 'novel').length >= 100 &&
    new Set(held.map((c) => c.story)).size > 1 &&
    new Set(held.map((c) => c.genre)).size > 1 &&
    results.every((r) => r.count === held.length);
  const final = results.at(-1);
  const targets = !coverage
    ? 'INSUFFICIENT_COVERAGE'
    : final.score >= 90 &&
        final.metrics.semantic >= 95 &&
        final.metrics.naturalness >= 90 &&
        final.critical === 0
      ? 'FINAL_TARGETS_MET'
      : 'FINAL_TARGETS_MISSED';
  return {
    targets,
    dataset: digest(JSON.stringify(input.cases)),
    status: held.length ? 'HUMAN_ATTESTED' : 'UNVERIFIED',
    total: cases.size,
    heldout: held.length,
    subtitles: held.filter((c) => c.contentType === 'subtitle').length,
    novels: held.filter((c) => c.contentType === 'novel').length,
    stories: new Set(held.map((c) => c.story)).size,
    results
  };
}

function directory() {
  for (const dir of [path.dirname(home), home])
    check(!fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink(), 'Unsafe evaluation directory');
}
export function importReport(input: any) {
  const report = evaluate(input);
  directory();
  const id = digest(JSON.stringify(input));
  const file = path.join(home, id + '.json');
  if (!fs.existsSync(file))
    atomicWrite(file, JSON.stringify({ id, created: new Date().toISOString(), report }));
  return report;
}
export function reports() {
  directory();
  if (!fs.existsSync(home)) return [];
  return fs
    .readdirSync(home)
    .filter((f) => /^[a-f0-9]{64}\.json$/.test(f))
    .map((f) => {
      const file = path.join(home, f);
      check(fs.lstatSync(file).isFile(), 'Invalid report');
      const r = JSON.parse(fs.readFileSync(file, 'utf8'));
      check(r.id + '.json' === f && r.report?.results?.length === rooms.length, 'Invalid evaluation');
      return r;
    })
    .sort((a, b) => b.created.localeCompare(a.created))
    .slice(0, 30);
}
