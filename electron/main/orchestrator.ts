import type {
  LingxiConfig,
  OrbVisualState,
  TranscriptItem,
  VoiceInputMode,
  VoiceState,
} from '../../src/shared/types';
import type { MemoryStore } from './store/memory-store';
import type { RealtimeToolDefinition, RealtimeVoiceProvider } from './voice/provider';

export type ToolResponder = (resultJson: string) => void;

/** 口令结束：转写末尾命中这些词就把整段蓄水一次性提交给模型。长的放前面，先匹配。 */
const CUE_COMMIT_WORDS = ['就这样去执行', '说完了', '完成了', '结束了', '完毕'];
/** 口令结束：命中这些词就清空蓄水，不派单、不触发模型回复。 */
const CUE_CANCEL_WORDS = ['清空重说', '算了重来', '取消刚才的'];
/** 全模式通用挂断口令：自由说 / 按住说 / 口令结束模式下说出即自动挂断。 */
const HANGUP_CUE_WORDS = ['结束对话', '结束通话', '退出对话', '挂断语音', '挂断对话', '关闭语音'];

function isHangupCommand(text: string): boolean {
  const tail = stripTrailingPunct(text);
  if (!tail) return false;
  return HANGUP_CUE_WORDS.some((word) => {
    if (tail === word) return true;
    if (!tail.endsWith(word)) return false;
    const prev = tail.slice(0, tail.length - word.length);
    return /[\s，,。！？!?]$/.test(prev) || prev === '请' || prev === '帮我' || prev === '好的' || prev === '行';
  });
}
/** 口令结束：一段话说完后静音多久算说完（毫秒）。 */
const CUE_SILENCE_MS = 1200;
/** 口令结束：能量门限（RMS，0~1），低于它算静音。 */
const CUE_ENERGY_FLOOR = 0.012;
/** 口令结束：一段有效语音的最短累计时长（毫秒），太短的杂音不提交。 */
const CUE_MIN_SPEECH_MS = 240;

/** 去掉句末标点与空白，口令判定只看正文尾巴。 */
function stripTrailingPunct(text: string): string {
  return text.replace(/[\s。，、！？!?.,;；:：~～…"'"'）)】\]]+$/u, '').trim();
}

/** base64 PCM16 单声道 → 归一化 RMS；解不出就返回 0。 */
function pcm16Rms(base64: string): number {
  if (!base64) return 0;
  const buf = Buffer.from(base64, 'base64');
  const samples = Math.floor(buf.byteLength / 2);
  if (samples <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i += 1) {
    const v = buf.readInt16LE(i * 2) / 32768;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples);
}

export interface OrchestratorOptions {
  loadConfig: () => LingxiConfig;
  memory: Pick<MemoryStore, 'buildGreetingSystemPrompt' | 'appendSessionSummary'>;
  createProvider: (cfg: LingxiConfig) => RealtimeVoiceProvider;
  /** 面向渲染进程的通道：lingxi:mic-control / lingxi:audio-delta / lingxi:clear-playback */
  send: (channel: string, payload?: unknown) => void;
  /** 语音状态、字幕或错误变化时回调（主进程据此刷新快照与托盘） */
  onChange: () => void;
  /** 下发给实时的工具表；任务编排在这里挂 assign_coding_task 等 */
  tools?: RealtimeToolDefinition[];
  /** 模型发起工具调用；respond 用于提交 JSON 结果。缺省时回一个普通失败。 */
  onToolCall?: (
    callId: string,
    name: string,
    args: Record<string, unknown>,
    respond: ToolResponder,
  ) => void;
  /** 灵犀开口后等不到播报结束的最长时间（秒），超时自动挂断；默认 10 秒 */
  speechWatchdogSec?: number;
  /** 字幕变化时回传完整列表，由主进程落盘，重启后可恢复群聊历史 */
  persistTranscripts?: (items: TranscriptItem[]) => void;
  /** 建连时追加动态上下文（如 Trello 看板未完成任务、DSH 群与成员分工） */
  getDynamicContext?: () => Promise<string> | string;
}

const DEFAULT_SPEECH_WATCHDOG_SEC = 25;

/** 光球没有单独的「问候中」视觉态：问候时灵犀正在说话，按播报显示。 */
export function toOrbState(voiceState: VoiceState): OrbVisualState {
  return voiceState === 'GREETING' ? 'SPEAKING' : voiceState;
}

const MAX_TRANSCRIPTS = 60;
const GREETING_PROMPT =
  '（系统指令，不要复述这句话）请按你的人设，结合当前时间段和系统提示里的看板未完成任务，用一两句话简短地向用户问候；如果看板有未完成或进行中的任务，顺带提一句当前重点任务，并问一句今天想先处理什么。';
const WAKE_REPLY_PROMPT =
  '（系统指令，不要复述这句话）用户刚呼叫唤醒了你，请用最简短自然的一句话应答（例如「我在，请说」或「在呢，有什么事？」），不要寒暄也不要展开长篇介绍。';

/** B-1 违约检测：仅当模型口头承诺“这就/已派给…”但本轮零工具调用时触发纠偏。 */
const DISPATCH_PROMISE_RE =
  /(?:这就|马上|正在|已经|已为您|这就为您).{0,10}(?:派给|派发给|转交给|发给|安排给)|(?:这就|马上|已).{0,6}派单给/;

interface TurnMeta {
  id: number;
  kind: 'user' | 'system' | 'greeting';
  userText: string;
  toolCallCount: number;
  assignCalled: boolean;
  assistantText: string;
  interrupted: boolean;
  finalized: boolean;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 语音会话编排：连接 Qwen-Omni-Realtime，桥接 16k 上行 / 24k 下行 / 打断，
 * 维护 STANDBY→(GREETING)→LISTENING↔SPEAKING 状态、字幕与静默超时。
 * 不依赖 electron，便于用假 Provider 验证状态机。
 */
export class LingxiOrchestrator {
  private voiceState: VoiceState = 'STANDBY';
  private transcripts: TranscriptItem[] = [];
  private lastError: string | null = null;
  private provider: RealtimeVoiceProvider | null = null;
  /** 会话代次：start 的异步过程中若被 stop / 新 start 取代，旧流程自行收尾 */
  private sessionSeq = 0;
  /** 正在建立连接时的 Promise：并发 startSession() 等待连接真正完成，避免 provider 为空时丢播报 */
  private startingPromise: Promise<void> | null = null;
  private silenceTimeout: ReturnType<typeof setTimeout> | null = null;
  private speechWatchdog: ReturnType<typeof setTimeout> | null = null;
  private transcriptSeq = 0;
  /** 当前这一轮会话的完整对话记录，开始会话时清空，写摘要后清空 */
  private sessionEntries: TranscriptItem[] = [];
  private projectName = '';
  /** 最近一次用户开口/出字幕的时间：系统播报要避开用户正在说话 */
  private lastUserSpeechAt = 0;
  private announceQueue: string[] = [];
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  /** 已发出 response.create（播报/问候/工具回填），等待 response_done 或打断，防并发撞车 */
  private responsePending = false;
  /** 当前流式输出中的助手字幕条目：即使中途插入 bot/system 消息也不会丢失追踪 */
  private activeAssistantEntry: TranscriptItem | null = null;
  /** 语音输入模式：vad 自由说 / ptt 按住说 / cue 口令结束蓄水池 */
  private voiceInputMode: VoiceInputMode = 'vad';
  private pttHolding = false;
  private pttChunkCount = 0;
  /** 口令结束：已转写但还没提交的整段指令 */
  private cueBuffer = '';
  /** 口令结束：本段是否已有声音（决定静音多久算说完） */
  private cueHeardVoice = false;
  /** 口令结束：本段累计有声时长（毫秒），用来丢掉按键杂音 */
  private cueSpeechMs = 0;
  /** 口令结束：静音判定计时器 */
  private cueSilenceTimer: ReturnType<typeof setTimeout> | null = null;
  /** 口令结束：本段是否已经发过 commit（防同一段重复提交） */
  private cueCommitted = false;
  /** 单调递增轮次序号与当前轮次元数据：防止打断/延迟 response_done 串台，并支撑 B-1 违约检测。 */
  private turnSeq = 0;
  private currentTurn: TurnMeta | null = null;

  constructor(private readonly options: OrchestratorOptions) {
    // 初次问候前只放一条就绪提示；构造期间不触发 onChange
    this.transcripts.push({
      id: 't0',
      role: 'system',
      text: '灵犀就绪：按唤醒热键或点「开始对话」开始。',
      timestamp: Date.now(),
      final: true,
    });
  }

  getVoiceState(): VoiceState {
    return this.voiceState;
  }

  getTranscripts(): TranscriptItem[] {
    return this.transcripts;
  }

  /** 以上次落盘的群聊记录作为起点（只恢复展示，不参与当前会话摘要）。 */
  restoreTranscripts(items: TranscriptItem[]): void {
    if (items.length === 0) return;
    this.transcripts = items.slice(-MAX_TRANSCRIPTS);
    this.transcriptSeq = items.reduce((max, item) => {
      const match = /^t(\d+)$/.exec(item.id);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    this.options.onChange();
  }

  /** 群聊里的「系统」消息，例如派单出站指令。 */
  systemSay(text: string): void {
    this.pushTranscript('system', text);
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getVoiceInputMode(): VoiceInputMode {
    return this.voiceInputMode;
  }

  isPttMode(): boolean {
    return this.voiceInputMode === 'ptt';
  }

  isCueMode(): boolean {
    return this.voiceInputMode === 'cue';
  }

  isPttHolding(): boolean {
    return this.pttHolding;
  }

  /** 口令结束：当前蓄水草稿（已转写未提交的整段指令）。 */
  getCueDraft(): string {
    return this.cueBuffer;
  }

  /** 兼容老接口：true 等价于 ptt，false 等价于 vad。 */
  setPttMode(enabled: boolean): void {
    this.setVoiceInputMode(enabled ? 'ptt' : 'vad');
  }

  /** 切三档语音输入模式：立刻同步 turn_detection 与麦克风开关。 */
  setVoiceInputMode(mode: VoiceInputMode): void {
    this.voiceInputMode = mode;
    if (mode !== 'ptt') this.pttHolding = false;
    // 离开口令结束时，草稿与静音判定一起作废，避免残留状态跨模式串味
    if (mode !== 'cue') this.resetCueState(false);
    if (this.isActive() && this.provider?.isConnected()) {
      this.provider.updateTurnDetection?.(mode === 'vad' ? 'semantic_vad' : 'manual');
      if (mode === 'vad') {
        if (this.voiceState === 'LISTENING') this.options.send('lingxi:mic-control', true);
      } else if (mode === 'ptt') {
        this.options.send('lingxi:mic-control', this.pttHolding);
      } else {
        // 口令结束：麦克风常开，靠本地静音检测切段
        this.options.send('lingxi:mic-control', true);
      }
      this.restartSilenceTimer();
    }
    this.options.onChange();
  }

  async beginPushToTalk(): Promise<void> {
    this.voiceInputMode = 'ptt';
    if (!this.isActive()) {
      await this.startSession({ ptt: true });
    }
    if (!this.isActive() || !this.provider?.isConnected()) return;
    this.pttHolding = true;
    this.pttChunkCount = 0;
    this.responsePending = false;
    this.lastError = null;
    this.clearSilenceTimeout();
    this.clearSpeechWatchdog();
    this.finalizeActiveAssistant();
    this.beginTurn('user', '');
    this.options.send('lingxi:clear-playback');
    this.provider.interrupt();
    this.setVoiceState('LISTENING');
    this.options.send('lingxi:mic-control', true);
  }

  endPushToTalk(): void {
    if (!this.pttHolding) return;
    this.pttHolding = false;
    this.options.send('lingxi:mic-control', false);
    if (this.pttChunkCount > 0 && this.isActive() && this.provider?.isConnected()) {
      if (!this.currentTurn || this.currentTurn.finalized || this.currentTurn.kind !== 'user') {
        this.beginTurn('user', '');
      }
      this.responsePending = true;
      this.provider.commitAudioAndRespond?.();
      this.restartSpeechWatchdog();
      this.restartSilenceTimer();
    } else if (this.isActive()) {
      this.restartSilenceTimer();
    }
    this.options.onChange();
  }

  /** 口令结束：手动立即把蓄水草稿作为一条完整指令提交。 */
  commitCueDraft(): boolean {
    return this.flushCueBuffer();
  }

  /** 口令结束：手动清空蓄水草稿，不派单。 */
  clearCueDraft(): boolean {
    if (!this.cueBuffer) return false;
    this.resetCueState(false);
    this.pushTranscript('system', '已清空蓄水草稿。');
    return true;
  }

  /**
   * 口令结束的静音切段：每包音频进来累加有声时长，静音够久就提交本段转写。
   * 注意这里只 commit 音频缓冲拿转写，绝不 response.create——是否派单由结束口令决定。
   */
  private trackCueAudio(pcm16kBase64: string): void {
    const rms = pcm16Rms(pcm16kBase64);
    if (rms >= CUE_ENERGY_FLOOR) {
      this.cueHeardVoice = true;
      this.cueSpeechMs += 20; // 渲染层每包固定 20ms
      this.cueCommitted = false;
      this.clearCueSilenceTimer();
      return;
    }
    if (!this.cueHeardVoice || this.cueCommitted) return;
    if (this.cueSilenceTimer) return;
    this.cueSilenceTimer = setTimeout(() => {
      this.cueSilenceTimer = null;
      this.commitCueSegment();
    }, CUE_SILENCE_MS);
  }

  /** 本段静音够久：commit 拿转写；杂音太短就丢弃并重置本段。 */
  private commitCueSegment(): void {
    if (!this.isActive() || !this.provider?.isConnected()) {
      this.resetCueSegment();
      return;
    }
    if (this.cueSpeechMs < CUE_MIN_SPEECH_MS) {
      this.resetCueSegment();
      return;
    }
    this.cueCommitted = true;
    this.provider.commitAudioOnly?.();
    this.resetCueSegment();
  }

  /** 一段音频的本地判定状态清零（不动 cueBuffer）。 */
  private resetCueSegment(): void {
    this.clearCueSilenceTimer();
    this.cueHeardVoice = false;
    this.cueSpeechMs = 0;
    this.cueCommitted = false;
  }

  /** 草稿与切段状态一起清；keepDraft 用于「已提交、只重置判定」。 */
  private resetCueState(keepDraft: boolean): void {
    this.resetCueSegment();
    if (!keepDraft) this.cueBuffer = '';
    this.options.onChange();
  }

  private clearCueSilenceTimer(): void {
    if (this.cueSilenceTimer) {
      clearTimeout(this.cueSilenceTimer);
      this.cueSilenceTimer = null;
    }
  }

  /**
   * 口令结束：收到一段 user 转写后的处理。
   * - 命中取消口令：清空草稿，只记一条系统提示，不派单；
   * - 命中结束口令：剥离口令尾词，把整段草稿合并成一条指令 sendTextPrompt；
   * - 否则拼进草稿，等下一段。
   */
  private handleCueTranscript(text: string): void {
    const body = text.trim();
    if (!body) return;

    const tail = stripTrailingPunct(body);
    const cancelWord = CUE_CANCEL_WORDS.find((word) => tail.endsWith(word));
    if (cancelWord) {
      this.resetCueState(false);
      this.pushTranscript('system', `已清空蓄水草稿（口令：${cancelWord}）。`);
      return;
    }

    const commitWord = CUE_COMMIT_WORDS.find((word) => tail.endsWith(word));
    if (!commitWord) {
      this.cueBuffer = this.cueBuffer ? `${this.cueBuffer}${body}` : body;
      this.options.onChange();
      return;
    }

    // 剥离口令尾词：只切掉末尾那几个字，前面的正文原样保留
    const withoutCue = stripTrailingPunct(tail.slice(0, tail.length - commitWord.length));
    const merged = `${this.cueBuffer}${withoutCue}`.trim();
    this.cueBuffer = '';
    this.options.onChange();
    if (!merged) {
      this.pushTranscript('system', `只听到结束口令「${commitWord}」，没有可执行的指令。`);
      return;
    }
    this.pushTranscript('system', `口令结束（${commitWord}），提交整段指令：${merged}`);
    this.sendCueInstruction(merged);
  }

  /** 把整段蓄水作为一条完整用户指令送交模型理解执行。 */
  private sendCueInstruction(instruction: string): void {
    const provider = this.provider;
    if (!this.isActive() || !provider?.isConnected()) {
      this.pushTranscript('system', '当前没有语音会话，蓄水指令未送交模型。');
      return;
    }
    this.beginTurn('user', instruction);
    this.responsePending = true;
    provider.sendTextPrompt(instruction);
    this.restartSpeechWatchdog();
  }

  /** 手动提交：把当前草稿原样送交模型。 */
  private flushCueBuffer(): boolean {
    const body = this.cueBuffer.trim();
    if (!body) return false;
    this.cueBuffer = '';
    this.options.onChange();
    this.pushTranscript('system', `手动提交蓄水指令：${body}`);
    this.sendCueInstruction(body);
    return true;
  }

  /** 是否处于一次进行中的语音会话（STANDBY / ERROR 不算）。 */
  isActive(): boolean {
    return this.voiceState !== 'STANDBY' && this.voiceState !== 'ERROR';
  }

  async startSession(options: { greeting?: boolean; wakeReply?: boolean; ptt?: boolean } = {}): Promise<void> {
    if (options.ptt !== undefined) {
      this.voiceInputMode = options.ptt ? 'ptt' : 'vad';
    }
    if (this.startingPromise) {
      await this.startingPromise;
      return;
    }
    if (this.isActive()) return;
    const task = this.runStartSession(options).finally(() => {
      if (this.startingPromise === task) {
        this.startingPromise = null;
      }
    });
    this.startingPromise = task;
    await task;
  }

  private async runStartSession(options: { greeting?: boolean; wakeReply?: boolean } = {}): Promise<void> {
    const greeting = Boolean(options.greeting);
    const wakeReply = !greeting && Boolean(options.wakeReply);
    const openingPrompt = greeting ? GREETING_PROMPT : wakeReply ? WAKE_REPLY_PROMPT : null;
    const cfg = this.options.loadConfig();
    const session = ++this.sessionSeq;

    this.lastError = null;
    this.sessionEntries = [];
    this.projectName =
      cfg.projects.find((p) => p.id === cfg.activeProjectId)?.name ?? cfg.projects[0]?.name ?? '闲聊';
    // 连接期间先占住状态，麦克风等连上再开
    this.setVoiceState(openingPrompt ? 'GREETING' : 'LISTENING');

    if (!cfg.dashscopeApiKey.trim()) {
      this.failStart('未配置 DashScope API Key：请在设置里填写后再开始对话');
      return;
    }

    let dynamicContext = '';
    if (this.options.getDynamicContext) {
      try {
        dynamicContext = (await this.options.getDynamicContext()).trim();
      } catch {
        dynamicContext = '';
      }
    }
    const basePrompt = this.options.memory.buildGreetingSystemPrompt();
    const instructions = dynamicContext ? `${basePrompt}\n\n${dynamicContext}` : basePrompt;

    const provider = this.options.createProvider(cfg);
    try {
      await provider.connect({
        instructions,
        voice: cfg.voice,
        tools: this.options.tools ?? [],
        vadMode: this.voiceInputMode === 'vad' ? 'semantic_vad' : 'manual',
      });
    } catch (err) {
      await provider.disconnect().catch(() => undefined);
      if (session !== this.sessionSeq) return;
      this.failStart(`实时语音连接失败：${describeError(err)}`);
      return;
    }
    if (session !== this.sessionSeq) {
      await provider.disconnect().catch(() => undefined);
      return;
    }

    this.provider = provider;
    this.bind(provider);
    this.pushTranscript('system', '已连接实时语音。');
    if (openingPrompt) {
      // 问候/唤醒应答播报完（response_done）后自动进入倾听并开麦
      this.beginTurn('greeting', '');
      this.responsePending = true;
      provider.sendTextPrompt(openingPrompt);
      this.restartSpeechWatchdog();
      return;
    }
    this.enterListening();
  }

  /** reason 为写进字幕的一句说明；不传则只收尾。 */
  async stopSession(reason?: string): Promise<void> {
    this.sessionSeq++;
    this.startingPromise = null;
    this.responsePending = false;
    this.pttHolding = false;
    this.finalizeTurn(true);
    this.currentTurn = null;
    this.finalizeActiveAssistant();
    this.clearSilenceTimeout();
    this.clearSpeechWatchdog();
    this.resetCueState(false);
    this.announceQueue = [];
    if (this.announceTimer) {
      clearTimeout(this.announceTimer);
      this.announceTimer = null;
    }
    const hadSession = this.provider !== null;
    const provider = this.provider;
    this.provider = null;
    this.options.send('lingxi:mic-control', false);
    this.options.send('lingxi:clear-playback');
    if (provider) {
      await provider.disconnect().catch(() => undefined);
    }
    // 只在真正连过的那一轮收尾时写摘要，重复 stop（挂断后再退出等）不再落盘
    if (hadSession) this.summarizeSession();
    if (hadSession && reason) this.pushTranscript('system', reason);
    this.setVoiceState('STANDBY');
  }

  /** 热键 / 托盘：有会话则挂断，否则开始倾听（热键可传 wakeReply: true）。 */
  async toggleSession(options?: { wakeReply?: boolean }): Promise<void> {
    if (this.isActive()) {
      await this.stopSession('已挂断。');
    } else {
      await this.startSession({ wakeReply: options?.wakeReply });
    }
  }

  /** 渲染层送来的一包 16kHz PCM（base64），仅在会话进行中且连接可用时转发。 */
  handleUserAudioChunk(pcm16kBase64: string): void {
    if (!this.isActive() || !this.provider?.isConnected()) return;
    if (this.pttHolding) this.pttChunkCount += 1;
    if (this.voiceInputMode === 'cue') this.trackCueAudio(pcm16kBase64);
    this.provider.sendAudioChunk(pcm16kBase64);
  }

  /** 让灵犀开口播报一句系统消息（任务进度/结果），不进入对话上下文。 */
  announce(text: string, options: { record?: boolean } = {}): void {
    const body = text.trim();
    if (!body) return;
    if (options.record !== false) this.note(body);
    if (!this.isActive() || !this.provider?.isConnected()) return;
    if (this.announceQueue.length < 5) this.announceQueue.push(body);
    this.pumpAnnouncements();
  }

  /** 只往字幕里记一条系统消息，不说话。 */
  note(text: string): void {
    const body = text.trim();
    if (!body) return;
    this.pushTranscript('system', body);
  }

  /** 群聊里以项目 BOT 的身份回一条消息。 */
  botSay(source: string, text: string): void {
    const body = text.trim();
    if (!body) return;
    this.pushTranscript('bot', body, true, source);
  }

  /** 事件驱动地重试播报：清掉排队定时器，立刻重新判断一次。 */
  private flushAnnouncements(): void {
    if (this.announceTimer) {
      clearTimeout(this.announceTimer);
      this.announceTimer = null;
    }
    this.pumpAnnouncements();
  }

  /** 播报要等灵犀说完、且用户没有正在说话，避免抢占话轮。 */
  private pumpAnnouncements(): void {
    if (this.announceTimer || this.announceQueue.length === 0) return;
    const provider = this.provider;
    if (!this.isActive() || !provider?.isConnected()) {
      this.announceQueue = [];
      return;
    }
    const busy =
      this.voiceState === 'SPEAKING' || this.voiceState === 'GREETING' || this.responsePending;
    const userSpeaking = Date.now() - this.lastUserSpeechAt < 1200;
    if (busy || userSpeaking) {
      this.announceTimer = setTimeout(() => {
        this.announceTimer = null;
        this.pumpAnnouncements();
      }, 600);
      return;
    }
    const next = this.announceQueue.shift();
    if (!next) return;
    this.beginTurn('system', '');
    this.responsePending = true;
    provider.sendTextPrompt(`（系统播报，不要复述本句）${next}`);
    this.restartSpeechWatchdog();
  }

  async dispose(): Promise<void> {
    await this.stopSession();
  }

  private bind(provider: RealtimeVoiceProvider): void {
    provider.on('audio_delta', (pcm24k: Buffer) => {
      this.options.send('lingxi:audio-delta', pcm24k.toString('base64'));
      if (this.voiceState !== 'GREETING') this.setVoiceState('SPEAKING');
      this.restartSpeechWatchdog();
    });
    // 用户开口：立刻清掉本地未播的语音（打断），转为倾听
    provider.on('speech_started', () => {
      this.lastUserSpeechAt = Date.now();
      this.lastError = null;
      this.responsePending = false;
      this.finalizeTurn(true);
      this.beginTurn('user', '');
      this.finalizeActiveAssistant();
      this.options.send('lingxi:clear-playback');
      this.enterListening();
    });
    provider.on('response_done', () => {
      if (this.provider === provider) {
        this.lastError = null;
        this.responsePending = false;
        this.finalizeActiveAssistant();
        this.finalizeTurn(false);
        this.enterListening();
        this.flushAnnouncements();
      }
    });
    provider.on('transcript', (role: 'user' | 'assistant', text: string, final: boolean) => {
      if (role === 'user') this.lastUserSpeechAt = Date.now();
      if (role === 'user' && final && isHangupCommand(text)) {
        this.appendTranscript('user', text, true);
        this.resetCueState(false);
        void this.stopSession('收到「结束对话」指令，已自动挂断。');
        return;
      }
      // 口令结束模式：user 转写只进蓄水池，不进对话字幕、不派单、不触发模型回复
      if (role === 'user' && final && this.voiceInputMode === 'cue') {
        this.handleCueTranscript(text);
        this.restartSilenceTimer();
        return;
      }
      if (role === 'user' && final) {
        if (!this.currentTurn || this.currentTurn.finalized || this.currentTurn.kind !== 'user') {
          this.beginTurn('user', text);
        } else {
          this.currentTurn.userText = this.currentTurn.userText
            ? `${this.currentTurn.userText} ${text}`
            : text;
        }
      } else if (role === 'assistant' && this.currentTurn && !this.currentTurn.finalized) {
        if (final) this.currentTurn.assistantText = text;
        else this.currentTurn.assistantText += text;
      }
      this.appendTranscript(role, text, final);
      if (role === 'assistant') this.restartSpeechWatchdog();
      this.restartSilenceTimer();
    });
    provider.on('tool_call', (callId, name, args) => {
      const turnAtCall = this.currentTurn;
      if (turnAtCall && !turnAtCall.finalized) {
        turnAtCall.toolCallCount += 1;
        if (name === 'assign_coding_task') turnAtCall.assignCalled = true;
      }
      const respond = (resultJson: string) => {
        if (this.provider !== provider) return;
        provider.submitToolResult(callId, resultJson);
        // 工具结果交回后模型会接着说话，看门狗和倾听计时都重新起算
        this.restartSpeechWatchdog();
        this.restartSilenceTimer();
      };
      if (this.options.onToolCall) {
        this.options.onToolCall(callId, name, args, respond);
      } else {
        respond(JSON.stringify({ ok: false, error: `未接入工具 ${name}` }));
      }
    });
    provider.on('disconnected', (reason?: string) => {
      if (this.provider !== provider) return;
      this.lastError = reason ? `实时语音连接已断开：${reason}` : '实时语音连接已断开';
      void this.stopSession();
    });
    provider.on('error', (err: Error) => {
      if (
        err.message.includes('rejected function_call_output') ||
        err.message.includes('buffer too small') ||
        err.message.includes('input_audio_buffer')
      ) {
        // 工具输出过期或按住时间太短导致空缓冲：自动恢复到倾听态，不卡死对话
        this.responsePending = false;
        this.clearSpeechWatchdog();
        this.lastError = err.message.includes('rejected function_call_output')
          ? '实时语音服务跳过了已过期的工具回复，请继续说话'
          : '刚才按键太短未录到语音，请按住说话后再松开';
        this.enterListening();
        return;
      }
      this.lastError = `实时语音服务返回错误：${err.message}`;
      this.options.onChange();
    });
  }

  private failStart(message: string): void {
    this.lastError = message;
    this.options.send('lingxi:mic-control', false);
    this.setVoiceState('ERROR');
  }

  private setVoiceState(next: VoiceState): void {
    if (this.voiceState !== next) {
      this.voiceState = next;
      if (next !== 'LISTENING') this.clearSilenceTimeout();
      // 问候与播报态由看门狗盯着：服务端迟迟不结束播报就自动挂断
      if (next === 'GREETING' || next === 'SPEAKING') this.restartSpeechWatchdog();
      else this.clearSpeechWatchdog();
    }
    this.options.onChange();
  }

  /** 进入倾听：自由模式与口令结束模式自动开麦，按住说话模式等按下按钮才开麦。 */
  private enterListening(): void {
    this.setVoiceState('LISTENING');
    this.options.send(
      'lingxi:mic-control',
      this.voiceInputMode === 'vad' || this.voiceInputMode === 'cue' || this.pttHolding,
    );
    this.restartSilenceTimer();
  }

  /** 只在倾听态计时；按住说话期间不计时，防止长话未说完被挂断。 */
  private restartSilenceTimer(): void {
    this.clearSilenceTimeout();
    if (this.voiceState !== 'LISTENING' || this.pttHolding) return;
    const seconds = this.options.loadConfig().silenceTimeoutSec;
    if (!(seconds > 0)) return;
    this.silenceTimeout = setTimeout(() => {
      this.silenceTimeout = null;
      void this.stopSession(`连续 ${seconds} 秒没人说话，已自动挂断以节省用量。`);
    }, seconds * 1000);
  }

  private clearSilenceTimeout(): void {
    if (this.silenceTimeout) {
      clearTimeout(this.silenceTimeout);
      this.silenceTimeout = null;
    }
  }

  /** 只在问候/播报态或已发出 response.create 待回复时计时；每来一包音频或一句灵犀字幕就续期。 */
  private restartSpeechWatchdog(): void {
    this.clearSpeechWatchdog();
    if (
      this.voiceState !== 'GREETING' &&
      this.voiceState !== 'SPEAKING' &&
      !this.responsePending
    ) {
      return;
    }
    const seconds = this.options.speechWatchdogSec ?? DEFAULT_SPEECH_WATCHDOG_SEC;
    if (!(seconds > 0)) return;
    this.speechWatchdog = setTimeout(() => {
      this.speechWatchdog = null;
      const reason = `灵犀播报超过 ${seconds} 秒仍未结束，已自动挂断。`;
      this.lastError = reason;
      void this.stopSession(reason);
    }, seconds * 1000);
  }

  private clearSpeechWatchdog(): void {
    if (this.speechWatchdog) {
      clearTimeout(this.speechWatchdog);
      this.speechWatchdog = null;
    }
  }

  private beginTurn(kind: TurnMeta['kind'], userText: string): TurnMeta {
    if (this.currentTurn && !this.currentTurn.finalized) {
      this.finalizeTurn(true);
    }
    const turn: TurnMeta = {
      id: ++this.turnSeq,
      kind,
      userText,
      toolCallCount: 0,
      assignCalled: false,
      assistantText: '',
      interrupted: false,
      finalized: false,
    };
    this.currentTurn = turn;
    return turn;
  }

  /** 统一轮次收口：正常完成（interrupted=false）或被打断（interrupted=true）都走这里。 */
  private finalizeTurn(interrupted: boolean): void {
    const turn = this.currentTurn;
    if (!turn || turn.finalized) return;
    turn.finalized = true;
    turn.interrupted = interrupted;
    if (
      turn.kind === 'user' &&
      !turn.interrupted &&
      turn.toolCallCount === 0 &&
      turn.userText.trim() !== '' &&
      DISPATCH_PROMISE_RE.test(turn.assistantText)
    ) {
      const warnMsg = '警告：刚才语音模型未调用派单工具，任务尚未发往 DSH，请再确认一次指令。';
      this.note(warnMsg);
      if (this.isActive() && this.provider?.isConnected() && this.announceQueue.length < 5) {
        this.announceQueue.push('刚才没有真正派出去，请再确认一次指令。');
      }
    }
  }

  private finalizeActiveAssistant(): void {
    const active = this.activeAssistantEntry;
    if (!active || active.final) {
      this.activeAssistantEntry = null;
      return;
    }
    active.final = true;
    this.activeAssistantEntry = null;
    this.options.persistTranscripts?.(this.transcripts);
    this.options.onChange();
  }

  private appendTranscript(role: 'user' | 'assistant', text: string, final: boolean): void {
    if (role !== 'assistant') {
      this.pushTranscript(role, text, final);
      return;
    }
    const active = this.activeAssistantEntry;
    if (!final) {
      if (active && !active.final) {
        active.text += text;
        this.options.onChange();
      } else {
        this.activeAssistantEntry = this.pushTranscript('assistant', text, false);
      }
      return;
    }
    if (active && !active.final) {
      active.text = text;
      active.final = true;
      this.activeAssistantEntry = null;
      this.options.persistTranscripts?.(this.transcripts);
      this.options.onChange();
    } else {
      this.activeAssistantEntry = null;
      this.pushTranscript('assistant', text, true);
    }
  }

  private pushTranscript(
    role: TranscriptItem['role'],
    text: string,
    final = true,
    source?: string,
  ): TranscriptItem {
    const item: TranscriptItem = {
      id: `t${++this.transcriptSeq}`,
      role,
      text,
      timestamp: Date.now(),
      final,
      ...(source ? { source } : {}),
    };
    this.transcripts.push(item);
    // 同一条目对象同时记入本轮会话记录；字幕列表会被裁剪，本轮记录不会
    this.sessionEntries.push(item);
    if (this.transcripts.length > MAX_TRANSCRIPTS) {
      this.transcripts = this.transcripts.slice(-MAX_TRANSCRIPTS);
    }
    this.options.persistTranscripts?.(this.transcripts);
    this.options.onChange();
    return item;
  }

  /** 本轮有实质对话才落一行摘要，供下次问候当作「最近会话印象」。 */
  private summarizeSession(): void {
    const firstUser = this.sessionEntries.find((t) => t.role === 'user' && t.final)?.text ?? '';
    const lastAssistant =
      [...this.sessionEntries].reverse().find((t) => t.role === 'assistant' && t.final)?.text ?? '';
    // 本轮记录用完即清，同一轮不会被再次摘要
    this.sessionEntries = [];
    if (!firstUser && !lastAssistant) return;
    const clip = (text: string) => (text.length > 60 ? `${text.slice(0, 60)}…` : text);
    this.options.memory.appendSessionSummary({
      timestamp: new Date().toISOString(),
      project: this.projectName,
      summary: [`用户：${clip(firstUser)}`, lastAssistant ? `灵犀：${clip(lastAssistant)}` : '']
        .filter(Boolean)
        .join('；'),
      outcome: 'chat',
    });
  }
}
