import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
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
}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestException(message);
}
const digest = (data: string) => createHash('sha256').update(data).digest('hex');
const valid = /^project_[a-f0-9-]{36}$/;
const key = () => 'project_' + randomUUID();

export class ProjectStore {
  constructor(private dir = path.resolve(__dirname, '../../data/projects')) {}
  private file(id: string, backup = false) {
    check(valid.test(id), 'Invalid project ID');
    const filename = path.join(this.dir, id + (backup ? '.bak' : '') + '.json');
    for (const p of [path.dirname(this.dir), this.dir, filename]) {
      check(!fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink(), 'Unsafe project path');
    }
    return filename;
  }
  ids() {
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
    if (!fs.existsSync(f)) throw new NotFoundException('Project snapshot unavailable');
    try {
      const { schema, hash, data } = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (schema === 1 && data.id === id && hash === digest(JSON.stringify(data))) return data;
    } catch {}
    throw new ConflictException('Damaged or incompatible snapshot. Recover the backup as a new project.');
  }
  private write(p: Project, backup = false) {
    const hash = digest(JSON.stringify(p));
    atomicWrite(this.file(p.id, backup), JSON.stringify({ schema: 1, hash, data: p }));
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
