import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
} from 'electron';
import type {
  BoardSnapshot,
  TrelloAction,
  TrelloSnapshot,
  EnvironmentCheckResult,
  LingxiConfig,
  LingxiConfigView,
  LingxiSnapshot,
  MorningDigest,
  OrbVisualState,
  RealtimeConnectivityTestInput,
  ResumePreview,
  TaskState,
  VoiceState,
} from '../../src/shared/types';
import { AgyAdapter } from './agent/agy-adapter';
import { DsBotAdapter } from './agent/ds-bot-adapter';
import { DsBotClient } from './agent/ds-bot-client';
import { DshAdapter, resolveDshBinPath } from './agent/dsh-adapter';
import { PreferredAdapter } from './agent/preferred-adapter';
import { KanbanMirror } from './board/kanban-mirror';
import { TrelloStore } from './board/trello-store';
import {
  buildMorningDigest,
  buildResumePreview,
  collectPendingCards,
  digestSpeech,
  localDateKey,
  shouldPushDigest,
} from './board/morning-digest';
import { LingxiOrchestrator, toOrbState } from './orchestrator';
import { TaskRunner, type TaskPhase } from './task-runner';
import type { RealtimeToolDefinition } from './voice/provider';
import { ConfigStore } from './store/config-store';
import { MemoryStore, MEMORY_KEYS, repoKeyFor, type MemoryKey } from './store/memory-store';
import { SessionSettler } from './store/session-settler';
import { TranscriptStore } from './store/transcript-store';
import { QwenOmniRealtimeProvider, testQwenRealtimeConnection } from './voice/qwen-omni';
import { KwsService, WakeWordController } from './wakeword/kws-service';

// 深空曜石 HUD：加宽加高让灵动岛单行顶栏 + 宽敞字幕区都放得下（T-10）
const WIN_WIDTH = 640;
const WIN_HEIGHT = 640;
const BOARD_HOTKEY = 'Alt+Shift+B';

let mainWindow: BrowserWindow | null = null;
let boardWindow: BrowserWindow | null = null;
let chatWindow: BrowserWindow | null = null;
/** 渲染层上报的主窗口可交互矩形（相对窗口左上角，CSS px）与拖拽标记，主进程据此开关鼠标穿透。 */
let interactiveRects: Array<{ x: number; y: number; width: number; height: number }> = [];
let windowDragging = false;
let tray: Tray | null = null;
let configStore: ConfigStore;
let memoryStore: MemoryStore;
let transcriptStore: TranscriptStore;
let orchestrator: LingxiOrchestrator;
let boardMirror: KanbanMirror | null = null;
let trelloStore: TrelloStore | null = null;
/** 托盘菜单依赖语音状态，语音状态变化时由编排器回调重建 */
let rebuildTrayMenu: () => void = () => undefined;
const agyAdapter = new AgyAdapter();
const dshAdapter = new DshAdapter();
/** 灵犀派单默认投递的 DSH 群聊与 @ 对象；可在 config.json 里用 dsBotGroup / dsBotMentions 覆盖 */
const DEFAULT_DS_BOT_GROUP = '灵犀AGI开发组';
const DEFAULT_DS_BOT_MENTIONS = ['灵犀主程'];
let dsBotAdapter: DsBotAdapter | null = null;

let voiceState: VoiceState = 'STANDBY';
let taskState: TaskState = 'IDLE';
let orbState: OrbVisualState = 'STANDBY';
/** 默认收起：平时态只露 34px 药丸，点它才展开完整面板（也才允许键盘拍板） */
let islandExpanded = false;
let lastError: string | null = null;
let isQuitting = false;
let taskRunner: TaskRunner | null = null;
/** 离线唤醒词：缺模型时服务 ready 为 false，控制器永不监听 */
let wakeController: WakeWordController | null = null;
let cachedEnv: EnvironmentCheckResult = {
  agyAvailable: false,
  dshAvailable: false,
  sherpaAvailable: false,
  kwsModelReady: false,
  dashscopeKeyConfigured: false,
};
/** 轻量节点结算器：结算时异步沉淀，失败全静默 */
let sessionSettler: SessionSettler | null = null;
/** 当天静默晨报（幂等：同一天只推一次） */
let morningDigest: MorningDigest | null = null;
/** 两段式续做：待用户二次确认的预览条 */
let resumePreview: ResumePreview | null = null;

if (process.platform === 'win32') {
  app.setAppUserModelId('com.lingxi.agi');
  if (process.env.LINGXI_DISABLE_GPU === '1') {
    app.disableHardwareAcceleration();
  } else {
    // 绕过 Windows Intel Arc / 虚拟显示驱动下 DirectComposition 透明层空白问题
    app.commandLine.appendSwitch('disable-gpu-compositing');
  }
}
// 允许热键唤醒 / 自启问候等非界面点击场景直接播放 24kHz 实时语音
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createOrbPngBuffer(size = 32): Buffer {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const outerR = size * 0.44;
  const innerR = size * 0.32;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const px = rowOffset + 1 + x * 4;

      if (dist > outerR) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      if (dist <= innerR) {
        const highlight = Math.max(0, 1 - Math.hypot(dx + 3, dy + 3) / (innerR * 1.1));
        raw[px] = Math.round(34 + highlight * 195);
        raw[px + 1] = Math.round(211 + highlight * 40);
        raw[px + 2] = Math.round(238 + highlight * 17);
        raw[px + 3] = 255;
      } else {
        const t = 1 - (dist - innerR) / (outerR - innerR);
        raw[px] = 56;
        raw[px + 1] = 189;
        raw[px + 2] = 248;
        raw[px + 3] = Math.round(Math.max(0, Math.min(1, t)) * 185);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createTrayIcon() {
  return nativeImage.createFromBuffer(createOrbPngBuffer(32));
}

function findKwsModelDir(): { ready: boolean; dir?: string } {
  const candidates = [
    path.join(process.resourcesPath || '', 'models'),
    path.resolve(app.getAppPath(), 'resources', 'models'),
    path.resolve(process.cwd(), 'resources', 'models'),
  ];

  for (const base of candidates) {
    if (!base || !fs.existsSync(base)) continue;
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(base, entry.name);
      const files = fs.readdirSync(dir);
      const hasOnnx = files.some((f) => f.endsWith('.onnx'));
      const hasTokens = files.includes('tokens.txt');
      if (hasOnnx && hasTokens) {
        return { ready: true, dir };
      }
    }
  }
  return { ready: false };
}

async function checkEnvironment(): Promise<EnvironmentCheckResult> {
  const cfg = configStore.load();
  const agyPath = await agyAdapter.resolveExecutable();
  const agyAvailable = Boolean(agyPath);
  const dshPath = resolveDshBinPath();

  let sherpaAvailable = false;
  let sherpaExports: string[] = [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sherpa = require('sherpa-onnx-node') as Record<string, unknown>;
    sherpaExports = Object.keys(sherpa);
    sherpaAvailable = typeof sherpa.KeywordSpotter === 'function';
  } catch {
    sherpaAvailable = false;
  }

  const kws = findKwsModelDir();
  cachedEnv = {
    agyAvailable,
    agyPath,
    dshAvailable: dshPath !== null,
    dshPath: dshPath ?? undefined,
    sherpaAvailable,
    sherpaExports: sherpaExports.slice(0, 12),
    kwsModelReady: kws.ready,
    kwsModelDir: kws.dir,
    dashscopeKeyConfigured: Boolean(cfg.dashscopeApiKey.trim()),
  };
  return cachedEnv;
}

function buildSnapshot(): LingxiSnapshot {
  const cfg = configStore.load();
  const activeProject =
    cfg.projects.find((p) => p.id === cfg.activeProjectId) ?? cfg.projects[0] ?? null;

  return {
    voiceState,
    taskState,
    orbState,
    islandExpanded,
    activeProject,
    activeTask: taskRunner?.getTask() ?? null,
    pendingApproval: taskRunner?.getApproval() ?? null,
    transcripts: orchestrator.getTranscripts(),
    lastError: orchestrator.getLastError() ?? lastError,
    pttMode: orchestrator.isPttMode(),
    pttHolding: orchestrator.isPttHolding(),
    voiceInputMode: orchestrator.getVoiceInputMode(),
    cueDraft: orchestrator.getCueDraft(),
    cuePending: orchestrator.isCueMode() && orchestrator.getCueDraft().length > 0,
    wakeListening: wakeController?.isListening ?? false,
    morningDigest,
    resumePreview,
    memoryStats: memoryStore?.getMemoryStats(),
    chatDetached: Boolean(chatWindow && !chatWindow.isDestroyed()),
    boardOpen: Boolean(boardWindow && !boardWindow.isDestroyed() && boardWindow.isVisible()),
    env: cachedEnv,
  };
}

function broadcastSnapshot(): void {
  const snapshot = buildSnapshot();
  for (const win of [mainWindow, chatWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('lingxi:snapshot', snapshot);
  }
}

const VOICE_TOOLS: RealtimeToolDefinition[] = [
  {
    name: 'assign_coding_task',
    description:
      '把一项编程、审查或文件操作任务派发给 DeepSeek Harness（DSH）群里的指定负责人执行。派单时请根据系统上下文里的群聊成员名录与职责，尽量明确填写 group 和 assignee。铁律：在收到本工具返回 ok: true 之前，严禁对用户口头宣称“已派给/这就派给”。',
    parameters: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: '给 DSH 负责人的完整任务指令，包含目标、涉及的项目名和验收标准',
        },
        group: {
          type: 'string',
          description: '可选：目标 DSH 群名称（例如「灵犀AGI开发组」）；不填则用默认群',
        },
        assignee: {
          type: 'string',
          description: '可选：指定负责该任务的群成员名称（例如「灵犀主程」「灵犀质检」，多人用逗号分隔）；不填则用默认负责人',
        },
        verbatim_content: {
          type: 'string',
          description:
            '可选：用户要求原样写入文件、记事本或原样转交给 Agent 的那段文本。必须一字不差地放进来，禁止改写、缩略、总结或润色。',
        },
      },
      required: ['instruction'],
    },
  },
  {
    name: 'respond_to_approval',
    description: '有任务在等待用户授权时，转达用户对风险操作的同意或拒绝。',
    parameters: {
      type: 'object',
      properties: {
        approved: { type: 'boolean', description: 'true 表示同意执行，false 表示拒绝' },
      },
      required: ['approved'],
    },
  },
  {
    name: 'get_task_status',
    description: '查询 DSH 实时运行态、当前任务进度和待审批事项。用户问「做到哪了」「怎么没反馈」时必须调用此工具，严禁凭历史看板猜测。',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'cancel_task',
    description: '取消当前正在执行或等待审批的后台编程任务。用户明确要求「取消」「停下来」时调用。',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'switch_or_list_projects',
    description:
      '查看或切换当前项目。action=list 列出白名单项目与当前项目；action=switch 按项目名或别名切换 current，之后派单默认落到这个项目。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'switch'], description: 'list 列出项目，switch 切换当前项目' },
        project: { type: 'string', description: '要切换到的项目名称或别名（仅 action=switch 时必填）' },
      },
      required: ['action'],
    },
  },
  {
    name: 'update_memory',
    description:
      '把用户明确表达的长期偏好、习惯或固定事实记进结构化记忆。只在用户说「记住…」「以后都…」这类长期信息时调用，任务细节不要写。key 必须从给定枚举里选，不能自造词。',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          enum: ['user_name', 'tone_style', 'primary_stack', 'coding_rules', 'project_note'],
          description:
            '记忆槽位：user_name 用户称呼；tone_style 说话风格偏好；primary_stack 主力技术栈；coding_rules 编码规矩；project_note 项目相关备注',
        },
        value: { type: 'string', description: '一句话写清这条记忆的内容，例如「偏好深色主题」' },
        scope: {
          type: 'string',
          enum: ['global', 'repo'],
          description: 'global 全局生效（默认）；repo 只对当前项目生效',
        },
        pinned: { type: 'boolean', description: '是否永久保留（不参与条数上限淘汰），默认 false' },
      },
      required: ['key', 'value'],
    },
  },
];

function applyTaskPhase(phase: TaskPhase): void {
  if (phase === 'working') {
    taskState = 'WORKING_SILENT';
    orbState = 'WORKING_SILENT';
  } else if (phase === 'awaiting_approval') {
    taskState = 'AWAITING_APPROVAL';
    orbState = 'AWAITING_APPROVAL';
    islandExpanded = true;
  } else {
    taskState = 'IDLE';
    orbState = toOrbState(orchestrator.getVoiceState());
  }
  broadcastSnapshot();
  rebuildTrayMenu();
}

/**
 * 任务反馈播报：开关关闭时只留群聊文字；开启时若灵犀没在对话，
 * 主动拉起一次语音会话再播报，播完由静默超时自动挂断。
 */
function speakTaskFeedback(text: string): void {
  const enabled = configStore.load().taskVoiceFeedback;
  if (!enabled) return;
  void (async () => {
    // 始终 await startSession()：若会话正在建连中（isActive() 已为 true 但 provider 尚未就绪），
    // 会复用 startingPromise 等待连接真正完成后再播报，避免静默丢弃。
    await orchestrator.startSession();
    if (orchestrator.isActive()) {
      orchestrator.announce(text, { record: false });
    }
  })();
}

function resolveDefaultDsBotTarget(): { group: string; mentions: string[] } {
  const cfg = configStore.load();
  const group = cfg.dsBotGroup?.trim();
  const mentions = (cfg.dsBotMentions ?? []).map((name) => name.trim()).filter(Boolean);
  return {
    group: group || DEFAULT_DS_BOT_GROUP,
    mentions: mentions.length ? mentions : DEFAULT_DS_BOT_MENTIONS,
  };
}

/** 卡片对应的项目目录：先按 runId/dshTaskId 关联的项目名找，再退回当前激活项目。 */
function resolveCardProjectPath(card: { title: string; note: string }): string | null {
  const cfg = configStore.load();
  const text = `${card.title} ${card.note}`;
  const hit = cfg.projects.find((project) => project.name && text.includes(project.name));
  const project = hit ?? cfg.projects.find((p) => p.id === cfg.activeProjectId) ?? cfg.projects[0];
  return project?.path ?? null;
}

/**
 * 晨报水位读数：字段名与 memory-v2.json 里保持一致，排障时一眼能看出「今天推没推过」。
 */
function morningDigestState(): { lastMorningDigestDate: string | null; pushedToday: boolean } {
  const lastMorningDigestDate = memoryStore.getLastMorningDigestDate();
  return { lastMorningDigestDate, pushedToday: lastMorningDigestDate === localDateKey() };
}

/**
 * 生成并推送当天静默晨报。
 * 幂等：同一天只推一次；没有未完成卡不推；默认绝不发声。
 */
function maybePushMorningDigest(): MorningDigest | null {
  try {
    const today = localDateKey();
    const { lastMorningDigestDate: last, pushedToday } = morningDigestState();
    if (pushedToday) {
      morningDigest = null;
      return null;
    }
    const items = collectPendingCards(trelloStore?.snapshot() ?? null, (card) =>
      resolveCardProjectPath(card),
    );
    if (!shouldPushDigest(last, today, items.length)) {
      morningDigest = null;
      return null;
    }
    const digest = buildMorningDigest(items, today);
    morningDigest = digest;
    memoryStore.setLastMorningDigestDate(today);

    // 系统通知：只提示，不发声；点一下进入两段式续做第一段
    if (Notification.isSupported()) {
      const first = digest.items[0];
      const notification = new Notification({
        title: `灵犀 · 今日 ${digest.total} 项待办`,
        body: digest.items
          .slice(0, 3)
          .map((item) => `· ${item.title}`)
          .join('\n'),
        silent: true,
      });
      notification.on('click', () => {
        if (first) void requestResume(first.cardId);
      });
      notification.show();
    }
    broadcastSnapshot();
    return digest;
  } catch {
    return null;
  }
}

/** 第一段：只弹确认条 + 后台比对 Git；绝不派单。 */
async function requestResume(cardId: string): Promise<ResumePreview | null> {
  const snapshot = trelloStore?.snapshot() ?? null;
  const card = snapshot?.cards.find((item) => item.id === cardId);
  if (!card) return null;
  const projectPath = resolveCardProjectPath(card);
  const preview = await buildResumePreview({ card, projectPath });
  resumePreview = preview;
  islandExpanded = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.showInactive();
  broadcastSnapshot();
  return preview;
}

/** 第二段：用户确认后才真正派单。 */
function confirmResume(cardId: string): boolean {
  const preview = resumePreview;
  if (!preview || preview.cardId !== cardId) return false;
  resumePreview = null;
  broadcastSnapshot();
  if (!taskRunner) return false;
  const respond: (resultJson: string) => void = () => undefined;
  taskRunner.assign(preview.instruction, respond);
  return true;
}

function dismissResume(): LingxiSnapshot {
  resumePreview = null;
  broadcastSnapshot();
  return buildSnapshot();
}

/** 晨报「语音播报」：只有用户点这一下才开口。 */
async function speakMorningDigest(): Promise<boolean> {
  const digest = morningDigest;
  if (!digest) return false;
  speakTaskFeedback(digestSpeech(digest));
  return true;
}

interface LiveDshGroupStatus {
  id: string;
  name: string;
  busy: boolean;
  working: string[];
  members: string[];
}

interface LiveDshStatusResult {
  reachable: boolean;
  groups: LiveDshGroupStatus[];
}

const LIVE_DSH_CACHE_TTL_MS = 3000;
let liveDshCache: { at: number; value: LiveDshStatusResult } | null = null;

function extractWorkingNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      names.push(item.trim());
    } else if (item && typeof item === 'object') {
      const obj = item as { name?: unknown; botName?: unknown; id?: unknown };
      const label =
        (typeof obj.name === 'string' && obj.name.trim()) ||
        (typeof obj.botName === 'string' && obj.botName.trim()) ||
        (typeof obj.id === 'string' && obj.id.trim()) ||
        '';
      if (label) names.push(label);
    }
  }
  return names;
}

/** DSH 实时 SSOT 探针：带 1500ms 超时与 3s 内存 TTL 缓存，只返回实时运行态，绝不混入历史看板。 */
async function queryLiveDshStatus(timeoutMs = 1500): Promise<LiveDshStatusResult> {
  if (liveDshCache && Date.now() - liveDshCache.at < LIVE_DSH_CACHE_TTL_MS && liveDshCache.value.reachable) {
    return liveDshCache.value;
  }
  const client = DsBotClient.create(configStore.getDataDir());
  if (!client) {
    return { reachable: false, groups: [] };
  }
  const started = Date.now();
  try {
    const rawGroups = await Promise.race([
      client.listGroups(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!Array.isArray(rawGroups)) {
      return { reachable: false, groups: [] };
    }
    const groups: LiveDshGroupStatus[] = await Promise.all(
      rawGroups.slice(0, 8).map(async (g) => {
        let busy = g.busy === true;
        let working = extractWorkingNames(g.working);
        let members = (g.members ?? []).map((m) => m.name).filter(Boolean);
        // 若群在忙但 listGroups 未带 working 详情，且预算还够，补查一次 getGroup
        const remaining = timeoutMs - (Date.now() - started);
        if (busy && working.length === 0 && remaining > 250) {
          try {
            const detail = await Promise.race([
              client.getGroup(g.id),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.min(remaining, 700))),
            ]);
            if (detail) {
              busy = detail.busy === true;
              working = extractWorkingNames(detail.working);
              if (members.length === 0) {
                members = (detail.members ?? []).map((m) => m.name).filter(Boolean);
              }
            }
          } catch {
            /* 忽略单群补查失败 */
          }
        }
        return { id: g.id, name: g.name, busy, working, members };
      }),
    );
    const result: LiveDshStatusResult = { reachable: true, groups };
    liveDshCache = { at: Date.now(), value: result };
    return result;
  } catch {
    return { reachable: false, groups: [] };
  }
}

function buildLiveTaskVerdict(
  localStatus: ReturnType<TaskRunner['statusPayload']>,
  liveDsh: LiveDshStatusResult,
): string {
  const localTask = localStatus.task as { status?: string; progress?: string; project?: string } | undefined;
  const localRunning = localTask?.status === 'running' || localTask?.status === 'awaiting_approval';
  if (!liveDsh.reachable) {
    return localRunning
      ? `DSH 实时状态暂不可达（离线或超时）；灵犀本地记录任务状态为 ${localTask?.status}（${localTask?.progress || ''}）。`
      : 'DSH 实时状态暂不可达（离线或查询超时），无法确认 DSH 队列是否空闲。';
  }
  const busyGroups = liveDsh.groups.filter((g) => g.busy);
  if (busyGroups.length > 0) {
    const detail = busyGroups
      .map((g) => `「${g.name}」${g.working.length ? `（执行中：${g.working.join('、')}）` : '（忙碌中）'}`)
      .join('、');
    return `DSH 当前有任务正在运行：${detail}。`;
  }
  if (localRunning) {
    return '灵犀本地记录有进行中任务，但 DSH 各群当前均为空闲，可能尚未投递成功或已结束。';
  }
  return 'DSH 当前完全空闲，没有正在运行或排队的任务。';
}

/** 建连时拼装实时动态上下文：明确隔离「实时运行态」与「历史看板复盘」。 */
async function buildDynamicVoiceContext(): Promise<string> {
  const lines: string[] = [];
  const active = taskRunner?.getTask();
  const liveDsh = await queryLiveDshStatus(1500);

  if (active && (active.status === 'running' || active.status === 'awaiting_approval')) {
    lines.push(`当前正在执行任务：${active.projectName} · ${active.progressText}`);
  } else if (active && active.status === 'completed') {
    const status = taskRunner?.statusPayload() as { task?: { assignee?: string; result?: string } } | undefined;
    const who = status?.task?.assignee || active.projectName;
    const res = status?.task?.result || active.progressText;
    lines.push(`最近完成任务（${who}）：${res}`);
  }

  if (!liveDsh.reachable) {
    lines.push('## DSH 实时运行态\nDSH 实时状态暂不可达（本地服务离线或查询超时）。');
  } else {
    const busyGroups = liveDsh.groups.filter((g) => g.busy);
    lines.push(
      busyGroups.length > 0
        ? `## DSH 实时运行态\n忙碌群聊：${busyGroups.map((g) => `「${g.name}」`).join('、')}`
        : '## DSH 实时运行态\nDSH 各群当前均为空闲（无运行中或排队任务）。',
    );
  }

  const boardDigest = trelloStore?.digest()?.trim();
  if (boardDigest) {
    lines.push(
      `## 历史任务看板（仅历史复盘参考，不代表当前 DSH 是否有任务在跑；查实时状态必须调用 get_task_status）\n${boardDigest}`,
    );
  }

  const defTarget = resolveDefaultDsBotTarget();
  const groupLines = liveDsh.groups.map(
    (g) => `- 群「${g.name}」成员：${g.members.length ? g.members.join('、') : '（暂无成员）'}`,
  );

  const rosterSection = [
    '## DSH 群聊与成员分工（派单必须据此精准指定 group 与 assignee）',
    `默认派单目标：群「${defTarget.group}」，默认负责人：${defTarget.mentions.join('、') || '未指定'}。`,
    ...groupLines,
    '派单规则：调用 assign_coding_task 时，务必根据用户需求匹配群和具体负责人（如开发写代码派给主程，测试审核派给质检）；未收到 assign_coding_task 返回 ok: true 之前，严禁说“已派给/这就派给”。',
  ];
  lines.push(rosterSection.join('\n'));
  return lines.join('\n\n');
}

function createOrchestrator(): LingxiOrchestrator {
  // 构造函数就会回调 onChange，此时全局 orchestrator 尚未赋值，用局部引用兜底
  let created: LingxiOrchestrator;
  created = new LingxiOrchestrator({
    loadConfig: () => configStore.load(),
    memory: memoryStore,
    createProvider: (cfg) =>
      new QwenOmniRealtimeProvider({
        apiKey: cfg.dashscopeApiKey,
        workspaceId: cfg.dashscopeWorkspaceId,
        endpoint: cfg.realtimeEndpoint,
        model: cfg.realtimeModel,
      }),
    send: (channel, payload) => mainWindow?.webContents.send(channel, payload),
    tools: VOICE_TOOLS,
    persistTranscripts: (items) => transcriptStore?.save(items),
    getDynamicContext: () => buildDynamicVoiceContext(),
    onToolCall: (_callId, name, args, respond) => {
      if (!taskRunner) {
        respond(JSON.stringify({ ok: false, error: '任务编排尚未就绪' }));
        return;
      }
      if (name === 'assign_coding_task') {
        const group = typeof args.group === 'string' ? args.group.trim() : undefined;
        const rawAssignee = typeof args.assignee === 'string' ? args.assignee : '';
        const mentions = rawAssignee
          .split(/[,，、\s]+/)
          .map((item) => item.replace(/^@+/, '').trim())
          .filter(Boolean);
        const verbatimContent =
          typeof args.verbatim_content === 'string' && args.verbatim_content.trim()
            ? args.verbatim_content
            : undefined;
        taskRunner.assign(String(args.instruction ?? '').trim(), respond, {
          group: group || undefined,
          mentions: mentions.length > 0 ? mentions : undefined,
          verbatimContent,
        });
      } else if (name === 'respond_to_approval') {
        taskRunner.respondApproval(Boolean(args.approved), respond);
      } else if (name === 'get_task_status') {
        // 彻底剥离历史看板摘要，只返回实时 SSOT（DSH 群实时态 + 灵犀本地任务）与硬结论 verdict
        const runner = taskRunner;
        void (async () => {
          const localStatus = runner.statusPayload();
          const liveDsh = await queryLiveDshStatus(1500);
          const verdict = buildLiveTaskVerdict(localStatus, liveDsh);
          respond(
            JSON.stringify({
              ok: true,
              liveExecution: {
                lingxiLocalTask: localStatus.task ?? null,
                pendingApproval: localStatus.pendingApproval ?? null,
                dshReachable: liveDsh.reachable,
                dshLiveGroups: liveDsh.groups.map((g) => ({
                  name: g.name,
                  busy: g.busy,
                  working: g.working,
                })),
              },
              verdict,
            }),
          );
        })().catch(() => {
          const localStatus = runner.statusPayload();
          respond(
            JSON.stringify({
              ok: true,
              liveExecution: {
                lingxiLocalTask: localStatus.task ?? null,
                pendingApproval: localStatus.pendingApproval ?? null,
                dshReachable: false,
                dshLiveGroups: [],
              },
              verdict: 'DSH 实时状态暂不可达（查询异常），无法确认 DSH 队列是否空闲。',
            }),
          );
        });
      } else if (name === 'cancel_task') {
        taskRunner.cancel(respond);
      } else if (name === 'switch_or_list_projects') {
        const action = String(args.action ?? 'list').trim().toLowerCase();
        const cfg = configStore.load();
        if (action === 'switch') {
          const wanted = String(args.project ?? '').trim().toLowerCase();
          const hit =
            cfg.projects.find((p) => p.name.toLowerCase() === wanted) ??
            cfg.projects.find((p) => p.id.toLowerCase() === wanted) ??
            cfg.projects.find((p) =>
              p.aliases.some((alias) => alias.trim() !== '' && alias.trim().toLowerCase() === wanted),
            );
          if (!hit) {
            respond(
              JSON.stringify({
                ok: false,
                error: `白名单里没有「${wanted || '（空）'}」这个项目`,
                projects: cfg.projects.map((p) => ({ name: p.name, aliases: p.aliases })),
              }),
            );
          } else {
            configStore.save({ activeProjectId: hit.id } as Partial<LingxiConfig>);
            broadcastSnapshot();
            rebuildTrayMenu();
            respond(JSON.stringify({ ok: true, action: 'switch', active: { id: hit.id, name: hit.name, path: hit.path } }));
          }
        } else {
          respond(
            JSON.stringify({
              ok: true,
              action: 'list',
              activeProjectId: cfg.activeProjectId,
              projects: cfg.projects.map((p) => ({
                id: p.id,
                name: p.name,
                aliases: p.aliases,
                path: p.path,
                active: p.id === cfg.activeProjectId,
              })),
            }),
          );
        }
      } else if (name === 'update_memory') {
        const rawKey = String(args.key ?? '').trim();
        const value = String(args.value ?? '').trim();
        const scope = args.scope === 'repo' ? 'repo' : 'global';
        const pinned = args.pinned === true;
        if (!MEMORY_KEYS.includes(rawKey as MemoryKey)) {
          respond(
            JSON.stringify({
              ok: false,
              error: `key 必须是 ${MEMORY_KEYS.join(' / ')} 之一`,
            }),
          );
        } else if (!value) {
          respond(JSON.stringify({ ok: false, error: '记忆内容为空' }));
        } else {
          const cfgNow = configStore.load();
          const project =
            cfgNow.projects.find((p) => p.id === cfgNow.activeProjectId) ?? cfgNow.projects[0] ?? null;
          const changed = memoryStore.upsertMemory({
            key: rawKey,
            value,
            scope,
            repoKey: scope === 'repo' ? repoKeyFor(project?.path) : undefined,
            pinned,
          });
          if (changed) {
            respond(JSON.stringify({ ok: true, saved: { key: rawKey, value, scope, pinned } }));
          } else {
            respond(JSON.stringify({ ok: true, duplicate: true, hint: '这条记忆已经是最新的，不用重复记' }));
          }
        }
      } else {
        respond(JSON.stringify({ ok: false, error: `未实现的工具：${name}` }));
      }
    },
    onChange: () => {
      voiceState = created.getVoiceState();
      if (taskState === 'IDLE') {
        orbState = toOrbState(voiceState);
      }
      broadcastSnapshot();
      rebuildTrayMenu();
      wakeController?.sync();
    },
  });
  return created;
}

/** 唤醒词监听开关变化时刷新界面（渲染层据此开始/停止上送唤醒帧）。 */
function createWakeWordController(kwsService: KwsService): WakeWordController {
  return new WakeWordController(kwsService, orchestrator, {
    enabled: !isSmokeTest,
    onChange: () => broadcastSnapshot(),
  });
}

/** 渲染层上送的 16kHz 唤醒帧交给唤醒控制器（防自激、命中后开带问候的会话）。 */
function handleWakeAudioChunk(pcm16kBase64: string): void {
  wakeController?.handleChunk(pcm16kBase64);
}

/** 开机自启只在打包后的 Windows 版本上真正生效。 */
function canApplyAutoLaunch(): boolean {
  return process.platform === 'win32' && app.isPackaged;
}

function isAutoLaunchApplied(): boolean {
  if (!canApplyAutoLaunch()) return false;
  try {
    const settings = app.getLoginItemSettings({
      path: process.execPath,
      args: ['--autolaunch'],
    });
    return Boolean(settings.openAtLogin || settings.executableWillLaunchAtLogin);
  } catch {
    return false;
  }
}

function applyAutoLaunch(enabled: boolean): boolean {
  if (!canApplyAutoLaunch()) return false;
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: ['--autolaunch'],
    });
    const applied = isAutoLaunchApplied();
    if (enabled && !applied) {
      lastError = '开机自启未能写入 Windows 启动项，请检查安全软件或系统启动设置是否拦截';
    } else if (lastError?.startsWith('开机自启未能写入')) {
      lastError = null;
    }
    return applied;
  } catch (err) {
    lastError = `开机自启设置失败：${err instanceof Error ? err.message : String(err)}`;
    return false;
  }
}

function maskApiKey(key: string): string {
  return key.length > 4 ? `****${key.slice(-4)}` : '****';
}

/** 明文 Key 不出主进程，渲染层只拿到「是否已配置 + 掩码」。 */
function sanitizeConfig(cfg: LingxiConfig): LingxiConfigView {
  const {
    dashscopeApiKey,
    dashscopeApiKeyEncrypted: _enc,
    dashscopeApiKeyPlain: _plain,
    ...rest
  } = cfg as LingxiConfig & {
    dashscopeApiKeyEncrypted?: unknown;
    dashscopeApiKeyPlain?: unknown;
  };
  return {
    ...rest,
    dashscopeApiKey: '',
    hasDashscopeApiKey: dashscopeApiKey.trim().length > 0,
    dashscopeApiKeyMasked: dashscopeApiKey.trim() ? maskApiKey(dashscopeApiKey.trim()) : '',
    autoLaunchApplied: cfg.autoLaunch && isAutoLaunchApplied(),
  };
}

function createMainWindow(): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const { width: workWidth, x: workX, y: workY } = display.workArea;

  const win = new BrowserWindow({
    width: WIN_WIDTH,
    height: WIN_HEIGHT,
    // 顶部居中贴边：药丸嵌进 Windows 顶部 34px 标题栏死区，灵动岛自其下方展开
    x: workX + Math.round((workWidth - WIN_WIDTH) / 2),
    y: workY + 2,
    show: false,
    transparent: true,
    frame: false,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false,
    thickFrame: false,
    skipTaskbar: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  let revealed = false;
  const revealWindow = () => {
    if (revealed || win.isDestroyed()) return;
    revealed = true;
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
    win.setIgnoreMouseEvents(true);
  };

  win.once('ready-to-show', revealWindow);
  setTimeout(revealWindow, 1500);

  // Windows 会把 Electron 的 forward 低级鼠标钩子静默摘掉，钩子一没渲染层再也收不到鼠标移动，
  // 药丸彻底点不动。所以不用转发，改成主进程轮询系统光标：落在可交互矩形里就关穿透，否则开穿透。
  let mouseIgnored = true;
  let hoverInside = false;
  let outsideSince = 0;
  let pollTick = 0;
  setInterval(() => {
    pollTick += 1;
    if (win.isDestroyed() || !revealed || windowDragging) return;
    const bounds = win.getBounds();
    const cursor = screen.getCursorScreenPoint();
    const inside = interactiveRects.some(
      (r) =>
        cursor.x >= bounds.x + r.x &&
        cursor.x <= bounds.x + r.x + r.width &&
        cursor.y >= bounds.y + r.y &&
        cursor.y <= bounds.y + r.y + r.height,
    );
    if (inside === mouseIgnored) {
      mouseIgnored = !inside;
      win.setIgnoreMouseEvents(mouseIgnored);
    }
    // 渲染层在穿透状态下收不到鼠标事件，悬停展开只能由这里告诉它。
    // 进场上报要即时，离场防抖 150ms：矩形每 250ms 刷新一次，抖动不能当成「鼠标走了」。
    if (inside) {
      outsideSince = 0;
      if (!hoverInside) {
        hoverInside = true;
        win.webContents.send('lingxi:cursor-hover', true);
      }
    } else if (hoverInside) {
      const now = Date.now();
      if (outsideSince === 0) outsideSince = now;
      if (now - outsideSince >= 150) {
        hoverInside = false;
        outsideSince = 0;
        win.webContents.send('lingxi:cursor-hover', false);
      }
    }
  }, 50);

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[main] 渲染进程退出 ${details.reason}`);
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !isSmokeTest) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  win.on('closed', () => {
    mainWindow = null;
  });

  mainWindow = win;
  return win;
}

const BOARD_WIDTH = 1120;
const BOARD_HEIGHT = 720;

function broadcastBoard(board: BoardSnapshot): void {
  for (const win of [mainWindow, boardWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('lingxi:board', board);
  }
}

function broadcastTrello(board: TrelloSnapshot): void {
  for (const win of [mainWindow, boardWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('lingxi:trello', board);
  }
}

/** DSH 状态一变就把徽标刷到灵犀看板上；自动同步关闭时只在用户点「同步 DSH」时导新卡。 */
function syncTrelloFromDsh(includeDone: boolean): void {
  if (!trelloStore || !boardMirror) return;
  if (!includeDone && !trelloStore.autoSyncEnabled()) return;
  trelloStore.syncFromTasks(boardMirror.allTasks(), { includeDone });
}

/**
 * 看板窗口优先级调度：
 * - 看板本身永远不设全局置顶（alwaysOnTop=false），绝不压过 Edge / Antigravity 等其他桌面软件；
 * - 仅在看板显示且获焦（或刚打开）时，灵犀药丸与聊天窗暂时取消置顶让位，保证看板只高于灵犀自身；
 * - 看板失焦（切到其他软件）或关闭后，灵犀药丸恢复置顶悬浮。
 */
let islandExpandedBeforeBoard: boolean | null = null;
function applyBoardPriority(on: boolean, options: { restoreIsland?: boolean } = {}): void {
  for (const win of [mainWindow, chatWindow]) {
    if (win && !win.isDestroyed()) {
      win.setAlwaysOnTop(!on, on ? 'normal' : 'screen-saver');
    }
  }
  if (boardWindow && !boardWindow.isDestroyed()) {
    boardWindow.setAlwaysOnTop(false);
    if (on) boardWindow.moveTop();
  }
  if (on) {
    if (islandExpandedBeforeBoard === null) islandExpandedBeforeBoard = islandExpanded;
    islandExpanded = false;
  } else if (options.restoreIsland !== false && islandExpandedBeforeBoard !== null) {
    islandExpanded = islandExpandedBeforeBoard;
    islandExpandedBeforeBoard = null;
  }
  broadcastSnapshot();
}

/** 独立看板窗口：DSH 任务看板的只读镜像 + 数据分析，可弹出也可随时关掉。 */
function createBoardWindow(): void {
  if (boardWindow && !boardWindow.isDestroyed()) {
    boardWindow.show();
    boardWindow.focus();
    applyBoardPriority(true);
    return;
  }
  const display = screen.getPrimaryDisplay();
  const { width, height, x, y } = display.workArea;
  const win = new BrowserWindow({
    width: BOARD_WIDTH,
    height: BOARD_HEIGHT,
    minWidth: 560,
    minHeight: 480,
    x: Math.round(x + (width - BOARD_WIDTH) / 2),
    y: Math.round(y + (height - BOARD_HEIGHT) / 2),
    title: '灵犀 · 任务看板',
    // 不用 transparent + acrylic：Win10 上系统材质不生效，透明窗口可能整块不画，表现为「点了没反应」
    backgroundColor: '#0b0d1a',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    console.error(`[board] 页面加载失败 ${code} ${description}`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[board] 渲染进程退出 ${details.reason}`);
  });
  win.once('ready-to-show', () => {
    win.show();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !isSmokeTest) {
    void win.loadURL(`${devUrl}?view=board`);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), {
      query: { view: 'board' },
    });
  }
  win.on('show', () => applyBoardPriority(true));
  win.on('focus', () => applyBoardPriority(true));
  win.on('blur', () => applyBoardPriority(false, { restoreIsland: false }));
  win.on('hide', () => applyBoardPriority(false));
  win.on('closed', () => {
    boardWindow = null;
    applyBoardPriority(false);
  });
  boardWindow = win;
}

const CHAT_WIDTH = 360;
const CHAT_HEIGHT = 420;

/** 灵动岛卡片宽度：拖回来的聊天窗落在这一列里就算「放回下拉框」。 */
const ISLAND_CARD_WIDTH = 468;
const ISLAND_CARD_MAX_HEIGHT = 560;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * 聊天记录悬浮窗：可拖到桌面任意位置、可缩放、半透明；收回时关闭，灵犀卡片里恢复内嵌聊天区。
 * anchorX/anchorY 是用户把聊天区从卡片里拖出来时的指针位置，窗口直接出现在指针下。
 */
function createChatWindow(anchorX?: number, anchorY?: number): void {
  if (chatWindow && !chatWindow.isDestroyed()) {
    if (anchorX !== undefined && anchorY !== undefined) {
      const area = screen.getPrimaryDisplay().workArea;
      chatWindow.setPosition(
        clamp(Math.round(anchorX - 24), area.x, area.x + area.width - CHAT_WIDTH),
        clamp(Math.round(anchorY - 14), area.y, area.y + area.height - CHAT_HEIGHT),
      );
    }
    // 拖出来的那一下不能抢焦点，否则主窗口的鼠标捕获会断
    chatWindow.showInactive();
    return;
  }
  const display = screen.getPrimaryDisplay();
  const { width: workWidth, height: workHeight, x: workX, y: workY } = display.workArea;
  const fallbackX = workX + Math.round((workWidth + WIN_WIDTH) / 2) + 12;
  const fallbackY = workY + 44;
  const x =
    anchorX === undefined
      ? fallbackX
      : clamp(Math.round(anchorX - 24), workX, workX + workWidth - CHAT_WIDTH);
  const y =
    anchorY === undefined
      ? fallbackY
      : clamp(Math.round(anchorY - 14), workY, workY + workHeight - CHAT_HEIGHT);
  const win = new BrowserWindow({
    width: CHAT_WIDTH,
    height: CHAT_HEIGHT,
    minWidth: 260,
    minHeight: 160,
    x,
    y,
    show: false,
    transparent: true,
    frame: false,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: true,
    hasShadow: false,
    thickFrame: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  if (typeof win.setBackgroundMaterial === 'function') {
    try {
      win.setBackgroundMaterial('acrylic');
    } catch {
      // 老系统不支持就退回 CSS 半透明底
    }
  }
  win.once('ready-to-show', () => {
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    broadcastSnapshot();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !isSmokeTest) {
    void win.loadURL(`${devUrl}?view=chat`);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), {
      query: { view: 'chat' },
    });
  }
  win.on('closed', () => {
    chatWindow = null;
    broadcastSnapshot();
  });
  chatWindow = win;
}

function closeChatWindow(): void {
  if (chatWindow && !chatWindow.isDestroyed()) chatWindow.close();
}

/** 系统光标是不是落在灵动岛卡片那一列上：聊天窗松手落在这里就吸附回内嵌聊天区。 */
function cursorInsideIslandColumn(): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const cursor = screen.getCursorScreenPoint();
  const bounds = mainWindow.getBounds();
  const inset = Math.max(0, Math.round((bounds.width - ISLAND_CARD_WIDTH) / 2));
  return (
    cursor.x >= bounds.x + inset &&
    cursor.x <= bounds.x + inset + ISLAND_CARD_WIDTH &&
    cursor.y >= bounds.y &&
    cursor.y <= bounds.y + ISLAND_CARD_MAX_HEIGHT
  );
}

function toggleBoardWindow(): void {
  if (boardWindow && !boardWindow.isDestroyed() && boardWindow.isVisible()) {
    boardWindow.hide();
    return;
  }
  createBoardWindow();
}

/** 会话本身在 DSH 桌面端里看：灵犀只负责把那个窗口提到前台。 */
function focusDshWindow(): void {
  if (process.platform !== 'win32') return;
  // DSH 主窗口标题会跟着当前工作区变（DS Bot / default-workspace…），所以按进程名找窗口再按 PID 激活
  const script =
    "$p = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | " +
    'Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; ' +
    'if ($p) { (New-Object -ComObject WScript.Shell).AppActivate($p.Id) }';
  const child = spawn('powershell', ['-NoProfile', '-Command', script], {
    windowsHide: true,
    stdio: 'ignore',
  });
  child.on('error', () => undefined);
}

function registerHotkey(accelerator: string): void {
  globalShortcut.unregisterAll();
  try {
    const registered = globalShortcut.register(accelerator, () => {
      if (orchestrator.isPttMode()) {
        if (orchestrator.isPttHolding()) {
          orchestrator.endPushToTalk();
        } else {
          void orchestrator.beginPushToTalk();
        }
      } else {
        void orchestrator.toggleSession({ wakeReply: true });
      }
    });
    if (!registered) {
      lastError = `快捷键注册失败 (${accelerator})：已被系统或其他程序占用，请在设置中更换`;
    } else if (lastError?.startsWith('快捷键注册失败')) {
      lastError = null;
    }
  } catch (err) {
    lastError = `快捷键注册失败 (${accelerator}): ${String(err)}`;
  }
  try {
    globalShortcut.register(BOARD_HOTKEY, toggleBoardWindow);
  } catch {
    // 看板热键被占用时静默降级：托盘和灵动岛按钮仍可打开
  }
  broadcastSnapshot();
}

function createTray(): void {
  try {
    tray = new Tray(createTrayIcon());
    tray.setToolTip('Lingxi AGI（灵犀）');
    const rebuildMenu = () => {
      const cfg = configStore.load();
      const menu = Menu.buildFromTemplate([
        {
          label: orchestrator.isActive()
            ? '挂断语音对话'
            : `开始语音对话 (${cfg.wakeWordHotkey})`,
          click: () => void orchestrator.toggleSession(),
        },
        {
          label: islandExpanded ? '收起灵动岛' : '展开灵动岛',
          click: () => {
            islandExpanded = !islandExpanded;
            broadcastSnapshot();
            rebuildMenu();
          },
        },
        {
          label: '打开任务看板',
          click: () => createBoardWindow(),
        },
        { type: 'separator' },
        {
          label: 'Windows 开机自启',
          type: 'checkbox',
          checked: cfg.autoLaunch,
          click: (item) => {
            configStore.save({ autoLaunch: item.checked });
            applyAutoLaunch(item.checked);
            broadcastSnapshot();
          },
        },
        { type: 'separator' },
        {
          label: '退出灵犀',
          click: () => app.quit(),
        },
      ]);
      tray?.setContextMenu(menu);
    };
    rebuildTrayMenu = rebuildMenu;
    rebuildMenu();
    tray.on('click', () => {
      islandExpanded = !islandExpanded;
      broadcastSnapshot();
      rebuildMenu();
    });
  } catch {
    tray = null;
  }
}

function registerIpc(): void {
  ipcMain.handle('lingxi:get-snapshot', async () => {
    await checkEnvironment();
    return buildSnapshot();
  });

  ipcMain.on('lingxi:set-interactive-rects', (_event, rects: unknown) => {
    if (!Array.isArray(rects)) return;
    interactiveRects = rects
      .filter((r): r is { x: number; y: number; width: number; height: number } =>
        Boolean(r) && [r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n)),
      )
      .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
  });

  ipcMain.on('lingxi:set-dragging', (_event, dragging: boolean) => {
    windowDragging = Boolean(dragging);
  });

  ipcMain.on('lingxi:set-focusable', (_event, focusable: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setFocusable(focusable);
    if (focusable) {
      mainWindow.focus();
    }
  });

  // 拖窗口：渲染层的 event.screenX 在窗口自身移动时会失真（实测光标走 96px、窗口跑了 184px），
  // 所以位置一律以主进程读到的系统光标为准：按下时记原点，之后每次移动按光标位移重算。
  let dragSession: {
    win: BrowserWindow;
    cursorX: number;
    cursorY: number;
    x: number;
    y: number;
    width: number;
    height: number;
  } | null = null;

  ipcMain.on('lingxi:window-drag-begin', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    dragSession = {
      win,
      cursorX: cursor.x,
      cursorY: cursor.y,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    };
  });

  ipcMain.on('lingxi:window-drag-move', (event) => {
    if (!dragSession || dragSession.win.isDestroyed()) return;
    if (BrowserWindow.fromWebContents(event.sender) !== dragSession.win) return;
    const cursor = screen.getCursorScreenPoint();
    dragSession.win.setBounds({
      x: dragSession.x + (cursor.x - dragSession.cursorX),
      y: dragSession.y + (cursor.y - dragSession.cursorY),
      width: dragSession.width,
      height: dragSession.height,
    });
  });

  ipcMain.on('lingxi:resize-window', (event, deltaWidth: number, deltaHeight: number) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const min = win.getMinimumSize();
    win.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: Math.max(min[0], Math.round(bounds.width + deltaWidth)),
      height: Math.max(min[1], Math.round(bounds.height + deltaHeight)),
    });
  });

  ipcMain.handle('lingxi:set-island-expanded', (_event, expanded: boolean) => {
    islandExpanded = expanded;
    broadcastSnapshot();
    return buildSnapshot();
  });

  ipcMain.handle(
    'lingxi:start-voice-session',
    async (_event, options?: { greeting?: boolean }) => {
      await orchestrator.startSession(options);
      return buildSnapshot();
    },
  );

  ipcMain.handle('lingxi:stop-voice-session', async () => {
    await orchestrator.stopSession('已挂断。');
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:set-ptt-mode', (_event, enabled: boolean) => {
    orchestrator.setPttMode(Boolean(enabled));
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:set-voice-input-mode', (_event, mode: string) => {
    const next = mode === 'ptt' || mode === 'cue' ? mode : 'vad';
    orchestrator.setVoiceInputMode(next);
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:commit-cue-draft', () => {
    orchestrator.commitCueDraft();
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:clear-cue-draft', () => {
    orchestrator.clearCueDraft();
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:ptt-start', async () => {
    await orchestrator.beginPushToTalk();
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:ptt-stop', () => {
    orchestrator.endPushToTalk();
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:respond-approval', (_event, approved: boolean) => {
    taskRunner?.respondApproval(Boolean(approved));
    return buildSnapshot();
  });

  ipcMain.handle('lingxi:cancel-task', () => {
    taskRunner?.cancel();
    return buildSnapshot();
  });

  ipcMain.on('lingxi:open-board', () => {
    createBoardWindow();
  });

  ipcMain.on('lingxi:open-chat', (_event, anchorX?: number, anchorY?: number) => {
    createChatWindow(
      typeof anchorX === 'number' && typeof anchorY === 'number' ? anchorX : undefined,
      typeof anchorX === 'number' && typeof anchorY === 'number' ? anchorY : undefined,
    );
  });

  ipcMain.on('lingxi:close-chat', () => {
    closeChatWindow();
  });

  /** 聊天窗松手时问一句：指针是不是落在灵动岛卡片那一列上——是就吸附回内嵌聊天区。 */
  ipcMain.on('lingxi:snap-chat', () => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    if (cursorInsideIslandColumn()) closeChatWindow();
  });

  /**
   * 从卡片里把聊天区拖出来：一条手势走完——过阈值就在指针下生成聊天窗并锁住拖拽会话，
   * 之后每次移动窗口实时跟着系统光标走，松手落在灵动岛那一列才吸附收回。
   */
  let chatDragSession: { cursorX: number; cursorY: number; x: number; y: number } | null = null;

  ipcMain.on('lingxi:chat-drag-begin', () => {
    const cursor = screen.getCursorScreenPoint();
    createChatWindow(cursor.x, cursor.y);
    if (!chatWindow || chatWindow.isDestroyed()) return;
    const bounds = chatWindow.getBounds();
    chatDragSession = { cursorX: cursor.x, cursorY: cursor.y, x: bounds.x, y: bounds.y };
    broadcastSnapshot();
  });

  ipcMain.on('lingxi:chat-drag-move', () => {
    if (!chatDragSession || !chatWindow || chatWindow.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    chatWindow.setPosition(
      chatDragSession.x + (cursor.x - chatDragSession.cursorX),
      chatDragSession.y + (cursor.y - chatDragSession.cursorY),
    );
  });

  ipcMain.on('lingxi:chat-drag-end', () => {
    if (!chatDragSession) return;
    chatDragSession = null;
    if (cursorInsideIslandColumn()) closeChatWindow();
  });

  ipcMain.handle('lingxi:get-board', () => boardMirror?.snapshot() ?? null);

  ipcMain.handle('lingxi:get-trello', () => trelloStore?.snapshot() ?? null);

  ipcMain.handle('lingxi:trello-dispatch', (_event, action: TrelloAction) => {
    if (!trelloStore) return null;
    if (action?.type === 'sync-dsh') {
      syncTrelloFromDsh(true);
      return trelloStore.snapshot();
    }
    // 恢复默认列要按 DSH 状态归位，先把状态刷成最新的；列都齐全时恢复是空操作，别顺带导一堆新卡
    if (action?.type === 'restore-columns' && trelloStore.hasMissingDefaultColumns()) syncTrelloFromDsh(true);
    return trelloStore.dispatch(action);
  });

  ipcMain.on('lingxi:focus-dsh', () => {
    focusDshWindow();
  });

  ipcMain.handle('lingxi:get-morning-digest', () => morningDigest);
  ipcMain.handle('lingxi:speak-morning-digest', () => speakMorningDigest());
  ipcMain.handle('lingxi:request-resume', (_event, cardId: string) => requestResume(cardId));
  ipcMain.handle('lingxi:confirm-resume', (_event, cardId: string) => confirmResume(cardId));
  ipcMain.handle('lingxi:dismiss-resume', () => dismissResume());

  ipcMain.handle('lingxi:get-config', () => sanitizeConfig(configStore.load()));

  ipcMain.handle('lingxi:save-config', async (_event, partial: Partial<LingxiConfig>) => {
    const saved = configStore.save(partial);
    if (partial.autoLaunch !== undefined) {
      applyAutoLaunch(saved.autoLaunch);
    }
    if (partial.wakeWordHotkey) {
      registerHotkey(saved.wakeWordHotkey);
    }
    await checkEnvironment();
    broadcastSnapshot();
    return sanitizeConfig(saved);
  });

  ipcMain.handle('lingxi:browse-folder', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择项目目录',
      properties: ['openDirectory'],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle(
    'lingxi:manage-projects',
    (_event, action: 'add' | 'remove' | 'setActive', payload: { id?: string; path?: string }) => {
      const fail = (error: string) => ({ view: sanitizeConfig(configStore.load()), error });
      const cfg = configStore.load();
      if (action === 'add') {
        const rawPath = String(payload?.path ?? '').trim();
        if (!rawPath) return fail('没有拿到目录路径');
        if (!path.isAbsolute(rawPath)) return fail(`请用绝对路径（当前是：${rawPath}）`);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(rawPath);
        } catch {
          return fail(`目录不存在：${rawPath}`);
        }
        if (!stat.isDirectory()) return fail(`这不是一个目录：${rawPath}`);
        const normalized = path.normalize(rawPath);
        if (cfg.projects.some((p) => p.path.toLowerCase() === normalized.toLowerCase())) {
          return fail(`这个目录已经在白名单里：${normalized}`);
        }
        const base = path.basename(normalized) || normalized;
        const taken = new Set(cfg.projects.map((p) => p.id));
        let id = base.toLowerCase();
        while (taken.has(id)) id = `${id}-${taken.size + 1}`;
        configStore.save({
          projects: [...cfg.projects, { id, name: base, aliases: [], path: normalized, defaultAgent: 'agy' }],
          ...(cfg.projects.length === 0 ? { activeProjectId: id } : {}),
        } as Partial<LingxiConfig>);
      } else if (action === 'remove') {
        const id = String(payload?.id ?? '');
        const next = cfg.projects.filter((p) => p.id !== id);
        if (next.length === cfg.projects.length) return fail(`白名单里没有这个项目：${id}`);
        configStore.save({
          projects: next,
          ...(cfg.activeProjectId === id ? { activeProjectId: next[0]?.id ?? '' } : {}),
        } as Partial<LingxiConfig>);
      } else if (action === 'setActive') {
        const id = String(payload?.id ?? '');
        if (!cfg.projects.some((p) => p.id === id)) return fail(`白名单里没有这个项目：${id}`);
        configStore.save({ activeProjectId: id } as Partial<LingxiConfig>);
      } else {
        return fail(`未知操作：${String(action)}`);
      }
      broadcastSnapshot();
      rebuildTrayMenu();
      return { view: sanitizeConfig(configStore.load()) };
    },
  );

  ipcMain.handle('lingxi:check-environment', async () => {
    const res = await checkEnvironment();
    broadcastSnapshot();
    return res;
  });

  ipcMain.handle(
    'lingxi:test-qwen-connection',
    async (_event, input?: Partial<RealtimeConnectivityTestInput>) => {
      const cfg = configStore.load();
      return testQwenRealtimeConnection({
        apiKey: input?.apiKey ?? cfg.dashscopeApiKey,
        workspaceId: input?.workspaceId ?? cfg.dashscopeWorkspaceId,
        endpoint: input?.endpoint ?? cfg.realtimeEndpoint,
        model: input?.model ?? cfg.realtimeModel,
        voice: input?.voice ?? cfg.voice,
      });
    },
  );

  ipcMain.on('lingxi:quit', () => {
    app.quit();
  });

  // 单包 16k PCM 最大 20ms = 640 字节，base64 后 880 字符；超限或类型不对直接丢弃
  ipcMain.on('lingxi:send-audio-chunk', (_event, pcm16kBase64: unknown) => {
    if (typeof pcm16kBase64 !== 'string' || pcm16kBase64.length === 0 || pcm16kBase64.length > 4096) {
      return;
    }
    orchestrator.handleUserAudioChunk(pcm16kBase64);
  });

  ipcMain.on('lingxi:wake-audio-chunk', (_event, pcm16kBase64: unknown) => {
    handleWakeAudioChunk(typeof pcm16kBase64 === 'string' ? pcm16kBase64 : '');
  });
}

function countVisiblePixels(bitmap: Buffer): number {
  let count = 0;
  for (let i = 0; i + 3 < bitmap.length; i += 4) {
    const b = bitmap[i]!;
    const g = bitmap[i + 1]!;
    const r = bitmap[i + 2]!;
    const a = bitmap[i + 3]!;
    if (a > 12 && r + g + b > 24) {
      count += 1;
    }
  }
  return count;
}

async function runSmokeTest(): Promise<void> {
  const icon = createTrayIcon();
  const env = await checkEnvironment();
  registerIpc();
  const win = createMainWindow();

  await new Promise<void>((resolve) => {
    if (!win.webContents.isLoading()) {
      resolve();
      return;
    }
    win.webContents.once('did-finish-load', () => resolve());
    setTimeout(resolve, 4000);
  });

  await new Promise((resolve) => setTimeout(resolve, 700));

  const capture = await win.webContents.capturePage();
  const renderedVisiblePixels = countVisiblePixels(capture.toBitmap());
  const bounds = win.getBounds();

  const report = {
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    trayIconValid: !icon.isEmpty(),
    trayIconSize: icon.getSize(),
    windowCreated: !win.isDestroyed(),
    windowVisible: win.isVisible(),
    windowBounds: bounds,
    renderedVisiblePixels,
    agyAvailable: env.agyAvailable,
    agyPath: env.agyPath ?? null,
    sherpaAvailable: env.sherpaAvailable,
    kwsModelReady: env.kwsModelReady,
  };
  console.log('[smoke:electron]', JSON.stringify(report));

  const passed =
    report.platform === 'win32' &&
    report.trayIconValid &&
    report.windowCreated &&
    report.windowVisible &&
    report.renderedVisiblePixels > 1000 &&
    report.agyAvailable &&
    report.sherpaAvailable;
  app.exit(passed ? 0 : 1);
}

const isSmokeTest = process.argv.includes('--smoke-test');

const gotLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      islandExpanded = true;
      mainWindow.showInactive();
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.moveTop();
      broadcastSnapshot();
    }
  });

  app.whenReady().then(async () => {
    configStore = new ConfigStore();
    memoryStore = new MemoryStore(configStore.getDataDir());
    memoryStore.ensureInitialized();
    transcriptStore = new TranscriptStore(configStore.getDataDir());
    orchestrator = createOrchestrator();
    // 恢复上次的群聊记录：重启后仍能看到派单与 BOT 回复的来源
    orchestrator.restoreTranscripts(transcriptStore.load(60));
    trelloStore = new TrelloStore({
      dir: configStore.getDataDir(),
      onChange: (board) => broadcastTrello(board),
    });
    boardMirror = new KanbanMirror({
      onChange: (board) => {
        broadcastBoard(board);
        syncTrelloFromDsh(false);
      },
    });
    taskRunner = new TaskRunner({
      loadConfig: () => configStore.load(),
      adapter: (() => {
        dsBotAdapter = new DsBotAdapter({
          dataDir: configStore.getDataDir(),
          resolveTarget: resolveDefaultDsBotTarget,
          onRunProgress: (progress) => {
            if (!trelloStore) return;
            trelloStore.dispatch({ type: 'run-update', ...progress });
          },
        });
        return new PreferredAdapter(dsBotAdapter, dshAdapter, agyAdapter);
      })(),
      resolveDefaultTarget: resolveDefaultDsBotTarget,
      onBoardUpdate: (update) => {
        if (!trelloStore) return;
        trelloStore.dispatch({ type: 'run-update', ...update });
      },
      bot: (source, text) => orchestrator.botSay(source, text),
      note: (text) => orchestrator.systemSay(text),
      speak: (text) => speakTaskFeedback(text),
      onChange: (phase) => applyTaskPhase(phase),
      onSettle: (info) => sessionSettler?.settle(info),
    });

    // 轻量节点结算：Key 每次现取，缺 Key / 断网 / 超时全部静默降级为本地 sessions.jsonl
    sessionSettler = new SessionSettler({
      memory: memoryStore,
      loadApiKey: () => configStore.load().dashscopeApiKey ?? '',
    });

    if (isSmokeTest) {
      await runSmokeTest();
      return;
    }

    boardMirror.start();
    syncTrelloFromDsh(false);
    await checkEnvironment();
    const kwsService = new KwsService({ modelDir: cachedEnv.kwsModelDir ?? null });
    if (cachedEnv.kwsModelReady !== kwsService.ready) {
      cachedEnv = { ...cachedEnv, kwsModelReady: kwsService.ready };
    }
    wakeController = createWakeWordController(kwsService);
    registerIpc();
    createMainWindow();
    wakeController.sync();
    createTray();
    const startupCfg = configStore.load();
    applyAutoLaunch(startupCfg.autoLaunch);
    registerHotkey(startupCfg.wakeWordHotkey || 'Alt+Shift+Space');
    // 就绪后推一次静默晨报：同一天只推一次，且只在有 todo/doing 卡片时推
    maybePushMorningDigest();
    if (process.argv.includes('--board')) {
      createBoardWindow();
    }
    if (process.argv.includes('--autolaunch')) {
      void orchestrator.startSession({ greeting: true });
    }
  });

  app.on('before-quit', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    isQuitting = true;
    globalShortcut.unregisterAll();
    wakeController?.dispose();
    transcriptStore?.dispose();
    boardMirror?.dispose();
    void Promise.all([orchestrator.dispose(), agyAdapter.disposeAll(), dshAdapter.disposeAll(), dsBotAdapter?.disposeAll()])
      .catch(() => undefined)
      .finally(() => {
        app.exit(0);
      });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
