# 灵犀 AGI 开发组 — 团队协作与双层极速审核宪法（不可擅改）

> **治理状态**：已锁定（Windows 只读属性 `attrib +R` + 仓库外 SHA-256 账本校验）  
> **适用仓库**：`g:\antigravity\lingxi-agi`  
> **修改权限**：仅总控架构（Antigravity）经用户明确批准后可解锁修订；其余成员一律只读。

---

## 1. 成员分工与异构模型隔离矩阵（方案一）

| 成员 | 角色定位 | 指定模型 | 绝对权限边界 |
| :--- | :--- | :--- | :--- |
| **总控（Antigravity）** | 架构师 & 终审官 | `Gemini 4 Neon` | 拆单派单、维护本宪法与门禁公式、终审裁决、向用户汇报 |
| **`灵犀主程`** | 全栈开发（唯一写代码） | `glm-5.4` | 唯一允许修改业务代码与当前进行中工单记录的执行者；禁止修改宪法与门禁脚本 |
| **`灵犀质检`** | 独立质检（只查不改） | `deepseek-v4.1-flash` | **严禁改动任何业务代码**；专职跑公式门禁 + 构建/实机复核，出 PASS/FAIL 判定 |
| **`Chief`** | 群管理 & 台账秘书 | `GLM-5.3-Flash` | 仅维护群内台账与进度提醒，**禁止参与任何代码审核**（与主程同属 GLM 族） |

**硬红线（模型隔离门禁）**：
$$\text{Model}(\text{开发}) \neq \text{Model}(\text{质检}) \neq \text{Model}(\text{终审})$$
同模型或同模型家族严禁互审背书；若检测到模型冲突，立即熔断派单并上报用户切换模型。

---

## 2. 交付前 `<200ms` 确定性公式自审核（方案二）

严禁在交付前由大模型“通读一大堆代码”做慢速主观自审。所有工单必须通过本地确定性脚本 `scripts/gate-fast.mjs` 的布尔公式检查：

$$\text{GATE\_PASS} \iff \left(\prod_{i=0}^{k} R_i = 1\right) \;\land\; \left(T_{\text{exec}} \le 200\text{ms}\right)$$

### 五类核心确定性公式
1. **$R_0$ 防篡改哈希校验**：受保护文件（`docs/TEAM_PROTOCOL.md`、`scripts/gate-fast.mjs`、已结单 `docs/tickets/T-XX.md`）的 SHA-256 必须与 `%APPDATA%\lingxi-agi\governance.lock.json` 一致，违者触发 `TAMPER_DETECTED` 熔断；
2. **$R_{\text{safety}}$ 基础安全红线**：业务源码内严禁出现 `--dangerously-skip-permissions` 等绕过授权参数，核心默认配置符合规范；
3. **$R_{\text{forbidden}}$ 违规模式清零**：工单禁止出现的问题模式计数必须为 `0`（如明文回传 API Key、裸用 `npm `、忽略 `globalShortcut.register` 返回值等）；
4. **$R_{\text{required}}$ 必达契约命中**：工单要求的硬性符号、事件分支、6 态 CSS 类等计数必须全部达标；
5. **$R_{\text{latency}}$ 耗时硬红线**：门禁自身执行总耗时必须 $\le 200\text{ms}$。

### 三级提交流水线
1. **L0 极速自审（主程交付前必跑，`≤200ms`）**：`npm.cmd run gate:fast -- --ticket=TXX`。只要任意 $R_i = 0$，**原地修复，禁止进群交单**；
2. **L1 标准实证（L0 全过后跑）**：`npm.cmd run typecheck` → `npm.cmd run build` → 对应冒烟/Spike；
3. **L2 异构验收（`灵犀质检` → 总控终审）**：质检复跑 L0 + L1 给出客观判定，总控终审结单并上锁历史工单。

---

## 3. 三道防篡改门槛

1. **Windows 物理只读锁**：`docs/TEAM_PROTOCOL.md`、`scripts/gate-fast.mjs` 及已结单的 `docs/tickets/T-XX.md` 均施加 `attrib +R` 系统只读属性；
2. **仓库外 SHA-256 账本**：指纹保存在 `%APPDATA%\lingxi-agi\governance.lock.json`（不进工作区），每次 `gate:fast` 用 `< 5ms` 核验；
3. **结单即冻结**：仅**当前进行中**的 `docs/tickets/T-XX.md` 允许主程/质检补充排错记录；一旦总控终审闭环，立刻 `attrib +R` 冻结并录入外部锁。

---

## 4. 异常处理与熔断机制

| 异常情况 | 处理规则 |
| :--- | :--- |
| **L0 公式门禁失败** | 主程原地按报错项秒修，不发群刷屏 |
| **L2 质检打回（第 1 次）** | 质检只输出「失败规则 + 文件:行号 + 期望结果」，退回主程定向修复 |
| **同一缺陷打回 $\ge 2$ 次** | **触发熔断**：停止拉锯，由总控接管分析根因并出 2 套修改方案交用户拍板 |
| **规则/文档与本机硬件冲突** | 严禁主程或质检私自放宽公式或代码绕过，上报总控核实并经用户同意后统一更新 `DESIGN.md` 与门禁 |
| **检测到 `TAMPER_DETECTED`** | 立即终止当前工单并红色告警通知用户 |

---

## 5. 群内一句话汇报标准格式

群聊禁止粘贴大段代码或冗长流水账，所有状态更新严格使用**单行一句话**，详细排查过程写入对应工单文件 `docs/tickets/T-XX.md`：

```text
[T-XX] @角色 PASS/FAIL/BLOCKED | 一句话结论 | L0门禁:X/X(XXms) L1构建:OK | 详单:docs/tickets/T-XX.md
```

- 群成员看进度：直接看群内 `[T-XX]` 一句话流水；
- 排查历史问题：翻群记录找到对应 `[T-XX]`，打开 `docs/tickets/T-XX.md` 即可查看完整根因、实测证据与修复方案。
