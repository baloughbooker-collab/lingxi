/**
 * 派单路由：按优先级在多个后端之间自动兜底
 * 首选 DSH 群聊（DS Bot 本地 API，用户在群里看得见）→ 其次 DSH CLI（后台静默执行）→ 最后 agy CLI。
 * 某一级不可用就顺延下一级，并把「这次在哪执行」用一条 notice 明确告诉用户。
 */
import type {
  AgentTaskEvent,
  CodingAgentAdapter,
  GroupBusyState,
  StartTaskInput,
  TaskAliveState,
} from './adapter';

export interface FallbackHop {
  adapter: CodingAgentAdapter;
  /** 回落到这一级时要播报的一句话；第一级（首选）不需要 */
  notice?: string;
}

export class PreferredAdapter implements CodingAgentAdapter {
  private readonly hops: FallbackHop[];
  private readonly routed = new Map<string, CodingAgentAdapter>();

  /**
   * 兼容两种写法：
   * - `new PreferredAdapter(preferred, fallback)`：两级旧写法
   * - `new PreferredAdapter(a, b, c)` / `new PreferredAdapter([a, b, c])`：任意级兜底
   */
  constructor(...adapters: (CodingAgentAdapter | FallbackHop | (CodingAgentAdapter | FallbackHop)[])[]) {
    const flat = adapters.flat().map((item) =>
      typeof (item as FallbackHop).adapter?.isAvailable === 'function'
        ? (item as FallbackHop)
        : { adapter: item as CodingAgentAdapter },
    );
    this.hops = flat.filter((hop) => hop && hop.adapter);
    if (this.hops.length === 0) {
      throw new Error('PreferredAdapter 至少需要一个后端适配器');
    }
  }

  get id(): string {
    return this.hops[0].adapter.id;
  }

  get displayName(): string {
    return this.hops[0].adapter.displayName;
  }

  /** 当前实际会接单的后端（用于界面/日志展示）。 */
  async resolveActive(): Promise<CodingAgentAdapter | null> {
    for (const hop of this.hops) {
      try {
        if (await hop.adapter.isAvailable()) return hop.adapter;
      } catch {
        // 某一级的探测抛错不影响继续往下找
      }
    }
    return this.hops[this.hops.length - 1]?.adapter ?? null;
  }

  async isAvailable(): Promise<boolean> {
    for (const hop of this.hops) {
      try {
        if (await hop.adapter.isAvailable()) return true;
      } catch {
        // 继续试下一级
      }
    }
    return false;
  }

  async startTask(input: StartTaskInput, onEvent: (event: AgentTaskEvent) => void): Promise<void> {
    let index = -1;
    for (let i = 0; i < this.hops.length; i += 1) {
      try {
        if (await this.hops[i].adapter.isAvailable()) {
          index = i;
          break;
        }
      } catch {
        // 探测失败视为不可用
      }
    }
    if (index < 0) index = this.hops.length - 1;
    const chosen = this.hops[index];
    this.routed.set(input.taskId, chosen.adapter);
    if (chosen.notice) {
      onEvent({ type: 'notice', taskId: input.taskId, text: chosen.notice });
    }
    try {
      await chosen.adapter.startTask(input, onEvent);
    } finally {
      this.routed.delete(input.taskId);
    }
  }

  async respondApproval(taskId: string, approvalId: string, approved: boolean): Promise<void> {
    const adapter = this.routed.get(taskId);
    if (adapter) await adapter.respondApproval(taskId, approvalId, approved);
  }

  async cancelTask(taskId: string): Promise<void> {
    const adapter = this.routed.get(taskId);
    if (adapter) await adapter.cancelTask(taskId);
  }

  async disposeAll(): Promise<void> {
    this.routed.clear();
    await Promise.all(this.hops.map((hop) => hop.adapter.disposeAll().catch(() => undefined)));
  }

  async isTaskAlive(taskId: string): Promise<TaskAliveState> {
    const adapter = this.routed.get(taskId) ?? this.hops[0]?.adapter;
    if (adapter?.isTaskAlive) {
      return adapter.isTaskAlive(taskId);
    }
    return 'unknown';
  }

  async isGroupBusy(group?: string): Promise<GroupBusyState> {
    const adapter = this.hops[0]?.adapter;
    if (adapter?.isGroupBusy) {
      return adapter.isGroupBusy(group);
    }
    return 'unknown';
  }
}
