import { BadRequestException, Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import { TranslationService } from './translation.service';
import { sanitizeErrorMessage, validateJobId } from '../security/path-safety';

export interface TtsSynthesisRequestBody {
  text: string;
  lang?: string;
  jobId?: string;
  cueIndex?: number | string;
  gender?: string;
  f0?: number | string;
  warmth?: number | string;
  presence?: number | string;
  energy?: number | string;
  engine?: string;
  narratorStyle?: string;
  recapPreview?: boolean;
  narrationTempo?: number;
}

const MAX_TTS_TEXT_LENGTH = 2000;
const ALLOWED_LANG_RE = /^[a-zA-Z]{2,5}(?:-[a-zA-Z0-9]{2,8})?$/;

function parseOptionalFiniteNumber(raw: unknown, label: string): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) {
    throw new BadRequestException(`${label} must be a finite number`);
  }
  return n;
}

@Controller('api/tts')
export class TtsController {
  constructor(private readonly translationService: TranslationService) {}

  private async handleSynthesis(params: TtsSynthesisRequestBody, res: any, isDeprecatedGet = false) {
    if (typeof params?.text !== 'string') {
      throw new BadRequestException('text must be a string');
    }
    const clean = params.text.trim();
    if (!clean) {
      throw new BadRequestException('text is required');
    }
    if (clean.length > MAX_TTS_TEXT_LENGTH) {
      throw new BadRequestException(`text exceeds maximum length (${MAX_TTS_TEXT_LENGTH} characters)`);
    }

    const lang = params.lang === undefined || params.lang === '' ? 'km' : String(params.lang).trim();
    if (!ALLOWED_LANG_RE.test(lang)) {
      throw new BadRequestException('Invalid lang format');
    }

    const safeJobId = params.jobId ? validateJobId(String(params.jobId)) : undefined;
    const cueIndex = parseOptionalFiniteNumber(params.cueIndex, 'cueIndex');
    const f0Hz = parseOptionalFiniteNumber(params.f0, 'f0');
    const warmthDb = parseOptionalFiniteNumber(params.warmth, 'warmth');
    const presenceDb = parseOptionalFiniteNumber(params.presence, 'presence');
    const energyRatio = parseOptionalFiniteNumber(params.energy, 'energy');

    if (params.gender !== undefined && params.gender !== '' && params.gender !== 'male' && params.gender !== 'female') {
      throw new BadRequestException('gender must be "male" or "female"');
    }
    if (params.engine !== undefined && params.engine !== '' && params.engine !== 'edge' && params.engine !== 'voxcpm') {
      throw new BadRequestException('engine must be "edge" or "voxcpm"');
    }

    try {
      const hasOverride = Boolean(params.gender || f0Hz !== undefined);
      const ttsMeta: { actualEngine?: 'voxcpm' | 'edge'; usedFallback?: boolean; fallbackReason?: string } = {};
      const audioBuffer = params.recapPreview === true && lang === 'km'
        ? await this.translationService.previewNovelNarration(clean, { ...params, metaOut: ttsMeta })
        : await this.translationService.synthesizeTtsAudio(clean, lang, {
            jobId: safeJobId,
            cueIndex,
            engine: params.engine === 'voxcpm' ? 'voxcpm' : 'edge',
            narratorStyle: params.narratorStyle,
            profileOverride: hasOverride
              ? {
                  gender: params.gender === 'female' ? 'female' : 'male',
                  f0Hz,
                  warmthDb,
                  presenceDb,
                  energyRatio
                }
              : undefined,
            metaOut: ttsMeta
          });
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', audioBuffer.length);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', params.recapPreview === true ? 'no-store' : 'private, max-age=86400');
      res.setHeader('X-TTS-Engine', ttsMeta.actualEngine || (params.engine === 'voxcpm' ? 'voxcpm' : 'edge'));
      res.setHeader('X-TTS-Fallback', ttsMeta.usedFallback ? 'true' : 'false');
      res.setHeader('Access-Control-Expose-Headers', 'X-TTS-Engine, X-TTS-Fallback');
      if (isDeprecatedGet) {
        res.setHeader('Deprecation', 'true');
        res.setHeader('Warning', '299 - "GET /api/tts is deprecated; use POST /api/tts with JSON body"');
      }
      return res.status(200).end(audioBuffer);
    } catch (err: any) {
      return res.status(502).json({ error: sanitizeErrorMessage(err, 'TTS synthesis failed') });
    }
  }

  /**
   * Primary TTS synthesis endpoint using POST + JSON body so subtitle text
   * is never exposed in URLs, browser history, or proxy access logs.
   */
  @Post()
  async synthesizePost(@Body() body: TtsSynthesisRequestBody, @Res() res?: any) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('JSON request body is required');
    }
    return this.handleSynthesis(body, res, false);
  }

  /**
   * Legacy GET compatibility endpoint during migration.
   * Can be disabled via ALLOW_LEGACY_GET_TTS=false.
   */
  @Get()
  async synthesizeGet(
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
    if (process.env.ALLOW_LEGACY_GET_TTS === 'false') {
      throw new BadRequestException('GET /api/tts is disabled; use POST /api/tts with JSON body');
    }
    return this.handleSynthesis(
      { text, lang, jobId, cueIndex, gender, f0, warmth, presence, energy, engine },
      res,
      true
    );
  }
}
