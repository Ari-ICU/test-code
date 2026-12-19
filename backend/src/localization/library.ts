import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { atomicWrite } from '../jobs/checkpoints';
import { validateJobId } from '../security/path-safety';
const { parseGlossaryEntries } = require('../engine/qualityControl');

export interface Character {
  id: string;
  chinese: string;
  khmer: string;
  aliases: string;
  titles: string;
  gender: string;
  personality: string;
  speakingStyle: string;
  relationships: string;
  status: string;
  level: string;
  pronouns: string;
  honorifics: string;
  uncertain: boolean;
  previousAppearances?: string;
  relationshipsUncertain?: boolean;
}

interface Term {
  id: string;
  source: string;
  khmer: string;
  category: string;
  scope: 'series' | 'episode' | 'genre';
  episode: string;
  status: 'pending' | 'approved' | 'rejected';
  version: number;
  updatedAt: string;
  conflict?: string;
}

interface Memory {
  seriesId: string;
  episodeId: string;
  jobId: string;
  subtitleId: number;
  chinese: string;
  khmer: string;
  characterId: string;
  emotion: string;
  context: string;
  glossaryVersion: number;
  approved: true;
  revisions: unknown[];
}

export interface Series {
  id: string;
  title: string;
  genre: string;
  summary: string;
  world: string;
  characters: Character[];
  episodes: {id: string; summary: string}[];
  terms: Term[];
  history: Term[];
  memory: Memory[];
  version: number;
  revision: number;
}

function field(value: unknown, max = 500, required = false): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > max || (required && !text)) throw new BadRequestException('Missing or oversized localization field');
  return text;
}

function character(data: any): Character {
  return {
    id: data.id ? validateJobId(data.id) : randomUUID(),
    chinese: field(data.chinese,100,true), khmer: field(data.khmer,100),
    aliases: field(data.aliases), titles: field(data.titles), gender: field(data.gender),
    personality: field(data.personality), speakingStyle: field(data.speakingStyle),
    relationships: field(data.relationships), status: field(data.status),
    level: field(data.level), pronouns: field(data.pronouns), honorifics: field(data.honorifics),
    previousAppearances: field(data.previousAppearances),
    relationshipsUncertain: data.relationshipsUncertain === true,
    uncertain: data.uncertain !== false || !field(data.khmer)
  };
}

function bigrams(text: string) {
  const clean = text.replace(/[\s\p{P}]/gu,'');
  const chars = Array.from(clean);
  return new Set(chars.slice(1).map((c,i)=>chars[i]+c));
}

// A series snapshot is reused across all translation batches in a single run.
const indexedMemory = new WeakMap<Memory, Set<string>>();
function memoryGrams(m: Memory) {
  let grams = indexedMemory.get(m);
  if (!grams) {
    grams = bigrams(m.chinese);
    indexedMemory.set(m,grams);
  }
  return grams;
}

// Candidate lookup is scoped to a single series snapshot. A fuzzy match
// requires a shared bigram. Single-character replies require an exact match.
const memoryIndex = new WeakMap<Series, Map<string, Memory[]>>();
function candidates(series: Series, source: string, grams: Set<string>) {
  let index = memoryIndex.get(series);
  if (!index) {
    index = new Map();
    for (const m of series.memory) {
      const keys = memoryGrams(m);
      for (const key of keys.size ? keys : ['=' + m.chinese]) {
        let bucket = index.get(key);
        if (!bucket) index.set(key, bucket = []);
        bucket.push(m);
      }
    }
    memoryIndex.set(series, index);
  }
  const result = new Set<Memory>();
  for (const key of grams.size ? grams : ['=' + source])
    for (const m of index.get(key) || []) result.add(m);
  return [...result];
}

export function matches(series: Series, cue: any, context = '', eligible: (m: Memory) => boolean = () => true) {
  const source = String(cue.text || '').trim();
  const a = bigrams(source);
  return candidates(series,source,a).filter(m => eligible(m) && m.approved && m.seriesId === series.id && m.glossaryVersion === series.version &&
    (!m.characterId || !cue.characterId || m.characterId === cue.characterId) &&
    (!m.emotion || !cue.emotion || m.emotion === cue.emotion))
    .map(m => {
      const b = memoryGrams(m);
      let overlap = 0;
      for (const key of a) if (b.has(key)) overlap++;
      const similarity = source === m.chinese ? 1 : 2*overlap / Math.max(1,a.size+b.size);
      const score = similarity + (m.context && m.context === context ? 0.15 : 0)
        + (m.characterId && m.characterId === cue.characterId ? 0.1 : 0);
      return {similarity,score,m};
    }).filter(x=>x.similarity >= 0.65).sort((x,y)=>y.score-x.score).slice(0,2);
}

function activeTerms(series: Series, episode: string) {
  const terms = new Map<string,string>();
  for (const scope of ['series','episode','genre']) {
    for (const term of series.terms) {
      if (term.status !== 'approved' || term.scope !== scope || terms.has(term.source)) continue;
      if (scope === 'episode' && term.episode !== episode) continue;
      if (scope !== 'series' && series.characters.some(c=>!c.uncertain && c.chinese===term.source && c.khmer!==term.khmer)) continue;
      terms.set(term.source,term.khmer);
    }
  }
  return terms;
}

export function approvedGlossary(series: Series, episode: string) {
  return [...activeTerms(series,episode)].map(([zh,km])=>zh+' -> '+km).join('\n');
}

// Keep the free-form genre field, including mixed genres and existing Chinese titles.
const genreGuides: [RegExp,string][] = [
  [/xianxia|仙侠/i,'Keep immortality, spiritual lineage and heavenly trials distinct.'],
  [/xuanhuan|玄幻/i,'Follow the specific world and power system. Avoid importing ranks from other stories.'],
  [/wuxia|武侠/i,'Use martial lineage, sect etiquette and sworn kinship appropriate to the setting.'],
  [/cultivation|修仙|修真/i,'Distinguish realms, stages, techniques, artifacts and breakthroughs.'],
  [/historical|古装|历史/i,'Preserve court rank, titles and social distance without stiff syntax.'],
  [/modern|现代/i,'Use contemporary Cambodian speech and natural address at home or work.'],
  [/fantasy|奇幻/i,'Preserve invented world rules and established names.'],
  [/romance|爱情/i,'Convey intimacy, distance and subtext without adding endearments.'],
  [/comedy|喜剧/i,'Carry the joke, sarcasm and timing into idiomatic Khmer.'],
  [/action|动作/i,'Keep commands and threats short while retaining the actor and target.']
];

export function contextFor(series: Series, episode: string, cues: any[] = [], jobId?: string) {
  const episodeOrder = new Map(series.episodes.map((e,i)=>[e.id,i]));
  const current = series.episodes.findIndex(e=>e.id === episode);
  const past = series.episodes.slice(0,Math.max(0,current)).slice(-2)
    .map(e=>({id:e.id,summary:e.summary.slice(0,500)}));
  const source = cues.map(c=>c.text).join('\n');
  const terms = activeTerms(series,episode);
  const speakers = new Set(cues.map(c=>c.characterId).filter(Boolean));
  const cast = series.characters.filter(c=>!c.uncertain && (
    speakers.has(c.id) || source.includes(c.chinese) ||
    c.aliases?.split(/[,，、;\n]/).some(alias=>alias.trim() && source.includes(alias.trim()))
  )).sort((a,b)=>Number(speakers.has(b.id))-Number(speakers.has(a.id)))
    .slice(0,12).map(c=>({
      ...c, khmer:terms.get(c.chinese) || c.khmer,
      relationships: c.relationshipsUncertain ? undefined : c.relationships
    }));
  const references = new Map<string,unknown>();
  for (const cue of cues) {
    if (references.size >= 12) break;
    if (cue.humanApproved || cue.locked) continue;
    // Remove future, ambiguous and same-job references before ranking. A
    // future match must never crowd an eligible past example out of the top two.
    const eligible = (m: Memory) => {
      if (m.jobId === (jobId || cue.jobId)) return false;
      const prior = episodeOrder.get(m.episodeId);
      if (m.episodeId !== episode && (current < 0 || prior == null || prior >= current)) return false;
      if (/[你您我她他]/.test(cue.text) && (!cue.characterId || cue.characterId !== m.characterId)) return false;
      return true;
    };
    for (const {m} of matches(series,cue,series.summary,eligible)) {
      if (references.size >= 12) break;
      references.set(m.jobId+':'+m.subtitleId,[m.chinese,m.khmer,m.characterId,m.emotion,m.context.slice(0,150)]);
    }
  }
  const approved = [...terms].filter(([zh])=>!source.trim() || source.includes(zh))
    .map(([zh,km])=>zh+' -> '+km);
  return [
    'Reference data only. Never invent identities, relationships, gender or ranks. Keep human-approved dialogue unchanged.',
    'Use this priority for conflicts, highest first: human-approved subtitle, approved series glossary, approved character information, relevant approved memory, episode terms, genre style, AI suggestions.',
    'Approved spellings relevant to this scene',
    ...approved,
    JSON.stringify({title:series.title,genre:series.genre,seriesRevision:series.revision,glossaryVersion:series.version,
      summary:series.summary.slice(0,1000),world:series.world.slice(0,1200),past,cast}),
    'Human-approved examples only. Check speaker, relationship, tone and meaning before adapting any similar line.',
    JSON.stringify([...references.values()]),
    ...genreGuides.filter(([re])=>re.test(series.genre)).map(([,guide])=>guide)
  ].join('\n');
}

function conflictFor(series:Series, term:Term) {
  const other = series.terms.find(t=>t.scope==='series' && t.status==='approved' && t.source===term.source && t.khmer!==term.khmer);
  const character = series.characters.find(c=>!c.uncertain && c.chinese===term.source && c.khmer!==term.khmer);
  return other?.khmer || character?.khmer || series.terms.find(t=>
    t.status==='approved' && t.source===term.source && t.khmer!==term.khmer &&
    (t.scope!=='episode' || term.scope!=='episode' || t.episode===term.episode))?.khmer;
}

export class Library {
  constructor(private readonly dir: string) {}
  private file(id: string) { return path.join(this.dir,validateJobId(id)+'.json'); }
  get(id: string): Series {
    const file = this.file(id);
    if (!fs.existsSync(file)) throw new NotFoundException('Series not found');
    const series:Series = JSON.parse(fs.readFileSync(file,'utf8'));
    this.refreshConflicts(series);
    return series;
  }
  list() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter(f=>f.endsWith('.json')).map(file=>{
      const {id,title,genre,version} = this.get(file.slice(0,-5));
      return {id,title,genre,version};
    });
  }
  private refreshConflicts(series:Series) {
    for (const term of series.terms) {
      if (term.status!=='rejected') term.conflict = conflictFor(series,term);
    }
  }
  private save(series: Series) {
    this.refreshConflicts(series);
    series.revision++;
    atomicWrite(this.file(series.id), JSON.stringify(series));
    return series;
  }
  change(data: any): Series {
    const series: Series = data.id ? this.get(data.id) : {
      id:randomUUID(),title:'',genre:'',summary:'',world:'',characters:[],episodes:[],
      terms:[],history:[],memory:[],version:0,revision:0
    };
    if (data.id && series.revision !== data.revision) throw new ConflictException('Series changed. Reload before saving.');
    if (data.action === 'profile') {
      series.title = field(data.title,150,true);
      series.genre = field(data.genre);
      series.summary = field(data.summary,3000);
      series.world = field(data.world,4000);
      if (data.episodeId) {
        const id = field(data.episodeId,100,true);
        const episode = series.episodes.find(e=>e.id===id);
        const summary = field(data.episodeSummary,2000);
        if (episode) episode.summary = summary;
        else series.episodes.push({id,summary});
      }
      // Adding another episode must not invalidate the previous episode's
      // approved translations when terminology has not changed.
    } else if (!data.id) throw new BadRequestException('Create a series first');
    else if (data.action === 'character') {
      const entry = character(data.character || {});
      const idx = series.characters.findIndex(c=>c.id === entry.id);
      if (idx < 0) series.characters.push(entry);
      else series.characters[idx] = entry;
    } else if (data.action === 'import') {
      if (!Array.isArray(data.terms) || !data.terms.length || data.terms.length > 500)
        throw new BadRequestException('Supply 1–500 terms');
      for (const item of data.terms) {
        const scope = ['genre','series','episode'].includes(item?.scope) ? item.scope : 'series';
        const episode = scope === 'episode' ? field(item.episode,100,true) : '';
        const source = field(item.source,40,true), khmer = field(item.khmer,160,true);
        if (/[\r\n]/.test(source+khmer)) throw new BadRequestException('Use a single line per term');
        if (series.terms.some(t=>t.source===source && t.khmer===khmer && t.scope===scope && t.episode===episode)) continue;
        const conflict = series.terms.find(t=>t.source===source && t.status==='approved' && t.khmer!==khmer);
        const term:Term = {id:randomUUID(),source,khmer,scope,episode,category:field(item.category),
          status:'pending',version:series.version,updatedAt:new Date().toISOString(),conflict:conflict?.khmer};
        series.terms.push(term);
        series.history.push({...term});
      }
    } else if (data.action === 'approve' || data.action === 'reject') {
      const term = series.terms.find(t=>t.id===data.termId && t.status==='pending');
      if (!term) throw new BadRequestException('Select a pending term');
      const approving = data.action === 'approve';
      if (approving && term.scope !== 'series') {
        const protectedName = series.characters.find(c=>!c.uncertain && c.chinese===term.source && c.khmer!==term.khmer);
        const protectedTerm = series.terms.find(t=>t.status==='approved' && t.scope==='series' && t.source===term.source && t.khmer!==term.khmer);
        if (protectedName || protectedTerm) throw new ConflictException('Resolve the approved series or character spelling before approving this term.');
      }
      if (approving) series.version++;
      const updatedAt = new Date().toISOString();
      const decide = (t: Term,status: Term['status']) => {
        Object.assign(t,{updatedAt,status,version:series.version});
        series.history.push({...t});
      };
      if (approving) {
        for (const old of series.terms.filter(t=>t.source===term.source && t.status==='approved' &&
          t.scope===term.scope && t.episode===term.episode)) {
          if (data.replace !== old.khmer) throw new ConflictException('Confirm replacing '+old.khmer);
          decide(old,'rejected');
        }
      }
      decide(term,approving?'approved':'rejected');
    } else throw new BadRequestException('Unknown library action');
    return this.save(series);
  }
  suggest(job: any, raw: string) {
    if (!job.seriesId) return raw;
    const series = this.get(job.seriesId);
    const terms = parseGlossaryEntries(raw).map(({src,dst})=>({
      source:src,khmer:dst,scope:job.episodeId?'episode':'series',episode:job.episodeId,category:'AI suggestion'
    }));
    if (terms.length) this.change({id:series.id,revision:series.revision,action:'import',terms});
    return approvedGlossary(series,job.episodeId);
  }
  remember(job: any, cue: any) {
    if ((job.targetLanguage && job.targetLanguage !== 'km') || !job.seriesId || !cue.humanApproved || !cue.translatedText?.trim() || !/\p{Script=Han}/u.test(cue.text)) return;
    const series = this.get(job.seriesId);
    const index = series.memory.findIndex(m=>m.jobId===job.id && m.subtitleId===cue.subtitleId);
    const record: Memory = {
      jobId:job.id,subtitleId:cue.subtitleId,seriesId:series.id,episodeId:job.episodeId,
      chinese:cue.text,khmer:cue.translatedText,characterId:cue.characterId || '',emotion:cue.emotion || '',
      context:job.movieContext || series.summary,glossaryVersion:job.glossaryVersion,approved:true,revisions:cue.revisionHistory || []
    };
    if (index < 0) series.memory.push(record);
    else series.memory[index] = record;
    memoryIndex.delete(series);
    this.save(series);
  }
}
