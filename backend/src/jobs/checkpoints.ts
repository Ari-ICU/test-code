import * as fs from 'fs';
import * as path from 'path';
import { ConflictException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { assertSafePath, getApprovedMediaRoots, getApprovedOutputRoots, validateJobId } from '../security/path-safety';

export function atomicWrite(file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function sourceVersion(file: string) {
  const stat = fs.statSync(file);
  return [stat.size, stat.mtimeMs, stat.ino].join('-');
}

const checksum = (data: string) => createHash('sha256').update(data).digest('hex');
const encode = (job: any) => {
  const {abortController, ...snapshot} = job;
  return JSON.stringify({schema: 1, savedAt: Date.now(), job: snapshot});
};

export class Checkpoints {
  readonly dir: string;
  constructor(private root: string) {
    this.dir = path.join(root, 'backend', 'data', 'jobs');
    this.guard(this.dir);
  }

  private guard(file: string) {
    // No symlinks in mutable paths, including dangling links. Tests may also
    // use their own private temporary fixture directories.
    if (process.env.STUDIO_TEST_ROOT) {
      const temp = fs.realpathSync(require('node:os').tmpdir());
      const realRoot = fs.realpathSync(this.root);
      if (realRoot !== process.env.STUDIO_TEST_ROOT &&
          !(path.dirname(realRoot) === temp && /^(studio-|wf-)/.test(path.basename(realRoot))))
        throw new Error('Test storage must be a temporary fixture');
    }
    for (let p = file; p !== this.root; p = path.dirname(p)) {
      if (p === path.dirname(p) || fs.lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink())
        throw new ConflictException('Unsafe job storage path');
    }
    return file;
  }

  folder(id: string) {
    return this.guard(path.join(this.dir, validateJobId(id)));
  }

  private file(id:string, name='job.json') {
    return this.guard(path.join(this.folder(id),name));
  }

  save(job: any) {
    if (job.archived) return;
    atomicWrite(this.file(job.id), encode(job));
  }

  private decode(id:string, raw:string) {
    const {schema, job, savedAt} = JSON.parse(raw);
    if (schema !== 1 || job?.id !== id || !Number.isFinite(savedAt) || !Array.isArray(job.cues))
      throw Error('Invalid job snapshot');
    if (job.filePath) assertSafePath(job.filePath, getApprovedMediaRoots(this.root), {label:'source'});
    const out = path.join(this.root, 'data', 'outputs');
    for (const [key, value] of Object.entries(job.outputs || {})) {
      if (key.endsWith('Path') && value) assertSafePath(String(value), [out], {label:'output'});
    }
    for (const media of Object.values<any>(job.muxedFiles || {})) {
      assertSafePath(media.filePath, getApprovedOutputRoots(this.root), {label:'video'});
    }
    job.workDir = this.file(id,'media');
    if (job.sfxPath) assertSafePath(job.sfxPath, [job.workDir], {label:'audio'});
    if (job.phase === 'polishing_khmer') {
      job.status = job.phase = 'completed';
      job.message = 'Polishing interrupted. Draft retained.';
    } else if (['running','starting'].includes(job.status)) {
      job.status = job.phase = 'paused';
      job.message = 'Interrupted. Resume from saved progress.';
    }
    if (job.exportState?.status === 'processing') job.exportState = undefined;
    return {...job, savedAt, abortController: new AbortController()};
  }

  private ids() {
    return fs.existsSync(this.dir) ? fs.readdirSync(this.dir,{withFileTypes:true})
      .filter(e=>e.isDirectory() && /^[a-zA-Z0-9_-]{1,80}$/.test(e.name)).map(e=>e.name) : [];
  }

  load(warn: (message: string) => void) {
    const recovered: any[] = [];
    for (const id of this.ids()) {
      try {
        const file = this.file(id);
        if (!fs.existsSync(file)) continue;
        const job = this.decode(id,fs.readFileSync(file,'utf8'));
        if (!job.archived) recovered.push(job);
      } catch {
        warn('Cannot recover checkpoint for ' + id + '. Original snapshot retained.');
      }
    }
    return recovered.sort((a,b) => a.savedAt - b.savedAt);
  }

  // Keep independent slots for archive recovery and the last draft before replacement.
  backup(job:any, slot:'archive'|'draft'='draft') {
    const payload = encode(job);
    const sha256 = checksum(payload);
    this.decode(job.id,payload);
    const file = this.file(job.id,slot+'.backup.json');
    atomicWrite(file,JSON.stringify({payload,sha256}));
    this.readBackup(job.id,slot,sha256);
    return sha256;
  }

  reviewedDraft(id: string, version: number) {
    try {
      const { job } = this.readBackup(id, 'draft');
      return job.cuesVersion === version ? job : null;
    } catch {
      return null;
    }
  }

  private readBackup(id:string,slot:string,expected?:string) {
    const {payload,sha256} = JSON.parse(fs.readFileSync(this.file(id,slot+'.backup.json'),'utf8'));
    if (checksum(payload)!==sha256 || (expected && expected!==sha256)) throw Error('Invalid backup checksum');
    return {job:this.decode(id,payload),sha256};
  }

  archive(job:any, digest:string) {
    atomicWrite(this.file(job.id),encode({...job,archived:true,archivedAt:Date.now(),backupDigest:digest}));
  }

  private inspect(id:string) {
    const file = this.file(id);
    let current:any, backup:any;
    const exists = fs.existsSync(file);
    if (exists) {
      try { current = this.decode(id,fs.readFileSync(file,'utf8')); } catch {}
      if (current && !current.archived) return null;
    }
    const hasBackup = fs.existsSync(this.file(id,'archive.backup.json'));
    if (!exists && !hasBackup) return null;
    if (hasBackup) {
      try { backup = this.readBackup(id,'archive',current?.backupDigest); } catch {}
    }
    const candidate = current || backup?.job;
    const legacy = current && !current.backupDigest && !hasBackup;
    return {
      id, fileName:candidate?.fileName || id, episodeId:candidate?.episodeId,
      cueCount:candidate?.cues.length || 0, approved:candidate?.cues.filter(c=>c.humanApproved).length || 0,
      archivedAt:current?.archivedAt || candidate?.savedAt, backupAt:backup?.job.savedAt,
      backup:backup ? 'verified' : hasBackup ? 'damaged' : 'missing',
      sourceAvailable:Boolean(candidate?.filePath && fs.existsSync(candidate.filePath)),
      state:current ? 'archived' : exists ? 'damaged' : 'backup',
      restorable:Boolean(backup || legacy)
    };
  }

  archives() {
    return this.ids().map(id=>this.inspect(id)).filter(Boolean).sort((a,b)=>b.archivedAt-a.archivedAt);
  }

  restore(id:string) {
    const info = this.inspect(id);
    if (!info?.restorable) throw new ConflictException('No valid archive or verified backup available');
    const file = this.file(id);
    const job = info.backup==='verified' ? this.readBackup(id,'archive').job :
      this.decode(id,fs.readFileSync(file,'utf8'));
    if (info.state==='damaged') atomicWrite(this.file(id,'damaged-'+randomUUID()+'.json'),fs.readFileSync(file));
    if (info.backup!=='verified') this.backup(job,'archive');
    delete job.archived;
    delete job.archivedAt;
    delete job.backupDigest;
    this.save(job);
    return job;
  }

  deleteRecord(id:string, confirmation:string) {
    const info = this.inspect(id);
    if (confirmation!=='DELETE '+id || info?.state!=='archived' || info.backup!=='verified')
      throw new ConflictException('Confirm the archived record ID and verify its backup first');
    // Only the archived checkpoint is removed. Never recurse into user media or backups.
    fs.unlinkSync(this.file(id));
  }
}
