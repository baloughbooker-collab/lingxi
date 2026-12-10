---
name: lingxi-orchestration
description: 灵犀 AGI 零 Token 事件驱动总控工作流：先立门禁再派单、SSE 本地零空转等待、异构对抗验收与防篡改上锁。
---

# 灵犀 AGI 总控工作流（零 Token 事件驱动 + 对抗验收）

在推进 `g:\antigravity\lingxi-agi` 迭代并与 DSH `灵犀AGI开发组` 协作时，按以下低耗、可持久化流程执行：

## 1. 先立工单与公式门禁（派单前完成）
1. 创建 `docs/tickets/T-xx.md`，明确目标、允许改动文件、严禁触碰红线与对抗验收清单。
2. 临时解锁 `scripts/gate-fast.mjs`（`attrib -R`），追加本单 `<=200ms` 的静态公式门禁规则。
3. 运行 `node scripts/gate-fast.mjs --write-lock` 刷新外部 SHA-256 账本，再重新执行 `attrib +R scripts/gate-fast.mjs`。

## 2. 派单与零 Token 事件驱动等待（取代高频轮询）
1. 确认群 `busy === false` 后，通过 `dsbot_send_to_group`（或 `dsbot_send_to_bot`）单点派发给 `@灵犀主程`。
2. 拿到 `runId` 后，**不开启高频 cron 轮询**，直接以后台命令启动零 Token SSE 等待器：
   `node scripts/dsh-wait-run.mjs <runId> --timeout=900`
3. 等待器在 `run` 到达终态且群空闲时自动退出并唤醒总控；若发生单次 `900s` 超时且 `calls` 停滞，再调用 `dsbot_get_run` / `dsbot_read_history` 检查是否卡死或已写完工单。
4. **群/Bot 异步新消息零 Token 守望**：当需要持续等待群内或指定 Bot（`@灵犀主程`、`@灵犀质检`）后续异步消息（例如出现 `AUTH` 中断、或结单后仍需接收群消息激活）时，以后台命令挂载：
   `node scripts/dsh-watch-group.mjs --group=灵犀AGI开发组 --bots=灵犀主程,灵犀质检 --timeout=3600`
   该守望器平时仅做本机回环检测（消耗 0 LLM Token），仅在检测到新消息且发言静止时打印摘要并退出唤醒总控；处理完后可重新挂载实现零 Token 事件驱动守望。

## 3. 异构对抗验收与 2 次打回熔断
1. 主程交单后，单点 `mentions: ["灵犀质检"]` 派发只读对抗验收（同样挂接 `dsh-wait-run.mjs`）。
2. **熔断规则**：同一缺陷被打回 `>= 2` 次或出现 `TAMPER_DETECTED` 时停止循环，整理根因与双方案交由用户决策；若质检 Bot 因外部 429 限流中断，总控可直接以异构只读视角接手跑完真实离线对抗探针并如实说明。

## 4. 终审全绿与冻结归档
1. 在最后一轮代码改动后，独立复跑：
   - `npm.cmd run gate:fast -- --ticket=<ID>`（`<=200ms` 且 `R0_ANTI_TAMPER` PASS）
   - `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run smoke:electron`
2. 更新工单状态为 `CLOSED` 并追加终审结论，将工单加入 `scripts/gate-fast.mjs` 的 `PROTECTED_FILES`，刷新 `--write-lock` 并对工单与 `gate-fast.mjs` 执行 `attrib +R`。

## 5. Windows 实机与 UI 探针防踩坑铁律
1. **禁止 PowerShell 5.1 改写 UTF-8 源码**：严禁用 `Set-Content -Encoding utf8` 或管道覆盖含中文的 `.ts`/`.tsx`/`.md`（会引发 GBK/UTF-8 双重编码损坏）；统一使用文件编辑工具或 `node` 脚本 `fs.writeFileSync(..., 'utf8')`。
2. **清除 `ELECTRON_RUN_AS_NODE`**：在 Electron/DSH 派生的终端启动打包 exe、跑 `smoke:electron` 或渲染探针前，必须从子进程环境移除 `ELECTRON_RUN_AS_NODE`，否则会退化成纯 Node CLI 报 `bad option`（退出码 9）。
3. **真实渲染探针禁隐藏窗口**：跑 DOM/粒子/过渡探针时禁止 `show: false`（会节流 `requestAnimationFrame`）；使用 `win.showInactive()` + `backgroundThrottling: false`，并等待 CSS `transition` 收敛后再读尺寸。
4. **UI 改动必看实拍图**：每次修改样式后必须执行 `node scripts/shot-ui.mjs` 查看真实 PNG 截图并与概念/原型逐项核对，不凭想象交付。
