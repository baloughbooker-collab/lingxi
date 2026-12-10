# T-08 交付记录 · 灵犀主程

> **为何单独成文**：`docs/tickets/T-08.md` 已于 2026-12-09 01:42 由总控终审通过并纳入 `scripts/gate-fast.mjs` 的 R0_ANTI_TAMPER 只读防篡改保护（SHA-256 记入 `%APPDATA%\lingxi-agi\governance.lock.json`，文件同时带 ReadOnly 属性）。向其中追加正文会直接打破 R0 门禁，故本轮交付记录独立落盘于本文件，不改动任何受保护文档与门禁脚本。

- **工单**：`docs/tickets/T-08.md`（稳定性与体验收尾）
- **执行人**：灵犀主程
- **执行时间**：2026-12-09 01:28 – 02:03（Asia/Shanghai）
- **工作目录**：`g:\antigravity\lingxi-agi`
- **只读边界**：未修改 `docs/TEAM_PROTOCOL.md`、`scripts/gate-fast.mjs`、`docs/tickets/T-01.md` ~ `T-08.md`；`electron/main/index.ts` 全文未动（`focusable: true` / `showInactive()` 原样保留）。临时探针写在 `%TEMP%\lingxi-t08-20261209-0133\` 与项目内 `node_modules\.cache\lingxi-t08-probe\`，实测完成后全部删除。

---

## 1. 改动清单

| 文件 | 行号 | 改动 |
| --- | --- | --- |
| `electron/main/agent/dsh-adapter.ts` | `20-24` | `PendingRequest` 增加 `timer?: ReturnType<typeof setTimeout>` |
| 同上 | `106-119` | 新增 `DEFAULT_REQUEST_TIMEOUT_MS = 30_000` 与 `resolveRequestTimeoutMs(explicit?: number): number`，优先级：构造选项 → `LINGXI_DSH_REQUEST_TIMEOUT_MS` → 默认 30s |
| 同上 | `137-141` | `DshAdapter` 增加 `private readonly requestTimeoutMs: number`，构造函数接受 `{ requestTimeoutMs?: number }` |
| 同上 | `293-305` | `request()` 为每个 JSON-RPC `id` 挂 `setTimeout`：超时先 `slot.pending.delete(id)` 再 `reject(new Error(\`DSH 请求超时（${method}，${this.requestTimeoutMs}ms 未响应）\`))`；`timer.unref?.()` 避免吊住进程退出 |
| 同上 | `331` | `onMessage` 命中响应时 `clearTimeout(pending.timer)` |
| 同上 | `270-273` | `disposeAll()` 清理 pending 时逐个 `clearTimeout(req.timer)` |
| 同上 | `415-419` | `settle()` 清理 pending 时逐个 `clearTimeout(req.timer)` |
| `electron/main/task-runner.ts` | `61-71` | 新增 `ONE_LINER_LIMIT = 60`、`COMPLETION_PREFIX = '完成：'`、`COMPLETION_LINE_LIMIT = ONE_LINER_LIMIT - COMPLETION_PREFIX.length - 1`、`FAILURE_PREFIX = '失败：'`、`FAILURE_LINE_LIMIT = ONE_LINER_LIMIT - FAILURE_PREFIX.length - 1`、`FIRST_SENTENCE_LIMIT = 56` |
| 同上 | `80-90` | `firstSentence()` 句读正则 `{0,80}` → `{0,55}`；未命中句读时改用 `clip(clean, FIRST_SENTENCE_LIMIT - 1)`，截断带省略号，输出恒 `<=56` 字 |
| 同上 | `471-483` | 新增 `const completionLine = \`${COMPLETION_PREFIX}${clip(oneLiner, COMPLETION_LINE_LIMIT)}\``；`this.hooks.bot(who, completionLine)` 替换原 `完成：${oneLiner}` |
| 同上 | `504` | 失败播报同步收口：`this.hooks.bot(who, \`${FAILURE_PREFIX}${clip(event.error, FAILURE_LINE_LIMIT)}\`)` |
| 同上 | `477` | 看板 `progress` 一行摘要 `clip(oneLiner, 100)` → `clip(oneLiner, 52)` |
| `src/renderer/components/JarvisOrb.tsx` | `214-228` | `handlePointerUp(e)` 开头 `if (e.button !== 0) { 复位 dragging/moved → onDraggingChange(false) → return; }`；左键路径保持原 `!wasMoved → onToggleExpand()` |

未改动：`handlePointerDown` 的 `if (e.button !== 0) return;`（`JarvisOrb.tsx:191`，原本已有）、2px 拖拽阈值、`electron/main/index.ts` 全文、门禁脚本、受保护文档。

### 1.1 常量取值的推导

`clip()` 截断时补一个省略号（1 字符），所以行内可用字数 = `60 - 前缀长度 - 1`：

- `COMPLETION_LINE_LIMIT = 60 - 3 - 1 = 56`
- `FAILURE_LINE_LIMIT = 60 - 3 - 1 = 56`

首版漏了 `-1`，实测失败播报整行 61 字、仍超限 1 字，补上后为 60。

---

## 2. 命令实测（全部退出码 0）

| 命令 | 退出码 | 关键输出 |
| --- | --- | --- |
| `npm.cmd run gate:fast -- --ticket=T08` | 0 | `GATE PASS \| ticket=T08 \| passed=6/6 \| elapsed=4.4ms`；R0_ANTI_TAMPER / R_BASE_SAFETY / R1_ACP_REQUEST_TIMEOUT / R2_TASK_ONE_LINER_CAP / R3_ORB_POINTER_UP_LEFT_ONLY / R_LATENCY 全 PASS |
| `npm.cmd run typecheck` | 0 | `npx.cmd tsc --noEmit`，无报错 |
| `npm.cmd run build` | 0 | `dist/main/index.cjs`、`dist/preload/index.cjs`；`dist/renderer/assets/index-BnpdSMtt.js` 268.79 kB（gzip 84.45 kB），36 modules，`✓ built in 507ms` |
| `npm.cmd run spike:kws` | 0 | `KeywordSpotter exported: true`；模型目录 `resources\models\sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20` |
| `npm.cmd run spike:orchestrator-tools` | 0 | 10 项全 PASS，末行 `ALL PASS` |
| `npm.cmd run smoke:electron` | 0 | `windowCreated:true`、`windowVisible:true`、`renderedVisiblePixels:148218`、`agyAvailable:true`、`sherpaAvailable:true`、`kwsModelReady:true`；Electron 35.7.5 / Node 22.16.0 |

---

## 3. 离线破坏性探针 A：静态不变量 + 行为仿真（47/47 PASS）

脚本 `%TEMP%\lingxi-t08-20261209-0133\probe3.mjs`，只读源码 + 沙箱仿真，用后删除。

- **R-02 静态（9 项）**：`request()` 内有 `setTimeout`；超时分支先 `delete(id)` 再 reject；`onMessage` 回包清 timer；`settle()` / `disposeAll()` 清 timer；默认 `30_000`；构造选项 `requestTimeoutMs` 进 `resolveRequestTimeoutMs`；`LINGXI_DSH_REQUEST_TIMEOUT_MS` 可覆盖；`timer.unref?.()`。
- **R-02 行为（10 项）**：假死不回包 → `err="DSH 请求超时（session/prompt，120ms 未响应）"`、`pending=0`、`elapsed=123ms`；正常回包 → `{"protocolVersion":1}`、`pending=0`、再等 200ms 无二次结算；`settle()` → `err="DSH 会话已结束"`、`pending=0`；单飞槽 → 占槽时第二次派单 `{"ok":false,"error":"BUSY"}`，超时结算 failed 后可继续派单 `{"ok":true}`。
- **R-01（11 项）**：80 字硬编码已移除、`ONE_LINER_LIMIT=60`、`hooks.bot(who, completionLine)`、`completionLine` 由 `clip` 收口；10 类输入（无标点超长 / 有句号超长 / markdown 混合 / 工单头前缀 / 短句 / 空文本 / 纯空白 / 中英混排 / 56 字无标点 / 200 字无标点）整行最大 **59** 字；短句 `完成：任务完成` 原样不截断；`firstSentence` 截断时补省略号（`len=56 tail="齐全…"`）；句读命中时不额外加省略号。
- **JarvisOrb（8 项）**：`handlePointerUp` 带 `e`；开头 `e.button !== 0` 守卫；左键路径仍 `onToggleExpand()`；右键 `button=2` → `["drag:false"]`（无 toggle）；中键 `button=1` → 无 toggle；左键未位移 → `["drag:false","toggle"]`；左键已拖拽 → 无 toggle；右键抬起不残留 `dragging`。

---

## 4. 离线破坏性探针 B：真实模块集成（15/15 PASS）

用 `esbuild` 把 `task-runner.ts` / `dsh-adapter.ts` 打成临时 ESM 后**真实 import**（非仿真），假 ACP 子进程由真实 `DshAdapter` 经 `DSH_ACP_BIN` 拉起。

### A 组 · 真实 `TaskRunner` + 假 Adapter（9 项）

| 项 | 断言 | 实测 |
| --- | --- | --- |
| `A.a` | 真实 `hooks.bot` 收到「完成：」播报 | PASS |
| `A.b` | 超长摘要整行长度 | `len=59`（`完成：修复稳定性收尾缺陷并补齐全链路回归验证记录…`） |
| `A.c` | 截断带省略号 | `tail="齐全…"` |
| `A.d` | `firstSentence` 输出长度 | `len=56` |
| `A.e` | 任务结算状态 | `completed` |
| `A.f` | 派单受理 | `{"ok":true,...}` |
| `A.g` | 短摘要原样保留 | `完成：全部通过。`（不被无谓截断） |
| `A.h` | 失败播报整行长度 | `len=60`（首轮 84 字，见 §5.3） |
| `A.i` | 失败原因不被二次截断 | PASS |

### B 组 · 真实 `DshAdapter` + 假死 ACP 子进程（6 项）

| 项 | 断言 | 实测 |
| --- | --- | --- |
| `B.a` | 假死子进程导致任务 failed | `error="DSH 请求超时（initialize，600ms 未响应）"` |
| `B.b` | failed 原因含「请求超时」 | PASS |
| `B.c` | 超时在注入时限内触发（非无限挂起） | `elapsed=615ms`（注入 600ms） |
| `B.d` | 超时后单飞槽释放 | `adapter.tasks.size === 0` |
| `B.e` | 第二个任务可正常启动并同样超时结算 | PASS |
| `B.f` | 构造选项覆盖生效 | `requestTimeoutMs: 250` → `elapsed=260ms` |

---

## 5. 探针自身排错（如实记录）

1. **断言写错**：首版把「截断必须带省略号」写成 `line.length === 60` 强等式 → FAIL。核对后确认产品逻辑正确（`firstSentence` 先截到 56，`clip` 不再触发），是断言本身错了；改为 `endsWith('…') && length <= 60`。同时把 `firstSentence` 未命中句读的分支改为 `clip(clean, 55)`，让截断始终可见。
2. **编码破坏**：用 PowerShell `Set-Content` 改探针文件会破坏 UTF-8（中文变乱码 → `SyntaxError: Invalid or unexpected token`），必须用 Node 脚本读写。
3. **真实产品缺陷**：集成探针首轮跑出 `A.i len=84`。判定为产品缺陷而非探针缺陷——`失败：` 播报走 `clip(event.error, 80)`，整行 84 字超限。已按 §1 收口到 `FAILURE_LINE_LIMIT`，复跑 `len=60` 通过。
4. **模块解析**：探针若 `import 'esbuild'` 必须放在项目目录内运行（`%TEMP%` 下解析不到 `esbuild`）。

---

## 6. 清理与交付结论

- 已删除：`%TEMP%\lingxi-t08-20261209-0133\`、项目内 `.t08-integration.tmp.mjs`、`node_modules\.cache\lingxi-t08-probe`（三项 `Test-Path` 均为 `False`）。
- `g:\antigravity\lingxi-agi` 不是 git 仓库（`git status` 报 `fatal: not a git repository`），无法提供 diff。
- **结论**：R-02 / R-01 / JarvisOrb 三项改动全部落地；`gate:fast T08` 6/6、`typecheck` / `build` / `spike:kws` / `spike:orchestrator-tools` / `smoke:electron` 全退出码 0；两组离线破坏性探针 47/47 + 15/15 全 PASS；附带修复同类越界（失败播报 84 字 → 60 字）。护栏与受保护文档均未触碰。请灵犀质检复验。
