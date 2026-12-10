export interface RealtimeToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type VadMode = 'semantic_vad' | 'server_vad' | 'manual';

export interface RealtimeSessionConfig {
  instructions: string;
  voice: string;
  tools: RealtimeToolDefinition[];
  vadMode: VadMode;
}

export interface RealtimeProviderEvents {
  audio_delta: (pcm24k: Buffer) => void;
  transcript: (role: 'user' | 'assistant', text: string, final: boolean) => void;
  tool_call: (callId: string, name: string, args: Record<string, unknown>) => void;
  speech_started: () => void;
  response_done: () => void;
  disconnected: (reason?: string) => void;
  error: (err: Error) => void;
}

export interface RealtimeVoiceProvider {
  readonly id: string;
  connect(config: RealtimeSessionConfig): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;

  sendAudioChunk(pcm16kBase64: string): void;
  sendTextPrompt(text: string, options?: { triggerResponse?: boolean }): void;
  submitToolResult(callId: string, resultJson: string): void;
  updateTurnDetection?(vadMode: VadMode): void;
  commitAudioAndRespond?(): void;
  /** 只提交音频缓冲拿转写，绝不 response.create（口令结束蓄水池模式用）。 */
  commitAudioOnly?(): void;
  interrupt(): void;

  on<K extends keyof RealtimeProviderEvents>(event: K, cb: RealtimeProviderEvents[K]): this;
  off<K extends keyof RealtimeProviderEvents>(event: K, cb: RealtimeProviderEvents[K]): this;
}
