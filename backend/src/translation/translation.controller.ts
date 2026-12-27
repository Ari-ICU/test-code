import {
  BadRequestException,
  Body, ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { readWaveform } from '../engine/waveform';
import { TranslationService } from './translation.service';
import {
  assertSafePath,
  getApprovedMediaRoots,
  getApprovedOutputRoots,
  makeOutputRef,
  makeUploadRef,
  OUTPUT_REF_PREFIX,
  sanitizeErrorMessage,
  sanitizeJobForClient,
  UPLOAD_REF_PREFIX,
  validateJobId
} from '../security/path-safety';
import { isDirectLoopbackRequest } from '../security/security.config';
import { streamMediaFileWithRange } from '../security/media-streamer';

function safeDecodeParam(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    throw new BadRequestException('Invalid URL encoding in query parameter');
  }
}

function throwUploadHttpException(err: any, fallbackMessage: string): never {
  if (typeof err?.getStatus === 'function') throw err;
  const statusCode = Number(err?.statusCode);
  if (Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599) {
    throw new HttpException(sanitizeErrorMessage(err, fallbackMessage), statusCode);
  }
  throw new BadRequestException(sanitizeErrorMessage(err, fallbackMessage));
}

function stripAbsolutePathsForRemote(result: any, isLocal: boolean): any {
  if (isLocal || !result || typeof result !== 'object') return result;
  const { outputDir: _od, filePath: _fp, srtPath: _sp, previewPath: _pp, ...rest } = result;
  return rest;
}

@Controller('api/jobs')
export class TranslationController {
  private readonly rootDir = path.resolve(__dirname, '..', '..', '..');

  constructor(private readonly translationService: TranslationService) {}

  @Get()
  listJobs() {
    return {
      jobs: this.translationService.getAllJobs().map((j: any) => sanitizeJobForClient(j)),
      languages: this.translationService.getLanguages()
    };
  }

  @Get('series')
  series() { return this.translationService.library.list(); }

  @Get('series/:id')
  seriesDetail(@Param('id') id: string) { return this.translationService.library.get(id); }

  @Post('series')
  editSeries(@Body() input: any) { return this.translationService.changeLibrary(input); }

  @Post(':jobId/cues/:cueId/deletion')
  editDeletion(@Param('jobId') job: string, @Param('cueId') cue: string, @Body() input: any) {
    return sanitizeJobForClient(this.translationService.editCueDeletion(
      validateJobId(job), Number(cue), input?.action, input?.version
    ));
  }

  @Post(':jobId/cues/:cueId/review')
  reviewCue(@Param('jobId') job: string, @Param('cueId') cue: string, @Body() input: any) {
    return this.translationService.reviewCue(validateJobId(job),Number(cue),input);
  }

  @Post('find-local')
  findLocal(@Req() req: any, @Body() body: { fileName: string; fileSize?: number }) {
    if (!isDirectLoopbackRequest(req)) {
      throw new ForbiddenException('Local filesystem discovery is only available from trusted local sessions');
    }
    const foundPath = this.translationService.findLocalFile(body?.fileName, body?.fileSize);
    return { foundPath };
  }

  @Post('find-existing-srt')
  findExistingSrt(@Req() req: any, @Body() body: { fileName: string; targetLanguage?: string }) {
    const result = this.translationService.findExistingOutputSrt(body?.fileName, body?.targetLanguage || 'km');
    if (!result?.found) return { found: false };
    const isLocal = isDirectLoopbackRequest(req);
    const srtRef = makeOutputRef(result.srtFileName);
    return {
      found: true,
      srtFileName: result.srtFileName,
      srtRef,
      srtPath: isLocal ? result.srtPath : srtRef,
      cueCount: result.cueCount,
      updatedAt: result.updatedAt
    };
  }

  @Post('upload-video-only')
  async uploadVideoOnly(@Req() req: any, @Query('fileName') rawFileName?: string) {
    try {
      const fileName = path.basename(safeDecodeParam(rawFileName, 'video.mp4'));
      const file = await this.translationService.streamUpload(req, fileName);
      const isLocal = isDirectLoopbackRequest(req);
      const uploadRef = makeUploadRef(file.path);
      return {
        ok: true,
        fileName: file.fileName || fileName,
        uploadRef,
        filePath: isLocal ? file.path : uploadRef
      };
    } catch (err: any) {
      throwUploadHttpException(err, 'Video upload failed');
    }
  }

  @Post('load-with-srt')
  loadWithSrt(
    @Req() req: any,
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
      const isLocal = isDirectLoopbackRequest(req);
      if (!isLocal) {
        if (body?.filePath && !String(body.filePath).startsWith(UPLOAD_REF_PREFIX)) {
          throw new ForbiddenException('Local filesystem paths are only allowed from trusted local sessions');
        }
        if (
          !body?.srtContent &&
          body?.srtPath &&
          !String(body.srtPath).startsWith(OUTPUT_REF_PREFIX) &&
          !String(body.srtPath).startsWith(UPLOAD_REF_PREFIX)
        ) {
          throw new ForbiddenException('Local subtitle paths are only allowed from trusted local sessions');
        }
      }
      if (body?.jobId) validateJobId(body.jobId);
      return this.translationService.loadJobWithExistingSrt(body || {});
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Failed to load SRT'));
    }
  }

  @Post('pick-folder')
  async pickFolder(@Req() req: any) {
    if (!isDirectLoopbackRequest(req)) {
      throw new ForbiddenException('Host folder picker is only available from local sessions');
    }
    try {
      return await this.translationService.pickOutputFolder();
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Could not open folder picker'));
    }
  }

  @Post('upload-stream')
  async uploadStream(@Req() req: any, @Query() query: any) {
    try {
      const fileName = path.basename(safeDecodeParam(query.fileName, 'video.mp4'));
      const targetLanguage = query.targetLanguage || 'km';
      const translationStyle = query.translationStyle || 'modern';
      const batchSize = Number(query.batchSize) || 25;
      const forceAudioMode = query.forceAudioMode === 'true';
      const autoMode = query.autoMode === undefined ? targetLanguage === 'km' : query.autoMode === 'true';
      const videoMode = query.videoMode || (forceAudioMode ? 'audio' : 'auto');
      const audioChunkDurationSec = Number(query.audioChunkDurationSec) || 150;
      const movieContext = safeDecodeParam(query.movieContext, '');
      const model = query.model || 'auto';

      const file = await this.translationService.streamUpload(req, fileName);
      const job = this.translationService.createAndStartJob({
        fileName,
        seriesId:query.seriesId, episodeId:query.episodeId,
        filePath: file.path,
        targetLanguage,
        translationStyle,
        movieContext,
        model,
        batchSize,
        videoMode,
        forceAudioMode,
        audioChunkDurationSec,
        autoMode
      });

      return {
        jobId: job.id,
        inputType: job.inputType,
        fileName: job.fileName,
        status: job.status
      };
    } catch (err: any) {
      throwUploadHttpException(err, 'Upload failed');
    }
  }

  @Post('local-path')
  startFromLocalPath(@Req() req: any, @Body() body: any) {
    if (!isDirectLoopbackRequest(req)) {
      throw new ForbiddenException('Local filesystem path processing is only available from trusted local sessions');
    }
    const {
      filePath,
      targetLanguage = 'km',
      translationStyle = 'modern',
      movieContext = '',
      batchSize = 25,
      videoMode,
      forceAudioMode = false,
      audioChunkDurationSec = 150,
      autoMode = targetLanguage === 'km',
      model = 'auto'
    } = body || {};

    const safeFilePath = assertSafePath(filePath, getApprovedMediaRoots(this.rootDir), {
      allowTilde: true,
      label: 'media file'
    });

    if (!fs.existsSync(safeFilePath) || !fs.statSync(safeFilePath).isFile()) {
      throw new BadRequestException('Requested media file was not found');
    }

    const fileName = path.basename(safeFilePath);
    const job = this.translationService.createAndStartJob({
      fileName,
      seriesId:body.seriesId, episodeId:body.episodeId,
      filePath: safeFilePath,
      targetLanguage,
      translationStyle,
      movieContext,
      model,
      batchSize: Number(batchSize) || 25,
      videoMode: videoMode || (forceAudioMode ? 'audio' : 'auto'),
      forceAudioMode: Boolean(forceAudioMode),
      audioChunkDurationSec: Number(audioChunkDurationSec) || 150,
      autoMode: Boolean(autoMode)
    });

    return {
      jobId: job.id,
      inputType: job.inputType,
      fileName: job.fileName,
      status: job.status
    };
  }

  @Get('batch-queue')
  getBatchQueue() {
    return this.translationService.getBatchQueueState();
  }

  @Post('batch-queue')
  startBatchQueue(@Req() req: any, @Body() body: any) {
    if (!isDirectLoopbackRequest(req)) {
      throw new ForbiddenException('Batch local path processing is only available from trusted local sessions');
    }
    const rawPaths = Array.isArray(body?.filePaths) ? body.filePaths : [];
    if (!rawPaths.length || rawPaths.length > 50) {
      throw new BadRequestException('Provide between 1 and 50 local media file paths');
    }
    const safePaths = rawPaths.map((fp: unknown) => {
      const safe = assertSafePath(String(fp || ''), getApprovedMediaRoots(this.rootDir), {
        allowTilde: true,
        label: 'media file'
      });
      if (!fs.existsSync(safe) || !fs.statSync(safe).isFile()) {
        throw new BadRequestException(`Media file not found: ${path.basename(safe)}`);
      }
      return safe;
    });
    const targetLanguage = body.targetLanguage || 'km';
    return this.translationService.enqueueEpisodeBatch({
      filePaths: safePaths,
      seriesId: body.seriesId,
      startEpisode: Number(body.startEpisode) || 1,
      targetLanguage,
      translationStyle: body.translationStyle || 'modern',
      movieContext: body.movieContext || '',
      model: body.model || 'auto',
      batchSize: Number(body.batchSize) || 25,
      videoMode: body.videoMode || (body.forceAudioMode ? 'audio' : 'auto'),
      forceAudioMode: Boolean(body.forceAudioMode),
      audioChunkDurationSec: Number(body.audioChunkDurationSec) || 150,
      autoMode: body.autoMode !== undefined ? Boolean(body.autoMode) : targetLanguage === 'km'
    });
  }

  @Post('batch-queue/cancel')
  cancelBatchQueue() {
    return this.translationService.cancelBatchQueue();
  }

  @Get('archives')
  archives() { return this.translationService.checkpoints.archives(); }

  @Post('archives/:id/restore')
  restoreArchive(@Param('id') id:string) {
    return this.translationService.restoreJob(validateJobId(id));
  }

  @Post('archives/:id/delete')
  deleteArchive(@Param('id') id:string, @Body() body:{confirmation:string}) {
    const safeId = validateJobId(id);
    if (this.translationService.getJob(safeId)) throw new ConflictException('Active job');
    this.translationService.checkpoints.deleteRecord(safeId,body?.confirmation);
    return {ok:true};
  }

  @Post('clear')
  clearAllJobs(@Body() body:{confirmation:string}) {
    if (body?.confirmation !== 'ARCHIVE ALL') throw new BadRequestException('Confirm archiving all jobs.');
    return this.translationService.clearJobs();
  }

  @Get('novel-voice-status')
  getNovelVoiceStatus() {
    return this.translationService.getNarratorVoiceStatus();
  }

  @Get(':jobId')
  getJob(@Param('jobId') jobId: string) {
    const safeId = validateJobId(jobId);
    const job = this.translationService.getJob(safeId);
    if (!job) throw new NotFoundException('Job not found');
    return {...sanitizeJobForClient(job), liveQuality: this.translationService.getJobLiveQuality(job)};
  }

  @Post(':jobId/cancel')
  cancelJob(@Param('jobId') jobId: string) {
    const safeId = validateJobId(jobId);
    const job = this.translationService.cancelJob(safeId);
    if (!job) throw new NotFoundException('Job not found');
    return { status: 'cancelled' };
  }

  @Post(':jobId/pause')
  pause(@Param('jobId') id: string) {
    const job = this.translationService.cancelJob(validateJobId(id), true);
    if (!job) throw new NotFoundException('Job not found');
    return {status:job.status};
  }

  @Post(':jobId/resume')
  resume(@Param('jobId') id: string) {
    return this.translationService.resumeJob(validateJobId(id));
  }

  @Post(':jobId/restart')
  restartJob(@Param('jobId') jobId: string, @Body() body?: any) {
    const safeId = validateJobId(jobId);
    const existing = this.translationService.getJob(safeId);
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
      autoMode = Boolean(existing.autoMode),
      model = existing.model || 'auto'
    } = body || {};

    const job = this.translationService.createAndStartJob({
      fileName: existing.fileName,
      seriesId:body?.seriesId ?? existing.seriesId, episodeId:body?.episodeId ?? existing.episodeId,
      filePath: existing.filePath,
      targetLanguage,
      translationStyle,
      movieContext,
      model,
      batchSize: Number(batchSize) || 25,
      videoMode: videoMode || (forceAudioMode ? 'audio' : 'auto'),
      forceAudioMode: Boolean(forceAudioMode),
      audioChunkDurationSec: Number(audioChunkDurationSec) || 150,
      autoMode: Boolean(autoMode)
    });

    return {
      jobId: job.id,
      inputType: job.inputType,
      fileName: job.fileName,
      status: job.status
    };
  }

  @Post(':jobId/update-cues')
  updateCues(
    @Param('jobId') jobId: string,
    @Body() body: { cues: any[]; revision?: number; version?:number }
  ) {
    const safeId = validateJobId(jobId);
    if (!body || !Array.isArray(body.cues)) {
      throw new BadRequestException('cues array is required');
    }
    if (body.version!==undefined && this.translationService.getJob(safeId)?.cuesVersion!==body.version)
      throw new ConflictException('Stale alignment proposal');
    const job = this.translationService.updateCues(safeId, body.cues, {
      revision: body.revision,
      actor: 'human',
      allowTimestampChanges: true
    });
    if (!job) throw new NotFoundException('Job not found');
    return {
      ok: true,
      stale: Boolean(job._staleUpdateIgnored),
      count: job.cues.length,
      revision: job.lastClientRevision ?? body.revision ?? null,
      cuesVersion: job.cuesVersion
    };
  }

  @Post(':jobId/duplicates')
  async duplicates(@Param('jobId') jobId:string,@Body() body:any) {
    return this.translationService.reviewDuplicates(validateJobId(jobId),body);
  }

  @Post(':jobId/sync-gap')
  async resolveGap(@Param('jobId') jobId:string, @Body() body:any) {
    return this.translationService.resolveSpeechGap(validateJobId(jobId),body);
  }

  @Post(':jobId/align-voice')
  async alignVoice(@Param('jobId') jobId: string, @Body() body?: { force?: boolean }) {
    return this.translationService.alignJobWithVoice(validateJobId(jobId), Boolean(body?.force));
  }

  @Post(':jobId/clone-voices')
  async cloneVoices(@Param('jobId') jobId: string) {
    return this.translationService.profileJobCharacterVoices(validateJobId(jobId));
  }

  @Post(':jobId/quality-check')
  qualityCheck(@Param('jobId') jobId: string, @Body() body?: { autoFix?: boolean; version?:number }) {
    return this.translationService.runJobQualityCheck(validateJobId(jobId), Boolean(body?.autoFix),body?.version);
  }

  @Post(':jobId/polish-translation')
  async polishTranslation(
    @Param('jobId') jobId: string,
    @Body() body?: { translationStyle?: string; model?: string }
  ) {
    return this.translationService.polishJobTranslation(
      validateJobId(jobId),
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
    const safeId = validateJobId(jobId);
    if (!body?.text) throw new BadRequestException('Text is required');
    const job = this.translationService.getJob(safeId);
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

  @Post('novel-youtube-meta')
  async fetchNovelYoutubeMeta(@Body() body: { url?: string }) {
    const rawUrl = String(body?.url || '').trim();
    if (!rawUrl) throw new BadRequestException('YouTube URL is required');
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new BadRequestException('Invalid URL format');
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'youtube.com' && host !== 'm.youtube.com' && host !== 'youtu.be') {
      throw new BadRequestException('Only youtube.com or youtu.be URLs are supported');
    }
    try {
      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(rawUrl)}&format=json`;
      const res = await fetch(oembedUrl, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new BadRequestException(`Could not fetch YouTube metadata (HTTP ${res.status})`);
      const data: any = await res.json();
      const title = String(data?.title || '').trim();
      const epMatch = title.match(/(?:EP|Episode|第)\s*0*(\d{1,4})/i);
      const isPreview = /preview|trailer|\bPV\b|预告|搶先看|抢先看/i.test(title);
      const chapter = epMatch
        ? `EP ${epMatch[1]}${isPreview ? ' Preview' : ''}`
        : isPreview
        ? 'Latest Preview'
        : 'Latest Episode';
      const cleanedTitle = title
        .replace(/\[[^\]]*\]|【[^】]*】/g, ' ')
        .replace(/(?:EP|Episode|第)\s*0*\d{1,4}\s*[集话話]?/gi, ' ')
        .replace(/\b(?:preview|trailer|pv|eng\s*sub|multi\s*sub|4k|1080p|hd|full|donghua|anime)\b/gi, ' ')
        .replace(/[|｜/\-–—]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return {
        ok: true,
        rawTitle: title,
        authorName: String(data?.author_name || '').trim(),
        thumbnailUrl: String(data?.thumbnail_url || '').trim(),
        novelTitle: cleanedTitle || title,
        chapter,
        contentType: isPreview ? 'preview' : 'episode'
      };
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Failed to fetch YouTube metadata'));
    }
  }

  @Post('novel-upload-voice')
  async uploadNovelVoice(
    @Req() req: any,
    @Query('fileName') rawFileName?: string,
    @Query('refText') rawRefText?: string,
    @Query('label') rawLabel?: string
  ) {
    try {
      const fileName = path.basename(safeDecodeParam(rawFileName, 'narrator.wav'));
      const refText = rawRefText ? safeDecodeParam(rawRefText, '') : '';
      const label = rawLabel ? safeDecodeParam(rawLabel, '') : '';
      const file = await this.translationService.streamUpload(req, fileName);
      try {
        return this.translationService.saveNarratorVoice(file.path, fileName, refText, label);
      } finally {
        try {
          if (file?.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
        } catch (_) {}
      }
    } catch (err: any) {
      throwUploadHttpException(err, 'Narrator voice upload failed');
    }
  }

  @Post('novel-voice/select')
  selectNovelVoice(@Body() body: { id?: string }) {
    if (!body?.id) throw new BadRequestException('Voice profile id is required');
    try {
      return this.translationService.selectNarratorVoice(String(body.id));
    } catch (err: any) {
      throw new BadRequestException(sanitizeErrorMessage(err, 'Could not select narrator voice profile'));
    }
  }

  @Delete('novel-voice')
  deleteNovelVoice(@Query('id') id?: string) {
    return this.translationService.removeNarratorVoice(id ? String(id) : undefined);
  }

  @Post('novel-upload-bgm')
  async uploadNovelBgm(@Req() req: any, @Query('fileName') rawFileName?: string) {
    try {
      const fileName = path.basename(safeDecodeParam(rawFileName, 'bgm.mp3'));
      const file = await this.translationService.streamUpload(req, fileName);
      const isLocal = isDirectLoopbackRequest(req);
      const uploadRef = makeUploadRef(file.path);
      return {
        ok: true,
        fileName: file.fileName || fileName,
        uploadRef,
        bgmPath: isLocal ? file.path : uploadRef
      };
    } catch (err: any) {
      throwUploadHttpException(err, 'BGM upload failed');
    }
  }

  @Post('novel-upload-preview')
  async uploadNovelPreview(@Req() req: any, @Query('fileName') rawFileName?: string) {
    try {
      const fileName = path.basename(safeDecodeParam(rawFileName, 'preview.mp4'));
      const file = await this.translationService.streamUpload(req, fileName);
      const isLocal = isDirectLoopbackRequest(req);
      const uploadRef = makeUploadRef(file.path);
      return {
        ok: true,
        fileName: file.fileName || fileName,
        uploadRef,
        previewPath: isLocal ? file.path : uploadRef
      };
    } catch (err: any) {
      throwUploadHttpException(err, 'Preview upload failed');
    }
  }

  @Post('novel-chapter')
  async generateNovelChapter(
    @Req() req: any,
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
      if (
        body?.previewPath &&
        !isDirectLoopbackRequest(req) &&
        !String(body.previewPath).startsWith(UPLOAD_REF_PREFIX)
      ) {
        throw new ForbiddenException('Local preview paths are only allowed from trusted local sessions');
      }
      return await this.translationService.generateNovelChapterRecap(body);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Failed to generate novel chapter recap'));
    }
  }

  @Post('novel-export-video')
  async exportNovelVideo(
    @Req() req: any,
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
      narratorStyle?: string;
      narrationTempo?: number;
      voiceEngine?: 'edge' | 'voxcpm';
      bgmPath?: string;
      bgmVolume?: number;
      partCount?: number;
      outputDir?: string;
    }
  ) {
    try {
      const isLocal = isDirectLoopbackRequest(req);
      if (!body?.previewPath) throw new BadRequestException('Please upload a Preview Donghua video first');
      if (!isLocal && !String(body.previewPath).startsWith(UPLOAD_REF_PREFIX)) {
        throw new ForbiddenException('Local preview paths are only allowed from trusted local sessions');
      }
      if (body?.bgmPath && !isLocal && !String(body.bgmPath).startsWith(UPLOAD_REF_PREFIX)) {
        throw new ForbiddenException('Local BGM paths are only allowed from trusted local sessions');
      }
      if (!isLocal && body?.outputDir) {
        throw new ForbiddenException('Custom host output directories are only allowed from trusted local sessions');
      }
      if (!Array.isArray(body?.narrationScript) || body.narrationScript.length === 0) {
        throw new BadRequestException('Narration script is empty');
      }
      const res = await this.translationService.exportNovelVideo(body);
      return stripAbsolutePathsForRemote(res, isLocal);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Novel video export failed'));
    }
  }

  @Post('novel-export-audio')
  async exportNovelAudio(
    @Req() req: any,
    @Body()
    body: {
      narrationScript: Array<{ part?: string; text: string }>;
      novelTitle?: string;
      chapterLabel?: string;
      voiceGender?: 'male' | 'female';
      narratorStyle?: string;
      narrationTempo?: number;
      voiceEngine?: 'edge' | 'voxcpm';
      partCount?: number;
      playbackOnly?: boolean;
      outputDir?: string;
    }
  ) {
    try {
      const isLocal = isDirectLoopbackRequest(req);
      if (!isLocal && body?.outputDir) {
        throw new ForbiddenException('Custom host output directories are only allowed from trusted local sessions');
      }
      if (!Array.isArray(body?.narrationScript) || body.narrationScript.length === 0) {
        throw new BadRequestException('Narration script is empty');
      }
      const res = await this.translationService.exportNovelAudio(body);
      return stripAbsolutePathsForRemote(res, isLocal);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Novel MP3 export failed'));
    }
  }

  @Post(':jobId/mux-video')
  async muxVideo(
    @Param('jobId') jobId: string,
    @Body() body?: { format?: 'mkv' | 'mp4'; burnSubtitles?: boolean; bilingual?: boolean; voiceover?: boolean; coverHardsubs?: boolean; captionStyle?: string; async?: boolean }
  ) {
    try {
      const safeId = validateJobId(jobId);
      const format = body?.format === 'mkv' ? 'mkv' : 'mp4';
      return await this.translationService.muxVideo(safeId, format, {
        burnSubtitles: body?.burnSubtitles,
        bilingual: body?.bilingual,
        voiceover: body?.voiceover,
        coverHardsubs: body?.coverHardsubs,
        captionStyle: body?.captionStyle,
        async: Boolean(body?.async)
      });
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Video export failed'));
    }
  }

  @Post(':jobId/export-reel')
  async exportReel(
    @Req() req: any,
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
      const isLocal = isDirectLoopbackRequest(req);
      if (!isLocal && body?.outputDir) {
        throw new ForbiddenException('Custom host output directories are only allowed from trusted local sessions');
      }
      const res = await this.translationService.exportReel(validateJobId(jobId), body || {});
      return stripAbsolutePathsForRemote(res, isLocal);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Reel export failed'));
    }
  }

  @Post(':jobId/export-parts')
  async exportEpisodeParts(
    @Req() req: any,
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
      const isLocal = isDirectLoopbackRequest(req);
      if (!isLocal && body?.outputDir) {
        throw new ForbiddenException('Custom host output directories are only allowed from trusted local sessions');
      }
      const res = await this.translationService.exportEpisodeParts(validateJobId(jobId), body || {});
      return stripAbsolutePathsForRemote(res, isLocal);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Episode split export failed'));
    }
  }

  @Post(':jobId/suggest-reels')
  async suggestReels(@Param('jobId') jobId: string, @Body() body?: { model?: string }) {
    try {
      return await this.translationService.suggestReels(validateJobId(jobId), body?.model);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'Reel suggestion failed'));
    }
  }

  @Get(':jobId/release/:format')
  release(@Param('jobId') job:string,@Param('format') format:string,@Res() res:any) {
    const content = this.translationService.release(validateJobId(job),format);
    res.setHeader('Content-Disposition',`attachment; filename="subtitles.${format}"`);
    return res.type(format==='json'?'application/json':format==='vtt'?'text/vtt':'text/plain').send(content);
  }

  @Get(':jobId/export-srt')
  exportSrt(
    @Param('jobId') jobId: string,
    @Query('mode') mode: string | undefined,
    @Query('bilingual') bilingual: string | undefined,
    @Res() res: any
  ) {
    try {
      const safeId = validateJobId(jobId);
      const exportMode = mode === 'final' ? 'final' : 'draft';
      const result = this.translationService.exportSrt(safeId, {
        mode: exportMode,
        bilingual: bilingual === 'true'
      });
      res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
      res.attachment(path.basename(result.fileName));
      res.setHeader('X-SRT-Output-Mode', result.mode);
      res.setHeader('X-SRT-Approval-Status', result.approved ? 'approved' : 'draft');
      return res.status(200).send(result.content);
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new BadRequestException(sanitizeErrorMessage(err, 'SRT export failed'));
    }
  }

  @Get(':jobId/download-video')
  downloadMuxedVideo(@Param('jobId') jobId: string, @Query('key') key: string | undefined, @Res() res: any) {
    const safeId = validateJobId(jobId);
    const fileInfo = this.translationService.getMuxedVideoDownload(safeId, key);
    if (!fileInfo || !fs.existsSync(fileInfo.filePath)) {
      throw new NotFoundException('Exported subtitled video file not found. Please export the video first.');
    }
    const safeFilePath = assertSafePath(fileInfo.filePath, getApprovedOutputRoots(this.rootDir), {
      label: 'download file'
    });
    return res.download(safeFilePath, path.basename(fileInfo.fileName));
  }

  @Get(':jobId/sfx-audio')
  async streamSfxAudio(@Param('jobId') jobId: string, @Req() req: any, @Res() res: any) {
    const safeId = validateJobId(jobId);
    const job = this.translationService.getJob(safeId);
    if (!job || job.inputType !== 'video' || !job.filePath || !fs.existsSync(job.filePath)) {
      return res.status(404).json({ error: 'Video job not found' });
    }
    try {
      const sfxPath = await this.translationService.ensureSfxTrack(safeId);
      if (!sfxPath || !fs.existsSync(sfxPath)) {
        return res.status(404).json({ error: 'Sound effects audio unavailable for this video' });
      }
      const safeSfxPath = assertSafePath(sfxPath, getApprovedMediaRoots(this.rootDir), {
        label: 'SFX audio'
      });
      return await streamMediaFileWithRange(req, res, safeSfxPath, 'audio/mp4');
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') {
        return res.status(err.getStatus()).json({ error: sanitizeErrorMessage(err, 'Access denied') });
      }
      return res.status(500).json({ error: 'Failed to prepare SFX audio track' });
    }
  }

  private readonly waveforms = new WeakMap<object, Promise<number[]>>();

  @Get(':jobId/waveform')
  async waveform(@Param('jobId') jobId: string) {
    const job = this.translationService.getJob(validateJobId(jobId));
    if (job?.inputType !== 'video' || !job.filePath) throw new NotFoundException('Video unavailable');
    const video = assertSafePath(job.filePath, getApprovedMediaRoots(this.rootDir), {label:'video file'});
    let task = this.waveforms.get(job);
    if (!task) {
      task = readWaveform(video).catch(() => {
        this.waveforms.delete(job);
        throw new BadRequestException('Could not read source audio');
      });
      this.waveforms.set(job,task);
    }
    return task;
  }

  private readingSelection = false;

  @Post('read-selection')
  async readSelection(@Body() body: {strips?:string[]}) {
    const strips = body?.strips;
    if (!Array.isArray(strips) || !strips.length || strips.length > 3 ||
        strips.some(s => typeof s !== 'string' || s.length !== 61440 || /[^A-Za-z0-9+/]/.test(s)))
      throw new BadRequestException('Invalid text selection');
    if (this.readingSelection) throw new ConflictException('OCR busy');
    this.readingSelection = true;
    try {
      const bin = require('../engine/hardsubAligner').ensureHardsubOcrBinary();
      if (!bin) throw new Error();
      return await require('../engine/selectedText').readSelection(strips,bin);
    } catch {
      throw new BadRequestException('Local OCR unavailable');
    } finally { this.readingSelection = false; }
  }

  @Get(':jobId/study-cards')
  async studyCards(@Param('jobId') jobId: string) {
    const job = this.translationService.getJob(validateJobId(jobId));
    if (job?.inputType !== 'video' || !job.filePath) throw new NotFoundException('Video unavailable');
    const video = assertSafePath(job.filePath, getApprovedMediaRoots(this.rootDir), { label: 'video file' });
    return require('../engine/titleCards').titleCards(video);
  }

  @Get(':jobId/video-stream')
  async streamVideo(@Param('jobId') jobId: string, @Req() req: any, @Res() res: any) {
    const safeId = validateJobId(jobId);
    const job = this.translationService.getJob(safeId);
    if (!job || !job.filePath || !fs.existsSync(job.filePath)) {
      return res.status(404).json({ error: 'Video file not found' });
    }

    const safeVideoPath = assertSafePath(job.filePath, getApprovedMediaRoots(this.rootDir), {
      label: 'video file'
    });
    const ext = path.extname(safeVideoPath).toLowerCase();
    const contentType =
      ext === '.webm'
        ? 'video/webm'
        : ext === '.mkv'
        ? 'video/x-matroska'
        : 'video/mp4';

    return await streamMediaFileWithRange(req, res, safeVideoPath, contentType);
  }
}

