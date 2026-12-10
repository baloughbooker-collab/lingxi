/**
 * 灵犀自己的 Trello 式看板：列和卡片都由用户手动摆，数据落在灵犀自己的数据目录里。
 * DSH 只作为「状态来源」：卡片可以关联一条 DSH 任务，关联后状态徽标实时跟着 DSH 变，
 * 但卡片放在哪一列永远由用户拖拽决定。
 */
import fs from 'node:fs';
import path from 'node:path';
import { TRELLO_MAX_CARDS, TRELLO_MAX_COLUMNS } from '../../../src/shared/types';
import type {
  BoardTaskView,
  GitContext,
  TrelloAction,
  TrelloCard,
  TrelloCardPatch,
  TrelloColumn,
  TrelloPriority,
  TrelloSnapshot,
} from '../../../src/shared/types';

const MAX_CARDS = TRELLO_MAX_CARDS;
const MAX_TITLE = 120;
const MAX_NOTE = 2000;
const MAX_TAGS = 8;
const MAX_TAG_LEN = 24;
const MAX_CHECKLIST = 30;
const MAX_CHECK_LEN = 120;
const MAX_SEEN = 600;
const MAX_COLUMNS = TRELLO_MAX_COLUMNS;

export const DEFAULT_COLUMNS: TrelloColumn[] = [
  { id: 'todo', title: '待办' },
  { id: 'doing', title: '进行中' },
  { id: 'review', title: '待验收' },
  { id: 'done', title: '已完成' },
];

const PRIORITY_RANK: Record<TrelloPriority, number> = { high: 0, normal: 1, low: 2, '': 3 };

interface PersistedState {
  version: 1;
  updatedAt: number;
  autoSync: boolean;
  columns: TrelloColumn[];
  cards: TrelloCard[];
  /** 已经导入过的 DSH 任务 id；卡片丢了（导入时卡片满了等）时还能补回来 */
  dshSeen: string[];
  /** 用户亲手删掉的 DSH 任务 id：同步时永远不再自动导回 */
  dshHidden: string[];
}

export interface TrelloStoreOptions {
  dir: string;
  onChange?: (snapshot: TrelloSnapshot) => void;
}

function clip(text: unknown, limit: number): string {
  if (typeof text !== 'string') return '';
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? clean.slice(0, limit) : clean;
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function normalizePriority(value: unknown): TrelloPriority {
  return value === 'high' || value === 'normal' || value === 'low' ? value : '';
}

function normalizeDue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null;
}

function normalizeChecklist(value: unknown): TrelloCard['checklist'] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .slice(0, MAX_CHECKLIST)
    .map((item) => ({
      id: typeof item.id === 'string' && item.id ? item.id : newId('chk'),
      text: clip(item.text, MAX_CHECK_LEN),
      done: item.done === true,
    }));
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const tag = clip(item, MAX_TAG_LEN);
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

/** 旧档里的 gitContext 可能残缺，逐字段校验，坏的就当没抓过。 */
function normalizeGitContext(value: unknown): GitContext | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const ctx = value as Partial<GitContext>;
  if (
    typeof ctx.repoPath !== 'string' ||
    typeof ctx.branch !== 'string' ||
    typeof ctx.headCommit !== 'string'
  ) {
    return undefined;
  }
  return {
    repoPath: ctx.repoPath,
    branch: ctx.branch,
    headCommit: ctx.headCommit,
    dirtyFiles: Number(ctx.dirtyFiles) || 0,
    capturedAt: Number(ctx.capturedAt) || 0,
  };
}

export class TrelloStore {
  private readonly file: string;
  private readonly onChange?: (snapshot: TrelloSnapshot) => void;
  private state: PersistedState;
  private revision = 0;
  private error: string | null = null;

  constructor(options: TrelloStoreOptions) {
    this.file = path.join(options.dir, 'board.json');
    this.onChange = options.onChange;
    this.state = this.load();
    if (this.healMisplacedDoneCards() || !fs.existsSync(this.file)) {
      this.persist();
    }
  }

  snapshot(): TrelloSnapshot {
    return {
      ok: this.error === null,
      error: this.error,
      revision: this.revision,
      updatedAt: this.state.updatedAt,
      autoSync: this.state.autoSync,
      columns: this.state.columns,
      cards: this.state.cards,
      counts: this.counts(),
      digest: this.digest(),
    };
  }

  autoSyncEnabled(): boolean {
    return this.state.autoSync;
  }

  /** 还有默认列被删着没补回来吗？主进程据此决定恢复前要不要先刷一次 DSH。 */
  hasMissingDefaultColumns(): boolean {
    return DEFAULT_COLUMNS.some((def) => !this.state.columns.some((column) => column.id === def.id));
  }

  dispatch(action: TrelloAction): TrelloSnapshot {
    this.error = null;
    if (!action || typeof action.type !== 'string') return this.snapshot();
    switch (action.type) {
      case 'add-column':
        this.addColumn(action.title);
        break;
      case 'rename-column':
        this.renameColumn(action.id, action.title);
        break;
      case 'remove-column':
        this.removeColumn(action.id);
        break;
      case 'move-column':
        this.moveColumn(action.id, action.index);
        break;
      case 'add-card':
        this.addCard(action.columnId, action.title, action.note);
        break;
      case 'update-card':
        this.updateCard(action.id, action.patch);
        break;
      case 'remove-card':
        this.removeCard(action.id);
        break;
      case 'move-card':
        this.moveCard(action.id, action.columnId, action.index);
        break;
      case 'restore-columns':
        this.restoreDefaultColumns();
        break;
      case 'set-auto-sync':
        this.state.autoSync = action.enabled === true;
        this.commit();
        break;
      case 'sync-dsh':
        // 由主进程喂 DSH 任务进来，这里什么都不做
        break;
      case 'run-update':
        this.runUpdate(action);
        break;
    }
    return this.snapshot();
  }

  /** 把 DSH 任务同步进看板：已关联的卡片只刷新状态徽标，新任务才建卡。 */
  syncFromTasks(tasks: BoardTaskView[], options: { includeDone: boolean }): boolean {
    let changed = false;
    const byDshId = new Map<string, TrelloCard>();
    for (const card of this.state.cards) {
      if (card.dshTaskId) byDshId.set(card.dshTaskId, card);
    }

    for (const task of tasks) {
      const linked = byDshId.get(task.id);
      if (linked) {
        const signal = task.signal?.label ?? null;
        if (
          linked.dshStatus !== task.status ||
          linked.dshSignal !== signal ||
          linked.dshProgress !== task.progressLabel ||
          linked.dshRunning !== task.running ||
          linked.dshActivityAt !== task.activityAt ||
          linked.sessionId !== task.sessionId
        ) {
          linked.dshStatus = task.status;
          linked.dshSignal = signal;
          linked.dshProgress = task.progressLabel;
          linked.dshRunning = task.running;
          linked.dshActivityAt = task.activityAt;
          linked.sessionId = task.sessionId;
          changed = true;
        }
        if (this.syncCardColumn(linked, task.status, signal)) {
          changed = true;
        }
        continue;
      }
      if (this.state.dshHidden.includes(task.id)) continue;
      const seen = this.state.dshSeen.includes(task.id);
      const live = task.running || task.status !== 'done';
      // 还在跑的 DSH 任务必须看得见：哪怕之前导过又丢了卡（导入时卡片满了），也要补回来
      if (seen && !live) continue;
      if (!seen && !options.includeDone && task.status === 'done' && !task.running && !task.signal) continue;
      if (this.state.cards.length >= MAX_CARDS) break;
      if (this.importTask(task)) changed = true;
    }

    if (this.sortAutoPlacedDone()) changed = true;
    if (changed) this.commit();
    return changed;
  }

  digest(): string {
    const counts = this.counts();
    const head = `看板：${this.state.columns
      .map((column) => `${column.title} ${counts[column.id] ?? 0}`)
      .join(' · ')}。`;
    const lastColumn = this.state.columns[this.state.columns.length - 1]?.id;
    const open = this.state.cards
      .filter((card) => card.columnId !== lastColumn)
      .sort(
        (left, right) =>
          PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] ||
          (left.due ?? '9999').localeCompare(right.due ?? '9999') ||
          right.updatedAt - left.updatedAt,
      )
      .slice(0, 3)
      .map((card, index) => `${index + 1}) ${clip(card.title, 24)}`);
    return open.length ? `${head}要盯：${open.join(' ')}` : head;
  }

  private counts(): Record<string, number> {
    const counts: Record<string, number> = Object.create(null);
    for (const column of this.state.columns) counts[column.id] = 0;
    for (const card of this.state.cards) {
      counts[card.columnId] = (counts[card.columnId] ?? 0) + 1;
    }
    return counts;
  }

  /** 「已完成」列里的系统卡片按最近活跃/完成时间倒序，最新完成的排在最顶上；用户手拖的卡片顺序不动。 */
  private sortAutoPlacedDone(): boolean {
    const doneIndices: number[] = [];
    const doneAuto: TrelloCard[] = [];
    for (let i = 0; i < this.state.cards.length; i++) {
      const card = this.state.cards[i]!;
      if (card.columnId === 'done' && card.autoPlaced) {
        doneIndices.push(i);
        doneAuto.push(card);
      }
    }
    if (doneAuto.length <= 1) return false;
    const sorted = [...doneAuto].sort((a, b) => {
      const timeA = a.dshActivityAt || a.updatedAt || a.createdAt;
      const timeB = b.dshActivityAt || b.updatedAt || b.createdAt;
      return timeB - timeA;
    });
    let changed = false;
    for (let k = 0; k < doneIndices.length; k++) {
      if (this.state.cards[doneIndices[k]!] !== sorted[k]) {
        changed = true;
      }
      this.state.cards[doneIndices[k]!] = sorted[k]!;
    }
    return changed;
  }

  private importTask(task: BoardTaskView): boolean {
    if (this.state.cards.length >= MAX_CARDS) return false;
    // 只有真的建出卡才记「导过」，否则任务会被永久拉黑
    if (!this.state.dshSeen.includes(task.id)) {
      if (this.state.dshSeen.length >= MAX_SEEN) this.state.dshSeen.splice(0, 100);
      this.state.dshSeen.push(task.id);
    }
    const now = Date.now();
    const card: TrelloCard = {
      id: newId('card'),
      columnId: this.columnForTask(task),
      title: clip(task.title || '未命名任务', MAX_TITLE),
      note: clip(task.signal?.text || task.reason || '', 400),
      tags: normalizeTags(task.tags),
      priority: task.priority === 'high' ? 'high' : '',
      due: null,
      checklist: [],
      createdAt: now,
      updatedAt: now,
      dshTaskId: task.id,
      runId: null,
      autoPlaced: true,
      dshStatus: task.status,
      dshSignal: task.signal?.label ?? null,
      dshProgress: task.progressLabel,
      dshRunning: task.running,
      dshActivityAt: task.activityAt,
      sessionId: task.sessionId,
    };
    this.state.cards.unshift(card);
    return true;
  }

  private columnForTask(task: BoardTaskView): string {
    return this.naturalColumn(task.status, task.signal?.label ?? null);
  }

  /** 仅对系统托管卡（autoPlaced === true）按最新状态自动挪列并置顶。 */
  private syncCardColumn(card: TrelloCard, status: string | null, signal: string | null): boolean {
    if (card.autoPlaced !== true || status === null) return false;
    const target = this.naturalColumn(status, signal);
    if (!this.state.columns.some((column) => column.id === target) || card.columnId === target) {
      return false;
    }
    card.columnId = target;
    // 系统自动流转到新列（如进行中 -> 已完成）时置顶显示，最新完成的排在最上面
    const idx = this.state.cards.indexOf(card);
    if (idx > 0) {
      this.state.cards.splice(idx, 1);
      this.state.cards.unshift(card);
    }
    return true;
  }

  /** 启动存量自愈：把历史因 syncFromTasks 漏挪列而滞留的已完成自动卡归位到 done。 */
  private healMisplacedDoneCards(): boolean {
    let changed = false;
    for (const card of [...this.state.cards]) {
      if (card.autoPlaced === true && card.dshStatus === 'done' && card.columnId !== 'done') {
        if (this.syncCardColumn(card, 'done', card.dshSignal ?? null)) {
          changed = true;
        }
      }
    }
    if (this.sortAutoPlacedDone()) changed = true;
    return changed;
  }

  /** DSH 状态对应的默认列；列被删掉时退到第一列。 */
  private naturalColumn(status: string | null, signal: string | null): string {
    const has = (id: string) => this.state.columns.some((column) => column.id === id);
    const fallback = this.state.columns[0]?.id ?? 'todo';
    if (signal === '待验收' && has('review')) return 'review';
    if (status === 'done' && has('done')) return 'done';
    if (status === 'in_progress' && has('doing')) return 'doing';
    return has('todo') ? 'todo' : fallback;
  }

  /**
   * 把被删掉的默认列补回来（顺序回到 待办/进行中/待验收/已完成），自定义列跟在后面。
   * 只重排「系统替它选过列」的卡片（同步导入、删列挪位）；用户亲手拖过的一律不动。
   * 放不下就整体拒绝并说明原因，绝不为了凑数砍掉用户自己建的列。
   */
  private restoreDefaultColumns(): void {
    const defaultIds = new Set(DEFAULT_COLUMNS.map((column) => column.id));
    const missing = DEFAULT_COLUMNS.filter((def) => !this.state.columns.some((column) => column.id === def.id));
    if (!missing.length) return;

    const custom = this.state.columns.filter((column) => !defaultIds.has(column.id));
    if (DEFAULT_COLUMNS.length + custom.length > MAX_COLUMNS) {
      this.error = `列已经满了（最多 ${MAX_COLUMNS} 列），先删掉 ${DEFAULT_COLUMNS.length + custom.length - MAX_COLUMNS} 列再恢复默认列`;
      return;
    }
    const restored = DEFAULT_COLUMNS.map((def) => {
      const existing = this.state.columns.find((column) => column.id === def.id);
      return existing ? { id: existing.id, title: existing.title } : { ...def };
    });
    this.state.columns = [...restored, ...custom];
    const valid = new Set(this.state.columns.map((column) => column.id));
    const fallback = this.state.columns[0]!.id;
    for (const card of this.state.cards) {
      if (!valid.has(card.columnId)) {
        card.columnId = fallback;
        card.autoPlaced = true;
        continue;
      }
      if (!card.autoPlaced) continue;
      if (!card.dshTaskId || (!card.dshStatus && !card.dshSignal)) continue;
      const target = this.naturalColumn(card.dshStatus, card.dshSignal);
      card.columnId = valid.has(target) ? target : fallback;
    }
    this.commit();
  }

  private addColumn(title: string): void {
    const clean = clip(title, 24);
    if (!clean) return;
    if (this.state.columns.length >= MAX_COLUMNS) {
      this.error = `列已经满了（最多 ${MAX_COLUMNS} 列）`;
      return;
    }
    this.state.columns.push({ id: newId('col'), title: clean });
    this.commit();
  }

  private renameColumn(id: string, title: string): void {
    const column = this.state.columns.find((item) => item.id === id);
    const clean = clip(title, 24);
    if (!column || !clean || column.title === clean) return;
    column.title = clean;
    this.commit();
  }

  /** 删列不删卡：这一列的卡片挪到第一列，至少留一列。 */
  private removeColumn(id: string): void {
    if (this.state.columns.length <= 1) {
      this.error = '至少留一列';
      return;
    }
    const index = this.state.columns.findIndex((column) => column.id === id);
    if (index < 0) return;
    this.state.columns.splice(index, 1);
    const fallback = this.state.columns[0]!.id;
    for (const card of this.state.cards) {
      if (card.columnId !== id) continue;
      card.columnId = fallback;
      // 不是用户拖的，是被删列挤过来的，恢复默认列时允许重新归位
      card.autoPlaced = true;
    }
    this.commit();
  }

  private moveColumn(id: string, index: number): void {
    const from = this.state.columns.findIndex((column) => column.id === id);
    if (from < 0 || !Number.isFinite(index)) return;
    const to = Math.min(this.state.columns.length - 1, Math.max(0, Math.trunc(index)));
    if (from === to) return;
    const [column] = this.state.columns.splice(from, 1);
    this.state.columns.splice(to, 0, column!);
    this.commit();
  }

  private addCard(columnId: string, title: string, note?: string): void {
    const clean = clip(title, MAX_TITLE);
    if (!clean) return;
    if (this.state.cards.length >= MAX_CARDS) {
      this.error = `卡片已经满了（最多 ${MAX_CARDS} 张）`;
      return;
    }
    const column = this.state.columns.find((item) => item.id === columnId) ?? this.state.columns[0];
    if (!column) return;
    const now = Date.now();
    this.state.cards.push({
      id: newId('card'),
      columnId: column.id,
      title: clean,
      note: clip(note ?? '', MAX_NOTE),
      tags: [],
      priority: '',
      due: null,
      checklist: [],
      createdAt: now,
      updatedAt: now,
      dshTaskId: null,
      runId: null,
      autoPlaced: false,
      dshStatus: null,
      dshSignal: null,
      dshProgress: null,
      dshRunning: false,
      dshActivityAt: 0,
      sessionId: null,
    });
    this.commit();
  }

  private updateCard(id: string, patch: TrelloCardPatch): void {
    const card = this.state.cards.find((item) => item.id === id);
    if (!card || !patch || typeof patch !== 'object') return;
    if (typeof patch.title === 'string') {
      const clean = clip(patch.title, MAX_TITLE);
      if (clean) card.title = clean;
    }
    if (typeof patch.note === 'string') card.note = clip(patch.note, MAX_NOTE);
    if (patch.tags !== undefined) card.tags = normalizeTags(patch.tags);
    if (patch.priority !== undefined) card.priority = normalizePriority(patch.priority);
    if (patch.due !== undefined) card.due = normalizeDue(patch.due);
    if (patch.checklist !== undefined) card.checklist = normalizeChecklist(patch.checklist);
    card.updatedAt = Date.now();
    this.commit();
  }

  private removeCard(id: string): void {
    const index = this.state.cards.findIndex((card) => card.id === id);
    if (index < 0) return;
    const [card] = this.state.cards.splice(index, 1);
    // 删掉的是 DSH 任务卡：记进黑名单，别在下次同步时又导回来
    if (card?.dshTaskId && !this.state.dshHidden.includes(card.dshTaskId)) {
      if (this.state.dshHidden.length >= MAX_SEEN) this.state.dshHidden.splice(0, 100);
      this.state.dshHidden.push(card.dshTaskId);
    }
    this.commit();
  }

  /**
   * 灵犀派单的 run 进度：没卡片就按标题建一张（系统摆列），有卡片只刷徽标。
   * 系统摆的卡跟着状态换列；用户亲手拖过的一律不动。
   */
  private runUpdate(action: Extract<TrelloAction, { type: 'run-update' }>): void {
    const runId = typeof action.runId === 'string' ? action.runId.trim() : '';
    if (!runId) return;
    const now = Date.now();
    const status = typeof action.status === 'string' ? action.status : null;
    const progress = typeof action.progress === 'string' ? clip(action.progress, 200) : null;
    const running = action.running === true;
    const activityAt = Number(action.activityAt) || now;
    const sessionId = typeof action.sessionId === 'string' ? action.sessionId : null;

    const card = this.state.cards.find((item) => item.runId === runId);
    if (!card) {
      const title = clip(action.title, MAX_TITLE);
      // 还没拿到标题就先不建卡，等下一条带标题的进度
      if (!title) return;
      if (this.state.cards.length >= MAX_CARDS) {
        this.error = `卡片已经满了（最多 ${MAX_CARDS} 张），没法给新任务建卡`;
        return;
      }
      this.state.cards.unshift({
        id: newId('card'),
        columnId: this.naturalColumn(status, null),
        title,
        note: clip(action.note ?? '', MAX_NOTE),
        tags: [],
        priority: '',
        due: null,
        checklist: [],
        createdAt: now,
        updatedAt: now,
        dshTaskId: null,
        runId,
        autoPlaced: true,
        dshStatus: status,
        dshSignal: null,
        dshProgress: progress,
        dshRunning: running,
        dshActivityAt: activityAt,
        sessionId,
        ...(action.gitContext ? { gitContext: action.gitContext } : {}),
      });
      this.commit();
      return;
    }

    if (typeof action.note === 'string' && action.note.trim()) card.note = clip(action.note, MAX_NOTE);
    if (status !== null) card.dshStatus = status;
    if (progress !== null) card.dshProgress = progress;
    card.dshRunning = running;
    card.dshActivityAt = activityAt;
    if (sessionId !== null) card.sessionId = sessionId;
    if (action.gitContext) card.gitContext = action.gitContext;
    card.updatedAt = now;
    this.syncCardColumn(card, status, null);
    this.commit();
  }

  private moveCard(id: string, columnId: string, index: number): void {
    const card = this.state.cards.find((item) => item.id === id);
    if (!card || !Number.isFinite(index) || !this.state.columns.some((column) => column.id === columnId)) return;
    const siblings = this.state.cards.filter((item) => item.columnId === columnId && item.id !== id);
    const from = this.state.cards
      .filter((item) => item.columnId === card.columnId)
      .findIndex((item) => item.id === id);
    let to = Math.min(siblings.length, Math.max(0, Math.trunc(index)));
    // 同列内往下拖时，插入点是在「移除自己之前」算出来的，这里补回偏移
    if (card.columnId === columnId && from >= 0 && to > from) to -= 1;
    card.columnId = columnId;
    card.autoPlaced = false;
    card.updatedAt = Date.now();
    const others = this.state.cards.filter((item) => item.id !== id && item.columnId !== columnId);
    siblings.splice(to, 0, card);
    this.state.cards = [...others, ...siblings];
    this.commit();
  }

  private commit(): void {
    this.state.updatedAt = Date.now();
    this.revision += 1;
    this.persist();
    this.onChange?.(this.snapshot());
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      // 落盘失败不拦界面：内存里的改动仍然有效
    }
  }

  /** 坏档先留一份再起空看板，别让下一次写入把它彻底盖掉；旧坏档只留最近 3 份。 */
  private backupCorrupt(): void {
    try {
      const dir = path.dirname(this.file);
      const base = path.basename(this.file);
      fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      const old = fs
        .readdirSync(dir)
        .filter((name) => name.startsWith(`${base}.corrupt-`))
        .sort()
        .slice(0, -3);
      for (const name of old) fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      // 留档失败也不拦启动
    }
  }

  private load(): PersistedState {
    const empty: PersistedState = {
      version: 1,
      updatedAt: Date.now(),
      autoSync: true,
      columns: DEFAULT_COLUMNS.map((column) => ({ ...column })),
      cards: [],
      dshSeen: [],
      dshHidden: [],
    };
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch {
      return empty;
    }
    let parsed: Partial<PersistedState>;
    try {
      parsed = JSON.parse(raw) as Partial<PersistedState>;
    } catch {
      this.backupCorrupt();
      return empty;
    }
    // 能解析但结构不对（null、数组、cards/columns 不是数组）同样当作坏档：留档再起空看板
    const shaped =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed.columns === undefined || Array.isArray(parsed.columns)) &&
      (parsed.cards === undefined || Array.isArray(parsed.cards));
    if (!shaped) {
      this.backupCorrupt();
      return empty;
    }
    try {
      const columns: TrelloColumn[] = [];
      const seen = new Set<string>();
      if (Array.isArray(parsed.columns)) {
        for (const column of parsed.columns) {
          if (!column || typeof column.id !== 'string' || !column.id || seen.has(column.id)) continue;
          if (columns.length >= MAX_COLUMNS) break;
          seen.add(column.id);
          const title = clip(column.title, 24);
          columns.push({
            id: column.id,
            title: title || DEFAULT_COLUMNS.find((def) => def.id === column.id)?.title || '未命名列',
          });
        }
      }
      const finalColumns = columns.length ? columns : empty.columns;
      const validIds = new Set(finalColumns.map((column) => column.id));
      const fallbackId = finalColumns[0]!.id;
      const cards: TrelloCard[] = [];
      const cardIds = new Set<string>();
      if (Array.isArray(parsed.cards)) {
        for (const card of parsed.cards) {
          // 重复 id 会让拖拽时两张卡互相顶掉，直接丢掉后出现的那张
          if (!card || typeof card.id !== 'string' || !card.id || cardIds.has(card.id)) continue;
          if (cards.length >= MAX_CARDS) break;
          cardIds.add(card.id);
          const dshTaskId = typeof card.dshTaskId === 'string' ? card.dshTaskId : null;
          cards.push({
            id: card.id,
            // 列不认识的卡片挪到第一列，而不是悄悄丢掉
            columnId: validIds.has(card.columnId) ? card.columnId : fallbackId,
            title: clip(String(card.title ?? ''), MAX_TITLE) || '未命名卡片',
            note: clip(String(card.note ?? ''), MAX_NOTE),
            tags: normalizeTags(card.tags),
            priority: normalizePriority(card.priority),
            due: normalizeDue(card.due),
            checklist: normalizeChecklist(card.checklist),
            createdAt: Number(card.createdAt) || Date.now(),
            updatedAt: Number(card.updatedAt) || Date.now(),
            dshTaskId,
            runId: typeof card.runId === 'string' ? card.runId : null,
            // 老看板没有这个字段：DSH 导入的卡按「系统摆的」算，本地卡按「用户摆的」算
            autoPlaced: typeof card.autoPlaced === 'boolean' ? card.autoPlaced : dshTaskId !== null,
            dshStatus: typeof card.dshStatus === 'string' ? card.dshStatus : null,
            dshSignal: typeof card.dshSignal === 'string' ? card.dshSignal : null,
            dshProgress: typeof card.dshProgress === 'string' ? card.dshProgress : null,
            dshRunning: card.dshRunning === true,
            dshActivityAt: Number(card.dshActivityAt) || 0,
            sessionId: typeof card.sessionId === 'string' ? card.sessionId : null,
            // 老 board.json 没有 gitContext，缺了就当作「没抓过」，不丢卡
            ...(normalizeGitContext(card.gitContext)
              ? { gitContext: normalizeGitContext(card.gitContext)! }
              : {}),
          });
        }
      }
      return {
        version: 1,
        updatedAt: Number(parsed.updatedAt) || Date.now(),
        autoSync: parsed.autoSync !== false,
        columns: finalColumns,
        cards,
        dshSeen: Array.isArray(parsed.dshSeen)
          ? parsed.dshSeen.filter((id): id is string => typeof id === 'string').slice(-MAX_SEEN)
          : [],
        dshHidden: Array.isArray(parsed.dshHidden)
          ? parsed.dshHidden.filter((id): id is string => typeof id === 'string').slice(-MAX_SEEN)
          : [],
      };
    } catch {
      return empty;
    }
  }
}
