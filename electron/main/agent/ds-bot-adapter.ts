/**
 * 把灵犀的派单投进 DSH 自己的群聊（或 Bot），再把 DSH 的 run 事件流翻译成灵犀的任务事件。
 *
 * 以前灵犀是自己另开一个隐藏的 `dsh --profile acp` 会话去干活：活是真干了，但用户在 DSH 的
 * 聊天框里看不到、也没法 @ 人，看板只能靠镜像 DSH 的任务文件被动发现。现在改成走 DS Bot 的
 * 本地 API：消息直接出现在用户正盯着的那个群里，回复和工具调用通过 SSE 实时回传。
 */
import type {
  AgentTaskEvent,
  CodingAgentAdapter,
  GroupBusyState,
  StartTaskInput,
  TaskAliveState,
} from './adapter';
import { DsBotApiError, DsBotClient, type DsBotRun, type DsBotRunEvent } from './ds-bot-client';

/** 喂给看板的 run 进度，字段与 TrelloAction 的 run-update 对齐。 */
export interface RunProgress {
  runId: string;
  title?: string;
  note?: string;
  status?: string | null;
  progress?: string | null;
  running?: boolean;
  activityAt?: number;
  sessionId?: string | null;
}

export interface DsBotAdapterOptions {
  /** 灵犀数据目录：token 明文放在这里的 ds-bot-token.txt */
  dataDir: string;
  /** 投递到哪个群、@ 谁；每次派单都重新读，改设置立刻生效 */
  resolveTarget: () => { group: string; mentions: string[] };
  /** run 进度变化时通知主进程刷看板 */
  onRunProgress?: (progress: RunProgress) => void;
}

interface Slot {
  input: StartTaskInput;
  onEvent: (event: AgentTaskEvent) => void;
  client: DsBotClient;
  controller: AbortController;
  runId: string | null;
  acceptedEmitted: boolean;
  sessionId: string | null;
  pending: Map<string, { runId: string; actionId: string }>;
  assistantText: string;
  lastMessage: string;
  lastActor: string;
  lastProgress: string;
  settled: boolean;
  cancelling: boolean;
  settlingPromise: Promise<void> | null;
  queueTimer: ReturnType<typeof setTimeout> | null;
  watchTimer: ReturnType<typeof setInterval> | null;
  groupId: string;
  groupName: string;
  mentions: string[];
  startedAt: number;
  lastEventAt: number;
}

const MAX_STREAM_RETRIES = 6;
const RETRY_DELAY_MS = 1500;
const QUEUE_HINT_MS = 20000;
/** 活性看门狗：DSH 的 run 有时一直挂在 running 不发完成标记，不能死等 */
const WATCH_MS = 5000;
const QUIET_MS = 45000;
const NO_REPLY_MS = 180000;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped']);

function clip(text: unknown, limit: number): string {
  if (typeof text !== 'string') return '';
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  if (error instanceof DsBotApiError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export class DsBotAdapter implements CodingAgentAdapter {
  readonly id = 'ds-bot';
  readonly displayName = 'DeepSeek Harness 群聊';

  private readonly tasks = new Map<string, Slot>();
  private readonly runIds = new Map<string, string>();
  private approvalScope: boolean | null = null;

  constructor(private readonly options: DsBotAdapterOptions) {}

  async isTaskAlive(taskId: string): Promise<TaskAliveState> {
    const slot = this.tasks.get(taskId);
    if (slot) {
      if (slot.settled) return 'terminated';
      if (!slot.runId) return 'alive';
      return this.probeRunAlive(slot.client, slot.runId);
    }
    const runId = this.runIds.get(taskId);
    if (!runId) return 'terminated';
    const client = DsBotClient.create(this.options.dataDir);
    if (!client) return 'unknown';
    return this.probeRunAlive(client, runId);
  }

  private async probeRunAlive(client: DsBotClient, runId: string): Promise<TaskAliveState> {
    try {
      const run = await Promise.race([
        client.getRun(runId),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
      if (!run) return 'unknown';
      return TERMINAL_STATUSES.has(run.status) ? 'terminated' : 'alive';
    } catch (error) {
      if (error instanceof DsBotApiError && error.status === 404) {
        return 'terminated';
      }
      return 'unknown';
    }
  }

  async isGroupBusy(group?: string): Promise<GroupBusyState> {
    const client = DsBotClient.create(this.options.dataDir);
    if (!client) return 'unknown';
    const targetGroup = group?.trim() || this.options.resolveTarget().group;
    if (!targetGroup) return 'unknown';
    try {
      const found = await Promise.race([
        client.findGroup(targetGroup),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
      ]);
      if (!found) return 'unknown';
      return found.busy === true ? 'busy' : 'idle';
    } catch {
      return 'unknown';
    }
  }

  async resolveExecutable(): Promise<string | null> {
    return DsBotClient.create(this.options.dataDir) === null ? null : 'ds-bot-api';
  }

  async isAvailable(): Promise<boolean> {
    const client = DsBotClient.create(this.options.dataDir);
    if (!client) return false;
    try {
      const health = await client.health();
      return health.ok === true;
    } catch {
      return false;
    }
  }

  async startTask(input: StartTaskInput, onEvent: (event: AgentTaskEvent) => void): Promise<void> {
    if (this.tasks.has(input.taskId)) {
      onEvent({ type: 'failed', taskId: input.taskId, error: '同名任务已在执行' });
      return;
    }
    const client = DsBotClient.create(this.options.dataDir);
    if (!client) {
      onEvent({
        type: 'failed',
        taskId: input.taskId,
        error: 'DS Bot 本地 API 不可用：没找到 api-endpoint.json 或 ds-bot-token.txt（先跑 node scripts/dsh-bot-token.mjs）',
      });
      return;
    }

    const defaultTarget = this.options.resolveTarget();
    const targetGroup = input.group?.trim() || defaultTarget.group;
    const requestedMentions =
      input.mentions && input.mentions.length > 0
        ? input.mentions.map((name) => name.trim()).filter(Boolean)
        : defaultTarget.mentions;
    let group;
    try {
      group = await client.findGroup(targetGroup);
    } catch (error) {
      onEvent({ type: 'failed', taskId: input.taskId, error: `连不上 DSH 本地 API：${errorText(error)}` });
      return;
    }
    if (!group) {
      let names = '';
      try {
        names = (await client.listGroups())
          .map((item) => item.name)
          .join('、');
      } catch {
        /* 列表拿不到就不给了 */
      }
      onEvent({
        type: 'failed',
        taskId: input.taskId,
        error: `DSH 里没有群「${targetGroup}」${names ? `，现有群：${names}` : ''}`,
      });
      return;
    }

    const members = new Set((group.members ?? []).map((member) => member.name));
    const mentions = requestedMentions.filter((name) => members.has(name));
    const text = this.composeText(input, group.notice ?? '', mentions);
    if (this.approvalScope === null) {
      try {
        const capabilities = await client.capabilities();
        this.approvalScope = capabilities.token.scopes.includes('approval');
      } catch {
        this.approvalScope = false;
      }
    }

    const slot: Slot = {
      input,
      onEvent,
      client,
      controller: new AbortController(),
      runId: null,
      acceptedEmitted: false,
      sessionId: null,
      pending: new Map(),
      assistantText: '',
      lastMessage: '',
      lastActor: '',
      lastProgress: '',
      settled: false,
      cancelling: false,
      settlingPromise: null,
      queueTimer: null,
      watchTimer: null,
      groupId: group.id,
      groupName: group.name,
      mentions,
      startedAt: Date.now(),
      lastEventAt: Date.now(),
    };
    this.tasks.set(input.taskId, slot);
    // 让用户一眼知道任务派给了谁：群名 + 实际 @ 到的人
    this.progress(
      slot,
      mentions.length
        ? `已投递到 DSH 群聊「${group.name}」，@${mentions.join(' @')}`
        : `已投递到 DSH 群聊「${group.name}」`,
    );
    if (requestedMentions.length > 0 && mentions.length === 0) {
      this.notice(slot, `指定的 @对象（${requestedMentions.join('、')}）不在「${group.name}」里，消息已直接发进群聊`);
    }
    // 群里还有活没干完时 DSH 会把这条排队，长时间没开工就说清楚，别让用户以为丢了
    const queueWatch = setTimeout(() => {
      if (!slot.settled && slot.sessionId === null) {
        this.progress(slot, `DSH 群「${group.name}」里还有任务在跑，这条在排队，等它空出来就开工`);
      }
    }, QUEUE_HINT_MS);
    queueWatch.unref?.();
    slot.queueTimer = queueWatch;

    let lastEventId: string | undefined;
    const handle = (event: DsBotRunEvent): void => {
      if (event.id) lastEventId = event.id;
      slot.lastEventAt = Date.now();
      if (event.event === 'run.started') this.clearQueueTimer(slot);
      this.onRunEvent(slot, event);
    };
    slot.watchTimer = setInterval(() => void this.watch(slot), WATCH_MS);
    slot.watchTimer.unref?.();

    try {
      const posted = await client.sendToGroupStreaming(
        {
          group: group.id,
          text,
          mentions,
          // 幂等键必须每次派单都唯一：灵犀重启后 taskId 会从 task-1 重号，
          // 撞上旧键会被 DSH 当成重复请求，直接回放旧结果而根本没派单。
          idempotencyKey: `${input.taskId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        },
        handle,
        slot.controller.signal,
      );
      if (slot.runId === null && posted.run) {
        this.markAccepted(slot, posted.run.runId);
      }
      if (slot.settled) return;

      let terminal = posted.terminal;
      let attempt = 0;
      while (!terminal && slot.runId && attempt < MAX_STREAM_RETRIES) {
        attempt += 1;
        try {
          terminal = await client.streamRun(slot.runId, handle, {
            lastEventId,
            signal: slot.controller.signal,
          });
        } catch (error) {
          if (slot.controller.signal.aborted) break;
          if (attempt >= MAX_STREAM_RETRIES) throw error;
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        if (terminal || slot.settled) break;
        const run = await client.getRun(slot.runId).catch(() => null);
        if (!run) break;
        if (TERMINAL_STATUSES.has(run.status)) {
          await this.settleFromRun(slot, run);
          return;
        }
        await sleep(RETRY_DELAY_MS);
      }
      if (slot.settlingPromise) {
        await slot.settlingPromise;
      }
      if (!slot.settled) {
        if (slot.cancelling) this.settle(slot, 'completed', '任务已取消。');
        else this.settle(slot, 'failed', 'DSH 的事件流断了，任务状态未知（去 DSH 里看结果）');
      }
    } catch (error) {
      if (!slot.settled) this.settle(slot, 'failed', errorText(error));
    } finally {
      this.clearQueueTimer(slot);
      this.clearWatchTimer(slot);
      this.tasks.delete(input.taskId);
    }
  }

  async respondApproval(taskId: string, approvalId: string, approved: boolean): Promise<void> {
    const slot = this.tasks.get(taskId);
    const pending = slot?.pending.get(approvalId);
    if (!slot || !pending) return;
    slot.pending.delete(approvalId);
    try {
      await slot.client.respondRun(pending.runId, {
        actionId: pending.actionId,
        choice: approved ? 'allow' : 'reject',
      });
      this.progress(slot, approved ? '已批准，继续执行' : '已拒绝，DSH 继续处理');
    } catch (error) {
      // DSH 不认灵犀代批（token 没有 approval 权限）时要说清楚，别让用户以为点过了。
      this.notice(slot, `DSH 没接受灵犀代批（${errorText(error)}），请到 DeepSeek Harness 里点同意或拒绝`);
    }
  }

  async cancelTask(taskId: string): Promise<void> {
    const slot = this.tasks.get(taskId);
    if (!slot || slot.settled) return;
    slot.cancelling = true;
    if (slot.runId) {
      await slot.client.cancelRun(slot.runId).catch(() => undefined);
    }
    slot.controller.abort();
  }

  async disposeAll(): Promise<void> {
    for (const slot of this.tasks.values()) {
      slot.cancelling = true;
      this.clearQueueTimer(slot);
      this.clearWatchTimer(slot);
      slot.controller.abort();
    }
    this.tasks.clear();
  }

  /** 群里已经写明工作目录就不再重复；有指定负责人时在正文开头带 @，并要求群内一句话简报，避免刷屏占上下文。 */
  private composeText(input: StartTaskInput, notice: string, mentions: string[]): string {
    const rawInstruction = input.instruction.trim();
    const mentionPrefix =
      mentions.length > 0 && !rawInstruction.startsWith('@')
        ? `@${mentions.join(' @')} `
        : '';
    const replyRule =
      '【群聊规范】请仅用一句话汇报最终结论或核心进度（<=60字），勿在群内长篇大论占上下文；详细产物请落盘或写入文档。';
    const body = `${mentionPrefix}${rawInstruction}\n${replyRule}`;
    if (!input.projectPath || notice.toLowerCase().includes(input.projectPath.toLowerCase())) {
      return body;
    }
    return `项目目录：${input.projectPath}\n${body}`;
  }

  private markAccepted(slot: Slot, runId: string): void {
    slot.runId = runId;
    if (this.runIds.size >= 50) {
      const firstKey = this.runIds.keys().next().value;
      if (firstKey) this.runIds.delete(firstKey);
    }
    this.runIds.set(slot.input.taskId, runId);
    if (!slot.acceptedEmitted) {
      slot.acceptedEmitted = true;
      slot.onEvent({
        type: 'accepted',
        taskId: slot.input.taskId,
        runId,
        group: slot.groupName,
      });
    }
  }

  private boardKey(slot: Slot): string {
    return slot.input.taskId;
  }

  private onRunEvent(slot: Slot, event: DsBotRunEvent): void {
    if (slot.settled) return;
    const data = event.data;
    const runId = typeof data.runId === 'string' ? data.runId : slot.runId;
    if (runId && slot.runId === null) {
      this.markAccepted(slot, runId);
      this.options.onRunProgress?.({
        runId: this.boardKey(slot),
        title: clip(slot.input.instruction, 60),
        note: `DSH 群「${slot.groupName}」${slot.mentions.length ? ` · 负责人：@${slot.mentions.join(' @')}` : ''}`,
        status: 'in_progress',
        running: true,
        activityAt: Date.now(),
      });
    }
    const now = Date.now();

    switch (event.event) {
      case 'run.started': {
        const sessionId = typeof data.sessionId === 'string' ? data.sessionId : null;
        if (sessionId) {
          slot.sessionId = sessionId;
          slot.onEvent({
            type: 'started',
            taskId: slot.input.taskId,
            conversationId: sessionId,
            group: slot.groupName,
            mentions: slot.mentions,
          });
        }
        this.progress(slot, 'DSH 已接单，开始执行');
        this.options.onRunProgress?.({
          runId: this.boardKey(slot),
          status: 'in_progress',
          running: true,
          progress: 'DSH 已接单',
          activityAt: now,
          sessionId,
        });
        return;
      }
      case 'group.message': {
        const message = (data.message ?? {}) as { name?: unknown; text?: unknown };
        const name = clip(message.name, 24) || 'DSH';
        const text = clip(message.text, 200);
        if (!text) return;
        slot.lastMessage = text;
        if (name !== 'DSH') slot.lastActor = name;
        this.progress(slot, `${name}：${clip(text, 60)}`, name !== 'DSH' ? name : undefined);
        this.options.onRunProgress?.({
          runId: this.boardKey(slot),
          status: 'in_progress',
          running: true,
          progress: `${name}：${clip(text, 60)}`,
          activityAt: now,
        });
        return;
      }
      case 'tool.call': {
        const name = clip(data.name, 40);
        if (!name) return;
        this.progress(slot, `正在执行：${name}`);
        this.options.onRunProgress?.({
          runId: this.boardKey(slot),
          status: 'in_progress',
          running: true,
          progress: `正在执行：${name}`,
          activityAt: now,
        });
        return;
      }
      case 'delta': {
        const text = typeof data.text === 'string' ? data.text : '';
        if (text) slot.assistantText += text;
        return;
      }
      case 'run.resumed':
        this.progress(slot, 'DSH 继续执行');
        return;
      case 'human.required': {
        const action = (data.pendingAction ?? {}) as {
          kind?: unknown;
          actionId?: unknown;
          summary?: unknown;
          canRespondViaApi?: unknown;
        };
        const summary = clip(action.summary, 80) || '需要你处理的操作';
        const actionId = typeof action.actionId === 'string' ? action.actionId : '';
        const answerable =
          action.kind === 'approval' &&
          action.canRespondViaApi === true &&
          this.approvalScope === true &&
          actionId !== '' &&
          slot.runId !== null;
        if (answerable && slot.runId) {
          const approvalId = `${slot.input.taskId}:${actionId}`;
          slot.pending.set(approvalId, { runId: slot.runId, actionId });
          slot.onEvent({
            type: 'approval_needed',
            taskId: slot.input.taskId,
            approvalId,
            riskReason: summary,
            actionSummary: summary,
          });
        } else {
          this.notice(slot, `DSH 在等你处理：${summary}（请到 DeepSeek Harness 里操作）`);
        }
        this.options.onRunProgress?.({
          runId: this.boardKey(slot),
          status: 'in_progress',
          running: false,
          progress: `等待你处理：${summary}`,
          activityAt: now,
        });
        return;
      }
      case 'run.completed': {
        const output = (data.output ?? {}) as { text?: unknown; messages?: unknown };
        const messages = Array.isArray(output.messages) ? output.messages : [];
        const lastMsg = messages.length
          ? (messages[messages.length - 1] as { name?: unknown; text?: unknown })
          : null;
        const lastActor = lastMsg ? clip(lastMsg.name, 24) : '';
        if (lastActor) slot.lastActor = lastActor;
        const last = lastMsg ? clip(lastMsg.text, 400) : '';
        const directSummary =
          last || clip(output.text, 400) || clip(slot.lastMessage, 400) || clip(slot.assistantText, 400);
        if (directSummary) {
          this.settle(slot, 'completed', directSummary, 'done');
        } else {
          slot.settlingPromise = this.settleFromHistoryFallback(slot, 'done');
        }
        return;
      }
      case 'run.failed': {
        const error = (data.error ?? {}) as { message?: unknown };
        this.settle(slot, 'failed', clip(error.message, 200) || 'DSH 任务失败', 'blocked');
        return;
      }
      case 'run.stopped':
        this.settle(slot, 'completed', '任务已取消。', 'done');
        return;
      default:
        return;
    }
  }

  private async settleFromRun(slot: Slot, run: DsBotRun): Promise<void> {
    if (run.status === 'completed') {
      const messages = Array.isArray(run.output?.messages) ? run.output!.messages! : [];
      const lastMsg = messages.length ? messages[messages.length - 1] : null;
      if (lastMsg?.name) slot.lastActor = clip(lastMsg.name, 24) || slot.lastActor;
      const direct =
        (lastMsg ? clip(lastMsg.text, 400) : '') ||
        clip(run.output?.text, 400) ||
        clip(slot.lastMessage, 400) ||
        clip(slot.assistantText, 400);
      if (direct) {
        this.settle(slot, 'completed', direct, 'done');
      } else {
        slot.settlingPromise = this.settleFromHistoryFallback(slot, 'done');
        await slot.settlingPromise;
      }
    } else if (run.status === 'stopped') {
      this.settle(slot, 'completed', '任务已取消。', 'done');
    } else {
      this.settle(slot, 'failed', clip(run.error?.message, 200) || `任务未正常结束（${run.status}）`, 'blocked');
    }
  }

  /** 当 run.completed / getRun 的 output 为空时，主动回查群聊最近消息，避免误报「没有文字输出」。 */
  private async settleFromHistoryFallback(slot: Slot, boardStatus: 'done' | 'blocked'): Promise<void> {
    if (slot.settled) return;
    try {
      const history = await slot.client.readGroupMessages(slot.groupId, 12);
      const botItems = history.items.filter(
        (item) =>
          item.kind === 'bot' &&
          typeof item.text === 'string' &&
          item.text.trim() !== '' &&
          (typeof item.time !== 'number' || item.time >= slot.startedAt - 5000),
      );
      if (botItems.length > 0) {
        const latest = botItems[botItems.length - 1]!;
        const actor = clip(latest.name, 24);
        if (actor) slot.lastActor = actor;
        const summary = clip(latest.text, 400);
        if (summary) {
          this.settle(slot, 'completed', summary, boardStatus);
          return;
        }
      }
    } catch {
      // 群历史拉取失败时走下方兜底
    }
    this.settle(slot, 'completed', '任务已完成（DSH 群未返回文字正文，请到 DSH 群聊查看详细输出）。', boardStatus);
  }

  private clearQueueTimer(slot: Slot): void {
    if (slot.queueTimer) {
      clearTimeout(slot.queueTimer);
      slot.queueTimer = null;
    }
  }

  private clearWatchTimer(slot: Slot): void {
    if (slot.watchTimer) {
      clearInterval(slot.watchTimer);
      slot.watchTimer = null;
    }
  }

  /**
   * DSH 的群 run 偶尔会一直挂在 running、不发完成标记（Bot 已经回完话、群也空闲）。
   * 这里自己判断「还能不能收尾」，免得灵犀永远等着、用户永远看不到结果。
   */
  private async watch(slot: Slot): Promise<void> {
    if (slot.settled || slot.cancelling) return;
    const quiet = Date.now() - slot.lastEventAt;
    try {
      if (slot.runId) {
        const run = await slot.client.getRun(slot.runId);
        if (TERMINAL_STATUSES.has(run.status)) {
          await this.settleFromRun(slot, run);
          return;
        }
        // 还在等人处理：等事件，别自作主张收尾
        if (run.status === 'waiting_human') return;
      }
      const replied = slot.lastMessage !== '' || slot.assistantText.trim() !== '';
      if (!replied && quiet < NO_REPLY_MS) return;
      if (replied && quiet < QUIET_MS) return;
      const activity = await slot.client.groupActivity(slot.groupId);
      if (activity.running || activity.speaking) return;
      const detail = await slot.client.getGroup(slot.groupId);
      if (detail.busy === true || (detail.working ?? []).length > 0) return;

      if (replied) {
        const run = slot.runId ? await slot.client.getRun(slot.runId).catch(() => null) : null;
        this.settle(
          slot,
          'completed',
          clip(run?.output?.text, 400) || clip(slot.lastMessage, 400) || clip(slot.assistantText, 400) || '群里的 Bot 已经回完话了。',
          'done',
        );
      } else {
        this.settle(
          slot,
          'failed',
          'DSH 群里一直没动静：消息进去了，但没有任何 Bot 接单（去 DeepSeek Harness 里看看这个群）',
          'blocked',
        );
      }
    } catch {
      // 轮询失败不影响事件流，下一轮再试
    }
  }

  private progress(slot: Slot, summary: string, actor?: string): void {
    if (slot.settled || summary === slot.lastProgress) return;
    slot.lastProgress = summary;
    slot.onEvent({ type: 'progress', taskId: slot.input.taskId, summary, actor });
  }

  private notice(slot: Slot, text: string): void {
    if (slot.settled) return;
    slot.onEvent({ type: 'notice', taskId: slot.input.taskId, text });
  }

  private settle(
    slot: Slot,
    kind: 'completed' | 'failed',
    text: string,
    boardStatus?: 'done' | 'blocked',
  ): void {
    if (slot.settled) return;
    slot.settled = true;
    this.clearQueueTimer(slot);
    this.clearWatchTimer(slot);
    // 事件流可能还开着（DSH 不发终态），主动断开，别让 startTask 一直挂着
    slot.controller.abort();
    const actor = slot.lastActor || slot.mentions[0] || undefined;
    this.options.onRunProgress?.({
      runId: this.boardKey(slot),
      status: boardStatus ?? (kind === 'completed' ? 'done' : 'blocked'),
      running: false,
      progress: actor ? `${actor}：${clip(text, 100)}` : clip(text, 120),
      activityAt: Date.now(),
      sessionId: slot.sessionId,
    });
    if (kind === 'completed') {
      slot.onEvent({
        type: 'completed',
        taskId: slot.input.taskId,
        conversationId: slot.sessionId ?? undefined,
        summary: text,
        actor,
        group: slot.groupName,
      });
    } else {
      slot.onEvent({
        type: 'failed',
        taskId: slot.input.taskId,
        error: text,
        actor,
        group: slot.groupName,
      });
    }
  }
}
