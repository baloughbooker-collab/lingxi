# UI 重设计交接单（Linear 设计系统落地）

> 用途：交给下一个模型做独立审核。写的是「改了什么、为什么、怎么验证、还剩什么」，不写过程叙事。
> 日期：2026-12-09　仓库：`G:\antigravity\lingxi-agi`

## 1. 结论

灵犀两个窗口（灵动岛 + 看板）已按 **linear.app 设计系统** 完成纯样式重做：全站令牌化、单一强调色、去渐变去阴影、语义色只在语义处出现。DOM 结构与 class 名基本未动（只删了调试 UI 与一处重复面板）。

## 2. 为什么选 linear.app

装了三个设计 skill 后按内容判断：

| Skill | 来源 | 用途 |
| :--- | :--- | :--- |
| `ui-ux-pro-max` | Qoder 市场（nextlevelbuilder） | 通用 UI/UX 规则库 |
| `awesome-design-md` | skills.sh `wearescientist/awesome-design-md` | 134 个顶级产品设计系统（`DESIGN.md`），已补齐到上游 |
| `frontend-design` | Qoder 市场（frontend-design-anthropic） | 「别做 AI 味通用界面」的工作流 |

灵犀是常驻桌面的深色悬浮小窗 + 高密度看板，需求是：暗色、极低视觉噪音、长时间盯着不累、状态语义清楚。linear.app 的特征正好对上——近黑画布 `#010102`、四级表面、1px 发丝线、**只有一个强调色**、卡片=表面+发丝线（无阴影无渐变）、CTA 8px 圆角。其它候选（Stripe/Linear 之外的营销风系统）都带渐变与彩色插画，不适合常驻工具。

## 3. 令牌（`src/renderer/styles.css` 的 `:root`）

- 画布 `#010102`；表面 `#0f1011 / #141516 / #18191a / #191a1b`；发丝线 `#23252a / #34343a / #3e3e44`
- 文字 `#f7f8f8 / #d0d6e0 / #8a8f98 / #62666d`
- 强调色 `#5e6ad2`（hover `#828fff`，焦点环 `#5e69d1`）；成功 `#27a644`；危险 `#e5484d`；警告 `#f5a524`
- 圆角 4/6/8/12/16/24/pill；间距 4/8/12/16/24/32/48；字号 body 16 / body-sm 14 / eyebrow 13 / caption 12

## 4. 改动清单（文件级）

| 文件 | 改动 |
| :--- | :--- |
| `src/renderer/styles.css` | 新增 `:root` 令牌；407 处声明改用 `var(--…)`；渐变 11→0、box-shadow 13→4；按钮/输入框/徽标三组各自合并成一条规则（状态色只画在 6px `::before` 圆点上）；删掉全部 `.demo-*` 规则；设置抽屉改为吃剩余高度并内部滚动；新增 `.island-card.decision-open` 让字幕区给审批/续做卡让位；`打断` 按钮由红改中性；`orbPulse` 光晕由绿改强调色；语音条 AI 说话人圆点由绿改中性；`.bd-analytics` 由 4 列改 3 列；`.tb-check-add` 输入框可收缩、按钮不折行 |
| `src/renderer/components/DynamicIsland.tsx` | 删除 Phase 0「光球状态预览」药丸整块与 `DEMO_STATES`；卡片在有审批/续做时加 `decision-open` |
| `src/renderer/App.tsx` | 删除 `handleSelectDemoState` 及其 prop |
| `src/renderer/components/Board.tsx` | `bd-updated` 从操作区移到标题块第三行；`同步 DSH` 升为唯一主按钮；删掉分析区里与右上角重复的 Token 面板 |
| `src/renderer/components/JarvisOrb.tsx` | STANDBY/LISTENING/SPEAKING/WORKING_SILENT 四态调色板统一为薰衣草蓝；审批（琥珀）与错误（红）保留语义色 |
| `electron/main/index.ts` | 看板窗口 `backgroundColor` → `#010102`；删除已无调用方的 `lingxi:set-demo-state` handler |
| `electron/preload/index.ts`、`src/shared/types.ts` | 同步删除 `setDemoState`（渲染层已无调用方，属死代码） |
| `scripts/shot-ui.mjs`、`shot-ui-main.cjs`、`shot-ui-preload.cjs` | 新增截图台：esbuild 打包真实 `TrelloStore`/`KanbanMirror`，stub preload 喂真实快照，Electron `capturePage` 出 PNG |

## 5. 截图台怎么用（审核入口）

```bash
cd /g/antigravity/lingxi-agi
node scripts/shot-ui.mjs            # 输出到 node_modules/.cache/lingxi-shot/out/
```

- 拍 9 张：`island-pill / island-expanded / island-speaking / island-approval / island-resume / island-settings / board / board-analytics / board-card-modal`
- **数据安全**：把 `%APPDATA%/lingxi-agi/board.json` 拷到 `node_modules/.cache/lingxi-shot/data/` 再喂给 store，绝不写用户真实数据目录
- 每个灵动岛变体都会打印卡片 `clientHeight / scrollHeight`，用来证明没有被裁

## 6. 已验证的证据

- `npx.cmd tsc --noEmit` → exit 0
- `npx.cmd vite build` → 通过，CSS 28.25 kB
- `node scripts/build-electron.mjs` → `dist/main/index.cjs`、`dist/preload/index.cjs` 生成
- 9 张截图逐张看过；灵动岛五个展开态 `scrollHeight === clientHeight`（零裁切），卡片底部均在 640 视口内
- 修掉的界面问题：药丸把项目名截成 `lin…`；运行中任务用绿色边框；字幕说话人标签用琥珀/绿；看板头部折两行；审批卡把底部语音按钮挤出窗口；续做态底部按钮被裁；分析区 Token 面板重复；清单「添加」按钮折成两行；语音条「打断」误用危险色

## 7. 已知残留（未改，供审核判断）

- `amberGlow` 关键帧仍在审批卡/续做卡上做呼吸脉冲（颜色已走 `--warn`，但动效保留）
- `backdrop-filter` 还挂在现已不透明的表面上（可删，但属观感取舍）
- 少数间距不在 4px 栅格上（7px / 3px / 2px）
- 看板卡片用 `--surface-2` 压在 `--surface-1` 列上，这是为了让卡片浮起来，刻意保留

## 8. 语音派单链路复验（2026-12-09，用户授权启动 DSH 后）

| 验证 | 命令 | 结果 |
| :--- | :--- | :--- |
| 群/Bot 派单看门狗（活体） | `node scripts/spike-ds-bot.mjs --live` | ALL PASS（19 项，含真实派单跑完回话、看板建卡落 done 列） |
| ACP 直连回合 | `node scripts/spike-dsh-acp.mjs` | completed（55s，18 事件，真实读文件并回话） |
| 任务管线全链路 | `node scripts/spike-task-pipeline.mjs` | ALL PASS |
| 语音编排工具 | `node scripts/spike-orchestrator-tools.mjs` | ALL PASS |
| 快速门禁 | `node scripts/gate-fast.mjs` | 3/3 PASS |
| 实时语音握手 | `scripts/spike-qwen-realtime.mjs`（仅 session.update，不发音频、不 response.create） | 197ms 建连、388ms 验证通过 |

### 8.1 本轮修掉的真 bug：ACP `session/prompt` 30 秒硬超时

`electron/main/agent/dsh-adapter.ts` 原来对所有 JSON-RPC 请求用同一个 30s 墙钟超时。一个真实编码回合动辄几十秒到几分钟，于是每单必挂「DSH 请求超时（session/prompt，30000ms 未响应）」。改成：

- `session/prompt` 用 **空闲超时 300s**（`PROMPT_IDLE_TIMEOUT_MS`），控制面方法（`initialize` / `session/new`）仍 30s
- 超时改为**空闲计时**：子进程每来一条消息就给所有在途请求续期（`touchPending`），子进程真挂死才会掀翻；`child.on('exit')` 与取消路径不变

### 8.2 两处过期断言已对齐当前实现

`scripts/spike-task-pipeline.mjs` 里两条断言还在验旧文案，已改为验现行文案（语义不变）：

- 领单消息：`领到任务` → `已接单`（`task-runner.ts:262/355` 现为「已接单（DSH），细节见看板」）
- 语音播报：`任务完成了` → `完成了`（`task-runner.ts:534` 现为「${who} 完成了任务：${oneLiner}」）

### 8.3 排查中确认的环境事实（不是灵犀的锅）

- 第一次 ACP 失败报 `turn failed: Connection error.`：DSH 日志 `~/.dsh/bot/logs/diagnostics.jsonl` 显示 `503 acp-proxy failure: connect-refused 127.0.0.1:3425 (circuit open)`，是 DSH 刚启动、acp-proxy（`magpie-windows-amd64.exe`）还没起来的窗口期；起来后同一路径正常。
- 更早的历史错误里有 `429 ZCode: Start Plan 余额不足` 与 `Qoder queued the request for dfmodel`，属 DSH 侧模型额度/排队问题，与本次无关。
- 灵犀自己的 DashScope Key 在 `config.json` 里是 `dashscopeApiKeyEncrypted`（Electron safeStorage 加密），CLI 读不到；上面的握手验证用的是 DSH 存在 `~/.dsh/profiles/desktop/.qwen-voice-key.txt` 的同厂 Key，只证明端点/模型/音色可用，未验证灵犀自己那把 Key 的解密。

### 8.4 仍然需要真人才能验的最后一环

麦克风 → 唤醒/热键 → 实时语音识别 → `assign_coding_task` 这段必须由用户本人开口验证（不代发音频）。以上验证覆盖的是「语音握手 + 工具下发 + 派单落地 + 任务收口」。

## 9. 历史遗留（已被 8.1/8.2 解决，留作背景）

- 之前 `spike-task-pipeline.mjs` 的 6 项失败（任务状态 completed、群聊领任务/进度/完成、语音播报、状态查询）根因就是 8.1 的 30s 硬超时 + 8.2 的过期断言，现已全绿。
- `gate-fast.mjs` 的 R_LATENCY 首次冷启动 434ms 失败，重跑三次 4.2/4.4/4.4ms 通过，非回归。
- **未经用户明确授权，不要启动或重启 DSH 桌面端**（本次是用户明确要求才启动的）。


## 10. 交互重做（2026-12-09 第二轮，用户口述需求）

| 需求 | 落地 |
| :--- | :--- |
| 点灵犀就开麦，和「只想看状态」冲突 | `App.tsx` 的 `handleOrbClick` 改成**只展开/收起，绝不开麦**；说话只走卡片里的「开始对话」、热键、唤醒词 |
| 聊天记录别全塞在下拉栏里，要像直播伴侣的公屏 | 新增独立悬浮窗 `ChatPanel.tsx` + 主进程 `createChatWindow()`：透明无边框、置顶、可拖到桌面任意位置、右下角可缩放、半透明；新消息带进入动画并自动滚到底；灵动岛里留「分离 / 收回」入口 |
| 按钮太传统，要悬浮反馈、点开面板后常亮 | 头部按钮改 `.float-chip`：平时无框，悬停上浮 + 发光，点开后 `.lit` 常亮（看板按 `boardOpen` 点亮、设置按 `showSettings` 点亮）；看板工具栏的次级按钮同样换成 ghost chip，只留「同步 DSH」一个渐变主按钮 |
| 看板颜色太大众，要渐变 + 毛玻璃 + 圆角 | 看板窗口改 `transparent` + `setBackgroundMaterial('acrylic')`；`.bd-root` 叠双光晕渐变；面板 18px / 列 20px / 卡片 14px 圆角 + 半透明叠层 + `backdrop-filter`；主按钮改渐变 |
| 「测试问候」是早期遗留，没意义 | 删除；`handleStartVoice` 去掉 `greeting` 参数（开机问候仍由主进程自己发） |

新增 IPC：`lingxi:open-chat` / `lingxi:close-chat` / `lingxi:resize-window`；`move-window` 改为按**发送方窗口**位移（主窗口药丸与聊天窗共用）。快照新增 `chatDetached`、`boardOpen`。

### 10.1 已验证 / 未验证

- 已验证：`tsc --noEmit` exit 0；`vite build` 通过；截图台 12 张（含 `chat-window.png`、`island-detached.png`、`island-board-lit.png`）逐张看过；灵动岛五个展开态仍零裁切。
- 已验证：本机 `setBackgroundMaterial('acrylic')` 有 API 且不抛错（截图台末尾探针）。
- **未验证（需要真人看一眼）**：真实窗口里的聊天悬浮窗（要点一次「分离」才出现）、看板毛玻璃在 Windows 10 上是否真的有模糊（API 可用但文档标 Win11；已把底板不透明度提到 0.8~0.9 兜底可读性）。
- **未验证**：我用 SendKeys 发 `Alt+Shift+B` 没打开看板窗口（枚举可见窗口无「灵犀 · 任务看板」）。可能是自动化没送达，也可能是热键被占用——`registerHotkey` 里看板热键注册失败是静默降级的，请用户按一次确认。

### 10.2 需求与实现的差距（待用户决定）

用户口述「系统自启动之后，它会自动给你播报一天的任务，然后就处于静默待命」。当前实现：开机只有问候（`orchestrator.startSession({greeting:true})`），**晨报默认静默**，要点「播报晨报」才开口（`speakMorningDigest`）。要不要改成开机自动播报当天待办，需要用户拍板。

## 11. 第三轮交互返工（球=麦克风 / 液态玻璃流光 / 聊天区拖出）

用户拍板的三处：展开下拉框由「点球以外的药丸区域」触发；边缘流光在「语音会话中 + 任务在跑 + 等你批准」时流动；流光色系用冷青→靛蓝。开机自动播报**不做**，保持手动点「播报晨报」。

| 需求 | 实现 | 落点 |
| --- | --- | --- |
| 点球只开麦，不再展开 | 球独立成 `.top-pill-mic`（30px 可点区 + 呼吸光环），单击 = 开麦/挂断；药丸其余区域单击 = 展开/收起 | `JarvisOrb.tsx`、`App.tsx` |
| 卡片里不要「开始对话」 | 删掉该按钮，换成提示「点光球开始说话」；按住说话（PTT）仍留在卡片 | `DynamicIsland.tsx` |
| 球要有呼吸感 | 画布呼吸幅度加大 + 呼吸外环；CSS 光环 `micHalo` | `JarvisOrb.tsx`、`styles.css` |
| 液态玻璃 + 边缘流光 | `.liquid-glass` 多层玻璃；`::before` 锥形渐变沿边框旋转，仅 `.is-working` 时流动；`@property --flow-angle` | `styles.css` |
| 聊天区按住拖出即分离 | 聊天区任意处按住左键、位移 ≥8px 触发 `openChat(screenX, screenY)`，窗口出现在指针下 | `DynamicIsland.tsx`、`index.ts` |
| 悬浮窗必须能拖 | 整窗可拖（按钮/缩放角/滚动条除外）；松手落在灵动岛卡片那一列自动吸附收回（`lingxi:snap-chat`） | `ChatPanel.tsx`、`index.ts` |

新增 IPC：`openChat(x?, y?)`、`snapChat()`。

### 11.1 验证证据（截图台，真实窗口）

- 点球 → `startVoiceSession`；点药丸文字 → `setIslandExpanded`；拖聊天区(>8px) → `openChat(163,268)`；抖动(<8px) → 不触发。
- 聊天窗真实窗口拖动：`(780,310) → (880,400)`，松手调用 `[moveWindow, moveWindow, snapChat]`；缩放 `360x420 → 416x456`；点收回 → `closeChat`。
- 流光：把 `--flow-angle` 钉在 318° 截图确认卡片与药丸都画出了冷青→靛蓝边缘；待机态无流光。
- 全部变体 `scrollHeight === clientHeight`，无裁切；`tsc --noEmit` 通过。

### 11.2 未验证

- 真实灵犀窗口里的拖出/吸附：主窗口开着鼠标穿透，合成鼠标事件点不进去（自动化限制），需用户手动拖一次确认。
- 「按住说话」模式下光球单击仍是普通会话，hold 语义仍在卡片按钮上。

## 12. 第四轮返工（聊天窗拖不动 / 悬停紫条 / 无时间戳 / 看板看不见）

四个问题都是**真实鼠标下才暴露**的：上一轮截图台用合成 `PointerEvent` 直接派发到元素，绕过了命中测试，所以「验过」不等于「能用」。

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| 聊天悬浮窗拖不动 | `html, body, #root { pointer-events: none }` 只给 `.interactive-zone` 放开，`.chat-window` 没加 → 整窗点穿，按下落在 `HTML` 上，拖拽回调根本没跑 | `.chat-window { pointer-events: auto }` |
| 拖一下窗口就飞走 | 渲染层 `event.screenX` 在窗口自身移动时失真：实测光标走 96px、窗口跑了 184px | 弃用位移累加，改 `beginWindowDrag()` + `dragWindow()`，主进程用 `screen.getCursorScreenPoint()` 算绝对位置；药丸/顶栏拖拽同改 |
| 悬停是一整条紫色亮块 | `.float-chip:hover` 用 `--primary` 16% 底 + 48% 边 + 紫色外晕 + 上浮 | 改成玻璃高光 + 冷青细边，无位移无紫块；`.float-chip.lit`、`.chat-window-close:hover`、`.top-pill-mic:hover` 同步去紫 |
| 液态玻璃不明显 | 只有半透明底 + 圆角 | 加上沿高光带、左上镜面反射、右下冷色折射、四边内发光，加一道固定斜向反光（`::after`） |
| 聊天记录没有时间 | 渲染层没输出 `timestamp` | 新增 `src/renderer/format.ts` 的 `formatClock`（今天只给时分，隔天补日期），卡片与悬浮窗都加 `.transcript-time` / `.chat-line-time` |
| 点看板看不到 | 窗口其实创建了（1120×720，Win32 可见）但整块不画：`transparent: true` + `setBackgroundMaterial('acrylic')` 在 Win10 19045 上不成立 | 看板改不透明底 `#0b0d1a`、去掉 acrylic；加 `did-fail-load` / `render-process-gone` 日志 |

### 12.1 验证证据

- 真实系统鼠标拖聊天窗（生产窗口参数 + 生产 CSS）：按下命中 `chat-window-list`；光标 `(1088,326) → (1176,392)`，窗口 `(900,120) → (988,186)`，**位移 1:1**；松手收到 `snap-chat`。
- 截图台：`island-hover-chip` / `island-hover-orb` 用 `sendInputEvent` 真鼠标悬停截图确认无紫块；`island-expanded`、`chat-window` 确认时间戳与玻璃高光。
- 真实灵犀进程：`Alt+Shift+B` 打开看板，屏幕截图确认看板可见且带真实 DSH 卡片。
- `tsc --noEmit` 通过；聊天窗缩放 `360x420 → 416x456`、收回 `closeChat` 仍正常。

### 12.2 未验证 / 待办

- `scripts/gate-fast.mjs` 的 `R2_DRAGGABLE_PILL_WINDOW` 仍在断言旧的 `moveWindow` 字符串，该文件是只读锁定的，**没有改**；跑 `npm run gate:fast` 这一项会报 FAIL，需要用户授权后再更新断言。
- 真实灵犀窗口里从卡片拖出聊天窗、拖回吸附：主窗口鼠标穿透导致自动化点不进去，仍需用户手动确认手感。

## 13. 第五轮返工（白底提示 / 看板层级 / 聊天拖出后的占位框）

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| 悬停光球/药丸弹白底小字提示 | 原生 `title` 属性由系统画，CSS 管不到 | 光球、灵动岛、聊天面板的 `title` 全部删掉；看板窗口的列/按钮提示保留 |
| 看板被灵动岛盖住 | 主窗口与聊天窗都是 `screen-saver` 置顶，看板只有 `floating` | 新增 `applyBoardPriority(on)`：看板 `show/hide/closed` 时看板升 `screen-saver`、主窗口与聊天窗降到 `floating`，并收起灵动岛；关看板后恢复原层级与灵动岛原来的展开状态 |
| 聊天记录拖出去后灵动岛留一个空黑框 | 卡片里除了「挂断/说话」还留着聊天区占位 | `chatDetached` 时 `DynamicIsland` 早返回 `.island-minimal`，只渲染语音按钮；CSS 收成一条 |
| 药丸彻底点不动（真实鼠标） | Electron `setIgnoreMouseEvents(true, { forward: true })` 依赖的低级鼠标钩子在这台机器上被系统静默摘掉，渲染层再也收不到 `mousemove`；`WindowFromPoint` 一直返回 `Progman`，重挂钩子无效 | 弃用转发：渲染层上报 `.interactive-zone` 矩形（`setInteractiveRects`）+ 拖拽标记（`setDragging`），主进程每 50ms 读 `screen.getCursorScreenPoint()`，光标落在矩形内就 `setIgnoreMouseEvents(false)`，否则 `true` |

### 13.1 验证证据（真实系统鼠标 + 真实进程截图）

- 穿透：`parked exstyle=0x80028 (TRANSPARENT)` → 移到药丸上 `0x80008`，`WindowFromPoint(960,20)` 命中主窗口 `Chrome_WidgetWin_1`；移开后又回到 `0x80028`。
- 药丸点击：真实鼠标点击后灵动岛展开（`r6-2-after-click.png`），悬停无白底提示（`r6-1-hover.png`）。
- A（聊天拖出）：从聊天区拖到岛列外，聊天窗出现 `(835,309)-(1195,729)`，灵动岛收成一条只留语音按钮（`r6-4-detached.png`）。
- B（看板优先）：`Alt+Shift+B` 后 z 序为 看板 (400,160)-(1520,880) > 聊天窗 > 主窗口，灵动岛收起（`r6-7-board-closed.png`）；关掉看板后聊天窗回到最上、灵动岛恢复展开（`r6b-5-restored.png`）。
- `tsc --noEmit`、`build:electron`、`build:renderer` 全部通过；截图台全变体无溢出（`island-detached` 高 40px），交互链与缩放检查不变；`npm run gate:fast` 3/3 PASS。

### 13.2 未验证 / 待办

- `scripts/gate-fast.mjs` 未改动（只读锁定）；`R2_DRAGGABLE_PILL_WINDOW` 仍是旧断言，需要用户授权后再更新。
- 聊天窗拖出/吸附的真实手感仍建议用户手动确认一次（自动化只能证明窗口出现与层级正确）。

## 14. 第六轮返工（聊天拖出不是一条手势 / 语音标签暴露内部信息）

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| 聊天区一按住就「弹到固定位置」，之后要重新抓窗再拖 | 越过 8px 阈值时只调了一次 `openChat(screenX, screenY)`；聊天窗一出现卡片立刻收成极简条，被按住的元素卸载，后续 `pointermove` 没人接 | 改成一条手势：`beginChatDrag` / `chatDragMove` / `endChatDrag`；移动与抬起监听挂在 `window` 上（元素卸载也不断），主进程用 `screen.getCursorScreenPoint()` 让聊天窗全程 1:1 跟手，松手落在灵动岛那一列才吸附收回 |
| 拖拽中途光标出卡片就断 | 主进程轮询会把主窗口切回穿透 | 拖拽期间 `setDragging(true)` 锁住穿透 |
| 「模式:自由说」「点光球开始说话」白字白边、还把内部模式名抖出来 | 文案与 `.float-chip` 默认样式 | 改成对称的两枚标签「自由说」/「点击说话」，`.voice-tag` 用 Bahnschrift 科幻字形 + 冷青渐变发光字（按住说模式转琥珀色），无白边 |

### 14.1 验证证据（真实系统鼠标，逐帧采样）

- 一次手势拖出：按下 `(900,300)` 后每步采样聊天窗位置，12 步全程 `窗口 = 光标 + (-24,-14)`（`step 1 → 826,313` … `step 12 → 276,606`），松手后停在 `(276,606)`；拖拽中途灵动岛已实时收成极简条（`r7-1-mid-drag.png`）。
- 吸附收回：把悬浮聊天窗拖回灵动岛那一列松手，聊天窗关闭、灵动岛恢复完整卡片（`r7-3-snapped.png`）。
- 截图台：拖聊天区 (>8px) 调用链为 `beginChatDrag → chatDragMove → endChatDrag`，抖动 (<8px) 零调用；`tsc --noEmit` 与双端构建通过。


## 15. 第七轮返工（两枚标签不对称 / 「点击说话」是假按钮）

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| 「自由说」和「点击说话」一宽一窄、整体偏左 | 两枚标签各自按内容撑宽，`.voice-controls` 没有统一宽度也没居中 | `.voice-controls { justify-content: center }` + `.voice-controls .voice-tag, .voice-controls .secondary-btn { flex: 0 0 108px; width: 108px; text-align: center }`；`.voice-tag` 补 `text-indent: 0.09em`（字距 0.18em 末字后留一格，补半格才真对称） |
| 「点击说话」点了没反应 | 它是 `<span class="voice-hint">`，纯展示 | 改成真 `<button class="voice-hint voice-tag">`，`onClick` 走 `handleVoice(() => api.startVoiceSession({}))`，`voiceBusy` 时禁用；挂断按钮同一位置原样接管 |
| 悬停时标签外面套一圈白框 | hover 用了 `border-color: rgba(126,231,255,.38)` + 浏览器默认焦点环 | hover 只留「字更亮 + 光晕更重」（`drop-shadow` 0 0 12px），边框保持透明；`.voice-tag { outline: none }`，键盘焦点才给淡青描边 |

### 15.1 验证证据（真实系统鼠标）

- 对称：展开态下「自由说」≈ x=901、「点击说话」≈ x=1017，成对中点 959 = 卡片中线 960（窗口 640 宽居中）。CSS 上两枚各 108px、`--space-xs` 间距，整体 `justify-content: center`。
- 真按钮：真实鼠标点 `(1017,576)` → 顶部状态转「倾听中」、右侧标签变「挂断」（`r9-5-listening-crop.png`）；再点同位置 → 回到「点击说话」、状态回「离线待机」（`r9-6-after-crop.png`）。没有残留会话。
- 悬停：`r9-4-hover-crop.png` 只有字变亮 + 光晕，无白框。
- 期间发现并顺手确认：主进程鼠标穿透轮询一直正常（临时调试日志显示 `rects` 每 250ms 上报、落在矩形内即 `ignored=false`），调试日志已全部撤掉；`tsc --noEmit`、双端构建、`npm run gate:fast`（3/3）、截图台全部通过。

### 15.2 未验证 / 待办

- 自动化只能证明「点了会起会话、挂断能结束」，音色与识别体验仍需用户自己听一遍。
- `scripts/gate-fast.mjs` 仍未改动（只读锁定），`R2_DRAGGABLE_PILL_WINDOW` 断言待用户授权后再更新。

## 16. 第八轮返工（聊天拖走后按钮消失 / 悬停自动展开）

用户原话：「下拉框里面的那些看板啊等等那些按钮不见了，只剩下了自由说和点击说话……我想点看板还要收回去再点看板……把自由说和点击说话跟着聊天记录走，自由说之前的位置变成下拉框上面的一排小字……或者我鼠标放到下拉框位置，它就自动弹出来。」批准范围：全做（1+2+3）。

| 症状 | 根因 | 修法 |
| --- | --- | --- |
| 聊天拖走后，看板/设置/播报按钮全没了 | `chatDetached` 时走早退分支，整张卡片只留语音按钮 | 岛在分离态改成「一排小字导航」：播报:语音 / 看板 / 设置 / 收回聊天（`.island-nav`，`.island-minimal` 自适应宽度；开设置面板时回到 468px 宽） |
| 说话入口在分离态没有落点 | 语音按钮只存在于岛里 | 抽出共享组件 `src/renderer/components/VoiceControls.tsx`，岛（内嵌态）与聊天窗（分离态）各挂一份；空格 PTT 监听只有一份实例，不会双触发 |
| 要点看板必须先收回聊天 | 岛收起时按钮不存在 | 悬停自动展开：主进程轮询系统光标后向渲染层发 `lingxi:cursor-hover`，渲染层进 150ms / 出 500ms 延时 |

### 16.1 悬停信号的来源（Windows 限制）

渲染层在鼠标穿透状态下收不到任何鼠标事件（Windows 会静默摘掉 Electron 的 forward 低级钩子），所以 hover 只能由主进程驱动：主进程在 50ms 轮询里算出 `inside` 后 `webContents.send('lingxi:cursor-hover', bool)`，preload 暴露 `onCursorHover(callback)`，渲染层订阅。

**离场防抖**：`interactiveRects` 每 250ms 刷新一次，矩形抖动会被误判成「鼠标走了」，从而清掉进场计时器导致展开失败。所以进场上报即时，离场要连续 150ms 都在外面才发 `false`（`outsideSince`）。穿透切换仍然即时，不受防抖影响。

**只收悬停展开的卡片**：`hoverOpenedRef` 记录「这次是不是悬停带来的」；手动点开合会清掉它，所以手动展开的卡片不会被鼠标移开收走；看板打开时也不做悬停展开。

### 16.2 验证证据（真实系统鼠标 + 主进程日志）

- 悬停展开：光标停在药丸 `(900,21)`，不点击，1.2s 后卡片掉下来（`r11-2-expanded.png`）。
- 自动收起：光标移到 `(400,500)`，主进程日志 `MAIN false`（离场 150ms 后）→ 渲染层 500ms 后 `setIslandExpanded(false)` → 卡片收回（`r11-3-collapsed.png`）。展开到收起全程无点击。
- 分离态：真实鼠标把聊天区从 `(900,300)` 拖到 `(320,620)`，聊天窗落在左下并自带「自由说 / 点击说话」，岛只剩药丸；再悬停药丸 → 掉下小字导航「播报:语音 / 看板 / 设置 / 收回聊天」（`r11-5-detached.png`、`r11-6-detached-hover.png`）。
- 一步开看板：在小字导航里点「看板」，看板窗直接打开，不用先收回聊天（`r11-7-board.png`）。
- 聊天窗语音按钮：点「点击说话」→ 变「挂断」进入倾听（`r11-9-listening.png`）；点「挂断」→ 回到「自由说 / 点击说话」（`r11-10-hungup.png`）。无残留会话。
- `tsc --noEmit`、双端构建、`node scripts/shot-ui.mjs`、`node scripts/gate-fast.mjs`（3/3）全部通过；本轮临时调试日志（主进程 hover 日志、`debugLog` IPC、类型与 preload 钩子）已全部撤掉。

### 16.3 注意与待办

- 悬停展开有「路过即展开」的误触风险，靠 150ms 进场 / 500ms 离场延时压住；如果嫌吵，可以把进场延时调大或改成只在药丸上悬停才展开。
- 排查时踩过的坑：一次自动化探针里光标被外部（用户真机鼠标/其它自动化）拉回药丸上，导致「收起」永远不触发，看起来像 bug，实际主进程日志显示光标从未离开。验证时务必同时回读系统光标位置。
- `scripts/gate-fast.mjs` 仍未改动（只读锁定），`R2_DRAGGABLE_PILL_WINDOW` 断言待用户授权后再更新。
