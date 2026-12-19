import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ProjectSqlite } from './project-sqlite';
import { atomicWrite } from '../jobs/checkpoints';

export type Stage = '101' | '102' | '103' | 'recheck' | 'human' | 'approved';
export interface Segment {
  id: string;
  source: string;
  target: string;
  chapter: number;
  stage: Stage;
  startMs?: number;
  endMs?: number;
  sourceId?: string | number;
  kind?: string;
  status: 'unverified' | 'reviewed';
  history: any[];
  settings?: Record<string, any>;
  separator?: string;
  prefix?: string;
  issues?: string[];
  proposal?: string;
  versions?: Record<string, { target: string; at: string; hash: string; provider: string }>;
  memoryContext?: Record<string, any>;
}
export interface Project {
  id: string;
  title: string;
  revision: number;
  format: string;
  settings: Record<string, any>;
  chapters: { title: string; summary?: string; settings?: Record<string, any> }[];
  segments: Segment[];
  knowledge: any[];
  metadata?: Record<string, any>;
  task?: { id: string; provider: string; ids: string[]; state: 'running' | 'paused'; reason?: string };
  archived?: boolean;
  sourceHash?: string;
  attempts?: Attempt[];
  retry?: { first: string; failures: number };
}
export interface Attempt {
  batchId: string;
  room: string;
  stage: string;
  provider: string;
  model: string;
  version: string;
  inputHash: string;
  contextHash: string;
  outputHash?: string;
  attempt: number;
  started: number;
  durationMs?: number;
  result: string;
  category?: string;
  ids: string[];
  evidence: string[];
}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestException(message);
}
export const digest = (data: string) => createHash('sha256').update(data).digest('hex');
function sourceHash(p: Project) {
  return digest(
    JSON.stringify([
      p.format,
      p.chapters.map((c) => c.title),
      p.segments.map((s) => [
        s.id,
        s.sourceId,
        s.source,
        s.startMs,
        s.endMs,
        s.chapter,
        s.kind,
        s.prefix,
        s.separator
      ])
    ])
  );
}
const valid = /^project_[a-f0-9-]{36}$/;
const key = () => 'project_' + randomUUID();

export class ProjectStore {
  private sqlite?: ProjectSqlite;
  constructor(private dir = path.resolve(__dirname, '../../data/projects')) {
    this.sqlite = ProjectSqlite.open(dir);
  }

  close() { this.sqlite?.close(); }

  private *migrationRows() {
    for (const id of this.ids()) {
      const current = this.read(id);
      const backup = fs.existsSync(this.file(id,true)) ? this.read(id,true) : current;
      yield {id,revision:current.revision,current:this.encode(current),backup:this.encode(backup)};
    }
  }

  migrateToSqlite() {
    const count = ProjectSqlite.migrate(this.dir,this.migrationRows());
    this.sqlite = ProjectSqlite.open(this.dir);
    return count;
  }
  private file(id: string, backup = false) {
    check(valid.test(id), 'Invalid project ID');
    const filename = path.join(this.dir, id + (backup ? '.bak' : '') + '.json');
    for (const p of [path.dirname(this.dir), this.dir, filename]) {
      check(!fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink(), 'Unsafe project path');
    }
    return filename;
  }
  ids() {
    if (this.sqlite) return this.sqlite.ids();
    if (!fs.existsSync(this.dir)) return [];
    this.file(key());
    return [
      ...new Set(
        fs
          .readdirSync(this.dir)
          .map((f) => f.replace(/(\.bak)?\.json$/, ''))
          .filter((id) => valid.test(id))
      )
    ];
  }
  read(id: string, backup = false): Project {
    const f = this.file(id, backup);
    const raw = this.sqlite ? this.sqlite.read(id,backup) : fs.existsSync(f) ? fs.readFileSync(f,'utf8') : undefined;
    if (raw === undefined) throw new NotFoundException('Project snapshot unavailable');
    try {
      const { schema, hash, data } = JSON.parse(raw);
      if (
        schema === 1 &&
        data.id === id &&
        hash === digest(JSON.stringify(data)) &&
        (!data.sourceHash || data.sourceHash === sourceHash(data))
      ) {
        data.sourceHash ??= sourceHash(data);
        return data;
      }
    } catch {}
    throw new ConflictException('Damaged or incompatible snapshot. Recover the backup as a new project.');
  }
  private encode(p: Project) {
    p.sourceHash = sourceHash(p);
    const hash = digest(JSON.stringify(p));
    return JSON.stringify({ schema: 1, hash, data: p });
  }
  private write(p: Project, backup = false) {
    if (this.sqlite) {
      if (!backup) this.sqlite.write(p.id,p.revision,this.encode(p));
      return;
    }
    atomicWrite(this.file(p.id, backup),this.encode(p));
  }
  create(input: Omit<Project, 'id' | 'revision'>) {
    const p = { ...input, id: key(), revision: 1 };
    this.write(p, true);
    this.write(p);
    return p;
  }
  change(id: string, revision: number, edit: (p: Project) => void) {
    const previous = this.read(id);
    if (revision !== previous.revision)
      throw new ConflictException('Project changed. Reload before editing.');
    const next = structuredClone(previous);
    edit(next);
    check(
      sourceHash(next) === (previous.sourceHash || sourceHash(previous)),
      'Source identity or timing changed'
    );
    previous.segments.forEach((s, i) => {
      if (s.stage !== 'approved') return;
      const updated = next.segments[i];
      check(
        updated.target === s.target &&
          (updated.stage === 'approved' ||
            (updated.stage === 'human' &&
              updated.history.length === s.history.length + 1 &&
              updated.history.at(-1)?.action === 'reopen')),
        'Approved translation is locked'
      );
    });
    next.revision++;
    this.write(previous, true);
    this.write(next);
    return next;
  }
  recover(id: string) {
    const copy = this.read(id, true);
    delete copy.task;
    return this.create({ ...copy, title: copy.title + ' (recovered)', archived: false });
  }
}
