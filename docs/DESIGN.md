# Lingxi AGI（灵犀）— 产品与技术架构设计文档（V1）

> **文档状态**：V1 蓝图定稿待审阅  
> **目标平台**：Windows Desktop（Electron + Node.js v24 + TypeScript + React/Vite）  
> **核心定位**：极简 Jarvis 光球桌面伴侣 × 离线语音唤醒 × 端到端实时语音大脑 × 异步氛围编程总控

---

## 1. 项目愿景与核心定位（Overview & Positioning）

### 1.1 一句话愿景

**Lingxi AGI（灵犀）** 是一个常驻 Windows 桌面的轻量化语音副驾。它像 Jarvis 一样以极简科幻光球形态悬浮于桌面角落：

1. **开机自启与主动问候**：Windows 登录后自动启动，读取本地长期记忆与当前时段，用干练默契的语气主动语音问好并自动开麦；
2. **随时免提唤醒**：平时离线极低功耗待机，喊一声“**灵犀**”或按 `Alt+Shift+Space` 即可无缝进入低延迟端到端实时语音对话，支持自然打断与语义停顿检测；
3. **语音驱动氛围编程**：口头下达开发任务后，灵犀在后台异步静默调度本机编程 Agent（V1 优先直连 `agy`），光球以脉动光环与灵动岛进度条实时反馈进展，不占用语音打扰思路；
4. **安全与终态汇报**：在项目白名单内自主改代码、跑测试；遇到高危操作挂起并语音+卡片二次确认；任务完成或异常时主动开口汇报结果。

### 1.2 开源生态对比与差异化空白

立项前调研了 GitHub 上两类代表性开源项目，灵犀精确切中了两者之间的空白地带：

| 开源项目 | 核心能力 | 形态与定位 | 与灵犀的差异 / 灵犀填补的空白 |
| :--- | :--- | :--- | :--- |
| [Open-LLM-VTuber](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber) | Live2D 桌宠、ASR/TTS 语音打断、MCP 工具、Letta 记忆 | 二次元陪伴型（Python 后端） | 重 Live2D 陪伴，未针对“开机主动衔接开发 + 异步调度本机编程 Agent”做工作流闭环 |
| [moeru-ai/airi](https://github.com/moeru-ai/airi) | Live2D/VRM 虚拟人、WebGPU、语音与游戏 Agent | 泛虚拟生命体平台 | 偏重 2D/3D 角色与娱乐生态，界面与工程体量重 |
| [QingJ01/Clyde](https://github.com/QingJ01/Clyde) | Tauri 桌面小宠物，实时映射 CLI Agent 思考/编码/报错状态 | 编程 Agent 状态监控器（Rust） | 主要是**被动状态展示**，缺乏主动开机语音问候与双向实时语音直驱编程的能力 |
| [ntd4996/agentpet](https://github.com/ntd4996/agentpet) | 桌面宠物镜像展示 Token 消耗与编码 Agent 进度 | 电子宠物型监控器 | 同为被动观测，无法口头布置任务、打断、切项目或语音审批 |
| **Lingxi AGI（灵犀）** | **极简光球 + 本地离线唤醒 + 端到端实时语音 + 异步编程调度** | **Jarvis 风格语音氛围编程副驾** | **四位一体**：全栈 TypeScript（零 Python/Rust 负担），兼顾低延迟语音体感与真实编程交付 |

### 1.4 关键工程参考项目（GitHub Reference Map）

在详细设计与 Phase 0~2 开发中，以下高契合度开源项目可直接作为四大模块的代码级参考：

| 对应模块 | 参考仓库 | 核心借鉴点 |
| :--- | :--- | :--- |
| **实时语音大脑 + Electron 架构** | [QwenLM/Qwen-Live-Harness](https://github.com/QwenLM/Qwen-Live-Harness) | Qwen 官方 Node.js + Electron + Qwen-Omni-Realtime 全双工桌面框架，可直接参考 WebSocket 握手鉴权、`session.update`、16k/24k PCM 收发、打断清理与长期记忆编排 |
| **后台耗时任务 + 实时语音并存** | [QwenAudio/qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent) | 解决“后台执行耗时工具任务期间实时语音会话不断档、完成后回传摘要”的运行时模式 |
| **Jarvis 科幻光球动效** | [weeeha/AI-Orb](https://github.com/weeeha/AI-Orb) | 零依赖 WebGL Fragment Shader / Canvas 声波光球，不引入笨重 Three.js，原生支持多态平滑过渡与音频能量形变 |
| **Windows 灵动岛与透明置顶窗** | [goprocker/Islet](https://github.com/goprocker/Islet) & [uspraveen/Cosmic-light](https://github.com/uspraveen/Cosmic-light) | Electron + TypeScript 实现 Windows 透明无边框置顶窗、`setIgnoreMouseEvents` 动态鼠标穿透、灵动岛胶囊展开动画及 CLI 会话状态指示 |
| **离线中文唤醒词（KWS）** | [k2-fsa/sherpa-onnx (`nodejs-addon-examples`)](https://github.com/k2-fsa/sherpa-onnx/tree/master/nodejs-addon-examples) | 官方 Node.js Native Addon 流式关键词检测示例与 Electron `enableExternalBuffer: false` 内存生命周期关键参数 |
| **语音中继与 ACP 协议扩展** | [softcery/claude-code-voice-relay](https://github.com/softcery/claude-code-voice-relay)、[mbailey/voicemode](https://github.com/mbailey/voicemode)、[formulahendry/vscode-acp](https://github.com/formulahendry/vscode-acp)、[moabualruz/claude-code-cli-acp](https://github.com/moabualruz/claude-code-cli-acp) | 口语转编程 Prompt 设计、面向听觉的精简进度摘要提炼，以及后续升级 `agy acp` 双向 JSON-RPC 协议时的客户端封装 |

### 1.3 V1 范围边界（In-Scope vs. Non-Goals）

- **V1 明确要做**：
  - Windows 登录自启 + 托盘常驻 + 透明置顶鼠标穿透科幻光球（Jarvis Orb）与可折叠灵动岛（Dynamic Island）；
  - 本地离线中文唤醒词“**灵犀**”（`sherpa-onnx`）+ 全局快捷键 `Alt+Shift+Space` + 点击光球唤醒；
  - 接入阿里云百炼 **Qwen-Omni-Realtime** WebSocket API（端到端音频输入输出、Semantic VAD、自然打断、Function Calling）；
  - 插件化 `CodingAgentAdapter` 调度层，V1 实现 `AgyAdapter`（基于本机 `agy` CLI 异步执行与 `--resume` 会话续接）；
  - 项目白名单 + 分级安全守卫（常规放行、高危挂起确认）；
  - 人类可读的本地长期记忆与人设配置文件，驱动开机轻量化问候。
- **V1 明确不做（Non-Goals）**：
  - 不做 Live2D / 3D VRM 人物模型渲染与口型绑定；
  - 不做开机外部信息流爬虫（天气、邮件、日历、GitHub 通知/资讯聚合）；
  - 不自研底层代码编辑/文件索引/终端沙箱引擎（完全复用成熟编程 Agent）。

---

## 2. 整体系统架构（System Architecture）

系统采用 **Electron 双进程架构（Main Process + Renderer Process）**，所有核心逻辑与编排均使用 TypeScript 编写，直接基于本机已验证的 Node.js v24 运行时。

```mermaid
flowchart TD
    subgraph Renderer["Renderer Process (React + Vite + Web Audio + Canvas/WebGL)"]
        UI["Jarvis 光球 & 灵动岛折叠卡片 UI"]
        Mic["AudioWorklet 麦克风采集 (16 kHz Mono PCM)"]
        Spk["AudioWorklet 流式播放器 (24 kHz PCM + 抖动缓冲/瞬间清空)"]
        FFT["实时声波 FFT 能量分析"]
        Mic --> FFT
        Spk --> FFT
        FFT --> UI
    end

    subgraph Main["Main Process (Node.js v24 / TypeScript)"]
        Orch["LingxiOrchestrator (核心状态机与事件总线)"]
        KWS["WakeWordService (sherpa-onnx 中文 KWS: 灵犀)"]
        Sys["Windows 系统集成 (开机自启 / 全局快捷键 Alt+Shift+Space / 托盘)"]
        VoiceGW["RealtimeVoiceProvider 接口 (V1: QwenOmniRealtimeProvider)"]
        TaskMgr["TaskManager + CodingAgentAdapter 接口 (V1: AgyAdapter)"]
        Guard["SafetyGuard (项目白名单 + L1/L2/L3 分级审批)"]
        Mem["MemoryStore & ConfigStore (%APPDATA%/lingxi-agi)"]

        Orch <--> KWS
        Orch <--> Sys
        Orch <--> VoiceGW
        Orch <--> TaskMgr
        TaskMgr <--> Guard
        Orch <--> Mem
    end

    subgraph External["外部云端与本机运行时"]
        Qwen["阿里云 DashScope Qwen-Omni-Realtime (WebSocket)"]
        Agy["本机 agy CLI 子进程 (-p / --output-format stream-json / --resume)"]
    end

    Mic -- "IPC 音频帧 (待机态)" --> KWS
    Mic -- "IPC 音频帧 (对话态)" --> VoiceGW
    VoiceGW -- "IPC 24kHz PCM 流" --> Spk
    Orch <-- "IPC 状态 / 字幕 / 进度 / 审批指令" --> UI
    VoiceGW <== "WSS 双向实时音频 + Function Calling" ==> Qwen
    TaskMgr <== "stdio / NDJSON 事件流" ==> Agy
```

### 职责划分原则

1. **Renderer 保持纯粹的音视频表现层**：只负责 Web Audio 硬件采集（天然启用浏览器内核 WebRTC AEC 回声消除）、24kHz 音频流无缝播放/秒停，以及高帧率光球动效和灵动岛交互卡片，不直接持有 API Key 或执行本地命令。
2. **Main 进程掌控全部状态、网络与子进程**：保护 API Key、隔离 `agy` 子进程生命周期与目录白名单校验、在独立进程/Worker 中跑 `sherpa-onnx` KWS 模型，并通过严格类型化的 IPC 契约向前端推送状态快照。

---

## 3. 核心状态机与交互闭环（State Machine & UX Flows）

### 3.1 状态机定义

灵犀由两层正交状态组成：**语音交互主状态**与**后台编程任务并发状态**（`WORKING_SILENT` 可与 `STANDBY`/`LISTENING` 并行运行）。

```mermaid
stateDiagram-v2
    [*] --> STANDBY : 常驻启动
    [*] --> GREETING : Windows 开机自启

    STANDBY --> LISTENING : 唤醒词"灵犀" / Alt+Shift+Space / 点击光球
    GREETING --> LISTENING : 主动问候播报完毕，自动开麦

    LISTENING --> SPEAKING : 模型下发语音回复流
    SPEAKING --> LISTENING : 播报自然结束 / 用户开口实时打断

    LISTENING --> STANDBY : 静默超时(如 25s) 自动断开 Realtime 省费
    SPEAKING --> STANDBY : 用户说"退下/休息"或手动静音

    state "后台并发任务流 (TaskManager)" as BG {
        IDLE_TASK --> WORKING_SILENT : Tool Call dispatch_coding_task
        WORKING_SILENT --> AWAITING_APPROVAL : SafetyGuard 命中 L2 高危操作
        AWAITING_APPROVAL --> WORKING_SILENT : 用户批准 (卡片点击或语音确认)
        AWAITING_APPROVAL --> IDLE_TASK : 用户拒绝 / 取消
        WORKING_SILENT --> REPORTING : 任务完成或失败
        REPORTING --> IDLE_TASK : 触发主动语音汇报完毕
    }
```

### 3.2 核心时序：唤醒 → 派发 `agy` → 异步静默 → 完成汇报

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as 光球 / AudioWorklet
    participant Main as LingxiOrchestrator
    participant KWS as WakeWordService
    participant Qwen as Qwen-Omni-Realtime
    participant Guard as SafetyGuard
    participant Agy as AgyAdapter (agy CLI)

    Note over UI,KWS: STANDBY 态：16kHz PCM 仅送本地 KWS，零云端计费
    User->>UI: "灵犀"
    UI->>KWS: 音频流帧
    KWS-->>Main: 命中关键词 "灵犀" (Pause KWS)
    Main->>Qwen: 建立 WebSocket + session.update (人设/记忆/Tools)
    Main->>UI: 切为 LISTENING (光球声波激活)

    User->>Qwen: "帮我给当前项目加个深色模式"
    Qwen-->>Main: Function Call: dispatch_coding_task(project, instruction)
    Main->>Guard: 校验项目白名单 & 初筛指令风险
    Guard-->>Main: L1 常规任务，放行
    Main->>Agy: spawn agy -p ... --output-format stream-json
    Main->>Qwen: submitToolResult({ status: "started", taskId })
    Qwen-->>UI: 语音简短确认："收到，后台开始改，好了叫你。"
    Note over Main,UI: 静默超时后断开 Qwen 回 STANDBY；光球保持"执行脉动"

    loop 异步静默执行 (无语音打扰)
        Agy-->>Main: NDJSON progress 事件
        Main-->>UI: 更新灵动岛进度条与最近日志行
    end

    Agy-->>Main: 任务完成 (含 conversationId 与变更摘要)
    Main->>Qwen: 拉起会话发送汇报提示词 (inject summary)
    Qwen-->>UI: 主动语音汇报结果："深色模式改完了，并跑通了构建，要看看效果吗？"
    Main->>UI: 切为 LISTENING 自动等待用户下一步反馈
```

### 3.3 三大关键场景体验细节

1. **开机主动问候流（`GREETING`）**：
   - 应用随 Windows 登录静默拉起，待音频设备与网络就绪（最多等待 10s，超时平滑降级为提示音）后连接 Qwen-Omni-Realtime。
   - 注入当前时段（早/午/晚/深夜）+ `persona.md` + `profile.md` + 最近 3 条 `sessions.jsonl` 印象，要求模型用 1~2 句干练开场白打招呼（例如：*“晚上好，上次的灵犀架构还没落代码，今天接着推进还是有新想法？”*）。
   - 语音播报结束后**自动切换为 `LISTENING`**，用户直接开口即可开启氛围编程，无需二次唤醒。
2. **高危操作二次确认流（`AWAITING_APPROVAL`）**：
   - 后台任务触发 L2 风险规则（如 `git push`、批量删文件、越出白名单目录写操作等）时，立即挂起任务执行。
   - 光球切换为**琥珀色警示脉冲**，灵动岛弹出操作摘要与【批准 / 拒绝】按钮；若当前无语音通话，自动临时连线发出简短语音提醒（如：*“需要你拍板：任务准备执行 `git push --force`，批准吗？”*）。
   - 支持**鼠标点击按钮**或**直接口头说“批准 / 取消”**完成确认。
3. **静默超时省费流**：
   - 只要进入 `LISTENING` 且超过配置阈值（默认 25 秒，可在设置调整）未检测到有效语音，且无正在进行的播报，自动优雅关闭 Qwen-Omni-Realtime WebSocket 连接，无缝切回本地 `sherpa-onnx` `STANDBY` 监听，杜绝挂机产生高额音频时长费用。

---

## 4. 核心模块详细设计（Detailed Module Specifications）

### 4.1 离线唤醒词模块（`WakeWordService`）

- **引擎与模型选型**：
  - 使用 `sherpa-onnx-node` + 官方中文流式模型 **`sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01`**，并支持备选官方新版中英双语模型 **`sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`**（体积均极轻量、纯 CPU 实时推理、支持自定义唤醒词无需重新训练模型）。
  - 关键词配置文件 `keywords.txt` 使用模型配套 `tokens.txt` 的拼音音节切分格式配置“灵犀”（以及可选扩展唤醒词，如“小灵犀”），并支持在设置中调节触发阈值（`keywordsThreshold`）与增强权重（`keywordsScore`）以平衡误唤醒与漏检率。
- **音频流复用与防自唤醒**：
  - 统一由 Renderer 的单个 `AudioWorklet` 采集 `16 kHz / 16-bit(转 Float32 [-1, 1]) / 单声道` 音频，确保全链路复用浏览器的硬件回声消除（AEC）与降噪。
  - 仅在 `STANDBY` 状态将音频帧路由至 `WakeWordService`；一旦唤醒进入 `LISTENING` / `SPEAKING` / `GREETING`，立即暂停向 KWS 喂帧并重置 KWS stream 状态，彻底避免灵犀自己声音或对话内容误触发唤醒词。
- **Electron Windows 打包与避坑要点**：
  - `sherpa-onnx-node` 为原生 C++ Node-Addon（`.node`），在 Electron 环境下初始化音频/特征对象时必须配置 **`enableExternalBuffer: false`**，强制使用 JS 托管内存缓冲，防止原生外部缓冲区指针生命周期异常导致崩溃；
  - 构建时需通过 `@electron/rebuild` 对齐 Electron 内置 Node ABI，并将其放于独立 `UtilityProcess`（或 Worker Thread）中执行推理，避免阻塞主进程事件循环；
  - 模型权重文件（`.onnx`, `tokens.txt`, `keywords.txt`）不可打入 `.asar`，必须配置在 `electron-builder` 的 `extraResources` 中，运行时通过 `process.resourcesPath` 读取；
  - **备选回退**：若目标机器遇原生插件 ABI 兼容异常，保留 `sherpa-onnx-wasm` 作为纯 JS/WASM 零编译回退路径。

### 4.2 实时语音大脑网关（`RealtimeVoiceProvider` & `QwenOmniRealtimeProvider`）

为保证后续平滑扩展 Gemini Live / OpenAI Realtime，主进程定义统一的语音大脑抽象接口：

```typescript
export interface RealtimeToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface RealtimeSessionConfig {
  instructions: string;
  voice: string;
  tools: RealtimeToolDefinition[];
  vadMode: 'semantic_vad' | 'server_vad';
}

export interface RealtimeVoiceProvider {
  readonly id: string;
  connect(config: RealtimeSessionConfig): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;

  sendAudioChunk(pcm16kBase64: string): void;
  sendTextPrompt(text: string, options?: { triggerResponse?: boolean }): void;
  submitToolResult(callId: string, resultJson: string): void;
  interrupt(): void;

  on(event: 'audio_delta', cb: (pcm24k: ArrayBuffer) => void): void;
  on(event: 'transcript', cb: (role: 'user' | 'assistant', text: string, final: boolean) => void): void;
  on(event: 'tool_call', cb: (callId: string, name: string, args: Record<string, unknown>) => void): void;
  on(event: 'speech_started', cb: () => void): void; // 用于本地立即清空播放缓冲实现零延迟打断
  on(event: 'response_done', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
}
```

#### 阿里云 Qwen-Omni-Realtime（V1 实现）对接规范

- **WebSocket Endpoint（支持配置覆写）**：
  - 兼容标准百炼区域 Workspace 端点：`wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model={model}`（默认模型可在设置中选择如 `qwen3.8-omni-flash-realtime` 等实时多模态型号，并兼容直连通用端点配置）。
- **鉴权头**：
  - `Authorization: Bearer <DASHSCOPE_API_KEY>`
  - 可选 `X-DashScope-WorkSpace: <WORKSPACE_ID>`
- **音频规格与会话配置（`session.update`）**：
  - 上行：`pcm` / `16000 Hz` / 单声道；
  - 下行：`pcm` / `24000 Hz` / 单声道；
  - `turn_detection` 默认启用 `semantic_vad`（语义级停顿判定，有效过滤“嗯、啊”思考停顿和环境咳嗽，减少误打断）。

#### 预置给语音大脑的 6 个核心 Function Calling 工具

| 工具名称 | 参数摘要 | 职责说明 |
| :--- | :--- | :--- |
| `dispatch_coding_task` | `{ project?, instruction, newProjectName? }` | 将口头编程需求派发给 `TaskManager` 异步执行（未指定 `project` 时默认使用当前激活项目） |
| `get_task_status` | `{ taskId? }` | 用户主动追问进度时查询当前或指定后台任务状态与最新摘要 |
| `cancel_task` | `{ taskId }` | 紧急中止正在后台运行的编程任务并终止子进程树 |
| `switch_or_list_projects` | `{ action: 'list' \| 'switch' \| 'create', projectName? }` | 查询白名单项目、切换当前工作项目或在允许根目录新建项目 |
| `respond_approval` | `{ approvalId?, decision: 'approve' \| 'reject' }` | 支持用户在高危二次确认期间直接口头说“批准/取消”完成审批 |
| `update_memory` | `{ category: 'preference' \| 'project_note', content }` | 长期记忆落盘（如用户说出“以后优先用 pnpm”“这个项目用 Tailwind v4”） |

### 4.3 插件化编程 Agent 调度层（`CodingAgentAdapter` & `AgyAdapter`）

```typescript
export type AgentTaskEvent =
  | { type: 'started'; taskId: string; conversationId?: string }
  | { type: 'progress'; taskId: string; summary: string; step?: string }
  | { type: 'approval_needed'; taskId: string; approvalId: string; riskReason: string; actionSummary: string }
  | { type: 'completed'; taskId: string; conversationId?: string; summary: string; changedFiles?: string[] }
  | { type: 'failed'; taskId: string; error: string };

export interface StartTaskInput {
  taskId: string;
  projectPath: string;
  instruction: string;
  resumeConversationId?: string;
}

export interface CodingAgentAdapter {
  readonly id: string;           // e.g. 'agy' | 'claude-code' | 'codex'
  readonly displayName: string;
  isAvailable(): Promise<boolean>;
  startTask(input: StartTaskInput, onEvent: (ev: AgentTaskEvent) => void): Promise<void>;
  respondApproval(taskId: string, approvalId: string, approved: boolean): Promise<void>;
  cancelTask(taskId: string): Promise<void>;
}
```

#### V1 `AgyAdapter` 具体对接策略

经实测本机 `agy.exe` CLI 参数，V1 采用结构化非交互流式协议调度：

1. **首轮执行命令**：
   ```text
   agy -p "<instruction>" --output-format stream-json --mode accept-edits --add-dir "<projectPath>"
   ```
   - 工作目录 `cwd` 设为 `projectPath`；
   - **严禁使用 `--dangerously-skip-permissions`**，确保权限边界可控；
   - 逐行解析 `stdout` 的 NDJSON 事件，提取阶段进度映射到灵动岛进度条。
2. **多轮氛围编程上下文续接**：
   - 从 `stream-json` 结果事件中提取并持久化该项目的 `conversationId`；
   - 当用户在同一项目下继续口头追问或微调（如“把刚刚那个按钮再改小一点”）时，自动附带 `--resume <conversationId>` 续接历史上下文，无需重复解释代码背景。
3. **演进路径（V1.5）**：
   - `agy` 原生提供 `agy acp`（Agent Client Protocol stdio server），后续可升级为长驻 ACP 双向 JSON-RPC 连接，获得更细粒度的权限拦截回调与更低的启动开销。
4. **插件扩展位**：
   - 后续新增 `ClaudeCodeAdapter`（`claude -p --output-format stream-json --resume`）、`CodexAdapter`、`OpenCodeAdapter` 时，仅需实现 `CodingAgentAdapter` 接口并在 `TaskManager` 注册即可，语音大脑层和 UI 层零改动。

### 4.4 项目白名单与分级安全守卫（`SafetyGuard`）

1. **项目白名单注册表**：
   - 在配置中维护白名单项目列表：`{ id, name, aliases: string[], path: string, defaultAgent: 'agy' }`，以及一个 `workspaceRoot`（允许语音要求“新建一个项目”时的安全父目录）。
   - 支持口头模糊/别名匹配（例如说“切到灵犀仓库”即可匹配到 `lingxi-agi`）。
2. **安全策略（2026-12-12 定稿：本地全能，只管出网）**：
   - 灵犀是本地全能助手：删文件、清目录、`git push --force`、`git reset --hard`、关机、动系统目录、读 `.env` 等本机操作一律直接派单，不挂起、不弹审批卡。
   - **直接拒绝（`hardBlock`）仅两类**：
     - 凭据/隐私出网：卡密、密钥、私钥、`.env`、Token、个人隐私信息被发布 / 上传 / push 到 GitHub、网盘等外部渠道；
     - 改写或解锁守卫/门禁自身（否则上一条保护会被 Agent 自己关掉）。
   - 守卫只看指令文本这一层，Agent 派出去之后的实际动作不在这里约束；出网口的兜底是 `scripts/secret-prepush.mjs`（git pre-push 钩子，推送前扫描待推送内容）。
   - 历史版本曾按 L1 放行 / L2 挂起确认 / L3 拒绝三级分类（见 `docs/tickets/T-05.md`），因本机操作频繁弹卡影响使用而收敛；`respond_to_approval` 仅保留给 DSH 侧自己发起的授权请求。

### 4.5 桌面光球与灵动岛 UI 设计（Jarvis Orb & Dynamic Island）

- **渲染技术方案**：
  - 光球采用零依赖 **HTML5 Canvas / WebGL Fragment Shader** 实时渲染（参考 `weeeha/AI-Orb` 模式），不引入重型 Three.js 依赖，保证桌面常驻低内存占用与 60fps 丝滑声波形变。
- **窗口模型**：
  - 单一无边框透明置顶窗口（`transparent: true, frame: false, backgroundColor: '#00000000', alwaysOnTop: true, thickFrame: false, focusable: true` + 启动调用 `showInactive()` 不抢夺 IDE 焦点；在 Windows Intel Arc / 虚拟显示驱动下通过 `disable-gpu-compositing` 规避透明分层空白与 `WS_EX_NOACTIVATE` 输入框失焦问题）。
  - 支持自由拖拽停靠桌面角落，记住上次位置；非控件透明区域动态调用 `win.setIgnoreMouseEvents(true, { forward: true })` 实现完整鼠标穿透。
- **光球视觉状态映射**：

| 状态 | 光球色彩与动画表现 |
| :--- | :--- |
| `STANDBY` | 低饱和青蓝微光，缓慢平稳呼吸 |
| `LISTENING` | 高亮霓虹青，随用户麦克风 FFT 实时产生径向声波律动 |
| `SPEAKING` / `GREETING` | 亮蓝紫能量波纹，随输出语音振幅实时呼吸跳动 |
| `WORKING_SILENT` | 中心呼吸 + 外圈旋转双轨道脉冲光环（提示后台正在静默写代码） |
| `AWAITING_APPROVAL` | 琥珀金警示慢闪，同时自动展开灵动岛审批卡片 |
| `ERROR` | 短促红光提示，灵动岛展示简要报错原因 |

- **灵动岛（Dynamic Island）折叠面板**：
  - 平时收起为一个约 `64×64`（含光晕留白）的悬浮光球；鼠标悬停、有后台任务或审批时平滑展开胶囊/卡片：
  - 展示内容：当前激活项目胶囊标签、实时中英字幕流、后台任务步数/最近日志行、高危操作一键【批准 / 拒绝】按钮、快速静音/手动唤醒按钮，以及二级设置抽屉（API Key、模型、音色、人设 Prompt、项目白名单编辑、开机自启开关）。

### 4.6 本地长期记忆与人设系统（`MemoryStore` & Persona）

所有状态与记忆默认存储在用户数据目录 `%APPDATA%/lingxi-agi/` 下，全部采用人类可读的 Markdown / JSON / JSONL 格式，支持用户随时打开微调：

- `config.json`：DashScope API Key（支持 Electron `safeStorage` 加密存储）、Workspace ID、模型与音色、唤醒阈值、静默超时秒数、快捷键、开机自启开关、白名单项目列表及各项目最近 `conversationId`。
- `memory/persona.md`：默认 Jarvis 副驾人设模板（干练、默契、不过度寒暄、带轻微搭档感幽默）。
- `memory/profile.md`：用户技术栈偏好、代码风格习惯、常用术语约定。
- `memory/sessions.jsonl`：每次语音对话或编程任务结束时由主进程沉淀一行精简摘要 `{ timestamp, project, summary, outcome }`。

**开机问候上下文拼装**：每次触发 `GREETING` 时，读取当前本地时间段 + `persona.md` + `profile.md` + `sessions.jsonl` 最近 3 条摘要，组合成轻量系统指令发给 Qwen-Omni-Realtime，确保每天打开电脑的问候“有记忆、不重复、直奔主题”。

---

## 5. 推荐仓库目录结构（Project Directory Layout）

```text
lingxi-agi/
├── docs/
│   └── DESIGN.md                     # 本架构设计文档
├── resources/
│   └── models/
│       └── kws-wenetspeech-3.3M/     # sherpa-onnx 离线唤醒词模型 (extraResources 打包)
│           ├── encoder-*.onnx
│           ├── decoder-*.onnx
│           ├── joiner-*.onnx
│           ├── tokens.txt
│           └── keywords.txt          # 含 "灵犀" 拼音分音节配置
├── electron/
│   ├── main/
│   │   ├── index.ts                  # Electron 入口、透明窗口、托盘、开机自启
│   │   ├── orchestrator.ts           # LingxiOrchestrator 核心状态机
│   │   ├── ipc.ts                    # IPC 通道注册与校验
│   │   ├── wakeword/
│   │   │   ├── wakeword-service.ts   # UtilityProcess 管理
│   │   │   └── kws-worker.ts         # sherpa-onnx-node 独立推理线程
│   │   ├── voice/
│   │   │   ├── provider.ts           # RealtimeVoiceProvider 接口
│   │   │   ├── qwen-omni.ts          # 阿里云 Qwen-Omni-Realtime WebSocket 实现
│   │   │   └── tools.ts              # 6 个 Function Calling 工具声明与路由
│   │   ├── agent/
│   │   │   ├── adapter.ts            # CodingAgentAdapter 插件接口
│   │   │   ├── task-manager.ts       # 异步任务队列与生命周期管理
│   │   │   ├── agy-adapter.ts        # V1 agy CLI (stream-json + --resume) 适配器
│   │   │   └── safety-guard.ts       # 项目白名单与 L1/L2/L3 安全审批守卫
│   │   └── store/
│   │       ├── config-store.ts       # 配置与 safeStorage 密钥管理
│   │       └── memory-store.ts       # persona.md / profile.md / sessions.jsonl 读写
│   └── preload/
│       └── index.ts                  # contextBridge 安全暴露 API
├── src/
│   ├── shared/
│   │   └── types.ts                  # 前后端共享状态、IPC、任务与配置类型
│   └── renderer/
│       ├── audio/
│       │   ├── mic-worklet.ts        # 16kHz PCM 采集与能量计算
│       │   ├── playback-worklet.ts   # 24kHz PCM 缓冲播放与秒级打断清空
│       │   └── audio-engine.ts       # 音频管线控制器
│       ├── components/
│       │   ├── JarvisOrb.tsx         # Canvas/WebGL 科幻光球与声波律动
│       │   ├── DynamicIsland.tsx     # 灵动岛字幕/进度/审批卡片
│       │   └── SettingsDrawer.tsx    # API/白名单/人设/开机自启设置面板
│       ├── App.tsx
│       └── main.tsx
├── package.json
├── tsconfig.json
└── electron-builder.yml
```

---

## 6. 分阶段落地路线图（Implementation Roadmap）

### Phase 0：技术 Spike 与本机链路验证（1~2 天）
- 初始化 Electron + Vite + React + TypeScript 透明置顶光球工程骨架；
- 验证本机 `agy -p "<prompt>" --output-format stream-json` 事件流结构与 `--resume` 会话 ID 稳定提取；
- 验证阿里云 Qwen-Omni-Realtime WebSocket 双向 16k/24k PCM 收发、Semantic VAD 打断与 Function Calling；
- 验证 `sherpa-onnx-node` + `wenetspeech-3.3M` 在 Electron Windows 环境下的“灵犀”中文唤醒词准确率与 `@electron/rebuild` 构建流程。

### Phase 1：核心语音与桌面陪伴闭环 MVP（3~4 天）
- 完成 Jarvis 光球 Canvas/WebGL 动效（6 种状态映射）与灵动岛字幕展开态；
- 完成 `AudioWorklet` 单麦克风采集 + 24kHz 播放缓冲打断 + 实时 FFT 声波联动；
- 打通三态流转：`STANDBY`（离线喊“灵犀” / `Alt+Shift+Space`）↔ `LISTENING` ↔ `SPEAKING`，含 25s 静默超时自动回落；
- 实现 `MemoryStore`（`persona.md` / `profile.md` / `sessions.jsonl`）与 Windows 开机自启 `GREETING` 主动问候。

### Phase 2：氛围编程调度与安全闭环 — V1 完整版（4~5 天）
- 实现 `TaskManager`、`AgyAdapter`（支持多项目会话 `--resume`）及全部 6 个 Function Calling 工具；
- 实现 `SafetyGuard`（项目白名单管理、L1 静默放行、L2 卡片+语音二次确认、L3 阻断）；
- 串通“语音派发 → 异步静默进度条 → 完成/失败主动语音汇报”完整工作流；
- 完善设置面板与 `electron-builder` Windows 安装包（NSIS）构建验证（重点校验 `extraResources` 模型路径与自启注册）。

### Phase 3：V1.5 / V2 演进方向
- **多编程 Agent 插件**：补齐 `ClaudeCodeAdapter`、`CodexAdapter`、`OpenCodeAdapter`，以及将 `AgyAdapter` 升级为 `agy acp` 长驻连接；
- **多实时语音引擎**：接入 Gemini Live API 与 OpenAI Realtime API，支持设置页一键切换引擎；
- **视觉看屏辅助（Vision Vibe Coding）**：利用 Qwen-Omni-Realtime 的 `input_image_buffer.append` 能力，在语音说“你看下我屏幕这个报错”时按需抓取活动窗口截图帧发给大脑。

---

## 7. 关键技术风险与规避方案（Risks & Mitigations）

| 风险点 | 潜在影响 | 工程规避对策 |
| :--- | :--- | :--- |
| **1. `sherpa-onnx` 原生模块打包兼容问题** | Electron 升级或 `electron-builder` 打进 `.asar` 后找不到 `.node` 或模型文件导致崩溃 | ① 初始化配置 `enableExternalBuffer: false` 防指针崩溃；② `postinstall` 按需执行 `electron-rebuild`；③ 运行于独立 `UtilityProcess` 隔离崩溃；④ 模型目录配置 `extraResources` 跳出 `.asar`；⑤ 保留 `sherpa-onnx-wasm` 备选回退 |
| **2. 灵犀语音播报造成自唤醒 / 误打断** | 扬声器播放的 TTS 声音被麦克风拾取，导致错误中断自己或唤醒自己 | ① 依赖 Chromium Web Audio 默认 AEC 回声消除链路；② 非 `STANDBY` 状态物理切断本地 KWS 喂帧；③ 启用云端 `semantic_vad` 过滤非人声杂音 |
| **3. 实时语音 WebSocket 长连接高额计费** | 用户离开电脑忘记挂断，按分钟持续计费 | 严格实现**静默超时断连**（默认 25s 无有效语音输入且无待播报内容，自动断开云端回到零费用的本地离线 `STANDBY`） |
| **4. `agy` 子进程阻塞或残留僵尸进程** | CLI 卡在隐式交互等待，或 Electron 退出后后台 `agy.exe` 仍在跑 | ① 解析 `stream-json` 并设心跳/超時保护，不使用死等交互模式；② 主进程退出钩子（`before-quit`）强制清理全部活跃子进程树（Windows `taskkill /T /F`） |
| **5. 透明置顶窗抢占 IDE 编码焦点** | 用户正在写代码时，光球状态变化或弹出提示把光标焦点从 IDE 抢走 | 启动使用 `showInactive()` 展示且默认仅靠鼠标穿透（`setIgnoreMouseEvents(true, { forward: true })`）不抢焦点；非交互透明区通过 `pointer-events: none` 兜底 |
| **6. Windows PowerShell 执行策略限制** | 本机默认禁用 `.ps1` 脚本执行导致直接输入 `npm` / `npx` 报错 | 所有构建脚本、自动化命令与文档指令统一调用 `npm.cmd` / `npx.cmd`（或通过 `node` 脚本调度），绕过 `npm.ps1` 策略阻断 |

### 7.1 Windows 10/11 强制工程适配约定

1. **托盘图标使用二进制 PNG/ICO Buffer**：Windows 下 Electron `nativeImage` 不支持 `data:image/svg+xml` 生成有效托盘图标，必须使用真实 PNG/ICO 缓冲（`nativeImage.createFromBuffer`）。
2. **DPI 缩放拖拽固定窗口宽高**：在 Windows 125%/150% 高分屏缩放下，`setPosition` 反复拖拽透明无边框窗会导致尺寸漂移，拖拽移动必须调用 `setBounds({ x, y, width, height })`。
3. **Windows 透明合成、焦点与热键规范**：针对 Win10 + Intel Arc / 虚拟显示驱动环境，禁用 DirectComposition 透明合成（`disable-gpu-compositing`），使用 `focusable: true` + `showInactive()` 兼顾不抢初始焦点与设置输入框直接输入；默认全局快捷键使用 `Alt+Shift+Space`（避开 Windows 系统菜单占用的 `Alt+Space`），且必须校验 `globalShortcut.register()` 返回值。

---

## 7. 增补能力台账（T-07 验收冻结：DSH / Trello 看板与多 Agent 调度）

以下能力经 T-07 只读对抗验收冻结并纳入架构台账：

1. **任务桥（`electron/main/task-runner.ts`）**：
   - 采用单飞并发模型（同时仅允许 1 个 `running`/`awaiting_approval` 任务，忙碌时直接拒绝不排队）；
   - 派单前经过 `SafetyGuard`（L1/L2/L3）风险分级，L3 高危及治理文件改写指令强制本地挂起审批；
   - 派单与完成状态实时同步本地 Trello 看板（自动创建 `doing` 卡、完成迁入 `done` 并按活跃时间倒序置顶）。
2. **三层 Agent 适配器回落链（`PreferredAdapter`）**：
   - 优先级：`DsBotAdapter`（DSBot 群聊 SSE 调度，注入 `<=60` 字一句话群聊规范，支持群历史兜底）→ `DshAdapter`（`dsh --profile acp` JSON-RPC stdio 子进程）→ `AgyAdapter`（本地 `agy` CLI 兜底）。
3. **DSH 看板只读镜像（`electron/main/board/kanban-mirror.ts`）**：
   - 只读 `%DSH_HOME%/storages/super-kanban/state.json` 与 `session_projcache`，单列展示上限 `30`、token 会话统计上限 `24`，文件缺失或损坏时优雅降级返回空快照。
4. **本地 Trello 看板与渲染层（`trello-store.ts`、`Board.tsx`）**：
   - 支持本地卡片与列管理（硬上限 `240` 卡 / `12` 列、标题 `120` / 备注 `2000` 字符截断、`board.json` 原子落盘、`sortAutoPlacedDone()` 已完成系统卡倒序）；
   - 通过 `Alt+Shift+B` 全局热键或托盘/灵动岛入口唤起看板窗口，展示 DSH Token 用量、上下文压力与本地 Trello 任务流转。
