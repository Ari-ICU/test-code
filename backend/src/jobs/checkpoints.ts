import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { assertSafePath, getApprovedMediaRoots, getApprovedOutputRoots, validateJobId } from '../security/path-safety';

export function atomicWrite(file: string, content: string) {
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

export class Checkpoints {
  readonly dir: string;
  constructor(private root: string) {
    this.dir = path.join(root, 'backend', 'data', 'jobs');
  }

  folder(id: string) {
    return path.join(this.dir, validateJobId(id));
  }

  save(job: any) {
    const {abortController, ...snapshot} = job;
    atomicWrite(path.join(this.folder(job.id), 'job.json'),
      JSON.stringify({schema: 1, savedAt: Date.now(), job: snapshot}));
  }

  load(warn: (message: string) => void) {
    const recovered: any[] = [];
    if (!fs.existsSync(this.dir)) return recovered;
    for (const entry of fs.readdirSync(this.dir, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const file = path.join(this.dir, entry.name, 'job.json');
      if (!fs.existsSync(file)) continue;
      try {
        const {schema, job, savedAt} = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (schema !== 1 || validateJobId(job.id) !== entry.name || !Array.isArray(job.cues)) throw Error();
        if (job.archived) continue;
        if (job.filePath) assertSafePath(job.filePath, getApprovedMediaRoots(this.root), {label:'source'});
        const out = path.join(this.root, 'data', 'outputs');
        for (const [key, value] of Object.entries(job.outputs || {})) {
          if (key.endsWith('Path') && value) assertSafePath(String(value), [out], {label:'output'});
        }
        for (const media of Object.values<any>(job.muxedFiles || {})) {
          assertSafePath(media.filePath, getApprovedOutputRoots(this.root), {label:'video'});
        }
        job.workDir = path.join(this.folder(job.id), 'media');
        if (job.sfxPath) assertSafePath(job.sfxPath, [job.workDir], {label:'audio'});
        if (job.phase === 'polishing_khmer') {
          job.status = job.phase = 'completed';
          job.message = 'Polishing interrupted. Draft retained.';
        } else if (['running','starting'].includes(job.status)) {
          job.status = job.phase = 'paused';
          job.message = 'Interrupted. Resume from saved progress.';
        }
        if (job.exportState?.status === 'processing') job.exportState = undefined;
        recovered.push({...job, savedAt, abortController: new AbortController()});
      } catch {
        warn('Cannot recover checkpoint for ' + entry.name + '. Original snapshot retained.');
      }
    }
    return recovered.sort((a,b) => a.savedAt - b.savedAt);
  }
}
