import { execFile } from 'child_process';
import * as path from 'path';
import { Project, Segment, check } from './store';
import { segment, timed } from './workflow';
import { preferences } from './prompts';
import { settings } from './knowledge';
import { quality } from './quality';
import { createRelease, verifyText } from '../localization/release';
import { BadRequestException } from '@nestjs/common';
const { formatCuesToSrt } = require('../engine/subtitleParser');

export function epub(action: 'read' | 'write' | 'docx', data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'python3',
      ['-I', path.resolve(__dirname, '../../scripts/project_epub.py'), action],
      { timeout: 20000, maxBuffer: 24 * 1024 * 1024, encoding: 'buffer' },
      (error, stdout) => {
        if (error)
          reject(new BadRequestException('Book conversion failed. Check Python 3, book structure and size.'));
        else resolve(stdout);
      }
    );
    child.stdin.on('error', () => {}); // The exit callback reports failure.
    child.stdin.end(data);
  });
}
export async function source(input: any): Promise<Omit<Project, 'revision' | 'id'>> {
  const { format, raw, title } = input;
  check(
    typeof raw === 'string' &&
      raw.length <= 12_000_000 &&
      typeof title === 'string' &&
      title.trim() &&
      title.length <= 200,
    'Check title and file size'
  );
  check(['txt', 'md', 'json', 'docx', 'epub', 'srt', 'vtt', 'ass'].includes(format), 'Unsupported source');
  const chapters: Project['chapters'] = [];
  const segments: Segment[] = [];
  const isTimed = ['srt', 'ass', 'vtt'].includes(format);
  let metadata: any = {};
  let gap = '';
  function line(value: string, heading = false, prefix = '') {
    check(typeof value === 'string', 'Expected text paragraphs');
    if (!value.trim() || /^(\*{3,}|-{3,}|_{3,})$/.test(value.trim())) {
      gap += value + '\n';
      return;
    }
    if (heading || !chapters.length) chapters.push({ title: heading ? value.trim() : '' });
    const s = segment(segments.length, value.trim(), chapters.length - 1);
    s.separator = gap;
    s.prefix = prefix;
    s.kind = heading ? 'heading' : 'paragraph';
    gap = '';
    segments.push(s);
  }
  if (isTimed) {
    chapters.push({ title });
    const cues = timed(raw);
    check(cues.length <= 50000, 'Too many cues');
    for (const cue of cues) segments.push(cue);
  } else if (format === 'txt' || format === 'md') {
    for (const row of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const match = row.match(/^(\s*#{1,6}\s+)(.+)$/);
      line(
        match ? match[2] : row,
        !!match || /^\s*(?:第[零一二三四五六七八九十百千万两〇\d]+[章回卷节部]|chapter\s+\d+)/i.test(row),
        match?.[1]
      );
    }
  } else {
    const content = ['epub', 'docx'].includes(format)
      ? (await epub(format === 'docx' ? 'docx' : 'read', Buffer.from(raw, 'base64'))).toString()
      : raw;
    let book: any;
    try {
      book = JSON.parse(content);
    } catch {
      check(false, 'Invalid JSON book');
    }
    check(Array.isArray(book?.chapters), 'Expected chapters array');
    if (book.metadata && typeof book.metadata === 'object') metadata = book.metadata;
    for (const c of book.chapters) {
      check(Array.isArray(c?.paragraphs) && typeof (c.title ?? '') === 'string', 'Invalid chapter');
      const before = segments.length;
      if (c.title?.trim()) line(c.title, true);
      else chapters.push({ title: '' });
      for (const value of c.paragraphs) {
        line(value);
        gap += '\n';
      }
      check(segments.length > before, 'Empty chapter');
    }
  }
  check(
    segments.length &&
      segments.length <= 50000 &&
      segments.every((s) => s.source.length <= 60000 && !s.source.includes('\uFFFD')),
    'Provide 1–50,000 UTF-8 segments, each at most 60,000 characters'
  );
  return {
    title: title.trim(),
    format,
    chapters,
    segments,
    metadata: { ...metadata, trailing: gap },
    knowledge: [],
    settings: {
      contentType: isTimed ? 'subtitle' : 'novel',
      style: isTimed ? 'subtitle' : 'literary',
      ...preferences(input.settings || {})
    }
  };
}
export async function release(p: Project, format: string, bilingual: boolean) {
  check(
    !p.archived &&
      p.segments.every((s) => s.stage === 'approved') &&
      quality(p).every((r) => !r.errors.length),
    'Approve all segments and resolve blocking errors first'
  );
  if (format === 'json') return Buffer.from(JSON.stringify(p, null, 2));
  if (['srt', 'vtt', 'ass', 'dubbing'].includes(format)) {
    check(
      p.segments.every((s) => s.startMs != null),
      'A timed source is required'
    );
    const cues = p.segments.map((s) => ({
      index: s.sourceId,
      startMs: s.startMs,
      endMs: s.endMs,
      text: s.source,
      humanApproved: true,
      translatedText: s.target,
      speakerId: settings(p, s).speaker,
      emotion: settings(p, s).emotion
    }));
    if (format === 'srt')
      return Buffer.from(
        verifyText(
          formatCuesToSrt(cues, { stableIds: true, bilingual }),
          format,
          cues.length,
          cues,
          bilingual
        )
      );
    return Buffer.from(createRelease(cues, format));
  }
  check(['txt', 'md', 'epub'].includes(format), 'Unknown export');
  const chapters = p.chapters.map(() => ({ title: '', paragraphs: [] as string[] }));
  const rows = p.segments.map((s) => {
    const ch = chapters[s.chapter];
    const heading = s.kind === 'heading';
    const value = (bilingual ? s.source + (heading ? ' / ' : '\n') : '') + s.target;
    if (heading) ch.title = value;
    else {
      if (s.separator?.trim()) ch.paragraphs.push('***');
      ch.paragraphs.push(value);
    }
    const prefix = format === 'md' && heading ? s.prefix || '## ' : '';
    return (s.separator || '') + prefix + value;
  });
  if (format === 'epub')
    return epub(
      'write',
      Buffer.from(JSON.stringify({ id: p.id, title: p.title, metadata: p.metadata, chapters }))
    );
  return Buffer.from(rows.join('\n') + (p.metadata?.trailing || ''));
}
