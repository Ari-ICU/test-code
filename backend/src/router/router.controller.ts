import {
  BadRequestException,
  Body,
  Controller,
  Get,
  InternalServerErrorException,
  Param,
  Post,
  Res
} from '@nestjs/common';
import { BrowserService } from '../browser/browser.service';
import { WsHubService } from '../events/ws-hub.service';
import { sanitizeErrorMessage } from '../security/path-safety';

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
  async chatCompletions(@Body() body: any, @Res() res: any) {
    const startTime = Date.now();
    try {
      const { messages = [], model = 'gemini-web-auto', stream = false, new_chat = false } =
        body || {};

      if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({
          error: { message: 'messages array is required', type: 'invalid_request_error' }
        });
      }

      const formattedPrompt = messages
        .map((m: any) => {
          const content =
            typeof m.content === 'string'
              ? m.content
              : Array.isArray(m.content)
              ? m.content.map((c: any) => c.text || '').join('\n')
              : String(m.content || '');

          if (m.role === 'system') {
            return `[System Instruction]\n${content}`;
          } else if (m.role === 'assistant') {
            return `[Previous Assistant Response]\n${content}`;
          } else {
            return content;
          }
        })
        .join('\n\n');

      this.logRequest({
        type: 'openai_chat_completion',
        model,
        promptPreview: formattedPrompt.slice(0, 160),
        timestamp: new Date().toISOString()
      });

      const replyText = await this.browserService.enqueuePrompt(formattedPrompt, {
        model,
        newChat: Boolean(new_chat),
        statusLabel: `API Router request (${model})...`
      });

      const completionId = `chatcmpl-gemini-${Date.now()}`;

      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.status(200);

        const chunkPayload = {
          id: completionId,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: replyText },
              finish_reason: null
            }
          ]
        };
        res.write(`data: ${JSON.stringify(chunkPayload)}\n\n`);

        const stopPayload = {
          id: completionId,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: 'stop'
            }
          ]
        };
        res.write(`data: ${JSON.stringify(stopPayload)}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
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
          completion_tokens: Math.ceil(replyText.length / 4),
          total_tokens: Math.ceil((formattedPrompt.length + replyText.length) / 4),
          duration_ms: Date.now() - startTime
        }
      });
    } catch (err: any) {
      return res.status(500).json({
        error: {
          message: sanitizeErrorMessage(err, 'Gemini Browser Router failed to process request'),
          type: 'browser_automation_error'
        }
      });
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

