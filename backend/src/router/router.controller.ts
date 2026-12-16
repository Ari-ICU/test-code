import {
  BadRequestException,
  Body,
  Controller,
  Get,
  InternalServerErrorException,
  Param,
  Post,
  Req,
  Res
} from '@nestjs/common';
import { BrowserService } from '../browser/browser.service';
import { WsHubService } from '../events/ws-hub.service';
import { sanitizeErrorMessage } from '../security/path-safety';

const UNSUPPORTED_MEDIA_PART_TYPES = new Set([
  'image_url',
  'image',
  'input_image',
  'input_audio',
  'audio',
  'video',
  'file'
]);

export function extractOpenAiMessageText(content: unknown): { text: string; unsupportedType?: string } {
  if (typeof content === 'string') {
    return { text: content };
  }
  if (content === null || content === undefined) {
    return { text: '' };
  }
  if (Array.isArray(content)) {
    const chunks: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        chunks.push(part);
        continue;
      }
      if (!part || typeof part !== 'object') {
        continue;
      }
      const p = part as Record<string, unknown>;
      const partType = typeof p.type === 'string' ? p.type.toLowerCase().trim() : '';
      if (
        UNSUPPORTED_MEDIA_PART_TYPES.has(partType) ||
        p.image_url !== undefined ||
        p.image !== undefined ||
        p.input_audio !== undefined
      ) {
        return { text: '', unsupportedType: partType || 'image_url' };
      }
      if (partType && partType !== 'text' && partType !== 'input_text') {
        return { text: '', unsupportedType: partType };
      }
      if (typeof p.text === 'string') {
        chunks.push(p.text);
      }
    }
    return { text: chunks.join('\n') };
  }
  return { text: String(content) };
}

export function computeIncrementalDelta(emittedSoFar: string, latestFullText: string): string {
  if (!latestFullText) return '';
  if (!emittedSoFar) return latestFullText;
  if (latestFullText.startsWith(emittedSoFar)) {
    return latestFullText.slice(emittedSoFar.length);
  }
  // Handle minor DOM whitespace normalization without duplicating already-emitted text
  if (latestFullText.length <= emittedSoFar.length) {
    return '';
  }
  let commonPrefix = 0;
  const maxLen = Math.min(emittedSoFar.length, latestFullText.length);
  while (commonPrefix < maxLen && emittedSoFar[commonPrefix] === latestFullText[commonPrefix]) {
    commonPrefix++;
  }
  if (commonPrefix >= Math.floor(emittedSoFar.length * 0.85)) {
    return latestFullText.slice(emittedSoFar.length);
  }
  return '';
}

@Controller()
export class RouterController {
  public readonly routerLogs: any[] = [];

  constructor(
    private readonly browserService: BrowserService,
    private readonly wsHub: WsHubService
  ) {}

  private logRequest(entry: any) {
    this.routerLogs.push(entry);
    if (this.routerLogs.length > 100) this.routerLogs.shift();
    this.wsHub.broadcast('router_log', entry);
    this.wsHub.addLog('router', 'info', `API request: ${entry.type} (${entry.model}) - "${entry.promptPreview}"`);
  }

  @Get('api/logs')
  getLogs() {
    return { logs: this.wsHub.getLogs() };
  }

  @Post('api/logs/clear')
  clearLogs() {
    this.wsHub.clearLogs();
    return { ok: true };
  }

  @Get('v1/models')
  async getModels() {
    const { models } = await this.browserService.getAvailableModels(false);
    const now = Math.floor(Date.now() / 1000);
    return {
      object: 'list',
      data: models.map((m: any) => ({
        id: m.value,
        name: m.name || m.label,
        description: m.description,
        object: 'model',
        created: now,
        owned_by: 'google-gemini-browser-router'
      }))
    };
  }

  @Post('v1/chat/completions')
  async chatCompletions(@Req() req: any, @Body() body: any, @Res() res: any) {
    const startTime = Date.now();
    const wantStream = Boolean(body?.stream);
    const completionId = `chatcmpl-gemini-${Date.now()}`;
    const model = body?.model || 'gemini-web-auto';
    const abortController = new AbortController();
    let clientDisconnected = false;

    const markDisconnected = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        abortController.abort();
      }
    };
    req?.on?.('close', markDisconnected);
    res?.on?.('close', markDisconnected);

    try {
      const { messages = [], new_chat = false } = body || {};

      if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({
          error: { message: 'messages array is required', type: 'invalid_request_error' }
        });
      }

      const formattedParts: string[] = [];
      for (const m of messages) {
        if (!m || typeof m !== 'object') {
          return res.status(400).json({
            error: { message: 'Each message must be an object', type: 'invalid_request_error' }
          });
        }
        const extracted = extractOpenAiMessageText(m.content);
        if (extracted.unsupportedType) {
          return res.status(400).json({
            error: {
              message: `Unsupported content part type "${extracted.unsupportedType}" on /v1/chat/completions; only text content is supported.`,
              type: 'invalid_request_error',
              code: 'unsupported_content_type'
            }
          });
        }
        const content = extracted.text;
        if (m.role === 'system') {
          formattedParts.push(`[System Instruction]\n${content}`);
        } else if (m.role === 'assistant') {
          formattedParts.push(`[Previous Assistant Response]\n${content}`);
        } else {
          formattedParts.push(content);
        }
      }

      const formattedPrompt = formattedParts.join('\n\n').trim();
      if (!formattedPrompt) {
        return res.status(400).json({
          error: { message: 'At least one non-empty text message is required', type: 'invalid_request_error' }
        });
      }

      this.logRequest({
        type: 'openai_chat_completion',
        model,
        promptPreview: formattedPrompt.slice(0, 160),
        timestamp: new Date().toISOString()
      });

      if (wantStream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.status(200);
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }

        const writeSseChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
          if (clientDisconnected || res.writableEnded || res.destroyed) return;
          const payload = {
            id: completionId,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                delta,
                finish_reason: finishReason
              }
            ]
          };
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        };

        // Emit initial assistant role frame as soon as the SSE stream opens
        writeSseChunk({ role: 'assistant', content: '' }, null);

        let emittedText = '';
        const finalReplyText = await this.browserService.enqueuePrompt(formattedPrompt, {
          model,
          newChat: Boolean(new_chat),
          signal: abortController.signal,
          statusLabel: `API Router streaming (${model})...`,
          onStreamUpdate: (accumulatedText: string) => {
            if (clientDisconnected) return;
            const delta = computeIncrementalDelta(emittedText, String(accumulatedText || ''));
            if (delta) {
              emittedText += delta;
              writeSseChunk({ content: delta }, null);
            }
          }
        });

        if (clientDisconnected || res.writableEnded || res.destroyed) {
          return;
        }

        // Flush any remaining unseen tail from the final settled text without fabricating artificial chunks
        const finalStr = String(finalReplyText || '');
        const remainingDelta = computeIncrementalDelta(emittedText, finalStr);
        if (remainingDelta) {
          emittedText += remainingDelta;
          writeSseChunk({ content: remainingDelta }, null);
        }

        writeSseChunk({}, 'stop');
        res.write('data: [DONE]\n\n');
        return res.end();
      }

      const replyText = await this.browserService.enqueuePrompt(formattedPrompt, {
        model,
        newChat: Boolean(new_chat),
        signal: abortController.signal,
        statusLabel: `API Router request (${model})...`
      });

      if (clientDisconnected || res.writableEnded || res.destroyed) {
        return;
      }

      return res.status(200).json({
        id: completionId,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: replyText
            },
            finish_reason: 'stop'
          }
        ],
        usage: {
          prompt_tokens: Math.ceil(formattedPrompt.length / 4),
          completion_tokens: Math.ceil(String(replyText || '').length / 4),
          total_tokens: Math.ceil((formattedPrompt.length + String(replyText || '').length) / 4),
          duration_ms: Date.now() - startTime
        }
      });
    } catch (err: any) {
      if (clientDisconnected || res.writableEnded || res.destroyed) {
        return;
      }
      const safeMsg = sanitizeErrorMessage(err, 'Gemini Browser Router failed to process request');
      if (wantStream && res.headersSent) {
        res.write(
          `event: error\ndata: ${JSON.stringify({
            error: { message: safeMsg, type: 'browser_automation_error' }
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      return res.status(500).json({
        error: {
          message: safeMsg,
          type: 'browser_automation_error'
        }
      });
    } finally {
      req?.off?.('close', markDisconnected);
      res?.off?.('close', markDisconnected);
    }
  }

  @Post('v1beta/models/:modelAction')
  async geminiGenerateContent(
    @Param('modelAction') modelAction: string,
    @Body() body: any
  ) {
    try {
      const { contents = [], systemInstruction } = body || {};
      const parts: string[] = [];

      if (systemInstruction?.parts) {
        const sysText = systemInstruction.parts.map((p: any) => p.text || '').join('\n');
        if (sysText) parts.push(`[System Instruction]\n${sysText}`);
      }

      for (const item of contents) {
        for (const p of item.parts || []) {
          if (p && (p.inlineData || p.inline_data || p.fileData || p.file_data)) {
            throw new BadRequestException(
              'Unsupported multimodal media part (inlineData/fileData) on /v1beta; only text parts are supported.'
            );
          }
        }
        const itemText = (item.parts || []).map((p: any) => p.text || '').join('\n');
        if (itemText) parts.push(itemText);
      }

      const prompt = parts.join('\n\n').trim();
      if (!prompt) {
        throw new BadRequestException('contents with text parts required');
      }

      this.logRequest({
        type: 'gemini_generate_content',
        model: modelAction,
        promptPreview: prompt.slice(0, 160),
        timestamp: new Date().toISOString()
      });

      const replyText = await this.browserService.enqueuePrompt(prompt, {
        model: modelAction.split(':')[0],
        statusLabel: `Gemini API Router (${modelAction})...`
      });

      return {
        candidates: [
          {
            content: {
              parts: [{ text: replyText }],
              role: 'model'
            },
            finishReason: 'STOP',
            index: 0
          }
        ]
      };
    } catch (err: any) {
      if (typeof err?.getStatus === 'function') throw err;
      throw new InternalServerErrorException(sanitizeErrorMessage(err, 'Gemini Browser Router error'));
    }
  }
}

