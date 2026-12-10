/**
 * 静默晨报 + 两段式续做防呆。
 *
 * 两条硬规矩：
 * 1. 晨报每天最多一次（本地日期做水位），只推看板 todo/doing 的未完成卡，且默认绝不发声；
 * 2. 「续做」永远两段：第一次点击只弹确认条 + 后台比对 Git，用户二次确认前绝不派单。
 */
import type {
  GitContext,
  MorningDigest,
  MorningDigestItem,
  ResumePreview,
  TrelloCard,
  TrelloSnapshot,
} from '../../../src/shared/types';
import { diffGitContext } from './git-context';

/** 晨报只关心这两列：待办与进行中。 */
const PENDING_COLUMNS = ['todo', 'doing'];

/** 本地日期水位键：YYYY-MM-DD（按本机时区，不用 UTC，免得早上八点前算昨天）。 */
export function localDateKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 幂等判据：同一天已经推过就不再推；没有未完成卡也不推。
 * 返回 true 才允许推送。
 */
export function shouldPushDigest(
  lastDate: string | null,
  today: string,
  pendingCount: number,
): boolean {
  if (pendingCount <= 0) return false;
  return lastDate !== today;
}

/** 从看板快照里挑出未完成卡，按列顺序（先待办后进行中）排列。 */
export function collectPendingCards(
  snapshot: TrelloSnapshot | null,
  resolveProjectPath: (card: TrelloCard) => string | null,
): MorningDigestItem[] {
  if (!snapshot) return [];
  const columnTitle = new Map(snapshot.columns.map((column) => [column.id, column.title]));
  const items: MorningDigestItem[] = [];
  for (const columnId of PENDING_COLUMNS) {
    for (const card of snapshot.cards) {
      if (card.columnId !== columnId) continue;
      const projectPath = resolveProjectPath(card);
      items.push({
        cardId: card.id,
        title: card.title,
        columnId: card.columnId,
        columnTitle: columnTitle.get(card.columnId) ?? card.columnId,
        projectPath,
        ...(card.gitContext ? { gitContext: card.gitContext } : {}),
      });
    }
  }
  return items;
}

export function buildMorningDigest(
  items: MorningDigestItem[],
  today: string,
  now: number = Date.now(),
): MorningDigest {
  return { date: today, total: items.length, items, createdAt: now };
}

/** 晨报的播报稿：只在用户点了「播报」时才交给语音。 */
export function digestSpeech(digest: MorningDigest): string {
  if (digest.total === 0) return '今天没有未完成的待办。';
  const head = `今天有 ${digest.total} 项待办`;
  const names = digest.items.slice(0, 3).map((item) => item.title);
  const rest = digest.total > names.length ? `，等 ${digest.total} 项` : '';
  return `${head}：${names.join('、')}${rest}。`;
}

export interface ResumeTarget {
  card: TrelloCard;
  projectPath: string | null;
}

/**
 * 第一段：只算预览，不派单。
 * - 非 Git 仓库（current === undefined）→ blockers 为空，正常弹确认条、确认后放行；
 * - 分支变了 / HEAD 变了 / 脏文件变多 → 记 blocker 并给高亮提示。
 */
export async function buildResumePreview(
  target: ResumeTarget,
  now: number = Date.now(),
): Promise<ResumePreview> {
  const baseline: GitContext | undefined = target.card.gitContext;
  const instruction = target.card.note?.trim() || target.card.title;
  const base: ResumePreview = {
    cardId: target.card.id,
    title: target.card.title,
    instruction,
    projectPath: target.projectPath,
    blockers: [],
    messages: [],
    createdAt: now,
  };
  if (!target.projectPath) return base;

  const drift = await diffGitContext(baseline, target.projectPath);
  return {
    ...base,
    blockers: drift.blockers,
    messages: drift.messages,
    ...(drift.current ? { gitCurrent: drift.current } : {}),
  };
}
