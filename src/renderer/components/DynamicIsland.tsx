import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  LingxiConfigView,
  LingxiSnapshot,
  MemoryStats,
  OrbVisualState,
  RealtimeConnectivityTestResult,
  TranscriptItem,
} from '../../shared/types';
import { formatClock } from '../format';
import { VoiceControls } from './VoiceControls';

interface DynamicIslandProps {
  snapshot: LingxiSnapshot;
  /** 正在干活（语音会话 / 任务在跑 / 等你批准）：边缘流光流动，否则静止 */
  working?: boolean;
  onCollapse: () => void;
  onBeforeVoiceStart?: () => void;
  /** 顶栏空白区域辅助拖拽：按下/抬起时通知外层暂停穿透 */
  onDraggingChange?: (dragging: boolean) => void;
}

const STATE_LABELS: Record<OrbVisualState, string> = {
  STANDBY: '离线待机',
  LISTENING: '倾听中',
  SPEAKING: '语音播报',
  WORKING_SILENT: '静默编程',
  AWAITING_APPROVAL: '待审批',
  ERROR: '异常',
};

const SPEAKER_LABELS: Record<TranscriptItem['role'], string> = {
  user: '你',
  assistant: '灵犀',
  system: '系统',
  bot: 'DSH',
};

function speakerOf(item: TranscriptItem): string {
  if (item.role === 'bot') return item.source ? `DSH · ${item.source}` : 'DSH';
  return SPEAKER_LABELS[item.role];
}

/**
 * 态 4：记忆库水位条。
 * pinned 是永不淘汰的固定条目，active 是可淘汰条目；满槽上限 24 条/槽，这里按 24 展示填充度。
 */
const MEMORY_SLOT_CAP = 24;

const MemoryWatermark: React.FC<{ stats: MemoryStats }> = ({ stats }) => {
  const fill = Math.min(100, Math.round((stats.total / MEMORY_SLOT_CAP) * 100));
  return (
    <div className="memory-watermark">
      <span>记忆</span>
      <span className="memory-watermark-bar">
        <span className="memory-watermark-fill" style={{ width: `${fill}%` }} />
      </span>
      <span className="memory-watermark-value">
        固定 {stats.pinned} · 活跃 {stats.active} · 共 {stats.total}
      </span>
    </div>
  );
};

/**
 * 灵动岛：单行顶栏 + 一行环境状态条 + 宽敞对话字幕区。
 * 任务清单归看板（Board.tsx）；这里只在续做确认、审批、运行中任务时才临时弹出交互条。
 */
export const DynamicIsland: React.FC<DynamicIslandProps> = ({
  snapshot,
  working = false,
  onCollapse,
  onBeforeVoiceStart,
  onDraggingChange,
}) => {
  const [showSettings, setShowSettings] = useState(false);
  const [config, setConfig] = useState<LingxiConfigView | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [workspaceIdDraft, setWorkspaceIdDraft] = useState('');
  const [modelDraft, setModelDraft] = useState('qwen3.8-omni-flash-realtime');
  const [voiceDraft, setVoiceDraft] = useState('Tina');
  const [endpointDraft, setEndpointDraft] = useState('');
  const [autoLaunchDraft, setAutoLaunchDraft] = useState(false);
  const [taskVoiceFeedbackDraft, setTaskVoiceFeedbackDraft] = useState(true);
  const [hotkeyDraft, setHotkeyDraft] = useState('Alt+Shift+Space');
  const [savedHint, setSavedHint] = useState('');
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<RealtimeConnectivityTestResult | null>(null);
  /** 项目白名单操作进行中：按钮统一禁用，防连点 */
  const [projectBusy, setProjectBusy] = useState(false);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 顶栏空白区辅助拖拽：只认左键，位移 > 2px 才算拖拽，绝不吞掉按钮点击 */
  const headerDragRef = useRef<{ dragging: boolean; startX: number; startY: number; moved: boolean }>({
    dragging: false,
    startX: 0,
    startY: 0,
    moved: false,
  });

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // 顶栏里的按钮/输入框自己处理交互，空白区才当抓手
    if ((e.target as HTMLElement | null)?.closest('button, input, select, textarea, a')) return;
    // 先落拖拽状态：指针捕获只是优化，失败也不能让拖拽失效
    headerDragRef.current = { dragging: true, startX: e.screenX, startY: e.screenY, moved: false };
    onDraggingChange?.(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 非活跃 pointerId 捕获会抛，忽略 */
    }
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = headerDragRef.current;
    if (!drag.dragging) return;
    if (!drag.moved) {
      if (Math.hypot(e.screenX - drag.startX, e.screenY - drag.startY) <= 2) return;
      drag.moved = true;
      window.lingxi?.beginWindowDrag();
    }
    window.lingxi?.moveWindow();
  };

  const handleHeaderPointerUp = () => {
    if (!headerDragRef.current.dragging) return;
    headerDragRef.current.dragging = false;
    onDraggingChange?.(false);
  };

  /** 聊天区按住左键拖出卡片即分离：位移过阈值才算拖拽，滚轮滚动与文本选中不受影响 */
  const detachRef = useRef<{ active: boolean; fired: boolean; startX: number; startY: number }>({
    active: false,
    fired: false,
    startX: 0,
    startY: 0,
  });

  const handleTranscriptPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    detachRef.current = { active: true, fired: false, startX: e.clientX, startY: e.clientY };
    // 拖拽期间主窗口不许切回穿透，否则光标一离开卡片就收不到移动事件
    onDraggingChange?.(true);
  };

  // 移动/抬起挂在 window 上：聊天窗一出现卡片就收成极简条，被按住的元素会卸载
  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      const drag = detachRef.current;
      if (!drag.active) return;
      if (!drag.fired) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 8) return;
        drag.fired = true;
        window.lingxi?.beginChatDrag();
      }
      window.lingxi?.chatDragMove();
    };
    const handleEnd = () => {
      const drag = detachRef.current;
      if (!drag.active) return;
      drag.active = false;
      onDraggingChange?.(false);
      if (drag.fired) window.lingxi?.endChatDrag();
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
    };
  }, [onDraggingChange]);

  const flashSavedHint = (message: string, durationMs: number) => {
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    setSavedHint(message);
    hintTimerRef.current = setTimeout(() => {
      hintTimerRef.current = null;
      setSavedHint('');
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    };
  }, []);

  const applyConfigView = (cfg: LingxiConfigView) => {
    setConfig(cfg);
    // 明文 Key 永不下发：输入框留空 + 掩码占位，留空保存即保留原 Key
    setApiKeyDraft('');
    setWorkspaceIdDraft(cfg.dashscopeWorkspaceId);
    setModelDraft(cfg.realtimeModel);
    setVoiceDraft(cfg.voice || 'Tina');
    setEndpointDraft(cfg.realtimeEndpoint);
    setAutoLaunchDraft(cfg.autoLaunch);
    setTaskVoiceFeedbackDraft(cfg.taskVoiceFeedback);
    setHotkeyDraft(cfg.wakeWordHotkey);
  };

  useEffect(() => {
    window.lingxi?.getConfig().then(applyConfigView);
  }, []);

  const lastTranscript = snapshot.transcripts[snapshot.transcripts.length - 1];
  const transcriptScrollSignal = `${snapshot.transcripts.length}:${lastTranscript?.id ?? ''}:${lastTranscript?.text.length ?? 0}:${snapshot.cueDraft ?? ''}:${showSettings}:${Boolean(snapshot.activeTask)}:${Boolean(snapshot.pendingApproval)}:${Boolean(snapshot.resumePreview)}`;

  // 新消息、流式文字增长、切回对话或容器高度变化时，始终自动顶到最新消息底部
  useLayoutEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const raf = requestAnimationFrame(() => {
      if (transcriptRef.current) transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [transcriptScrollSignal]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [showSettings, snapshot.chatDetached]);

  const handleSaveSettings = async () => {
    if (!window.lingxi) return;
    const trimmedKey = apiKeyDraft.trim();
    const view = await window.lingxi.saveConfig({
      ...(trimmedKey ? { dashscopeApiKey: trimmedKey } : {}),
      dashscopeWorkspaceId: workspaceIdDraft.trim(),
      realtimeModel: modelDraft.trim() || 'qwen3.8-omni-flash-realtime',
      voice: voiceDraft.trim() || 'Tina',
      realtimeEndpoint: endpointDraft.trim(),
      autoLaunch: autoLaunchDraft,
      taskVoiceFeedback: taskVoiceFeedbackDraft,
      wakeWordHotkey: hotkeyDraft.trim() || 'Alt+Shift+Space',
    });
    applyConfigView(view);
    const pendingAutoLaunch = view.autoLaunch && !view.autoLaunchApplied;
    flashSavedHint(
      pendingAutoLaunch ? '配置已保存，开机自启将在打包安装后生效' : '已保存',
      pendingAutoLaunch ? 4000 : 1800,
    );
  };

  const handleClearApiKey = async () => {
    if (!window.lingxi) return;
    const view = await window.lingxi.saveConfig({ dashscopeApiKey: '' });
    applyConfigView(view);
    flashSavedHint('已清除 Key', 1800);
  };

  // 头部快捷开关：任务反馈是语音播报还是只看群聊文字
  const handleToggleTaskVoice = async () => {
    if (!window.lingxi || !config) return;
    const view = await window.lingxi.saveConfig({ taskVoiceFeedback: !config.taskVoiceFeedback });
    applyConfigView(view);
  };

  const handleTestConnection = async () => {
    if (!window.lingxi || testingConn) return;
    setTestingConn(true);
    setConnResult(null);
    try {
      const res = await window.lingxi.testQwenConnection({
        apiKey: apiKeyDraft.trim() || undefined,
        workspaceId: workspaceIdDraft.trim(),
        endpoint: endpointDraft.trim(),
        model: modelDraft.trim() || 'qwen3.8-omni-flash-realtime',
        voice: voiceDraft.trim() || 'Tina',
      });
      setConnResult(res);
    } catch (err) {
      setConnResult({
        ok: false,
        latencyMs: 0,
        endpoint: endpointDraft.trim(),
        model: modelDraft.trim(),
        voice: voiceDraft.trim(),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingConn(false);
    }
  };

  const applyProjectResult = (res: { view: LingxiConfigView; error?: string }) => {
    applyConfigView(res.view);
    if (res.error) flashSavedHint(res.error, 3600);
  };

  const handleBrowseProject = async () => {
    if (!window.lingxi || projectBusy) return;
    setProjectBusy(true);
    try {
      const dir = await window.lingxi.browseFolder();
      if (dir) applyProjectResult(await window.lingxi.manageProjects('add', { path: dir }));
    } finally {
      setProjectBusy(false);
    }
  };

  const handleRemoveProject = async (id: string) => {
    if (!window.lingxi || projectBusy) return;
    setProjectBusy(true);
    try {
      applyProjectResult(await window.lingxi.manageProjects('remove', { id }));
    } finally {
      setProjectBusy(false);
    }
  };

  const handleSetActiveProject = async (id: string) => {
    if (!window.lingxi || projectBusy) return;
    setProjectBusy(true);
    try {
      applyProjectResult(await window.lingxi.manageProjects('setActive', { id }));
    } finally {
      setProjectBusy(false);
    }
  };

  const envItems: { key: string; ok: boolean; label: string }[] = [
    {
      key: 'dsh',
      ok: snapshot.env.dshAvailable,
      label: snapshot.env.dshAvailable ? 'DSH' : '无 DSH',
    },
    {
      key: 'agy',
      ok: snapshot.env.agyAvailable,
      label: 'agy',
    },
    {
      key: 'kws',
      ok: snapshot.env.sherpaAvailable && snapshot.env.kwsModelReady,
      label: snapshot.env.sherpaAvailable
        ? snapshot.env.kwsModelReady
          ? 'KWS'
          : '缺模型'
        : 'KWS 异常',
    },
    {
      key: 'key',
      ok: snapshot.env.dashscopeKeyConfigured,
      label: snapshot.env.dashscopeKeyConfigured ? '语音Key' : '未配Key',
    },
  ];

  // 聊天记录已拖成悬浮窗：岛只留这一排小字导航，说话按钮跟着聊天窗走（见 ChatPanel）
  const navRow = (
    <div className="island-nav">
      {config && (
        <button className="float-chip" onClick={() => void handleToggleTaskVoice()}>
          {config.taskVoiceFeedback ? '播报:语音' : '播报:文字'}
        </button>
      )}
      <button
        className={`float-chip${snapshot.boardOpen ? ' lit' : ''}`}
        onClick={() => window.lingxi?.openBoard()}
      >
        看板
      </button>
      <button
        className={`float-chip${showSettings ? ' lit' : ''}`}
        onClick={() => setShowSettings((prev) => !prev)}
      >
        {showSettings ? '返回' : '设置'}
      </button>
      <button className="float-chip" onClick={() => window.lingxi?.closeChat()}>
        收回聊天
      </button>
      <button
        className="float-chip danger"
        onClick={() => window.lingxi?.quitApp()}
        title="退出灵犀"
      >
        退出
      </button>
    </div>
  );

  return (
    <div
      className={`island-card interactive-zone liquid-glass${snapshot.chatDetached ? ' island-minimal' : ''}${
        showSettings ? ' settings-open' : ''
      }${snapshot.pendingApproval || snapshot.resumePreview ? ' decision-open' : ''}${
        working ? ' is-working' : ''
      }`}
    >
      {snapshot.chatDetached ? (
        navRow
      ) : (
        <>
      <div
        className="island-header"
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
      >
        <div className="island-title-group">
          <span className={`state-badge state-${snapshot.orbState}`}>
            {STATE_LABELS[snapshot.orbState]}
          </span>
          {snapshot.activeProject && (
            <span className="project-pill">{snapshot.activeProject.name}</span>
          )}
        </div>
        <div className="island-header-actions">
          {config && (
            <button
              className="float-chip"
              onClick={() => void handleToggleTaskVoice()}
            >
              {config.taskVoiceFeedback ? '播报:语音' : '播报:文字'}
            </button>
          )}
          <button
            className={`float-chip${snapshot.boardOpen ? ' lit' : ''}`}
            onClick={() => window.lingxi?.openBoard()}
          >
            看板
          </button>
          <button
            className={`float-chip${showSettings ? ' lit' : ''}`}
            onClick={() => setShowSettings((prev) => !prev)}
          >
            {showSettings ? '返回' : '设置'}
          </button>
          <button className="float-chip" onClick={onCollapse}>
            收起
          </button>
          <button
            className="float-chip danger"
            onClick={() => window.lingxi?.quitApp()}
            title="退出灵犀"
          >
            退出
          </button>
        </div>
      </div>

      <div className="env-strip">
        {envItems.map((item) => (
          <span className="env-item" key={item.key}>
            <span className={`dot ${item.ok ? 'ok' : 'warn'}`} />
            {item.label}
          </span>
        ))}
      </div>

      {snapshot.memoryStats && <MemoryWatermark stats={snapshot.memoryStats} />}

      {snapshot.lastError && <div className="error-banner">{snapshot.lastError}</div>}

      {snapshot.resumePreview && (
        <div
          className={`resume-card decision-amber${
            snapshot.resumePreview.blockers.length ? ' resume-blocked' : ''
          }`}
        >
          <div className="resume-title">
            {snapshot.resumePreview.blockers.length ? '确认续做（有变更需注意）' : '确认续做'}
          </div>
          <div className="resume-body">{snapshot.resumePreview.title}</div>
          {snapshot.resumePreview.messages.map((message) => (
            <div className="resume-warn" key={message}>
              {message}
            </div>
          ))}
          <div className="resume-actions">
            <button
              className="primary-btn"
              onClick={() => void window.lingxi?.confirmResume(snapshot.resumePreview!.cardId)}
            >
              确认派单
            </button>
            <button className="secondary-btn" onClick={() => void window.lingxi?.dismissResume()}>
              先不做
            </button>
          </div>
          <div className="decision-keys">
            <span className="decision-key">Y</span>
            <span className="decision-key">Enter</span>
            <span>确认</span>
            <span className="decision-key">N</span>
            <span className="decision-key">Esc</span>
            <span>取消</span>
          </div>
        </div>
      )}

      {snapshot.pendingApproval && (
        <div className="approval-card decision-amber">
          <div className="approval-title">待你确认（高风险操作）</div>
          <div className="approval-body">{snapshot.pendingApproval.actionSummary}</div>
          <div className="approval-actions">
            <button
              className="primary-btn"
              onClick={() => void window.lingxi?.respondApproval(true)}
            >
              批准执行
            </button>
            <button
              className="secondary-btn"
              onClick={() => void window.lingxi?.respondApproval(false)}
            >
              拒绝
            </button>
          </div>
          <div className="decision-keys">
            <span className="decision-key">Y</span>
            <span className="decision-key">Enter</span>
            <span>放行</span>
            <span className="decision-key">N</span>
            <span className="decision-key">Esc</span>
            <span>拦截</span>
          </div>
        </div>
      )}

      {snapshot.activeTask &&
        (snapshot.activeTask.status === 'running' ||
          snapshot.activeTask.status === 'awaiting_approval') && (
          <div className="task-banner">
            <div className="task-banner-info">
              <span className="task-banner-project">{snapshot.activeTask.projectName}</span>
              <span className="task-banner-progress">{snapshot.activeTask.progressText}</span>
            </div>
            <button className="icon-btn" onClick={() => void window.lingxi?.cancelTask()}>
              取消
            </button>
          </div>
        )}

      <div
        ref={transcriptRef}
        className="transcript-box transcript-list transcript-main"
        onPointerDown={handleTranscriptPointerDown}
      >
        <span
          className="transcript-detach"
          onClick={() => {
            if (detachRef.current.fired) return;
            window.lingxi?.openChat();
          }}
        >
          按住拖出 ↗
        </span>
        {snapshot.transcripts.length === 0
          ? '灵犀就绪。'
          : snapshot.transcripts.map((item) => (
              <div key={item.id} className={`transcript-line ${item.role}`}>
                <span className="transcript-time">{formatClock(item.timestamp)}</span>
                <span className="transcript-speaker">{speakerOf(item)}</span>
                {item.text}
                {!item.final && <span className="transcript-caret">…</span>}
              </div>
            ))}
      </div>

      <VoiceControls snapshot={snapshot} onBeforeVoiceStart={onBeforeVoiceStart} />
        </>
      )}

      {showSettings && config && (
        <div className="settings-panel">
          <label className="field-label">项目白名单（灵犀只在这些目录里改代码）</label>
          {(config.projects.length ?? 0) === 0 ? (
            <div className="field-hint">
              还没有项目：先添加一个目录，灵犀才有地方派单改代码。语音里说目录名即可切换。
            </div>
          ) : (
            config.projects.map((p) => (
              <div className="project-row" key={p.id}>
                <span className={`project-name${p.id === config.activeProjectId ? ' active' : ''}`}>{p.name}</span>
                <span className="project-path" title={p.path}>
                  {p.path}
                </span>
                {p.id !== config.activeProjectId && (
                  <button
                    className="mini-btn"
                    disabled={projectBusy}
                    onClick={() => void handleSetActiveProject(p.id)}
                  >
                    设为当前
                  </button>
                )}
                <button
                  className="mini-btn"
                  disabled={projectBusy}
                  onClick={() => void handleRemoveProject(p.id)}
                >
                  删除
                </button>
              </div>
            ))
          )}
          <div className="project-add-row">
            <button className="secondary-btn" disabled={projectBusy} onClick={() => void handleBrowseProject()}>
              添加项目目录…
            </button>
          </div>
          <label className="field-label">
            DashScope API Key
            {config?.hasDashscopeApiKey && (
              <span className="field-hint">已配置 {config.dashscopeApiKeyMasked}，留空保存则保持不变</span>
            )}
            <input
              type="password"
              className="text-input"
              value={apiKeyDraft}
              placeholder={config?.hasDashscopeApiKey ? '输入新 Key 以替换' : 'sk-...'}
              onChange={(e) => setApiKeyDraft(e.target.value)}
            />
          </label>
          {config?.hasDashscopeApiKey && (
            <button className="secondary-btn clear-key-btn" onClick={() => void handleClearApiKey()}>
              清除已保存的 Key
            </button>
          )}
          <label className="field-label">
            Workspace ID（百炼业务空间 ID，可选）
            <input
              type="text"
              className="text-input"
              value={workspaceIdDraft}
              placeholder="留空走通用北京端点，填了自动切专属域名"
              onChange={(e) => setWorkspaceIdDraft(e.target.value)}
            />
          </label>
          <div className="settings-row-2col">
            <label className="field-label">
              实时语音模型
              <input
                type="text"
                className="text-input"
                value={modelDraft}
                onChange={(e) => setModelDraft(e.target.value)}
              />
            </label>
            <label className="field-label">
              默认音色
              <input
                type="text"
                className="text-input"
                value={voiceDraft}
                placeholder="Tina"
                onChange={(e) => setVoiceDraft(e.target.value)}
              />
            </label>
          </div>
          <label className="field-label">
            自定义 Endpoint（可选，支持新加坡等地域）
            <input
              type="text"
              className="text-input"
              value={endpointDraft}
              placeholder="wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=..."
              onChange={(e) => setEndpointDraft(e.target.value)}
            />
          </label>
          <label className="field-label">
            唤醒热键（Electron 快捷键写法，如 Alt+Shift+Space；注册失败会在上方提示，可在此更换）
            <input
              type="text"
              className="text-input"
              value={hotkeyDraft}
              onChange={(e) => setHotkeyDraft(e.target.value)}
            />
          </label>
          <label className="checkbox-row">
            <span>Windows 登录开机自启</span>
            <input
              type="checkbox"
              checked={autoLaunchDraft}
              onChange={(e) => setAutoLaunchDraft(e.target.checked)}
            />
          </label>
          <label className="checkbox-row">
            <span>任务完成时语音播报（关闭则只在群聊里看文字）</span>
            <input
              type="checkbox"
              checked={taskVoiceFeedbackDraft}
              onChange={(e) => setTaskVoiceFeedbackDraft(e.target.checked)}
            />
          </label>
          {autoLaunchDraft && config && !config.autoLaunchApplied && (
            <div className="field-hint">
              当前为开发态/未打包：开机自启配置会保存，但要在打包安装后才生效
            </div>
          )}
          <div className="settings-foot">
            <span className="settings-saved">{savedHint}</span>
            <div className="settings-foot-actions">
              <button
                className="secondary-btn"
                disabled={testingConn}
                onClick={() => void handleTestConnection()}
              >
                {testingConn ? '测试中...' : '测试连通'}
              </button>
              <button className="primary-btn" onClick={() => void handleSaveSettings()}>
                保存配置
              </button>
            </div>
          </div>
          {connResult && (
            <div className={`conn-result ${connResult.ok ? 'ok' : 'err'}`}>
              {connResult.ok ? '✅ ' : '❌ '}
              {connResult.message}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
