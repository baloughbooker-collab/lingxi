import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type {
  RealtimeConnectivityTestInput,
  RealtimeConnectivityTestResult,
} from '../../../src/shared/types';
import type {
  RealtimeProviderEvents,
  RealtimeSessionConfig,
  RealtimeVoiceProvider,
  VadMode,
} from './provider';

export interface QwenOmniOptions {
  apiKey: string;
  workspaceId?: string;
  endpoint?: string;
  model?: string;
}

export function resolveQwenRealtimeUrl(options: QwenOmniOptions): string {
  if (options.endpoint?.trim()) {
    return options.endpoint.trim();
  }
  const model = encodeURIComponent(options.model?.trim() || 'qwen3.8-omni-flash-realtime');
  const workspaceId = options.workspaceId?.trim();
  if (workspaceId) {
    return `wss://${workspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=${model}`;
  }
  return `wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=${model}`;
}

export function buildQwenHeaders(apiKey: string, workspaceId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey.trim()}`,
  };
  if (workspaceId?.trim()) {
    headers['X-DashScope-WorkSpace'] = workspaceId.trim();
  }
  return headers;
}

export function buildTurnDetection(vadMode: VadMode): Record<string, unknown> | null {
  if (vadMode === 'manual') return null;
  return {
    type: vadMode,
    threshold: 0.5,
    // 1500ms 停顿容忍，避免正常语速思考换气被提前截断
    silence_duration_ms: 1500,
  };
}

export function buildQwenSessionUpdatePayload(config: RealtimeSessionConfig): Record<string, unknown> {
  const session: Record<string, unknown> = {
    modalities: ['text', 'audio'],
    instructions: config.instructions,
    voice: config.voice || 'Tina',
    input_audio_format: 'pcm',
    output_audio_format: 'pcm',
    turn_detection: buildTurnDetection(config.vadMode),
  };

  if (config.tools.length > 0) {
    session.tools = config.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  return {
    type: 'session.update',
    session,
  };
}

export async function testQwenRealtimeConnection(
  input: RealtimeConnectivityTestInput,
): Promise<RealtimeConnectivityTestResult> {
  const startedAt = Date.now();
  const apiKey = (input.apiKey || '').trim();
  const model = (input.model || 'qwen3.8-omni-flash-realtime').trim();
  const voice = (input.voice || 'Tina').trim();
  const workspaceId = (input.workspaceId || '').trim();
  const endpoint = resolveQwenRealtimeUrl({
    apiKey,
    workspaceId,
    endpoint: input.endpoint,
    model,
  });

  if (!apiKey) {
    return {
      ok: false,
      latencyMs: 0,
      endpoint,
      model,
      voice,
      message: '未填写 DashScope API Key',
    };
  }

  return new Promise<RealtimeConnectivityTestResult>((resolve) => {
    const ws = new WebSocket(endpoint, {
      headers: buildQwenHeaders(apiKey, workspaceId),
    });

    let settled = false;
    let sessionUpdateSent = false;
    let sessionId: string | undefined;

    const finish = (result: RealtimeConnectivityTestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(fallbackUpdateTimer);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore close error
      }
      resolve(result);
    };

    const sendUpdate = () => {
      if (sessionUpdateSent || ws.readyState !== WebSocket.OPEN) return;
      sessionUpdateSent = true;
      ws.send(
        JSON.stringify(
          buildQwenSessionUpdatePayload({
            instructions: 'You are Lingxi, a concise desktop voice coding assistant.',
            voice,
            tools: [],
            vadMode: 'semantic_vad',
          }),
        ),
      );
    };

    const timeoutTimer = setTimeout(() => {
      finish({
        ok: false,
        latencyMs: Date.now() - startedAt,
        endpoint,
        model,
        voice,
        sessionId,
        message: sessionUpdateSent
          ? '已建立连接并发送 session.update，但 12 秒内未收到 session.updated 确认'
          : '12 秒内未完成 WebSocket 握手（请检查网络、Endpoint 或 Workspace ID）',
      });
    }, 12_000);

    let fallbackUpdateTimer: ReturnType<typeof setTimeout> | undefined;

    ws.once('open', () => {
      fallbackUpdateTimer = setTimeout(() => {
        sendUpdate();
      }, 1500);
    });

    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk.toString('utf-8');
      });
      res.on('end', () => {
        finish({
          ok: false,
          latencyMs: Date.now() - startedAt,
          endpoint,
          model,
          voice,
          message: `HTTP ${res.statusCode ?? 0}: ${body.trim().slice(0, 220) || res.statusMessage || '握手被拒绝'}`,
        });
      });
    });

    ws.on('message', (data) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(data.toString('utf-8')) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(event.type ?? '');
      const sessionObj = event.session as Record<string, unknown> | undefined;
      if (typeof sessionObj?.id === 'string' && sessionObj.id) {
        sessionId = sessionObj.id;
      }

      if (type === 'session.created') {
        clearTimeout(fallbackUpdateTimer);
        sendUpdate();
      } else if (type === 'session.updated') {
        finish({
          ok: true,
          latencyMs: Date.now() - startedAt,
          endpoint,
          model,
          voice,
          sessionId,
          message: `连通成功 (${Date.now() - startedAt}ms) · session.updated 校验通过`,
        });
      } else if (type === 'error') {
        const errObj = event.error as Record<string, unknown> | undefined;
        const msg = String(errObj?.message ?? JSON.stringify(event));
        finish({
          ok: false,
          latencyMs: Date.now() - startedAt,
          endpoint,
          model,
          voice,
          sessionId,
          message: `服务端报错: ${msg}`,
        });
      }
    });

    ws.on('error', (err) => {
      finish({
        ok: false,
        latencyMs: Date.now() - startedAt,
        endpoint,
        model,
        voice,
        sessionId,
        message: `连接失败: ${err instanceof Error ? err.message : String(err)}`,
      });
    });

    ws.on('close', (code, reason) => {
      if (!settled) {
        finish({
          ok: false,
          latencyMs: Date.now() - startedAt,
          endpoint,
          model,
          voice,
          sessionId,
          message: `连接提前关闭 (code=${code}${reason.length ? `, reason=${reason.toString('utf-8')}` : ''})`,
        });
      }
    });
  });
}

export class QwenOmniRealtimeProvider extends EventEmitter implements RealtimeVoiceProvider {
  readonly id = 'qwen-omni-realtime';
  private ws: WebSocket | null = null;
  private options: QwenOmniOptions;
  /** 主动 disconnect() 期间的 close 不算异常掉线 */
  private manualDisconnect = false;
  /** 记录尚未回填且未被打断作废的 tool callId，防止过期 callId 触发 rejected function_call_output */
  private activeToolCallIds = new Set<string>();

  constructor(options: QwenOmniOptions) {
    super();
    this.options = options;
  }

  override on<K extends keyof RealtimeProviderEvents>(
    event: K,
    cb: RealtimeProviderEvents[K],
  ): this {
    return super.on(event, cb);
  }

  override off<K extends keyof RealtimeProviderEvents>(
    event: K,
    cb: RealtimeProviderEvents[K],
  ): this {
    return super.off(event, cb);
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(config: RealtimeSessionConfig): Promise<void> {
    if (!this.options.apiKey.trim()) {
      throw new Error('DashScope API Key 未配置');
    }
    if (this.ws) {
      await this.disconnect();
    }
    this.manualDisconnect = false;

    const url = resolveQwenRealtimeUrl(this.options);
    const headers = buildQwenHeaders(this.options.apiKey, this.options.workspaceId);

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      let settled = false;
      let updateSent = false;
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
      let connectTimer: ReturnType<typeof setTimeout> | undefined;

      const clearTimers = () => {
        clearTimeout(fallbackTimer);
        clearTimeout(connectTimer);
      };

      const sendUpdate = () => {
        if (updateSent || ws.readyState !== WebSocket.OPEN) return;
        updateSent = true;
        this.sendSessionUpdate(config);
      };

      // 握手 12 秒未完成：终止连接并拒绝，避免 connect() 永久挂起
      connectTimer = setTimeout(() => {
        settled = true;
        clearTimers();
        try {
          ws.terminate();
        } catch {
          // ignore terminate error
        }
        reject(new Error('WebSocket 握手超时 (12s)'));
      }, 12_000);

      ws.once('open', () => {
        if (settled) return;
        this.ws = ws;
        // 等待 session.created -> session.update -> session.updated 确认后再 resolve，
        // 避免尚未下发 modalities=['text','audio'] / voice 就触发首轮问候
        fallbackTimer = setTimeout(sendUpdate, 1500);
      });

      ws.on('message', (data) => {
        const raw = data.toString('utf-8');
        let parsedType = '';
        let errMessage = '';
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          parsedType = String(parsed.type ?? '');
          if (parsedType === 'error') {
            const errPayload = parsed.error as Record<string, unknown> | undefined;
            errMessage = String(errPayload?.message ?? JSON.stringify(parsed));
          }
        } catch {
          // ignore
        }

        if (!settled) {
          if (parsedType === 'session.created') {
            clearTimeout(fallbackTimer);
            sendUpdate();
          } else if (parsedType === 'session.updated') {
            settled = true;
            clearTimers();
            resolve();
          } else if (parsedType === 'error') {
            settled = true;
            clearTimers();
            try {
              ws.close();
            } catch {
              // ignore close error
            }
            reject(new Error(errMessage || 'session.update failed'));
            return;
          }
        }
        this.handleServerMessage(raw);
      });

      ws.on('close', (code, reason) => {
        clearTimers();
        const text = reason.toString('utf-8') || `code=${code}`;
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!settled) {
          settled = true;
          reject(new Error(`连接提前关闭 (code=${code}${reason.length ? `, reason=${text}` : ''})`));
          return;
        }
        if (!this.manualDisconnect) {
          this.emit('disconnected', text);
        }
      });

      ws.on('error', (err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!settled) {
          settled = true;
          clearTimers();
          try {
            ws.terminate();
          } catch {
            // ignore terminate error
          }
          reject(error);
          return;
        }
        this.emit('error', error);
      });
    });
  }

  async disconnect(): Promise<void> {
    this.activeToolCallIds.clear();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    this.manualDisconnect = true;

    await new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(fallback);
        resolve();
      };
      const fallback = setTimeout(finish, 500);
      ws.once('close', finish);
      ws.close();
    });
  }

  sendAudioChunk(pcm16kBase64: string): void {
    this.sendJson({
      type: 'input_audio_buffer.append',
      audio: pcm16kBase64,
    });
  }

  sendTextPrompt(text: string, options?: { triggerResponse?: boolean }): void {
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
      },
    });
    if (options?.triggerResponse !== false) {
      this.sendJson({
        type: 'response.create',
        response: { modalities: ['text', 'audio'] },
      });
    }
  }

  submitToolResult(callId: string, resultJson: string): void {
    if (!callId || !this.activeToolCallIds.has(callId)) {
      return;
    }
    this.activeToolCallIds.delete(callId);
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: resultJson,
      },
    });
    this.sendJson({
      type: 'response.create',
      response: { modalities: ['text', 'audio'] },
    });
  }

  updateTurnDetection(vadMode: VadMode): void {
    this.sendJson({
      type: 'session.update',
      session: {
        turn_detection: buildTurnDetection(vadMode),
      },
    });
  }

  commitAudioAndRespond(): void {
    this.sendJson({ type: 'input_audio_buffer.commit' });
    this.sendJson({
      type: 'response.create',
      response: { modalities: ['text', 'audio'] },
    });
  }

  /**
   * 口令结束蓄水池：只 commit 音频缓冲拿回 user 转写。
   * 这里绝不能发 response.create——是否让模型开口由结束口令决定。
   */
  commitAudioOnly(): void {
    this.sendJson({ type: 'input_audio_buffer.commit' });
  }

  interrupt(): void {
    this.sendJson({ type: 'response.cancel' });
  }

  private sendSessionUpdate(config: RealtimeSessionConfig): void {
    this.sendJson(buildQwenSessionUpdatePayload(config));
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.ws.send(JSON.stringify(payload));
  }

  private handleServerMessage(raw: string): void {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(event.type ?? '');
    switch (type) {
      case 'input_audio_buffer.speech_started':
        this.activeToolCallIds.clear();
        this.emit('speech_started');
        break;
      case 'response.audio.delta':
      case 'response.output_audio.delta': {
        const delta = event.delta;
        if (typeof delta === 'string' && delta.length > 0) {
          this.emit('audio_delta', Buffer.from(delta, 'base64'));
        }
        break;
      }
      case 'response.audio_transcript.delta':
      case 'response.output_audio_transcript.delta': {
        const delta = typeof event.delta === 'string' ? event.delta : '';
        if (delta) {
          this.emit('transcript', 'assistant', delta, false);
        }
        break;
      }
      case 'response.audio_transcript.done':
      case 'response.output_audio_transcript.done': {
        const transcript = typeof event.transcript === 'string' ? event.transcript : '';
        if (transcript) {
          this.emit('transcript', 'assistant', transcript, true);
        }
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const transcript = typeof event.transcript === 'string' ? event.transcript : '';
        if (transcript) {
          this.emit('transcript', 'user', transcript, true);
        }
        break;
      }
      case 'response.function_call_arguments.done': {
        const callId = String(event.call_id ?? '');
        const name = String(event.name ?? '');
        let args: Record<string, unknown> = {};
        if (typeof event.arguments === 'string' && event.arguments.trim()) {
          try {
            args = JSON.parse(event.arguments) as Record<string, unknown>;
          } catch {
            args = {};
          }
        }
        if (name && callId) {
          this.activeToolCallIds.add(callId);
          this.emit('tool_call', callId, name, args);
        }
        break;
      }
      case 'response.done':
        this.emit('response_done');
        break;
      case 'error': {
        const errPayload = event.error as Record<string, unknown> | undefined;
        const message = String(errPayload?.message ?? JSON.stringify(event));
        this.emit('error', new Error(message));
        break;
      }
      default:
        break;
    }
  }
}
