import { BadRequestException, Controller, Get, Query, Res } from '@nestjs/common';
import { TranslationService } from './translation.service';
import { sanitizeErrorMessage, validateJobId } from '../security/path-safety';

@Controller('api/tts')
export class TtsController {
  constructor(private readonly translationService: TranslationService) {}

  @Get()
  async synthesize(
    @Query('text') text: string,
    @Query('lang') lang = 'km',
    @Query('jobId') jobId?: string,
    @Query('cueIndex') cueIndex?: string,
    @Query('gender') gender?: string,
    @Query('f0') f0?: string,
    @Query('warmth') warmth?: string,
    @Query('presence') presence?: string,
    @Query('energy') energy?: string,
    @Query('engine') engine?: string,
    @Res() res?: any
  ) {
    const clean = (text || '').trim();
    if (!clean) {
      throw new BadRequestException('text query parameter is required');
    }
    if (clean.length > 2000) {
      throw new BadRequestException('text query parameter exceeds maximum length');
    }
    const safeJobId = jobId ? validateJobId(jobId) : undefined;
    try {
      const hasOverride = Boolean(gender || f0);
      const audioBuffer = await this.translationService.synthesizeTtsAudio(clean, lang || 'km', {
        jobId: safeJobId,
        cueIndex: cueIndex !== undefined && cueIndex !== '' ? Number(cueIndex) : undefined,
        engine: engine === 'voxcpm' ? 'voxcpm' : 'edge',
        profileOverride: hasOverride
          ? {
              gender: gender === 'female' ? 'female' : 'male',
              f0Hz: f0 ? Number(f0) : undefined,
              warmthDb: warmth ? Number(warmth) : undefined,
              presenceDb: presence ? Number(presence) : undefined,
              energyRatio: energy ? Number(energy) : undefined
            }
          : undefined
      });
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', audioBuffer.length);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.end(audioBuffer);
    } catch (err: any) {
      return res.status(502).json({ error: sanitizeErrorMessage(err, 'TTS synthesis failed') });
    }
  }
}
