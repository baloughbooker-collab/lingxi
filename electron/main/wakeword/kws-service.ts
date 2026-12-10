/**
 * 离线唤醒词服务：基于 sherpa-onnx KeywordSpotter，在主进程消费 16kHz PCM 帧并返回命中的关键词。
 * 不依赖 electron；缺模型 / 模型损坏时 ready 为 false，任何方法都不会抛出，由上层决定是否监听。
 */

interface KeywordStream {
  /** sherpa-onnx-node OnlineStream：直接在流上喂采样，再循环 decode */
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void;
}

interface KeywordSpotterLike {
  createStream(): KeywordStream;
  isReady(stream: KeywordStream): boolean;
  decode(stream: KeywordStream): void;
  reset(stream: KeywordStream): void;
  getResult(stream: KeywordStream): { keyword?: string };
}

interface KeywordSpotterCtor {
  new (config: Record<string, unknown>): KeywordSpotterLike;
}

export interface KwsRuntime {
  KeywordSpotter: KeywordSpotterCtor;
}

/** 一包最多喂 0.5 秒：既不让解码等太久，也不至于每 20ms 触发一次整段解码 */
const MAX_SAMPLES_PER_FEED = 8000;

/** 唤醒控制器依赖的宿主能力（由主进程的编排器提供）。 */
export interface WakeWordHost {
  isActive(): boolean;
  isPttHolding(): boolean;
  /** 命中唤醒词后开启带简短应答的语音会话 */
  startSession(options?: { greeting?: boolean; wakeReply?: boolean }): void;
}

/** 唤醒帧与会话帧同规格：20ms = 640 字节，base64 后 880 字符；超限直接丢弃 */
const MAX_WAKE_CHUNK_BASE64 = 4096;

/**
 * 待机唤醒词控制器：只在「启用 + 模型就绪 + 无会话 + 未按住说话」时监听；
 * 会话/按住说话期间上送的帧一律丢弃（防自激）；命中后先停监听再开会话，回待机后自动恢复。
 */
export class WakeWordController {
  private listening = false;
  private blockUntil = 0;
  private resumeTimer: NodeJS.Timeout | null = null;
  private lastHit = '';

  constructor(
    private kws: KwsService,
    private host: WakeWordHost,
    private options: {
      /** 冒烟测试等场景传 false：永不监听 */
      enabled: boolean;
      /** 会话/PTT 结束后留的空档，避开扬声器尾音 */
      resumeDelayMs?: number;
      onChange?: (listening: boolean) => void;
    },
  ) {}

  /** 当前是否要求渲染层上送唤醒帧 */
  get isListening(): boolean {
    return this.listening;
  }

  /** 最近一次命中的关键词（如「@灵犀」） */
  get lastKeyword(): string {
    return this.lastHit;
  }

  canListen(): boolean {
    return (
      this.options.enabled &&
      this.kws.ready &&
      !this.host.isActive() &&
      !this.host.isPttHolding() &&
      Date.now() >= this.blockUntil
    );
  }

  /** 语音状态变化时调用：按当前状态停/续监听；仅因尾音空档暂停时到点自动恢复。 */
  sync(): void {
    if (this.host.isActive() || this.host.isPttHolding()) {
      this.blockUntil = Date.now() + (this.options.resumeDelayMs ?? 800);
    }
    const next = this.canListen();
    if (next !== this.listening) {
      this.listening = next;
      this.options.onChange?.(next);
    }
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    if (!next && this.options.enabled && this.kws.ready && !this.host.isActive() && !this.host.isPttHolding()) {
      this.resumeTimer = setTimeout(() => {
        this.resumeTimer = null;
        this.sync();
      }, Math.max(0, this.blockUntil - Date.now()) + 20);
    }
  }

  /** 处理渲染层上送的一包 16kHz 唤醒帧；返回是否触发了会话。 */
  handleChunk(pcm16kBase64: string): boolean {
    if (!this.listening) return false;
    if (!this.canListen()) {
      this.sync();
      return false;
    }
    if (pcm16kBase64.length === 0 || pcm16kBase64.length > MAX_WAKE_CHUNK_BASE64) return false;
    const bytes = Buffer.from(pcm16kBase64, 'base64');
    if (bytes.length < 2 || bytes.length % 2 !== 0) return false;
    const keyword = this.kws.detect(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2));
    if (!this.kws.ready) {
      // 解码过程中模型损坏：停掉监听，热键与按钮仍可用
      this.sync();
      return false;
    }
    if (!keyword) return false;
    this.lastHit = keyword;
    this.kws.reset();
    this.sync();
    this.host.startSession({ wakeReply: true });
    return true;
  }

  dispose(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    this.listening = false;
    this.kws.dispose();
  }
}

function loadDefaultRuntime(): KwsRuntime | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('sherpa-onnx-node') as KwsRuntime;
  } catch {
    return null;
  }
}

export class KwsService {
  private spotter: KeywordSpotterLike | null = null;
  private stream: KeywordStream | null = null;
  private state: 'unavailable' | 'ready' | 'broken' = 'unavailable';
  private failure = '';

  constructor(
    private options: {
      modelDir: string | null;
      runtime?: () => KwsRuntime | null;
    },
  ) {
    this.load();
  }

  get ready(): boolean {
    return this.state === 'ready';
  }

  get modelDir(): string | null {
    return this.options.modelDir;
  }

  /** 模型不可用的原因（缺文件、原生库加载失败、模型损坏），供界面与日志使用 */
  get lastError(): string {
    return this.failure;
  }

  /** 喂一包 16kHz 单声道 16-bit PCM；返回命中的关键词（如「@灵犀」），未命中返回空串。 */
  detect(pcm16k: Int16Array): string {
    if (!this.spotter || !this.stream || pcm16k.length === 0) return '';
    const samples = new Float32Array(pcm16k.length);
    for (let i = 0; i < pcm16k.length; i++) {
      samples[i] = pcm16k[i]! / 32768;
    }
    const spotter = this.spotter;
    const stream = this.stream;
    try {
      for (let offset = 0; offset < samples.length; offset += MAX_SAMPLES_PER_FEED) {
        stream.acceptWaveform({
          sampleRate: 16000,
          samples: samples.slice(offset, offset + MAX_SAMPLES_PER_FEED),
        });
        while (spotter.isReady(stream)) {
          spotter.decode(stream);
        }
      }
      return spotter.getResult(stream).keyword ?? '';
    } catch (err) {
      this.broken(`唤醒词解码失败：${String(err)}`);
      return '';
    }
  }

  /** 命中后清空流状态，避免同一句「灵犀」被连续判为多次命中。 */
  reset(): void {
    if (!this.spotter || !this.stream) return;
    try {
      this.spotter.reset(this.stream);
    } catch (err) {
      this.broken(`唤醒词复位失败：${String(err)}`);
    }
  }

  /** 彻底释放模型与原生资源；之后 ready 为 false。 */
  dispose(): void {
    this.spotter = null;
    this.stream = null;
    if (this.state === 'ready') this.state = 'unavailable';
  }

  private broken(reason: string): void {
    this.failure = reason;
    this.state = 'broken';
    this.spotter = null;
    this.stream = null;
  }

  private load(): void {
    const dir = this.options.modelDir;
    if (!dir) {
      this.failure = '未找到唤醒词模型目录（resources/models/<模型名>/）';
      return;
    }
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    let encoder = '';
    let decoder = '';
    let joiner = '';
    let tokens = '';
    let keywords = '';
    try {
      const files = fs.readdirSync(dir);
      const pick = (part: string) => files.find((f) => f.endsWith('.onnx') && f.includes(part)) ?? '';
      encoder = pick('encoder');
      decoder = pick('decoder');
      joiner = pick('joiner');
      tokens = path.join(dir, 'tokens.txt');
      keywords = path.join(dir, 'keywords.txt');
    } catch {
      this.failure = `唤醒词模型目录读取失败：${dir}`;
      return;
    }
    if (!encoder || !decoder || !joiner) {
      this.failure = '唤醒词模型缺少 encoder / decoder / joiner 文件';
      return;
    }
    if (!fs.existsSync(tokens) || !fs.existsSync(keywords)) {
      this.failure = '唤醒词模型缺少 tokens.txt 或 keywords.txt（请运行 npm.cmd run setup:kws）';
      return;
    }
    const runtime = (this.options.runtime ?? loadDefaultRuntime)();
    if (!runtime) {
      this.failure = 'sherpa-onnx-node 原生库加载失败';
      return;
    }
    try {
      this.spotter = new runtime.KeywordSpotter({
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: {
          transducer: {
            encoder: path.join(dir, encoder),
            decoder: path.join(dir, decoder),
            joiner: path.join(dir, joiner),
          },
          tokens,
          numThreads: 1,
          debug: 0,
          provider: 'cpu',
        },
        keywordsFile: keywords,
        keywordsThreshold: 0.25,
        keywordsScore: 1.0,
        maxActivePaths: 4,
        numTrailingBlanks: 1,
      });
      this.stream = this.spotter.createStream();
      this.state = 'ready';
      this.failure = '';
    } catch (err) {
      this.failure = `唤醒词模型加载失败：${String(err)}`;
      this.spotter = null;
      this.stream = null;
    }
  }
}
