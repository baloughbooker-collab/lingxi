# 灵犀 AGI（lingxi-agi）夜间无人值守战报

> 生成时间：2026-12-08 04:44 (+08:00)  
> 巡检模式：夜间无人值守闭环（定时巡检 `*/3 * * * *`，已完成并自动停止）

## 1. 总结论

夜间派发的三张工单 **T-02 → T-03A → T-03B 全部闭环结单（`CLOSED`）**，未触发熔断，未发生越权篡改：

- **T-02（Phase 0 历史缺陷修齐 + `<200ms` 公式门禁）**：`CLOSED`，已上锁。
- **T-03A（Phase 1 渲染层 16k/24k AudioWorklet 音频引擎 + 能量光球联动）**：`CLOSED`，已上锁。
- **T-03B（Phase 1 主进程 `LingxiOrchestrator` 实时语音编排 + 记忆问候 + 打断 + 25s 静默省费 + D1–D7 全闭环）**：`CLOSED`，已上锁。

> 说明：为控制成本并避免夜间桌面发声，所有自动化验证均遵守约束——未开启带真人说话的收费外网 Qwen-Omni 语音会话、未启动常驻有声窗口；真实音质、AEC 回声消除与打断体感留待你早起双击启动实机体验。

---

## 2. 异构开发与验收战绩

严格执行 **模型隔离** 与 **跨群无直接 @ 接力**（`灵犀主程 glm-5.4` 只写业务代码，`灵犀质检 deepseek-v4.1-flash` 只读验收，`Chief GLM-5.3-Flash` 仅做台账管理，Antigravity `Gemini 4 Neon` 负责总控派单、L0 门禁维护与终审上锁）。

| 工单 | 交付核心内容 | 质检抓出的关键问题（已全闭环） | 终审门禁与构建结果 |
| --- | --- | --- | --- |
| **T-02** | Phase 0 修复（`.env` 支持、托盘二进制图标、`setBounds` 防缩放、中文路径提示、`smoke` 退出码校验等） | —（一次通过） | `gate:fast --ticket=T02`：**8/8 PASS（4.4ms）**；`typecheck` / `build` / `smoke:electron` 全 0 |
| **T-03A** | 16k 采集 / 24k 播报双 `AudioWorklet`、`AudioEngine`、光球语音能量联动、热键输入与迁移持久化、`--user-data-dir` 隔离消噪 | 质检实测标出 **D1**（热键/托盘仍是演示空壳）与 **D2**（25s 静默断开待主进程承接），转由 T-03B 承接 | `gate:fast --ticket=T03A`：**7/7 PASS（2.9ms）**；`typecheck` / `build` / `smoke:electron` 全 0 |
| **T-03B** | `LingxiOrchestrator` 状态机、本地记忆 `buildGreetingSystemPrompt()` 注入、24k 下发与 `speech_started` 秒级打断、`25s` 静默挂断、会话摘要落盘、`DynamicIsland` 三按钮与最近 20 条多行字幕 | 异构质检经 3 轮严查共闭环 7 项：<br>- **D1**：删 `toggleListenDemo`，热键/托盘直连 `orchestrator.toggleSession()`<br>- **D2**：`LISTENING` 静默 `25s` 自动挂断关麦<br>- **D3**：重复 `stopSession` / `dispose()` 不重写入重复摘要<br>- **D4**：`GREETING`/`SPEAKING` 增加 10s 看门狗兜底<br>- **D5**：`ERROR` 原因常驻横幅不再落入死分支<br>- **D6**：改用独立 `sessionEntries`，修复超过 20 条字幕后摘要游标错位与记忆失效<br>- **D7**：`STANDBY` 态热键注册失败 `lastError` 横幅可见 | 终审加锁后：`gate:fast --ticket=T03B`：**6/6 PASS（2.8ms）**；<br>`typecheck`：exit `0`；<br>`build`：exit `0`（`built in 440ms`）；<br>`smoke:electron`：exit `0`（`trayIconValid: true`、`windowCreated: true`、`windowVisible: true`、`renderedVisiblePixels: 107382`、`agyAvailable: true`、`sherpaAvailable: true`，`disk_cache` 报错 0 行） |

---

## 3. 安全锁、配置与环境核查

1. **三层防篡改与只读锁（`R0_ANTI_TAMPER` PASS）**：
   - 以下 6 个核心治理与归档文件均已设置 Windows `attrib +R`（只读属性 `A R`），并写入外部 SHA-256 账本 `C:\Users\Administrator\AppData\Roaming\lingxi-agi\governance.lock.json`：
     - `docs/TEAM_PROTOCOL.md`
     - `scripts/gate-fast.mjs`
     - `docs/tickets/T-01.md`
     - `docs/tickets/T-02.md`
     - `docs/tickets/T-03A.md`
     - `docs/tickets/T-03B.md`
2. **关键设计红线完好**：`electron/main/index.ts` 中的 `focusable: true` 与 `showInactive()` 未被破坏；默认音色保持 `Tina`。
3. **本机配置与进程干净度**：
   - `%APPDATA%\lingxi-agi\config.json` 完整无损：`wakeWordHotkey: "Alt+Shift+Space"`、`silenceTimeoutSec: 25`、`autoLaunch: true`、`dashscopeApiKeyEncrypted`（196 字符密文）完好。
   - 残留 `electron.exe` 进程数为 **0**；临时探针与沙箱目录已全部清零。

---

## 4. 早起实机验收指南（3 分钟测通）

1. 双击根目录 **`启动灵犀.bat`** 启动桌面悬浮光球与灵动岛。
2. 点击灵动岛上的 **【测试问候】** 或 **【开始对话】**（或按全局热键 `Alt+Shift+Space`）：
   - 观察 **记忆问候**：灵犀应结合本地记忆库开场播报；播报结束后自动切回倾听（可说话对话）。
   - 测试 **秒级打断**：在灵犀说话播报中途直接开口插话，确认能立刻停播当前声音并切回倾听。
   - 测试 **25 秒静默省费**：连续不说话约 25 秒，确认自动挂断、关麦并写一行系统提示。
3. 挂断或退出后，可打开 `%APPDATA%\lingxi-agi\memory\sessions.jsonl` 确认新增了一条单行精简会话摘要。

---

## 5. 下一步建议（Phase 1.5 / Phase 2）

1. **Phase 1.5（离线中文唤醒词 `"灵犀"`）**：放入 `sherpa-onnx` 中文 KWS 模型权重并接通持续本地唤醒监听（当前已有 `sherpa-onnx-node` 可用基建与 `kwsModelReady` 探针）。
2. **Phase 2（异步编程代理编排）**：将灵犀语音会话中的代码任务异步派发至本机 `agy.exe` 适配器（支持项目白名单与 L1/L2/L3 分级审批弹窗）。
