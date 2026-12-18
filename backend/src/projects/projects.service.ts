import { Injectable, OnModuleInit, ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WorkforceService } from '../workforce/workforce.service';
import { Project, ProjectStore, check } from './store';
import { put } from './knowledge';
import { prepare } from './prompts';
import { source } from './books';
import { quality } from './quality';
import { configure, human, respond } from './workflow';
const { detect } = require('./intelligence');

async function local(prompt: string, signal: AbortSignal): Promise<string> {
  const model = process.env.STUDIO_GGUF_MODEL;
  check(
    model && path.isAbsolute(model) && model.endsWith('.gguf') && fs.existsSync(model),
    'Configure STUDIO_GGUF_MODEL with a local GGUF file'
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-prompt-'));
  const file = path.join(dir, 'question');
  try {
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(
        'llama-cli',
        [
          '--offline',
          '-m',
          model,
          '-f',
          file,
          '--single-turn',
          '--no-display-prompt',
          '--simple-io',
          '--log-disable',
          '--no-perf',
          '-n',
          '8192'
        ],
        { signal, timeout: 600000, maxBuffer: 2_000_000 },
        (err, stdout) => {
          if (err) return reject(new Error('Local inference failed. Check llama-cli and the model.'));
          const start = stdout.indexOf('{'),
            end = stdout.lastIndexOf('}');
          resolve(stdout.slice(start, end + 1));
        }
      );
      child.stdin.end();
    });
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}

@Injectable()
export class ProjectsService implements OnModuleInit {
  readonly store = new ProjectStore();
  private live = new Map<string, AbortController>();
  constructor(private workforce: WorkforceService) {}
  onModuleInit() {
    for (const id of this.store.ids()) {
      try {
        const p = this.store.read(id);
        if (p.task?.state === 'running')
          this.store.change(id, p.revision, (x) => {
            x.task.state = 'paused';
            x.task.reason = 'Interrupted. Check the provider before submitting again.';
          });
      } catch {
        /* A damaged snapshot remains visible for recovery. */
      }
    }
  }
  list() {
    return this.store.ids().map((id) => {
      try {
        const p = this.store.read(id);
        return {
          id,
          title: p.title,
          format: p.format,
          archived: p.archived,
          task: p.task,
          count: p.segments.length,
          chapters: p.chapters.length,
          approved: p.segments.filter((s) => s.stage === 'approved').length
        };
      } catch {
        return { id, title: id, damaged: true };
      }
    });
  }
  view(p: Project) {
    const sample = p.segments
      .slice(0, 200)
      .map((s) => s.source.slice(0, 300))
      .join('\n');
    return { ...p, classification: detect(sample, p.settings), qa: quality(p) };
  }
  async create(data: any) {
    return this.view(this.store.create(await source(data)));
  }
  command(id: string, c: any) {
    const p = this.store.change(id, c.revision, (x) => {
      if (c.action === 'cancel') {
        check(x.task?.state === 'running', 'No task to cancel');
        x.task.state = 'paused';
        x.task.reason = 'Cancelled. Check for an existing response before retrying.';
        return;
      }
      if (x.task?.state === 'running') throw new ConflictException('Wait for this batch or cancel it');
      if (c.action === 'archive' || c.action === 'restore') {
        x.archived = c.action === 'archive';
        return;
      }
      check(!x.archived, 'Restore this project before editing');
      delete x.task;
      switch (c.action) {
        case 'settings':
          configure(x, c);
          break;
        case 'knowledge':
          put(x, c.entry);
          break;
        case 'reply':
          respond(x, c.id, c.response, 'manual');
          break;
        case 'run': {
          check(['local', 'browser'].includes(c.provider), 'Select a provider');
          x.task = { state: 'running', provider: c.provider, id: randomUUID(), ids: prepare(x, c.id).ids };
          break;
        }
        default:
          human(x, c);
      }
    });
    if (c.action === 'cancel') this.live.get(p.task.id)?.abort();
    if (c.action === 'run') void this.run(p).catch(() => console.error('Project checkpoint failed', id));
    return this.view(p);
  }
  private async run(p: Project) {
    const { id, provider, ids } = p.task;
    const controller = new AbortController();
    this.live.set(id, controller);
    try {
      const { prompt, stage } = prepare(p, ids[0]);
      const response =
        provider === 'local'
          ? await local(prompt, controller.signal)
          : await this.workforce.projectPrompt(stage, prompt, id, controller.signal);
      controller.signal.throwIfAborted();
      this.store.change(p.id, p.revision, (x) => {
        check(x.task?.id === id, 'Task superseded');
        respond(x, ids[0], response, provider);
        delete x.task;
      });
    } catch (err) {
      const current = this.store.read(p.id);
      if (current.task?.id === id && current.task.state === 'running')
        this.store.change(p.id, current.revision, (x) => {
          x.task.state = 'paused';
          x.task.reason = String(err.message || 'Provider failed').slice(0, 300);
        });
    } finally {
      this.live.delete(id);
    }
  }
}
