import type {
  GitContext,
  LingxiConfig,
  PendingApproval,
  ProjectWhitelistItem,
  TaskSummary,
} from '../../src/shared/types';
import type { AgentTaskEvent, CodingAgentAdapter } from './agent/adapter';
import type { ToolResponder } from './orchestrator';
import { captureGitContext } from './board/git-context';
import { classifyRisk } from './safety/safety-guard';

export type TaskPhase = 'idle' | 'working' | 'awaiting_approval' | 'settled';

export interface TaskBoardUpdate {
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
}

export interface TaskTargetOverride {
  group?: string;
  mentions?: string[];
  /** 用户要求原样写入/转交的负载；存在时硬拼到最终任务文本末尾，一字不改 */
  verbatimContent?: string;
}

export interface TaskRunnerHooks {
  loadConfig: () => LingxiConfig;
  adapter: CodingAgentAdapter;
  /** 以项目 BOT 的身份在群聊里回一条消息 */
  bot: (source: string, text: string) => void;
  /** 群聊「系统」行：派单出站指令等需要留痕的内容 */
  note?: (text: string) => void;
  /** 让灵犀用语音播报（主进程按「语音/文字」开关决定是否真的开口） */
  speak: (text: string) => void;
  /** 任务阶段变化：由主进程映射成 taskState / orbState 并刷新快照 */
  onChange: (phase: TaskPhase) => void;
  /** 获取默认派单目标（群与默认负责人），便于工具回传与看板备注 */
  resolveDefaultTarget?: () => { group: string; mentions: string[] };
  /** 实时同步任务状态到 Trello 看板 */
  onBoardUpdate?: (update: TaskBoardUpdate) => void;
  /** 结算时的轻量语义沉淀；实现方必须自己兜住所有异常，不许阻塞结算 */
  onSettle?: (info: SettleInfo) => void;
}

/** 任务结算时交给 SessionSettler 的原始材料。 */
export interface SettleInfo {
  taskId: string;
  projectName: string;
  projectPath: string;
  instruction: string;
  outcome: 'completed' | 'failed' | 'cancelled';
  actor: string;
  result: string;
  startedAt: number;
  endedAt: number;
}

const MAX_PROGRESS_POSTS = 24;

/** 被 L3 守卫拦下、等用户点头后才真正派发的任务。 */
interface HeldDispatch {
  taskId: string;
  instruction: string;
  projectId: string;
  projectPath: string;
  group?: string;
  mentions?: string[];
  /** 原样负载：存在时硬拼到任务文本末尾，禁止任何改写 */
  verbatimContent?: string;
  riskLevel: 'L1' | 'L2' | 'L3';
  riskReason: string;
  createdAt: number;
}

/** 原样负载在最终任务文本里的硬分隔标题；下游据此原封不动落盘。 */
const VERBATIM_HEADER = '【原样写入内容（严禁改写或缩略）】';

/** 把原样负载硬拼到任务文本末尾：只在有负载时追加，正文一个字符都不动。 */
function composeInstruction(instruction: string, verbatimContent?: string): string {
  const payload = verbatimContent ?? '';
  if (!payload.trim()) return instruction;
  return `${instruction}\n${VERBATIM_HEADER}\n${payload}`;
}

/** 看板卡片备注：同样把原样负载整段写进 note，供下游原封不动取用。 */
function composeCardNote(
  routeLabel: string,
  projectName: string,
  instruction: string,
  verbatimContent?: string,
): string {
  const payload = verbatimContent ?? '';
  if (!payload.trim()) {
    return `派单目标：${routeLabel}\n项目：${projectName}\n任务详情：${clip(instruction, 1500)}`;
  }
  return [
    `派单目标：${routeLabel}`,
    `项目：${projectName}`,
    `任务详情：${clip(instruction, 1500)}`,
    VERBATIM_HEADER,
    payload,
  ].join('\n');
}

/** 单行播报总上限（含省略号）：群聊一句话摘要的硬约束。 */
const ONE_LINER_LIMIT = 60;
/** 「完成：」前缀也占字数，正文上限还要给 clip 的省略号留一位。 */
const COMPLETION_PREFIX = '完成：';
const COMPLETION_LINE_LIMIT = ONE_LINER_LIMIT - COMPLETION_PREFIX.length - 1;
/** 「失败：」播报同样按单行上限收口，保持群聊两类播报一致。 */
const FAILURE_PREFIX = '失败：';
const FAILURE_LINE_LIMIT = ONE_LINER_LIMIT - FAILURE_PREFIX.length - 1;
/** firstSentence 的输出上限（含省略号）。 */
const FIRST_SENTENCE_LIMIT = 56;

function clip(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

/** 群聊/播报用的一句话摘要：去掉代码块、markdown 与常见工单头，取核心结果。 */
export function firstSentence(text: string): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\[[^\]]+\]\s*(?:@[^\s|]+\s*)?(?:PASS|FAIL|OK)\s*\|\s*/i, '')
    .replace(/[#*`>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // 句读命中时含标点最多 56 字；没命中就截到 55 字再补省略号，同样不超 56
  const match = clean.match(/^[^。！？!?\n]{0,55}[。！？!?]/);
  const one = match ? match[0] : clip(clean, FIRST_SENTENCE_LIMIT - 1);
  return one.trim() || '任务完成';
}

/**
 * 指令里点名了哪个项目就用哪个，否则回落到当前项目。
 * 真名命中优先于别名命中：唤醒词「灵犀」同时也是 lingxi-agi 的别名，几乎每条语音指令都带它，
 * 不能让一个别名盖过指令里真正点名的项目（「灵犀，给 myapp 加个登录页」要落到 myapp）。
 */
export function pickProject(cfg: LingxiConfig, instruction: string): ProjectWhitelistItem | null {
  const named =
    cfg.projects.find((p) => p.name && instruction.includes(p.name)) ??
    cfg.projects.find((p) =>
      p.aliases.some((alias) => alias.trim() !== '' && instruction.includes(alias)),
    );
  return named ?? cfg.projects.find((p) => p.id === cfg.activeProjectId) ?? cfg.projects[0] ?? null;
}

/**
 * 语音工具到 DSH 任务的桥：assign_coding_task / respond_to_approval / get_task_status。
 * 不依赖 electron，可用真实 DshAdapter 在 Node 里跑通。
 */
export class TaskRunner {
  private task: TaskSummary | null = null;
  private approval: PendingApproval | null = null;
  private pending: HeldDispatch | null = null;
  private seq = 0;
  private progressPosts = 0;
  private activeGroup = '';
  private activeMentions: string[] = [];
  private lastActor = '';
  private lastResult = '';
  /** 当前任务的仓库目录，结算沉淀与 Git 比对都要用；不外泄到快照里。 */
  private activeProjectPath = '';
  /** 同步互斥锁：防止 assign() 在异步探活期间并发重入。 */
  private assignInFlight = false;
  /** 3 秒同文本防抖：避免连击或重复回调短时重发，但不阻断失败/取消后重派。 */
  private lastAssignFingerprint: { text: string; at: number } | null = null;
  /** 派前探测到的目标群是否忙碌，用于在 accepted 阶段区分排队提示。 */
  private activeGroupBusy: 'busy' | 'idle' | 'unknown' = 'unknown';

  constructor(private readonly hooks: TaskRunnerHooks) {}

  /**
   * 异步补一张 Git 锚点：绝不阻塞派单主流程；抓不到（非 Git 目录 / 超时 / 无 git）就什么也不发。
   */
  private attachGitContext(taskId: string, projectPath: string): void {
    void captureGitContext(projectPath)
      .then((ctx) => {
        if (!ctx) return;
        this.hooks.onBoardUpdate?.({ runId: taskId, gitContext: ctx });
      })
      .catch(() => undefined);
  }

  getTask(): TaskSummary | null {
    return this.task;
  }

  getApproval(): PendingApproval | null {
    return this.approval;
  }

  assign(instruction: string, respond: ToolResponder, target?: TaskTargetOverride): void {
    if (this.assignInFlight) {
      respond(
        JSON.stringify({
          ok: false,
          error: '正在核验上一条派单请求，请稍候再试',
        }),
      );
      return;
    }
    this.assignInFlight = true;
    void this.assignInternal(instruction, respond, target).finally(() => {
      this.assignInFlight = false;
    });
  }

  private async assignInternal(
    instruction: string,
    respond: ToolResponder,
    target?: TaskTargetOverride,
  ): Promise<void> {
    const trimmed = instruction.trim();
    if (!trimmed) {
      respond(JSON.stringify({ ok: false, error: '任务指令为空' }));
      return;
    }
    const now = Date.now();
    if (
      this.lastAssignFingerprint &&
      now - this.lastAssignFingerprint.at < 3000 &&
      this.lastAssignFingerprint.text === trimmed
    ) {
      respond(JSON.stringify({ ok: false, error: '3 秒内已提交过相同指令，请勿重复派单' }));
      return;
    }

    const active = this.task;
    if (active && (active.status === 'running' || active.status === 'awaiting_approval')) {
      if (active.status === 'running' && this.hooks.adapter.isTaskAlive) {
        const alive = await this.hooks.adapter.isTaskAlive(active.taskId).catch(() => 'unknown' as const);
        if (alive === 'terminated') {
          active.status = 'failed';
          active.endedAt = Date.now();
          active.error = 'DSH 侧已结束，自动核销本地状态';
          active.progressText = '已由 DSH 核销';
          this.approval = null;
          this.pending = null;
          this.hooks.onBoardUpdate?.({
            runId: active.taskId,
            status: 'done',
            running: false,
            progress: 'DSH 已结束（自动核销）',
            activityAt: Date.now(),
          });
          this.hooks.note?.(`检测到上一条任务（${clip(active.instruction, 30)}）已在 DSH 结束，已自动核销并放行新任务`);
        } else if (alive === 'unknown') {
          respond(
            JSON.stringify({
              ok: false,
              error: `DSH 实时状态暂不可达，无法确认上一条任务（${clip(active.instruction, 30)}）是否已结束，暂保留任务锁`,
            }),
          );
          return;
        } else {
          respond(
            JSON.stringify({
              ok: false,
              error: `已有任务在执行：${clip(active.instruction, 40)}，请等它结束或先问用户`,
            }),
          );
          return;
        }
      } else {
        respond(
          JSON.stringify({
            ok: false,
            error: `已有任务在执行：${clip(active.instruction, 40)}，请等它结束或先问用户`,
          }),
        );
        return;
      }
    }

    const project = pickProject(this.hooks.loadConfig(), instruction);
    if (!project) {
      respond(JSON.stringify({ ok: false, error: '还没有配置项目白名单，请先在灵犀设置里添加项目目录' }));
      return;
    }

    const fallbackTarget = this.hooks.resolveDefaultTarget?.() ?? { group: '', mentions: [] };
    const resolvedGroup = target?.group?.trim() || fallbackTarget.group;
    const explicitMentions = (target?.mentions ?? []).map((m) => m.trim()).filter(Boolean);
    const resolvedMentions = explicitMentions.length > 0 ? explicitMentions : fallbackTarget.mentions;
    // 原样负载只跟任务走，不参与项目名/风险判定，避免把负载里的词当指令去匹配
    const verbatimContent =
      typeof target?.verbatimContent === 'string' && target.verbatimContent.trim()
        ? target.verbatimContent
        : undefined;

    // 派单前分级守卫：L3 高危不可逆操作先在本地拦下，没有用户明确同意绝不启动 Adapter
    const verdict = classifyRisk(instruction);
    const riskLevel: 'L1' | 'L2' | 'L3' = verdict.level;

    // 绝对禁止（凭据外传 / 动系统目录）：用户点头也不放行，所以连审批卡都不发，直接拒绝
    if (verdict.hardBlock) {
      this.hooks.note?.(`已拒绝 · ${project.name}：${clip(instruction, 60)}（${verdict.reason}）`);
      respond(
        JSON.stringify({
          ok: false,
          error: `这条指令被安全守卫直接拒绝，不会派发，也不需要征询用户：${verdict.reason}。请原样告知用户原因，不要换个说法重试。`,
        }),
      );
      return;
    }

    const task: TaskSummary = {
      taskId: `task-${Date.now().toString(36)}-${++this.seq}`,
      projectId: project.id,
      projectName: project.name,
      instruction,
      status: 'running',
      progressText: resolvedMentions.length
        ? `已受理，正在投递给 ${resolvedMentions.join('、')}…`
        : '已受理，正在投递到 DSH…',
      stepCount: 0,
      startedAt: Date.now(),
    };
    this.lastAssignFingerprint = { text: trimmed, at: Date.now() };
    this.task = task;
    this.approval = null;
    this.progressPosts = 0;
    this.activeGroup = resolvedGroup;
    this.activeMentions = resolvedMentions;
    this.lastActor = '';
    this.lastResult = '';
    this.pending = null;
    this.activeProjectPath = project.path;
    this.activeGroupBusy = 'unknown';

    const routeLabel = resolvedGroup
      ? `${resolvedGroup}${resolvedMentions.length ? ` @${resolvedMentions.join(' @')}` : ''}`
      : resolvedMentions.length
        ? `DSH @${resolvedMentions.join(' @')}`
        : 'DSH';

    if (riskLevel === 'L3') {
      // 硬拦截：不写派单记录、不通知 Adapter，先把审批卡和语音询问交给用户
      this.pending = {
        taskId: task.taskId,
        instruction,
        projectId: project.id,
        projectPath: project.path,
        group: resolvedGroup || undefined,
        mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
        verbatimContent,
        riskLevel,
        riskReason: verdict.reason,
        createdAt: Date.now(),
      };
      this.approval = {
        approvalId: `risk-${task.taskId}`,
        taskId: task.taskId,
        riskLevel,
        riskReason: verdict.reason,
        actionSummary: clip(instruction, 80),
        createdAt: Date.now(),
      };
      task.status = 'awaiting_approval';
      task.progressText = `高危操作待确认：${verdict.reason}`;
      this.hooks.note?.(`高危拦截 · ${project.name}：${clip(instruction, 60)}（${verdict.reason}）`);
      this.hooks.speak(
        `这条指令属于高危不可逆操作，${verdict.reason}。要执行「${clip(instruction, 40)}」吗？同意还是拒绝？`,
      );
      this.hooks.onChange('awaiting_approval');
      respond(
        JSON.stringify({
          ok: true,
          taskId: task.taskId,
          project: project.name,
          status: 'awaiting_approval',
          riskLevel,
          riskReason: verdict.reason,
          note: `这是 L3 高危操作，已拦下等待用户确认（${verdict.reason}）。请原样转告用户风险，并问他同意还是拒绝；他表态后调用 respond_to_approval，批准前不要宣称任务已开始`,
        }),
      );
      return;
    }

    // 三层后端全都不可用：提前把缺什么说清楚，不生成一条注定失败的任务
    const backendReady = await this.hooks.adapter.isAvailable().catch(() => false);
    if (!backendReady) {
      respond(
        JSON.stringify({
          ok: false,
          error:
            '本地没有可用的派单后端：DS Bot 群聊、DSH 智能体、agy CLI 三层都没找到。装上任意一层即可派单；只装 agy CLI 也能跑完整闭环。',
        }),
      );
      return;
    }

    if (this.hooks.adapter.isGroupBusy) {
      this.activeGroupBusy = await this.hooks.adapter.isGroupBusy(resolvedGroup).catch(() => 'unknown' as const);
    }

    // 三段式回执第 1 段（本地受理，尚未拿到 DSH runId）：绝不提前宣称“已接单”
    this.hooks.note?.(`派单 → ${routeLabel} · ${project.name}：${clip(instruction, 60)}（详情见看板）`);
    this.hooks.bot(
      resolvedMentions[0] ?? project.name,
      this.activeGroupBusy === 'busy'
        ? `正在投递到 ${routeLabel}（群当前忙碌，将进入排队）…`
        : `正在投递到 ${routeLabel}…`,
    );
    this.hooks.onBoardUpdate?.({
      runId: task.taskId,
      title: clip(instruction, 60),
      note: composeCardNote(routeLabel, project.name, instruction, verbatimContent),
      status: 'in_progress',
      running: true,
      progress: '正在投递 DSH…',
      activityAt: Date.now(),
    });
    this.hooks.onChange('working');
    this.attachGitContext(task.taskId, project.path);

    this.dispatch(task, {
      taskId: task.taskId,
      instruction,
      projectId: project.id,
      projectPath: project.path,
      group: resolvedGroup || undefined,
      mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
      verbatimContent,
      riskLevel,
      riskReason: verdict.reason,
      createdAt: Date.now(),
    });

    this.assignInFlight = false;
    respond(
      JSON.stringify({
        ok: true,
        taskId: task.taskId,
        project: project.name,
        group: resolvedGroup || undefined,
        mentions: resolvedMentions,
        riskLevel,
        groupBusy: this.activeGroupBusy,
        note:
          this.activeGroupBusy === 'busy'
            ? '任务已受理并正在投递到 DSH（该群当前有其他任务在跑，将自动排队）。请用一句简短的话告知用户，完成后会自动播报'
            : '任务已受理并正在投递到 DSH。请用一句简短的话告知用户已派给哪个群的哪位成员；完成后会自动播报结果，不要逐字复述任务内容',
      }),
    );
  }

  respondApproval(approved: boolean, respond?: ToolResponder): boolean {
    const task = this.task;
    const approval = this.approval;
    if (!task || !approval || task.status !== 'awaiting_approval') {
      respond?.(JSON.stringify({ ok: false, error: '当前没有等待确认的操作' }));
      return false;
    }
    this.approval = null;

    // 本地 L3 拦截的分支：批准后才第一次真正调用 Adapter；拒绝则直接取消，Adapter 从未被调用
    const held = this.pending;
    if (held && held.taskId === task.taskId && approval.riskLevel === 'L3') {
      this.pending = null;
      if (!approved) {
        task.status = 'cancelled';
        task.endedAt = Date.now();
        task.progressText = `已拒绝高危操作：${held.riskReason}`;
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'blocked',
          running: false,
          progress: `已拒绝：${clip(held.instruction, 60)}`,
          activityAt: Date.now(),
        });
        this.hooks.onChange('settled');
        respond?.(JSON.stringify({ ok: true, approved: false, taskId: task.taskId, status: 'cancelled' }));
        return true;
      }
      task.status = 'running';
      task.progressText = '高危操作已获批准，正在启动…';
      respond?.(JSON.stringify({ ok: true, approved: true, taskId: task.taskId, riskLevel: 'L3' }));
      this.dispatch(task, held);
      return true;
    }

    task.status = 'running';
    task.progressText = approved ? '已批准，继续执行' : '已拒绝，等待 DSH 处理';
    respond?.(JSON.stringify({ ok: true, approved }));
    this.hooks.onChange('working');
    void this.hooks.adapter
      .respondApproval(task.taskId, approval.approvalId, approved)
      .catch(() => undefined);
    return true;
  }

  /** 真正把任务交给 Adapter：正常派单与 L3 批准后都走这里，保证只有一处启动点。 */
  private dispatch(task: TaskSummary, held: HeldDispatch): void {
    const routeLabel = held.group
      ? `${held.group}${held.mentions?.length ? ` @${held.mentions.join(' @')}` : ''}`
      : held.mentions?.length
        ? `DSH @${held.mentions.join(' @')}`
        : 'DSH';
    if (held.riskLevel === 'L3') {
      this.hooks.note?.(
        `派单 → ${routeLabel} · ${task.projectName}：${clip(held.instruction, 60)}（L3 已获批准，详情见看板）`,
      );
      this.hooks.bot(held.mentions?.[0] ?? task.projectName, `正在投递到 ${routeLabel}…`);
      this.hooks.onBoardUpdate?.({
        runId: task.taskId,
        title: clip(held.instruction, 60),
        note: [
          `派单目标：${routeLabel}`,
          `项目：${task.projectName}`,
          `风险等级：L3（${held.riskReason}）已获用户批准`,
          `任务详情：${clip(held.instruction, 1500)}`,
          ...(held.verbatimContent?.trim() ? [VERBATIM_HEADER, held.verbatimContent] : []),
        ].join('\n'),
        status: 'in_progress',
        running: true,
        progress: '正在投递 DSH…',
        activityAt: Date.now(),
      });
      this.hooks.onChange('working');
      this.attachGitContext(task.taskId, held.projectPath);
    }
    void this.hooks.adapter
      .startTask(
        {
          taskId: task.taskId,
          projectPath: held.projectPath,
          instruction: composeInstruction(held.instruction, held.verbatimContent),
          group: held.group,
          mentions: held.mentions,
        },
        (ev) => this.onEvent(ev),
      )
      .catch((err: unknown) => {
        this.onEvent({
          type: 'failed',
          taskId: task.taskId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  cancel(respond?: ToolResponder): boolean {
    const task = this.task;
    if (!task || (task.status !== 'running' && task.status !== 'awaiting_approval')) {
      respond?.(JSON.stringify({ ok: false, error: '当前没有正在执行的任务' }));
      return false;
    }
    const taskId = task.taskId;
    this.approval = null;
    this.pending = null;
    task.status = 'cancelled';
    task.endedAt = Date.now();
    task.progressText = '已取消';
    this.hooks.bot(this.activeMentions[0] ?? task.projectName, '已取消任务');
    this.hooks.onBoardUpdate?.({
      runId: taskId,
      status: 'done',
      running: false,
      progress: '已取消',
      activityAt: Date.now(),
    });
    this.hooks.onChange('settled');
    respond?.(JSON.stringify({ ok: true, taskId, status: 'cancelled' }));
    void this.hooks.adapter.cancelTask(taskId).catch(() => undefined);
    this.settle({
      taskId,
      projectName: task.projectName,
      projectPath: this.activeProjectPath,
      instruction: task.instruction,
      outcome: 'cancelled',
      actor: this.activeMentions[0] ?? task.projectName,
      result: '用户取消',
      startedAt: task.startedAt,
      endedAt: task.endedAt ?? Date.now(),
    });
    return true;
  }

  /**
   * 结算钩子：异步交给 SessionSettler，任何异常都在这里吞掉，绝不影响结算与语音挂断。
   */
  private settle(info: SettleInfo): void {
    try {
      this.hooks.onSettle?.(info);
    } catch {
      // 结算沉淀失败不影响任务结算
    }
  }

  statusPayload(): Record<string, unknown> {
    const task = this.task;
    if (!task) return { ok: true, task: null };
    return {
      ok: true,
      task: {
        taskId: task.taskId,
        project: task.projectName,
        group: this.activeGroup || undefined,
        assignee: this.lastActor || this.activeMentions[0] || undefined,
        instruction: clip(task.instruction, 120),
        status: task.status,
        progress: task.progressText,
        result: this.lastResult || undefined,
        steps: task.stepCount,
      },
      pendingApproval: this.approval
        ? { actionSummary: this.approval.actionSummary, riskReason: this.approval.riskReason }
        : null,
    };
  }

  private onEvent(event: AgentTaskEvent): void {
    const task = this.task;
    if (
      !task ||
      event.taskId !== task.taskId ||
      task.status === 'completed' ||
      task.status === 'failed' ||
      task.status === 'cancelled'
    ) {
      return;
    }
    const source = this.lastActor || this.activeMentions[0] || task.projectName;

    switch (event.type) {
      case 'accepted': {
        if (event.group) this.activeGroup = event.group;
        const queued = this.activeGroupBusy === 'busy';
        const msg = queued ? `DSH 已接收（${event.runId}，排队中）` : `DSH 已接收（${event.runId}）`;
        task.progressText = queued ? 'DSH 已接收，排队等待开工' : 'DSH 已接收，等待开工';
        this.hooks.bot(source, msg);
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'in_progress',
          running: true,
          progress: task.progressText,
          activityAt: Date.now(),
        });
        this.hooks.onChange('working');
        return;
      }
      case 'started':
        if (event.conversationId) task.conversationId = event.conversationId;
        if (event.group) this.activeGroup = event.group;
        if (event.mentions && event.mentions.length > 0) this.activeMentions = event.mentions;
        task.progressText = 'DSH 已开工';
        this.hooks.bot(this.activeMentions[0] ?? source, 'DSH 已开工');
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'in_progress',
          running: true,
          progress: 'DSH 已开工',
          activityAt: Date.now(),
          sessionId: event.conversationId ?? null,
        });
        this.hooks.onChange('working');
        return;
      case 'progress':
        if (event.actor) this.lastActor = event.actor;
        task.progressText = clip(event.summary, 160);
        task.stepCount += 1;
        if (this.progressPosts < MAX_PROGRESS_POSTS) {
          this.progressPosts += 1;
          this.hooks.bot(event.actor || source, event.summary);
        } else if (this.progressPosts === MAX_PROGRESS_POSTS) {
          this.progressPosts += 1;
          this.hooks.bot(source, '…还在执行，后续进度只在状态里更新');
        }
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'in_progress',
          running: true,
          progress: clip(event.summary, 120),
          activityAt: Date.now(),
        });
        this.hooks.onChange('working');
        return;
      case 'notice':
        task.progressText = clip(event.text, 160);
        this.hooks.bot(source, event.text);
        this.hooks.speak(event.text);
        this.hooks.onChange('working');
        return;
      case 'approval_needed': {
        this.approval = {
          approvalId: event.approvalId,
          taskId: event.taskId,
          riskLevel: 'L2',
          riskReason: event.riskReason,
          actionSummary: event.actionSummary,
          createdAt: Date.now(),
        };
        task.status = 'awaiting_approval';
        task.progressText = `等待你确认：${clip(event.actionSummary, 60)}`;
        this.hooks.bot(source, `需要你确认：${clip(event.actionSummary, 60)}`);
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'in_progress',
          running: false,
          progress: `等待确认：${clip(event.actionSummary, 60)}`,
          activityAt: Date.now(),
        });
        this.hooks.onChange('awaiting_approval');
        this.hooks.speak(`有个操作需要你确认：${clip(event.actionSummary, 60)}。同意还是拒绝？`);
        return;
      }
      case 'completed': {
        if (event.conversationId) task.conversationId = event.conversationId;
        const who = event.actor || this.lastActor || this.activeMentions[0] || task.projectName;
        const oneLiner = firstSentence(event.summary);
        // 「完成：${oneLiner}」整行必须 <= 60 字（含省略号），前缀另算
        const completionLine = `${COMPLETION_PREFIX}${clip(oneLiner, COMPLETION_LINE_LIMIT)}`;
        const genericOnly = /^任务(已)?完成[。!！]?$|^已完成[。!！]?$/.test(oneLiner);
        const voiceReport = genericOnly
          ? `${who} 完成了「${clip(task.instruction, 24)}」任务。`
          : `${who} 完成了任务：${oneLiner}`;
        this.lastActor = who;
        this.lastResult = clip(event.summary, 400);
        task.status = 'completed';
        task.endedAt = Date.now();
        task.progressText = `${who} 已完成：${oneLiner}`;
        this.approval = null;
        this.hooks.bot(who, completionLine);
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'done',
          running: false,
          note: `派单目标：${this.activeGroup || 'DSH'}${this.activeMentions.length ? ` @${this.activeMentions.join(' @')}` : ''}\n执行人：${who}\n任务详情：${clip(task.instruction, 800)}\n完成反馈：${this.lastResult || oneLiner}`,
          progress: `${who} 完成：${clip(oneLiner, 52)}`,
          activityAt: Date.now(),
          sessionId: task.conversationId ?? null,
        });
        this.hooks.speak(voiceReport);
        this.hooks.onChange('settled');
        this.settle({
          taskId: task.taskId,
          projectName: task.projectName,
          projectPath: this.activeProjectPath,
          instruction: task.instruction,
          outcome: 'completed',
          actor: who,
          result: this.lastResult || oneLiner,
          startedAt: task.startedAt,
          endedAt: task.endedAt ?? Date.now(),
        });
        return;
      }
      case 'failed': {
        const who = event.actor || this.lastActor || this.activeMentions[0] || task.projectName;
        task.status = 'failed';
        task.endedAt = Date.now();
        task.error = event.error;
        task.progressText = clip(event.error, 160);
        this.approval = null;
        this.hooks.bot(who, `${FAILURE_PREFIX}${clip(event.error, FAILURE_LINE_LIMIT)}`);
        this.hooks.onBoardUpdate?.({
          runId: task.taskId,
          status: 'blocked',
          running: false,
          progress: `${who} 失败：${clip(event.error, 80)}`,
          activityAt: Date.now(),
        });
        this.hooks.speak(`${who} 执行任务出错了：${clip(event.error, 80)}`);
        this.hooks.onChange('settled');
        this.settle({
          taskId: task.taskId,
          projectName: task.projectName,
          projectPath: this.activeProjectPath,
          instruction: task.instruction,
          outcome: 'failed',
          actor: who,
          result: clip(event.error, 400),
          startedAt: task.startedAt,
          endedAt: task.endedAt ?? Date.now(),
        });
        return;
      }
    }
  }
}
