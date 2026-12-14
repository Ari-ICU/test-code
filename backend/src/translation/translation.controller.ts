import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { TranslationService } from './translation.service';

@Controller('api/jobs')
export class TranslationController {
  constructor(private readonly translationService: TranslationService) {}

  @Get()
  listJobs() {
    return {
      jobs: this.translationService.getAllJobs(),
      languages: this.translationService.getLanguages()
    };
  }

  @Post('find-local')
  findLocal(@Body() body: { fileName: string; fileSize?: number }) {
    const foundPath = this.translationService.findLocalFile(body?.fileName, body?.fileSize);
    return { foundPath };
  }

  @Post('find-existing-srt')
  findExistingSrt(@Body() body: { fileName: string; targetLanguage?: string }) {
    return this.translationService.findExistingOutputSrt(body?.fileName, body?.targetLanguage || 'km');
  }

  @Post('upload-video-only')
  async uploadVideoOnly(@Req() req: any, @Query('fileName') rawFileName?: string) {
    try {
      const fileName = decodeURIComponent(rawFileName || 'video.mp4');
      const file = await this.translationService.streamUpload(req, fileName);
      return {
        ok: true,
        fileName: file.fileName,
        filePath: file.path
      };
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('load-with-srt')
  loadWithSrt(
    @Body()
    body: {
      jobId?: string;
      filePath?: string;
      fileName?: string;
      srtPath?: string;
      srtContent?: string;
      targetLanguage?: string;
      translationStyle?: string;
    }
  ) {
    try {
      return this.translationService.loadJobWithExistingSrt(body || {});
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(err.message);
    }
  }

  @Post('pick-folder')
  async pickFolder() {
    try {
      return await this.translationService.pickOutputFolder();
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('upload-stream')
  async uploadStream(@Req() req: any, @Query() query: any) {
    const fileName = decodeURIComponent(query.fileName || 'video.mp4');
    const targetLanguage = query.targetLanguage || 'km';
    const translationStyle = query.translationStyle || 'modern';
    const batchSize = Number(query.batchSize) || 25;
    const forceAudioMode = query.forceAudioMode === 'true';
    const videoMode = query.videoMode || (forceAudioMode ? 'audio' : 'auto');
    const audioChunkDurationSec = Number(query.audioChunkDurationSec) || 150;
    const movieContext = decodeURIComponent(query.movieContext || '');
    const model = query.model || 'gemini-2.5-flash';

    
    const file = await this.translationService.streamUpload(req, fileName);
    const job = this.translationService.createAndStartJob({
      fileName,
      filePath: file.path,
      targetLanguage,
      translationStyle,
      movieContext,
      model,
      batchSize,
      videoMode,
      forceAudioMode,
      audioChunkDurationSec
    });

    return {
      jobId: job.id,
      inputType: job.inputType,
      fileName: job.fileName,
      status: job.status
    };
  }

  @Post('local-path')
  startFromLocalPath(@Body() body: any) {
    const {
      filePath,
      targetLanguage = 'km',
      translationStyle = 'modern',
      movieContext = '',
      batchSize = 25,
      videoMode,
      forceAudioMode = false,
      audioChunkDurationSec = 150,
      model = 'gemini-2.5-flash'
    } = body || {};

    if (!filePath || !fs.existsSync(filePath)) {
      throw new BadRequestException(`File not found on disk: ${filePath}`);
    }

    const fileName = path.basename(filePath);
    const job = this.translationService.createAndStartJob({
      fileName,
      filePath,
      targetLanguage,
      translationStyle,
      movieContext,
      model,
      batchSize: Number(batchSize) || 25,
      videoMode: videoMode || (forceAudioMode ? 'audio' : 'auto'),
      forceAudioMode: Boolean(forceAudioMode),
      audioChunkDurationSec: Number(audioChunkDurationSec) || 150
    });

    return {
      jobId: job.id,
      inputType: job.inputType,
      fileName: job.fileName,
      status: job.status
    };
  }

  @Post('clear')
  clearAllJobs() {
    return this.translationService.clearJobs();
  }

  @Get(':jobId')
  getJob(@Param('jobId') jobId: string) {
    const job = this.translationService.getJob(jobId);
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  @Post(':jobId/cancel')
  cancelJob(@Param('jobId') jobId: string) {
    const job = this.translationService.cancelJob(jobId);
    if (!job) throw new NotFoundException('Job not found');
    return { status: 'cancelled' };
  }

  @Post(':jobId/restart')
  restartJob(@Param('jobId') jobId: string, @Body() body?: any) {
    const existing = this.translationService.getJob(jobId);
    if (!existing) {
      throw new NotFoundException('Job not found');
    }
    if (!existing.filePath || !fs.existsSync(existing.filePath)) {
      throw new BadRequestException('Source file is no longer on disk. Please select or drop the file again.');
    }

    const {
      targetLanguage = existing.targetLanguage || 'km',
      translationStyle = existing.translationStyle || 'modern',
      movieContext = existing.movieContext || '',
      batchSize = existing.batchSize || 25,
      videoMode = existing.videoMode || 'auto',
      forceAudioMode = false,
      audioChunkDurationSec = existing.audioChunkDurationSec || 150,
      model = existing.model || 'gemini-2.5-flash'
    } = body || {};

    const job = this.translationService.createAndStartJob({
      fileName: existing.fileName,
      filePath: existing.filePath,
      targetLanguage,
      translationStyle,
      movieContext,
      model,
      batchSize: Number(batchSize) || 25,
      videoMode: videoMode || (forceAudioMode ? 'audio' : 'auto'),
      forceAudioMode: Boolean(forceAudioMode),
      audioChunkDurationSec: Number(audioChunkDurationSec) || 150
    });

    return {
      jobId: job.id,
      inputType: job.inputType,
      fileName: job.fileName,
      status: job.status
    };
  }

  @Post(':jobId/update-cues')
  updateCues(@Param('jobId') jobId: string, @Body() body: { cues: any[] }) {
    const job = this.translationService.updateCues(jobId, body?.cues || []);
    if (!job) throw new NotFoundException('Job not found');
    return { ok: true, count: job.cues.length };
  }

  @Post(':jobId/align-voice')
  async alignVoice(@Param('jobId') jobId: string, @Body() body?: { force?: boolean }) {
    return this.translationService.alignJobWithVoice(jobId, Boolean(body?.force));
  }

  @Post(':jobId/clone-voices')
  async cloneVoices(@Param('jobId') jobId: string) {
    return this.translationService.profileJobCharacterVoices(jobId);
  }

  @Post(':jobId/quality-check')
  qualityCheck(@Param('jobId') jobId: string, @Body() body?: { autoFix?: boolean }) {
    return this.translationService.runJobQualityCheck(jobId, Boolean(body?.autoFix));
  }

  @Post(':jobId/polish-translation')
  async polishTranslation(
    @Param('jobId') jobId: string,
    @Body() body?: { translationStyle?: string; model?: string }
  ) {
    return this.translationService.polishJobTranslation(
      jobId,
      body?.translationStyle || 'modern',
      body?.model
    );
  }

  @Post(':jobId/retranslate-cue')
  async retranslateCue(
    @Param('jobId') jobId: string,
    @Body()
    body: {
      text: string;
      currentTranslation?: string;
      previousLines?: string[];
      nextLines?: string[];
      translationStyle?: string;
      targetLanguage?: string;
      movieContext?: string;
      model?: string;
    }
  ) {
    if (!body?.text) throw new BadRequestException('Text is required');
    const job = this.translationService.getJob(jobId);
    return await this.translationService.retranslateSingleText({
      text: body.text,
      currentTranslation: body.currentTranslation,
      previousLines: body.previousLines,
      nextLines: body.nextLines,
      translationStyle: body.translationStyle || job?.translationStyle,
      targetLanguage: body.targetLanguage || job?.targetLanguage,
      movieContext: body.movieContext || job?.movieContext,
      model: body.model || job?.model
    });
  }

  @Post('retranslate-text')
  async retranslateText(
    @Body()
    body: {
      text: string;
      currentTranslation?: string;
      previousLines?: string[];
      nextLines?: string[];
      translationStyle?: string;
      targetLanguage?: string;
      movieContext?: string;
      model?: string;
    }
  ) {
    if (!body?.text) throw new BadRequestException('Text is required');
    return await this.translationService.retranslateSingleText({
      text: body.text,
      currentTranslation: body.currentTranslation,
      previousLines: body.previousLines,
      nextLines: body.nextLines,
      translationStyle: body.translationStyle,
      targetLanguage: body.targetLanguage,
      movieContext: body.movieContext,
      model: body.model
    });
  }

  @Post('novel-upload-preview')
  async uploadNovelPreview(@Req() req: any, @Query('fileName') rawFileName?: string) {
    try {
      const fileName = decodeURIComponent(rawFileName || 'preview.mp4');
      const file = await this.translationService.streamUpload(req, fileName);
      return {
        ok: true,
        fileName: file.fileName,
        previewPath: file.path
      };
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('novel-chapter')
  async generateNovelChapter(
    @Body()
    body: {
      novelTitle: string;
      chapter: string;
      contentType?: 'episode' | 'preview' | 'novel_chapter';
      recapStyle?: 'reel' | 'full' | 'breakdown' | 'qa_story';
      viewerQuestion?: string;
      rawText?: string;
      previewPath?: string;
      model?: string;
    }
  ) {
    try {
      if (!body?.novelTitle) throw new BadRequestException('Novel title is required');
      return await this.translationService.generateNovelChapterRecap(body);
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('novel-export-video')
  async exportNovelVideo(
    @Body()
    body: {
      previewPath: string;
      narrationScript: Array<{ part?: string; text: string }>;
      novelTitle?: string;
      chapterLabel?: string;
      hookTitle?: string;
      badge?: string;
      subtitle?: string;
      cta?: string;
      aspect?: '9:16' | '16:9';
      videoLayoutStyle?: 'clean_black' | 'reel_overlay';
      questionCardAuthor?: string;
      questionCardText?: string;
      videoSyncMode?: 'smart' | 'slowmo' | 'loop';
      voiceGender?: 'male' | 'female';
      voiceEngine?: 'edge' | 'voxcpm';
      partCount?: number;
      outputDir?: string;
    }
  ) {
    try {
      if (!body?.previewPath) throw new BadRequestException('Please upload a Preview Donghua video first');
      if (!Array.isArray(body?.narrationScript) || body.narrationScript.length === 0) {
        throw new BadRequestException('Narration script is empty');
      }
      return await this.translationService.exportNovelVideo(body);
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post(':jobId/mux-video')
  async muxVideo(
    @Param('jobId') jobId: string,
    @Body() body?: { format?: 'mkv' | 'mp4'; burnSubtitles?: boolean; bilingual?: boolean; voiceover?: boolean; coverHardsubs?: boolean; async?: boolean }
  ) {
    try {
      const format = body?.format === 'mkv' ? 'mkv' : 'mp4';
      return await this.translationService.muxVideo(jobId, format, {
        burnSubtitles: body?.burnSubtitles,
        bilingual: body?.bilingual,
        voiceover: body?.voiceover,
        coverHardsubs: body?.coverHardsubs,
        async: Boolean(body?.async)
      });
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post(':jobId/export-reel')
  async exportReel(
    @Param('jobId') jobId: string,
    @Body()
    body?: {
      startTime?: string | number;
      durationSec?: number;
      badge?: string;
      title?: string;
      subtitle?: string;
      cta?: string;
      pageName?: string;
      voiceover?: boolean;
      outputDir?: string;
    }
  ) {
    try {
      return await this.translationService.exportReel(jobId, body || {});
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post(':jobId/export-parts')
  async exportEpisodeParts(
    @Param('jobId') jobId: string,
    @Body()
    body?: {
      partCount?: number;
      aspect?: '9:16' | '16:9';
      badge?: string;
      title?: string;
      subtitle?: string;
      cta?: string;
      pageName?: string;
      voiceover?: boolean;
      outputDir?: string;
    }
  ) {
    try {
      return await this.translationService.exportEpisodeParts(jobId, body || {});
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Post(':jobId/suggest-reels')
  async suggestReels(@Param('jobId') jobId: string, @Body() body?: { model?: string }) {
    try {
      return await this.translationService.suggestReels(jobId, body?.model);
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
  }

  @Get(':jobId/download-video')
  downloadMuxedVideo(@Param('jobId') jobId: string, @Query('key') key: string | undefined, @Res() res: any) {
    const fileInfo = this.translationService.getMuxedVideoDownload(jobId, key);
    if (!fileInfo || !fs.existsSync(fileInfo.filePath)) {
      throw new NotFoundException('Exported subtitled video file not found. Please export the video first.');
    }
    return res.download(fileInfo.filePath, fileInfo.fileName);
  }

  @Get(':jobId/sfx-audio')
  async streamSfxAudio(@Param('jobId') jobId: string, @Req() req: any, @Res() res: any) {
    const job = this.translationService.getJob(jobId);
    if (!job || job.inputType !== 'video' || !fs.existsSync(job.filePath)) {
      return res.status(404).json({ error: 'Video job not found' });
    }
    try {
      const sfxPath = await this.translationService.ensureSfxTrack(jobId);
      if (!sfxPath || !fs.existsSync(sfxPath)) {
        return res.status(404).json({ error: 'Sound effects audio unavailable for this video' });
      }
      return this.streamFileWithRange(req, res, sfxPath, 'audio/mp4');
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to prepare SFX audio track' });
    }
  }

  @Get(':jobId/video-stream')
  streamVideo(@Param('jobId') jobId: string, @Req() req: any, @Res() res: any) {
    const job = this.translationService.getJob(jobId);
    if (!job || !fs.existsSync(job.filePath)) {
      return res.status(404).json({ error: 'Video file not found' });
    }

    const ext = path.extname(job.filePath).toLowerCase();
    const contentType =
      ext === '.webm'
        ? 'video/webm'
        : ext === '.mkv'
        ? 'video/x-matroska'
        : 'video/mp4';

    return this.streamFileWithRange(req, res, job.filePath, contentType);
  }

  private streamFileWithRange(req: any, res: any, filePath: string, contentType: string) {
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const rawEnd = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const end = Math.min(rawEnd, fileSize - 1);
      if (isNaN(start) || start < 0 || start >= fileSize || end < start) {
        res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        return res.end();
      }
      const chunkSize = end - start + 1;

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*'
      });
      return fs.createReadStream(filePath, { start, end }).pipe(res);
    }

    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*'
    });
    return fs.createReadStream(filePath).pipe(res);
  }
}

