import { startAttempt, finishAttempt, failure } from './attempts';
import { settings } from './knowledge';
import { Injectable, OnModuleInit, ConflictException } from '@nestjs/common';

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
  onModuleDestroy() { this.store.close(); }
  onModuleInit() {
    for (const id of this.store.ids()) {
      try {
        const p = this.store.read(id);
        if (p.task?.state === 'running')
          this.store.change(id, p.revision, (x) => {
            x.task.state = 'paused';
            finishAttempt(x, 'INTERRUPTED');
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
          pendingReview: p.segments.filter((s) => s.stage === 'human').length,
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
    check(
      c && typeof c.action === 'string' && Number.isSafeInteger(c.revision),
      'Missing operation or revision'
    );
    const p = this.store.change(id, c.revision, (x) => {
      if (c.action === 'cancel') {
        check(x.task?.state === 'running', 'No task to cancel');
        x.task.state = 'paused';
        finishAttempt(x, 'CANCELLED');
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
          startAttempt(x, c.id, 'manual');
          respond(x, c.id, c.response, 'manual', c.schemaVersion === '4.0');
          finishAttempt(x, 'valid', c.response);
          break;
        case 'run': {
          check(['local', 'browser'].includes(c.provider), 'Select a provider');
          check(this.live.size < 4, 'Provider queue full. Wait for an active batch.');
          check(
            x.retry?.first !== c.id || x.retry.failures < 3,
            'Three invalid responses. Complete this batch manually.'
          );
          const batch = startAttempt(x, c.id, c.provider);
          x.task = { state: 'running', provider: c.provider, id: batch.batchId, ids: batch.ids };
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
    let response: string, model: string;
    const first = p.segments.find((s) => s.id === ids[0]);
    const timeout = setTimeout(
      () => controller.abort(new Error('timeout')),
      1000 * (settings(p, first).timeoutSec ?? 300)
    );
    try {
      const { prompt, stage } = prepare(p, ids[0]);
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      });
      response = await Promise.race([
        aborted,
        provider === 'local'
          ? local(prompt, controller.signal)
          : this.workforce.projectPrompt(stage, prompt, id, controller.signal, (label) => {
              model = label;
            })
      ]);
      controller.signal.throwIfAborted();
      this.store.change(p.id, p.revision, (x) => {
        check(x.task?.id === id, 'Task superseded');
        respond(x, ids[0], response, provider);
        finishAttempt(x, 'valid', response, model);
        delete x.task;
      });
    } catch (err) {
      const current = this.store.read(p.id);
      if (current.task?.id === id && current.task.state === 'running')
        this.store.change(p.id, current.revision, (x) => {
          x.task.state = 'paused';
          const fault = failure(
            controller.signal.aborted ? 'timeout' : String(err?.message || ''),
            response !== undefined
          );
          finishAttempt(x, fault.category, response, model);
          x.task.reason =
            fault.category + ' · ' + fault.reason + (x.retry?.failures >= 3 ? ' Continue manually.' : '');
        });
    } finally {
      clearTimeout(timeout);
      this.live.delete(id);
    }
  }
}
