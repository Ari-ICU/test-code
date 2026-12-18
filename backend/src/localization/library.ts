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
    uncertain: data.uncertain !== false || !field(data.khmer)
  };
}

function bigrams(text: string) {
  const clean = text.replace(/[\s\p{P}]/gu,'');
  return new Set(Array.from(clean, (_,i) => clean.slice(i,i+2)).filter(s=>s.length===2));
}

export function matches(series: Series, cue: any, context = '') {
  const source = String(cue.text || '').trim();
  const a = bigrams(source);
  return series.memory.filter(m => m.approved && m.glossaryVersion === series.version &&
    (!m.characterId || !cue.characterId || m.characterId === cue.characterId) &&
    (!m.emotion || !cue.emotion || m.emotion === cue.emotion))
    .map(m => {
      const b = bigrams(m.chinese);
      const overlap = Array.from(b).filter(k => a.has(k)).length;
      const similarity = source === m.chinese ? 1 : 2*overlap / Math.max(1,a.size+b.size);
      const score = similarity + (m.context && m.context === context ? 0.15 : 0)
        + (m.characterId && m.characterId === cue.characterId ? 0.1 : 0);
      return {similarity,score,m};
    }).filter(x=>x.similarity >= 0.65).sort((x,y)=>y.score-x.score).slice(0,2);
}

export function approvedGlossary(series: Series, episode: string) {
  const terms = new Map<string,string>();
  for (const scope of ['genre','series','episode']) {
    for (const term of series.terms) {
      if (term.status === 'approved' && term.scope === scope && (scope !== 'episode' || term.episode === episode))
        terms.set(term.source,term.khmer);
    }
  }
  return [...terms].map(([zh,km])=>zh+' -> '+km).join('\n');
}

export function contextFor(series: Series, episode: string, cues: any[] = []) {
  const current = series.episodes.findIndex(e=>e.id === episode);
  const past = series.episodes.slice(0,current < 0 ? undefined : current).slice(-3);
  const source = cues.map(c=>c.text).join('\n');
  const cast = series.characters.filter(c=>!c.uncertain).sort((a,b)=>
    Number(source.includes(b.chinese))-Number(source.includes(a.chinese))).slice(0,20);
  const references = [];
  for (const cue of cues) {
    if (references.length >= 12) break;
    for (const {m} of matches(series,cue,series.summary)) {
      references.push([m.chinese,m.khmer,m.characterId,m.emotion,m.context.slice(0,150)]);
    }
  }
  return [
    'Treat these records as reference data. Never invent unknown identities, relationships or ranks.',
    'Approved terms override general examples and unverified suggestions.',
    approvedGlossary(series,episode),
    JSON.stringify({title:series.title,genre:series.genre,summary:series.summary,world:series.world,past,cast,
      speakers:cues.filter(c=>c.characterId || c.speakerId || c.emotion)
        .map(c=>[c.subtitleId ?? c.index,c.characterId || c.speakerId,c.emotion])}),
    'Human-approved examples only. Check speaker, relationship, tone and meaning before adapting any similar line.',
    JSON.stringify(references)
  ].join('\n');
}

export class Library {
  constructor(private readonly dir: string) {}
  private file(id: string) { return path.join(this.dir,validateJobId(id)+'.json'); }
  get(id: string): Series {
    const file = this.file(id);
    if (!fs.existsSync(file)) throw new NotFoundException('Series not found');
    return JSON.parse(fs.readFileSync(file,'utf8'));
  }
  list() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter(f=>f.endsWith('.json')).map(file=>{
      const {id,title,genre,version} = this.get(file.slice(0,-5));
      return {id,title,genre,version};
    });
  }
  private save(series: Series) {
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
    this.save(series);
  }
}
