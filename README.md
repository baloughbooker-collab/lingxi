# Lingxi AGI（灵犀）

Windows 桌面语音优先的 AI 编程副驾。科幻光球悬浮在屏幕角落，喊一声「灵犀」免提唤醒，用端到端实时语音派发任务；代码在后台异步静默改写，光球以光环和进度条反馈，完成后主动汇报。

全栈 TypeScript（Electron + React + Vite），离线唤醒、本地看板、长期记忆，配置与记忆用 Markdown / JSON 落盘。License: MIT。

## 核心功能

1. **离线中文唤醒**（sherpa-onnx KWS，纯本机推理）+ 全局快捷键，待机零云端费用。
2. **端到端实时语音**（Qwen-Omni-Realtime / DashScope），语义停顿检测、自然打断，静默超时自动挂断省费。
3. **三层 Agent 调度回落**：DSBot 群聊 → DSH 智能体 → 本地 agy CLI，装了哪层用哪层，支持多轮会话续接。
4. **分级安全守卫**（详见下文「安全模型」）。
5. **本地看板**：任务流转、Token 用量，配早晨简报和长期记忆。
6. **交互**：悬停自动展开、聊天区可拖出成独立窗口、语音按钮跟着聊天窗走。

## 快速开始

前置：Windows 10+、Node.js 20+。

```bat
git clone https://github.com/baloughbooker-collab/lingxi.git
cd lingxi
npm install
npm run setup:kws   :: 下载离线唤醒词模型（约 20MB，装安装包版可跳过）
npm run dev
```

首次启动后在灵动岛的「设置」里做三件事：

1. **添加项目目录** —— 灵犀只会在白名单目录里改代码，这是派单的前置条件；
2. **填 DashScope API Key**（[百炼控制台](https://bailian.console.aliyun.com/) 开通实时语音），也可以放 `.env`（抄 `.env.example`）；
3. 对着光球说一句话试试派单，例如「灵犀，给这个项目加个README」。

打包安装版：`npm run dist:win`（NSIS 安装包，模型已内置）。

## Agent 后端（可选，按需安装）

派单走三层回落，装了哪层用哪层，一层都没有时灵犀会明确提示而不是悄悄失败：

| 层 | 形态 | 说明 |
| --- | --- | --- |
| DS Bot | 本机 127.0.0.1 API | 任务跑在 DSH 群聊里，群里看得见全过程 |
| DSH | DSH 桌面端 ACP | 后台静默执行 |
| agy CLI | 本地命令行 | 只装这一个也能跑完整闭环 |

DS Bot / DSH 是作者内部环境的项目，未随本仓库开源；对外部用户，**agy CLI 是推荐的最小路径**。

## 安全模型

灵犀是**本地全能助手**：本机上的操作——删文件、清目录、重置仓库、关机、动系统目录、读 `.env`——一律直接派单，不弹确认卡。

唯一的红线是**凭据/隐私出网**：卡密、密钥、私钥、`.env`、token、个人隐私信息被发布 / 上传 / push 到 GitHub 等外部渠道的指令，直接拒绝且不可批准。守卫/门禁自身的改写指令同样拒绝（否则这条保护会被 agent 自己关掉）。

守卫只看指令文本这一层，认不出「顺手推上去」的密钥。所以出网口另有一道兜底：`npm run guard:install` 给仓库装上 git pre-push 钩子（`scripts/secret-prepush.mjs`），推送前扫描待推送提交，命中密钥就拦下这次推送并指出文件和行号；本机操作完全不受影响，确认是误报用 `git push --no-verify` 放行。给别的仓库装：`node scripts/secret-prepush.mjs --install <仓库路径>`。

回归表在 `scripts/test-safety-guard.mjs` 与 `scripts/test-task-runner.mjs`，`npm test` 一键复跑，欢迎用 PR 补漏拦/误拦用例。

## 开发

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 开发模式（Vite + Electron） |
| `npm test` | 安全守卫 + 派单路径回归 |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | 双端构建 |
| `npm run smoke:electron` | 打包/开发态自检 |
| `npm run gate:fast` | 静态门禁（首次需 `node scripts/gate-fast.mjs --write-lock` 初始化防篡改账本） |
| `npm run shot-ui` | 渲染两窗口截图供 UI 审阅 |
| `npm run dist:win` | NSIS 安装包 |
| `npm run guard:install` | 装推送前密钥扫描钩子（只影响 `git push`） |
| `npm run guard:scan -- origin/main..HEAD` | 手动扫描一段提交里的密钥 |

## 已知边界

- `scripts/gate-fast.mjs --ticket=T03B` 的 `R3_UI_VOICE_CONTROLS` 断言还指向旧版 DynamicIsland 的字符串，该文件处于只读锁定，待解锁后更新；
- `docs/tickets`、`docs/reports` 是开发过程归档，不影响运行；
- 端到端语音依赖 DashScope 实时接口，暂无第二家 provider 实现（`RealtimeVoiceProvider` 接口已抽象好，欢迎 PR）。

## License

[MIT](LICENSE)
