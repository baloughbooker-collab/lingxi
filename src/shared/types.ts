export type VoiceState =
  | 'STANDBY'
  | 'GREETING'
  | 'LISTENING'
  | 'SPEAKING'
  | 'ERROR';

/**
 * 语音输入三档：
 * - vad：自由说，服务端语义断句，说完就答
 * - ptt：按住说，松手才提交本轮
 * - cue：口令结束，只转写不回答，攒成整段指令后由结束口令一次性提交
 */
export type VoiceInputMode = 'vad' | 'ptt' | 'cue';

export type TaskState =
  | 'IDLE'
  | 'WORKING_SILENT'
  | 'AWAITING_APPROVAL'
  | 'REPORTING';

export type OrbVisualState =
  | 'STANDBY'
  | 'LISTENING'
  | 'SPEAKING'
  | 'WORKING_SILENT'
  | 'AWAITING_APPROVAL'
  | 'ERROR';

export interface TranscriptItem {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'bot';
  text: string;
  timestamp: number;
  final: boolean;
  /** bot 娑堟伅鐨勬潵婧愶紙椤圭洰 / 浠ｇ悊鍚嶏級锛岀兢鑱婇噷鏄剧ず涓恒€孌SH 路 椤圭洰銆?*/
  source?: string;
}

export interface ProjectWhitelistItem {
  id: string;
  name: string;
  aliases: string[];
  path: string;
  defaultAgent: 'agy' | 'claude-code' | 'codex' | 'opencode' | 'dsh';
  lastConversationId?: string;
}

export interface PendingApproval {
  approvalId: string;
  taskId: string;
  riskLevel: 'L1' | 'L2' | 'L3';
  riskReason: string;
  actionSummary: string;
  createdAt: number;
}

export interface TaskSummary {
  taskId: string;
  projectId: string;
  projectName: string;
  instruction: string;
  status: 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  progressText: string;
  stepCount: number;
  conversationId?: string;
  startedAt: number;
  endedAt?: number;
  error?: string;
}

export type BoardColumnId = 'acceptance' | 'attention' | 'running' | 'recent';

export interface BoardSignal {
  label: string;
  text: string;
  /** 0 鏈€鎬ワ紝3 鏈€缂擄紱涓?DSH 鐪嬫澘鐨勬帓搴忎竴鑷?*/
  rank: number;
}

export interface BoardTaskView {
  id: string;
  title: string;
  status: string;
  attention: string | null;
  priority: string | null;
  workspace: string;
  sessionId: string | null;
  progressLabel: string;
  subtasksDone: number;
  subtasksTotal: number;
  running: boolean;
  signal: BoardSignal | null;
  reason: string | null;
  nextStep: string | null;
  tags: string[];
  activityAt: number;
  review: { at: number; sessionId: string } | null;
}

export interface BoardAnalytics {
  totals: { tasks: number; backlog: number; in_progress: number; blocked: number; done: number };
  completionTrend: { day: string; count: number }[];
  cycleTimeHours: { median: number; p90: number; sample: number };
  byWorkspace: { name: string; active: number; done: number }[];
  tokens: {
    sessions: number;
    totalTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    maxPressure: number;
  };
  failures: { count: number; rate: number };
  activity: { day: string; count: number }[];
}

/** DSH 鐪嬫澘鐨勫彧璇婚暅鍍忥細鐏电妧涓嶅瓨浠诲姟锛屼换鍔＄湡鐩稿湪 DSH 閲屻€?*/
export interface BoardSnapshot {
  ok: boolean;
  error: string | null;
  generatedAt: number;
  savedAt: number | null;
  columns: Record<BoardColumnId, BoardTaskView[]>;
  /** 姣忓垪鐨勫畬鏁存潯鏁帮紙columns 閲屾瘡鍒楁渶澶氬彧鏀?30 寮犲崱锛?*/
  counts: Record<BoardColumnId, number>;
  analytics: BoardAnalytics | null;
  /** 缁欒闊虫ā鍨嬬殑瀹氶暱鎽樿锛氭瘡娆￠噸鏂扮敓鎴愶紝涓嶈拷鍔犲巻鍙?*/
  digest: string;
}

export interface BoardChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export type TrelloPriority = '' | 'low' | 'normal' | 'high';

/** 鐏电妧鑷繁鐨勭湅鏉垮崱鐗囷細鍒椾綅缃敱鐢ㄦ埛鎵嬪姩鎷栨嫿鍐冲畾锛孌SH 鍙彁渚涚姸鎬佸窘鏍囥€?*/
export interface TrelloCard {
  id: string;
  columnId: string;
  title: string;
  note: string;
  tags: string[];
  priority: TrelloPriority;
  due: string | null;
  checklist: BoardChecklistItem[];
  createdAt: number;
  updatedAt: number;
  /** 鍏宠仈鐨?DSH 浠诲姟 id锛涙湰鍦版柊寤虹殑鍗＄墖涓?null */
  dshTaskId: string | null;
  /** 鐏电妧娲惧崟鍒?DSH 缇よ亰/Bot 鐨?run id锛涜繖绫诲崱鐗囩敱鐏电妧鑷繁寤猴紝涓嶈蛋 DSH 浠诲姟瀵煎叆 */
  runId: string | null;
  /**
   * 杩欎竴鍒楁槸涓嶆槸銆岀郴缁熸浛瀹冮€夌殑銆嶏細鍚屾瀵煎叆銆佸垹鍒楁尓浣嶃€佹仮澶嶅綊浣嶉兘浼氱疆 true锛?   * 鐢ㄦ埛浜叉墜鎷栬繃灏辩疆 false銆傛仮澶嶉粯璁ゅ垪鏃跺彧閲嶆帓 autoPlaced 鐨勫崱鐗囷紝鎵嬪姩鎽嗘斁姘歌繙浼樺厛銆?   */
  autoPlaced: boolean;
  dshStatus: string | null;
  dshSignal: string | null;
  dshProgress: string | null;
  dshRunning: boolean;
  dshActivityAt: number;
  sessionId: string | null;
  /** 派单/结算时抓到的 Git 实时锚点；非 Git 目录或抓取失败时保持 undefined（旧 board.json 无此字段） */
  gitContext?: GitContext;
}

/** 异步 git 指纹：分支、HEAD 提交、脏文件数。抓不到就是 undefined，绝不抛错。 */
export interface GitContext {
  repoPath: string;
  branch: string;
  headCommit: string;
  dirtyFiles: number;
  capturedAt: number;
}

export interface TrelloColumn {
  id: string;
  title: string;
}

export interface TrelloCardPatch {
  title?: string;
  note?: string;
  tags?: string[];
  priority?: TrelloPriority;
  due?: string | null;
  checklist?: BoardChecklistItem[];
}

export type TrelloAction =
  | { type: 'add-column'; title: string }
  | { type: 'rename-column'; id: string; title: string }
  | { type: 'remove-column'; id: string }
  | { type: 'move-column'; id: string; index: number }
  | { type: 'add-card'; columnId: string; title: string; note?: string }
  | { type: 'update-card'; id: string; patch: TrelloCardPatch }
  | { type: 'remove-card'; id: string }
  | { type: 'move-card'; id: string; columnId: string; index: number }
  | { type: 'set-auto-sync'; enabled: boolean }
  | { type: 'restore-columns' }
  | { type: 'sync-dsh' }
  /** 鐏电妧娲惧崟鐨?run 杩涘害锛氭病鏈夊崱鐗囧氨鎸夋爣棰樺缓涓€寮狅紝鏈夊崱鐗囧彧鍒峰窘鏍囷紙绯荤粺鎽嗙殑鍗℃墠璺熺潃鐘舵€佹崲鍒楋級 */
  | {
      type: 'run-update';
      runId: string;
      title?: string;
      note?: string;
      status?: string | null;
      progress?: string | null;
      running?: boolean;
      activityAt?: number;
      sessionId?: string | null;
      /** 异步抓到的 Git 锚点；缺省表示本轮不更新（非 Git 目录即缺省） */
      gitContext?: GitContext;
    };

export const TRELLO_MAX_COLUMNS = 12;
export const TRELLO_MAX_CARDS = 240;

export interface TrelloSnapshot {
  ok: boolean;
  error: string | null;
  revision: number;
  updatedAt: number;
  autoSync: boolean;
  columns: TrelloColumn[];
  /** 鍚屼竴鍒楀唴鐨勫厛鍚庨『搴忓氨鏄繖涓暟缁勭殑鍏堝悗椤哄簭 */
  cards: TrelloCard[];
  counts: Record<string, number>;
  /** 缁欒闊虫ā鍨嬬殑瀹氶暱鎽樿锛氭瘡娆￠噸鏂扮敓鎴愶紝涓嶈拷鍔犲巻鍙?*/
  digest: string;
}

export interface LingxiConfig {
  dashscopeApiKey: string;
  dashscopeWorkspaceId: string;
  realtimeEndpoint: string;
  realtimeModel: string;
  voice: string;
  wakeWordHotkey: string;
  silenceTimeoutSec: number;
  autoLaunch: boolean;
  /** 浠诲姟缁撴灉鏄惁璁╃伒鐘€璇煶鎾姤锛涘叧鎺夊氨鍙湪缇よ亰閲岀湅鏂囧瓧 */
  taskVoiceFeedback: boolean;
  workspaceRoot: string;
  activeProjectId: string;
  projects: ProjectWhitelistItem[];
  /** 鐏电妧娲惧崟鎶曢€掑埌 DSH 鐨勫摢涓兢鑱婏紙缇ゅ悕鎴?id锛夛紱鐣欑┖鐢ㄩ粯璁ょ兢 */
  dsBotGroup?: string;
  /** 娲惧崟鏃?@ 璋侊紙DSH 閲岀殑 Bot 鍚嶏級锛涚暀绌虹敤榛樿涓荤▼ Bot */
  dsBotMentions?: string[];
}

/** 涓嬪彂娓叉煋灞傜殑閰嶇疆瑙嗗浘锛氫笉鍚槑鏂?API Key锛屽彧甯︽槸鍚﹀凡閰嶇疆涓庢帺鐮併€?*/
export interface LingxiConfigView extends Omit<LingxiConfig, 'dashscopeApiKey'> {
  dashscopeApiKey: '';
  hasDashscopeApiKey: boolean;
  dashscopeApiKeyMasked: string;
  /** 寮€鏈鸿嚜鍚槸鍚︾湡姝ｇ敓鏁堬紙浠呮墦鍖呭悗鐨?Windows 鐗堟湰浼氬啓鍏ョ郴缁熺櫥褰曢」锛夈€?*/
  autoLaunchApplied: boolean;
}

/** 项目白名单管理调用的返回：view 永远是最新配置视图，error 存在时给用户看。 */
export interface ProjectManageResult {
  view: LingxiConfigView;
  error?: string;
}

export interface EnvironmentCheckResult {
  agyAvailable: boolean;
  agyPath?: string;
  dshAvailable: boolean;
  dshPath?: string;
  sherpaAvailable: boolean;
  sherpaExports?: string[];
  kwsModelReady: boolean;
  kwsModelDir?: string;
  dashscopeKeyConfigured: boolean;
}

export interface RealtimeConnectivityTestInput {
  apiKey: string;
  workspaceId?: string;
  endpoint?: string;
  model?: string;
  voice?: string;
}

export interface RealtimeConnectivityTestResult {
  ok: boolean;
  latencyMs: number;
  endpoint: string;
  model: string;
  voice: string;
  sessionId?: string;
  message: string;
}

export interface LingxiSnapshot {
  voiceState: VoiceState;
  taskState: TaskState;
  orbState: OrbVisualState;
  islandExpanded: boolean;
  activeProject: ProjectWhitelistItem | null;
  activeTask: TaskSummary | null;
  pendingApproval: PendingApproval | null;
  transcripts: TranscriptItem[];
  lastError: string | null;
  pttMode?: boolean;
  pttHolding?: boolean;
  /** 语音输入模式三档：自由说（自动断句）/ 按住说（手动收尾）/ 口令结束（蓄水池） */
  voiceInputMode?: VoiceInputMode;
  /** 口令结束模式下的蓄水草稿：已录但尚未提交的整段指令 */
  cueDraft?: string;
  /** 口令结束模式下正在蓄水（一段转写已到手、等后续或等口令） */
  cuePending?: boolean;
  /** 待机唤醒词监听中（主进程要求渲染层上送唤醒帧）；缺模型 / 会话中恒为 false。 */
  wakeListening?: boolean;
  /** 当天静默晨报；null 表示今天没有待办或已经推送过。默认绝不自动发声。 */
  morningDigest?: MorningDigest | null;
  /** 两段式续做：用户点了「续做」但还没二次确认时的预览条；null 表示没有待确认项。 */
  resumePreview?: ResumePreview | null;
  /** 记忆库水位：pinned 固定不淘汰的条数、active 可淘汰条数、total 合计；主进程读不到时为 undefined */
  memoryStats?: MemoryStats;
  /** 聊天记录已分离成独立悬浮窗；灵动岛里只留一个收回入口 */
  chatDetached?: boolean;
  /** 看板窗口当前是否可见；灵动岛上的「看板」按钮据此点亮 */
  boardOpen?: boolean;
  env: EnvironmentCheckResult;
}

/** 结构化记忆的条数水位，供灵动岛与看板展示。 */
export interface MemoryStats {
  pinned: number;
  active: number;
  total: number;
}

/** 晨报里的一条待办（来自看板 todo / doing 列）。 */
export interface MorningDigestItem {
  cardId: string;
  title: string;
  columnId: string;
  columnTitle: string;
  /** 卡片关联的项目目录；老卡片可能没有 */
  projectPath: string | null;
  gitContext?: GitContext;
}

/** 每日一次、幂等的静默晨报。 */
export interface MorningDigest {
  /** 本地日期 YYYY-MM-DD，幂等水位就是它 */
  date: string;
  total: number;
  items: MorningDigestItem[];
  createdAt: number;
}

/** 续做预览：只描述「点了续做之后会发生什么」，尚未派单。 */
export interface ResumePreview {
  cardId: string;
  title: string;
  instruction: string;
  projectPath: string | null;
  /** 命中拦截的原因码：branch-changed / head-changed / dirty */
  blockers: string[];
  /** 给用户看的高亮提示，最多两条 */
  messages: string[];
  /** 目标目录当前实时指纹；非 Git 仓库为 undefined（此时不拦截） */
  gitCurrent?: GitContext;
  createdAt: number;
}

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LingxiIpcApi {
  getSnapshot(): Promise<LingxiSnapshot>;
  onSnapshot(callback: (snapshot: LingxiSnapshot) => void): () => void;
  /** 上报主窗口里可交互区域（相对窗口左上角，CSS px），主进程据此决定主窗口吃不吃鼠标 */
  setInteractiveRects(rects: WindowRect[]): void;
  /** 正在拖窗口：期间主窗口不许再切回穿透，否则拖拽会断 */
  setDragging(dragging: boolean): void;
  /** 主进程轮询系统光标的结果：光标是不是落在主窗口可交互区域里（悬停自动展开靠它驱动） */
  onCursorHover(callback: (inside: boolean) => void): () => void;
  setFocusable(focusable: boolean): void;
  /** 拖窗口：越过阈值时先 begin（主进程记下系统光标与窗口原点），之后每次移动调 moveWindow */
  beginWindowDrag(): void;
  /**
   * 拖拽移动一步。位置由主进程读系统光标重算（渲染层 screenX 在窗口自移动时会失真），
   * 所以不需要传位移量。
   */
  moveWindow(): void;
  /** 悬浮窗右下角拖拽缩放（聊天窗用）。 */
  resizeWindow(deltaWidth: number, deltaHeight: number): void;
  setIslandExpanded(expanded: boolean): Promise<LingxiSnapshot>;
  getConfig(): Promise<LingxiConfigView>;
  /** dashscopeApiKey 浼犵┖瀛楃涓茶〃绀烘竻闄ゅ凡瀛?Key锛涗笉浼犲垯淇濈暀鍘熷€笺€?*/
  saveConfig(partial: Partial<LingxiConfig>): Promise<LingxiConfigView>;
  /** 弹出系统目录选择框让用户挑项目目录；取消返回 null。 */
  browseFolder(): Promise<string | null>;
  /** 项目白名单管理：add（带 path）/ remove、setActive（带 id）；返回 { view, error? }。 */
  manageProjects(
    action: 'add' | 'remove' | 'setActive',
    payload: { id?: string; path?: string },
  ): Promise<ProjectManageResult>;
  checkEnvironment(): Promise<EnvironmentCheckResult>;
  testQwenConnection(
    input?: Partial<RealtimeConnectivityTestInput>,
  ): Promise<RealtimeConnectivityTestResult>;
  quitApp(): void;
  /** 涓婇€佷竴鍖?16kHz / 16-bit 鍗曞０閬?PCM锛坆ase64锛夛紝鐢变富杩涚▼缂栨帓鍣ㄨ浆鍙戠粰瀹炴椂璇煶銆?*/
  sendAudioChunk(pcm16kBase64: string): void;
  /** 寮€濮嬩竴娆¤闊充細璇濓紱greeting=true 鏃跺厛鐢辩伒鐘€涓诲姩闂€欍€?*/
  startVoiceSession(options?: { greeting?: boolean }): Promise<LingxiSnapshot>;
  /** 鎸傛柇褰撳墠璇煶浼氳瘽銆?*/
  stopVoiceSession(): Promise<LingxiSnapshot>;
  /** 切换「按住说话（手动收尾）」与「自由对话（自动停顿识别）」；内部映射到三档模式。 */
  setPttMode?(enabled: boolean): Promise<LingxiSnapshot>;
  /** 直接切三档语音输入模式：vad / ptt / cue。 */
  setVoiceInputMode?(mode: VoiceInputMode): Promise<LingxiSnapshot>;
  /** 口令结束模式：立即把蓄水草稿作为一条完整指令提交。 */
  commitCueDraft?(): Promise<LingxiSnapshot>;
  /** 口令结束模式：清空蓄水草稿，不派单。 */
  clearCueDraft?(): Promise<LingxiSnapshot>;
  /** 鎸変綇璇磋瘽锛氭寜涓嬪紑楹︼紙骞舵墦鏂綋鍓嶆挱鎶ワ級銆?*/
  pttStart?(): Promise<LingxiSnapshot>;
  /** 鎸変綇璇磋瘽锛氭澗寮€闂害骞舵彁浜ょ粰妯″瀷鐢熸垚璇煶鍥炲銆?*/
  pttStop?(): Promise<LingxiSnapshot>;
  /** 鎵瑰噯鎴栨嫆缁濆綋鍓嶆寕璧风殑楂橀闄╂搷浣溿€?*/
  respondApproval(approved: boolean): Promise<LingxiSnapshot>;
  /** 鍙栨秷褰撳墠姝ｅ湪鎵ц鎴栫瓑寰呭鎵圭殑鍚庡彴浠诲姟銆?*/
  cancelTask(): Promise<LingxiSnapshot>;
  /** 涓昏繘绋嬩笅鍙戜竴鍖?24kHz / 16-bit 鍗曞０閬?PCM锛坆ase64锛変緵鎾斁闃熷垪杩藉姞銆?*/
  onAudioDelta(callback: (pcm24kBase64: string) => void): () => void;
  /** 鎵撴柇锛氭竻绌烘墍鏈夋湭鎾紦鍐层€?*/
  onClearPlayback(callback: () => void): () => void;
  /** 涓昏繘绋嬭姹傚紑鍚?鍋滄楹﹀厠椋庨噰闆嗐€?*/
  onMicControl(callback: (active: boolean) => void): () => void;
  /** 涓婇€佷竴鍖?16kHz / 16-bit 鍗曞０閬?PCM锛坆ase64锛夌粰涓昏繘绋嬪仛绂荤嚎鍞ら啋璇嶈瘑鍒€?*/
  sendWakeAudioChunk(pcm16kBase64: string): void;
  /** 鎵撳紑鐙珛鐨勭湅鏉跨獥鍙ｏ紙鐏电妧鑷繁鐨?Trello 寮忕湅鏉匡級銆?*/
  openBoard(): void;
  /** 把聊天记录分离成独立悬浮窗：可拖到桌面任意位置、可缩放、半透明。x/y 是拖出时的指针屏幕坐标。 */
  openChat(x?: number, y?: number): void;
  /** 从卡片里把聊天区拖出来：过阈值后开始，窗口跟着系统光标实时走，松手才决定留不留下。 */
  beginChatDrag(): void;
  chatDragMove(): void;
  endChatDrag(): void;
  /** 收回聊天窗，聊天记录回到灵动岛里。 */
  closeChat(): void;
  /** 聊天窗松手时调用：指针落在灵动岛卡片上就吸附回内嵌聊天区。 */
  snapChat(): void;
  /** DSH 鐪嬫澘闀滃儚蹇収锛涗富杩涚▼鍦?DSH 鐘舵€佸彉鍖栨椂涓诲姩鎺ㄩ€併€?*/
  getBoard(): Promise<BoardSnapshot>;
  onBoard(callback: (board: BoardSnapshot) => void): () => void;
  /** 鐏电妧鑷繁鐨勭湅鏉垮揩鐓э紱浠讳綍鏀瑰姩锛堟嫋鎷?澧炲垹鏀?DSH 鍚屾锛夐兘浼氬疄鏃舵帹閫併€?*/
  getTrello(): Promise<TrelloSnapshot>;
  onTrello(callback: (board: TrelloSnapshot) => void): () => void;
  trelloDispatch(action: TrelloAction): Promise<TrelloSnapshot>;
  /** 鎶?DSH 妗岄潰绔獥鍙ｆ彁鍒板墠鍙帮紙浼氳瘽鏈韩浠嶅湪 DSH 閲岀湅锛夈€?*/
  focusDsh(): void;
  /** 静默晨报：取当天摘要（幂等，不发声）。 */
  getMorningDigest(): Promise<MorningDigest | null>;
  /** 晨报「语音播报」按钮：只有用户点这一下才开口。 */
  speakMorningDigest(): Promise<boolean>;
  /** 第一段：点通知/续做 → 只弹确认条 + 后台比对 Git，不派单。 */
  requestResume(cardId: string): Promise<ResumePreview | null>;
  /** 第二段：用户确认后才真正派单。 */
  confirmResume(cardId: string): Promise<boolean>;
  /** 收起续做确认条。 */
  dismissResume(): Promise<LingxiSnapshot>;
}

declare global {
  interface Window {
    lingxi?: LingxiIpcApi;
  }
}

