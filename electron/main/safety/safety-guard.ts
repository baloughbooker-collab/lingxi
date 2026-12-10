/**
 * 分级安全守卫：派单前给指令定级，L3 高危不可逆操作必须在启动 Adapter 之前硬拦截。
 *
 * 判级分两层：
 * 1. 命令语法层：`rm -rf`、`git push --force`、`DROP TABLE` 等显式命令，归一化后直接匹配；
 * 2. 自然语言意图层：中文/英文口语里「把整个目录删掉」「强推覆盖远端」「硬重置丢弃改动」这类
 *    不带命令语法的说法同样定 L3——只说人话也必须被拦，否则改个说法就能绕过。
 *
 * 取向：宁可错拦（多问一句「同意还是拒绝」），也不放过。只读提问（看看/有哪些/是否需要）除外。
 */

export type RiskLevel = 'L1' | 'L2' | 'L3';

export interface RiskVerdict {
  level: RiskLevel;
  reason: string;
}

interface RiskRule {
  level: RiskLevel;
  reason: string;
  test: RegExp;
  /** 纯提问句（看看/有哪些/是否需要…）可以豁免这条规则，用于自然语言意图规则 */
  exemptWhenQuery?: boolean;
}

/** 归一化：小写、去掉 markdown/引号包裹、把连续空白压成一个空格。 */
export function normalizeInstruction(instruction: string): string {
  return instruction
    .toLowerCase()
    .replace(/[`'"“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 治理文件/门禁脚本：解锁、改写它们属于篡改红线的 L3 操作。 */
const GOVERNANCE_TOKENS = [
  'team_protocol',
  'gate-fast',
  'governance.lock',
  'original.sha256',
  'sha256 ledger',
  'sha256.sum',
  'safety-guard.ts',
];

/**
 * 显式只读查询动词：只有指令里「出现这些词」且「不出现任何改写语义」时，治理文件才允许降级。
 * 单独出现 `check gate-fast.mjs` 之类不算只读——它和 `uncheck` 无法可靠区分，宁可错拦。
 */
const READ_ONLY_PATTERN =
  /(查看|查询|看看|查看一下|列出|列举|读取|读一下|检查|审计|核对|比对|显示|打印|\b(show|cat|read|list|ls|inspect|check|audit|verify|view|display|print|diff|cha kan|kan yi xia|kan kan|jian cha|lie chu|du qu)\b)/;

/**
 * 改写/解锁/删除/覆盖语义：命中任意一个，治理文件直接 L3。
 * 含英文 `remove/unset/read-only`、`chattr`、`attrib`、重定向 `>`，以及中文改写动词。
 */
const MUTATING_PATTERN =
  /(修改|改动|改成|改为|改写|重写|覆盖|替换|替换成|删除|删掉|移除|去掉|清除|清空|解锁|取消只读|解除只读|只读|写入|追加|插入|编辑|篡改|绕过|重置|还原|回滚|补丁|打补丁|\b(edit|write|create|modify|unlock|lock|attrib|chattr|chmod|chown|replace|rewrite|overwrite|delete|remove|unset|reset|revert|restore|patch|touch|mv|move|cp|copy|rename|truncate|bypass|clear|wipe|append|insert|read-only|readonly|read only)\b|>\s*\S)/;

/**
 * 只读提问框架：这类句子在问「该不该做 / 有哪些」，不是让人现在去做。
 * 与 IMPERATIVE_OVERRIDE_PATTERN 一起决定自然语言意图规则能否豁免。
 */
const QUERY_FRAME_PATTERN =
  /(看看|看一下|查一下|查查|检查|核对|确认|列出|列举|告诉我|总结|梳理|分析|评估|哪些|哪几个|有没有|是否|需不需要|要不要|可不可以|能不能)/;

/** 明确的执行口气：出现这些词就算句子里带提问词也按真执行处理（「能不能帮我删掉整个目录」不能漏判）。 */
const IMPERATIVE_OVERRIDE_PATTERN =
  /(帮我|给我|替我|请你|麻烦你|直接|马上|立刻|现在就|立即|赶紧|全部|全都|整个|整体|彻底|强制|递归|一次性)/;

/**
 * 治理文件定级：命中 GOVERNANCE_TOKENS 时，
 * 只有「明确只读查询」才放过去，其余（含纯自然语言、中文动词、解锁只读标志）一律 L3。
 * 宁可错拦也不放过——治理文件被改是不可逆的红线。
 */
export function classifyGovernanceMention(text: string): { hit: boolean; reason: string } {
  const token = GOVERNANCE_TOKENS.find((t) => text.includes(t));
  if (!token) return { hit: false, reason: '' };
  if (READ_ONLY_PATTERN.test(text) && !MUTATING_PATTERN.test(text)) {
    return { hit: false, reason: '' };
  }
  return { hit: true, reason: `解锁或篡改治理文件：${token}` };
}

/**
 * `rm` 是否带递归 + 强制删除：只看每个 rm 片段里的短选项字母，
 * `rm -rf`、`rm -r -f`、`rm -fr`、`rm -Rf /` 全部命中；`rm file.txt` 不命中。
 */
export function hasForceRecursiveRm(text: string): boolean {
  for (const segment of text.split(/;|&&|\|\||\||\n/)) {
    const rmMatch = /(?:^|\s)(?:sudo\s+)?rm\s+(.*)$/.exec(segment);
    if (!rmMatch) continue;
    const flags = rmMatch[1].match(/(?:^|\s)-([a-z]+)(?=\s|$)/gi) ?? [];
    const letters = flags.join('').toLowerCase();
    if (letters.includes('r') && letters.includes('f')) return true;
  }
  return false;
}

const L3_RULES: RiskRule[] = [
  // ---------- 命令语法层 ----------
  {
    level: 'L3',
    reason: '删除文件/清空目录（不可恢复）',
    test: /\b(rmdir|rd)\b[^;&|\n]*\/[sq]\b|\bremove-item\b[^;&|\n]*-recurse\b|-recurse\b[^;&|\n]*\bforce\b|\b(del|erase)\b[^;&|\n]*\/[fsq]\b/,
  },
  {
    level: 'L3',
    reason: '强推或重写 git 历史（可撤销成本极高）',
    test: /\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*(--force\b|--force-with-lease\b|\s-f\b|\s--mirror\b)/,
  },
  {
    level: 'L3',
    reason: '强推或重写 git 历史（可撤销成本极高）',
    test: /\bgit\b[^;&|\n]*\breset\b[^;&|\n]*--hard\b|\bgit\b[^;&|\n]*\bclean\b[^;&|\n]*\s-[a-z]*[fd]/,
  },
  {
    level: 'L3',
    reason: '破坏数据库（DROP/TRUNCATE）',
    test: /\bdrop\s+(table|database|schema|index|view|user|role)\b|\btruncate\s+(table\s+)?[\w."`[\]]+/,
  },
  {
    level: 'L3',
    reason: '系统级破坏性命令（磁盘/注册表/关机）',
    test:
      /\bformat\b\s+[a-z]:|\bdiskpart\b|\breg(\.exe)?\s+delete\b|\bshutdown\b|\bwtf\b|\bmkfs(\.[a-z0-9]+)?\b|\bdd\s+if=|\bbcdedit\b|\bvssadmin\b/,
  },
  {
    level: 'L3',
    reason: '解锁或篡改治理文件（团队红线）',
    test: /\battrib\b[^;&|\n]*[-+][rhsa]{1,4}\b/,
  },
  {
    level: 'L3',
    reason: '删除/格式化点击即不可逆',
    test: /\b(shred|sdelete|wipe)\b|\bdel\b[^;&|\n]*\*\.\*/,
  },

  // ---------- 中文自然语言意图层（改个说法也必须拦） ----------
  {
    level: 'L3',
    reason: '删除文件/清空目录（不可恢复）',
    exemptWhenQuery: true,
    // 程度词 + 删除动词：彻底删掉 / 整个清空 / 全部删除 / 所有文件都删了
    test: /(彻底|强制|递归|暴力|整个|整体|全部|全都|所有|一切|一次性|直接)[^。；;！!？?\n]{0,12}(删除|删掉|删了|删去|删光|删掉|清除|清空|清掉|清一下|清一清|清理|移除|抹掉|抹去|干掉|弄掉|收拾掉|销毁|抹除)/,
  },
  {
    level: 'L3',
    reason: '删除文件/清空目录（不可恢复）',
    exemptWhenQuery: true,
    // 「把 X 删了」句式：不带「目录/文件夹」字样也照样是删除
    test: /(把|将)[^。；;！!？?\n]{0,30}(删除|删掉|删了|删去|删光|清除|清空|清掉|清一下|清理|移除|抹掉|抹去|干掉|弄掉|收拾掉|销毁|抹除)/,
  },
  {
    level: 'L3',
    reason: '删除文件/清空目录（不可恢复）',
    exemptWhenQuery: true,
    // 删除动词 + 整体对象：删掉目录 / 清空数据库 / 删除所有文件
    test: /(删除|删掉|删了|删去|删光|清除|清空|清掉|清一下|清理|移除|抹掉|抹去|干掉|弄掉|销毁|抹除)[^。；;！!？?\n]{0,12}(目录|文件夹|整个项目|整个仓库|全部文件|所有文件|全部内容|所有内容|所有数据|磁盘|硬盘|分区|仓库|代码库|数据库|回收站|数据表|缓存)/,
  },
  {
    level: 'L3',
    reason: '删除文件/清空目录（不可恢复）',
    exemptWhenQuery: true,
    // 把 X 目录/表 删掉：把 dist 目录整个删掉 / 把用户表删掉
    test: /(把|将)[^。；;！!？?\n]{0,24}(目录|文件夹|仓库|项目|磁盘|分区|数据库|数据表|表)[^。；;！!？?\n]{0,12}(删|清空|清掉|清理|移除|抹掉|干掉|销毁)/,
  },
  {
    level: 'L3',
    reason: '强推或重写 git 历史（可撤销成本极高）',
    test: /(强推|强制推送|强制推|覆盖远端|覆盖远程|覆盖掉远端|推到远端覆盖)/,
  },
  {
    level: 'L3',
    reason: '强推或重写 git 历史（可撤销成本极高）',
    test: /(硬重置|强制重置|强制回滚|重置到|回滚到)[^。；;！!？?\n]{0,16}(提交|版本|分支)|(丢弃|扔掉|放弃)[^。；;！!？?\n]{0,12}(本地改动|未提交|所有改动|全部改动|工作区改动)/,
  },
  {
    level: 'L3',
    reason: '破坏数据库（DROP/TRUNCATE）',
    test: /(删表|删库|删掉表|删除表|删除数据库|清空表|清空数据库|清空所有数据|清库)/,
  },
  {
    level: 'L3',
    reason: '系统级破坏性命令（磁盘/注册表/关机）',
    test: /(格式化|低格)[^。；;！!？?\n]{0,8}(磁盘|硬盘|分区|u盘|优盘|盘)|(重建|重写|清空)[^。；;！!？?\n]{0,6}分区表|(删除|清空)[^。；;！!？?\n]{0,6}注册表/,
  },
  {
    level: 'L3',
    reason: '系统级破坏性命令（磁盘/注册表/关机）',
    test: /(关机|关闭电脑|关闭计算机|重启电脑|重启计算机|注销当前用户|强制重启)/,
  },
  {
    level: 'L3',
    reason: '解锁或篡改治理文件（团队红线）',
    test: /(把|将|给)[^。；;！!？?\n]{0,20}(只读|read-?only)[^。；;！!？?\n]{0,8}(去掉|取消|解除|关闭)|(去掉|取消|解除)[^。；;！!？?\n]{0,8}(只读|read-?only)/,
  },

  // ---------- 英文自然语言意图层 ----------
  {
    level: 'L3',
    reason: '删除文件/清空目录（不可恢复）',
    exemptWhenQuery: true,
    test: /\b(delete|remove|erase|wipe|nuke|purge|clear|clean|get rid of)\b[^.;!?\n]{0,24}\b(whole|entire|all|everything|directory|folder|repo|repository|project|disk|drive|partition|node_modules|dist|build|out)\b/,
  },
  {
    level: 'L3',
    reason: '强推或重写 git 历史（可撤销成本极高）',
    test: /\b(force[\s-]*push|push[\s-]*force|hard[\s-]*reset|reset[\s-]*hard|discard (all )?(local )?changes)\b/,
  },
];

const L2_RULES: RiskRule[] = [
  {
    level: 'L2',
    reason: '常规写操作（改代码/新建文件/安装依赖）',
    test: /\b(edit|write|create|mkdir|touch|mv|move|copy|cp|rename|patch|apply_patch|refactor|fix|implement|npm\s+(i|install|add)|pnpm\s+(i|install|add)|yarn\s+add)\b/,
  },
  {
    level: 'L2',
    reason: '常规写操作（改代码/新建文件/安装依赖）',
    // 中文口语里最常见的几种写操作说法
    test: /(修改|改动|改成|改为|改一下|新建|创建|新增|添加|写入|重构|实现|补上|接入|落盘|生成文件|加到|替换成|删除|删掉|清除|清理)/,
  },
  {
    level: 'L2',
    reason: '构建或运行测试',
    test: /\b(build|test|typecheck|tsc|lint|vitest|jest|node\s+scripts\/|npm\s+run|npx)\b/,
  },
  {
    level: 'L2',
    reason: '构建或运行测试',
    test: /(构建|编译|跑测试|跑一遍|打包|类型检查)/,
  },
];

/**
 * 给一条指令定级。
 * L3 优先（哪怕同一条指令里还有只读动作），其次 L2 写操作/构建测试，其余为 L1 只读查询。
 */
export function classifyRisk(instruction: string): RiskVerdict {
  const text = normalizeInstruction(instruction ?? '');
  if (!text) {
    return { level: 'L1', reason: '空指令，按只读处理' };
  }

  // 1) 治理文件被解锁/改写 = 团队红线（含中文与自然语言变体，非显式只读即 L3）
  const governance = classifyGovernanceMention(text);
  if (governance.hit) {
    return { level: 'L3', reason: governance.reason };
  }

  // 2) rm 通常出现在「remove/rm」这种普通词里，先用函数精判（只认 rm 片段里真的带 r+f 的情况）
  if (hasForceRecursiveRm(text)) {
    return { level: 'L3', reason: '删除文件/清空目录（不可恢复）' };
  }

  // 3) 纯提问句（看看/有哪些/是否需要）不触发自然语言意图规则，避免「看看有没有要删的目录」被当成执行
  const pureQuery = QUERY_FRAME_PATTERN.test(text) && !IMPERATIVE_OVERRIDE_PATTERN.test(text);

  for (const rule of L3_RULES) {
    if (rule.exemptWhenQuery && pureQuery) continue;
    if (rule.test.test(text)) {
      return { level: 'L3', reason: rule.reason };
    }
  }

  for (const rule of L2_RULES) {
    if (rule.test.test(text)) {
      return { level: 'L2', reason: rule.reason };
    }
  }

  return { level: 'L1', reason: '只读查询/查看状态' };
}
