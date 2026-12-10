import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LingxiSnapshot, OrbVisualState, WindowRect } from '../shared/types';
import { Board } from './components/Board';
import { ChatPanel } from './components/ChatPanel';
import { DynamicIsland } from './components/DynamicIsland';
import { JarvisOrb } from './components/JarvisOrb';
import { ParticleBurst } from './components/ParticleBurst';
import { AudioEngine } from './audio/audio-engine';

const FALLBACK_SNAPSHOT: LingxiSnapshot = {
  voiceState: 'STANDBY',
  taskState: 'IDLE',
  orbState: 'STANDBY',
  islandExpanded: false,
  activeProject: {
    id: 'lingxi-agi',
    name: 'lingxi-agi',
    aliases: ['灵犀'],
    path: 'g:\\antigravity\\lingxi-agi',
    defaultAgent: 'agy',
  },
  activeTask: null,
  pendingApproval: null,
  transcripts: [],
  lastError: null,
  env: {
    agyAvailable: false,
    dshAvailable: false,
    sherpaAvailable: false,
    kwsModelReady: false,
    dashscopeKeyConfigured: false,
  },
};

const STATE_LABELS: Record<OrbVisualState, string> = {
  STANDBY: '离线待机',
  LISTENING: '倾听中',
  SPEAKING: '语音播报',
  WORKING_SILENT: '静默编程',
  AWAITING_APPROVAL: '待审批',
  ERROR: '异常',
};

/** 语音会话活跃的三种状态：药丸形变为双行实时条 */
const SPEAKING_STATES: ReadonlySet<OrbVisualState> = new Set<OrbVisualState>([
  'LISTENING',
  'SPEAKING',
]);

export default function App() {
  const view = new URLSearchParams(window.location.search).get('view');
  if (view === 'board') {
    return <Board />;
  }
  if (view === 'chat') {
    return <ChatPanel />;
  }
  return <IslandApp />;
}

function IslandApp() {
  const [snapshot, setSnapshot] = useState<LingxiSnapshot>(FALLBACK_SNAPSHOT);
  const [audioEnergy, setAudioEnergy] = useState(0);
  const [burstKey, setBurstKey] = useState(0);
  const engineRef = useRef<AudioEngine | null>(null);
  /** 这次展开是不是悬停带来的：只有悬停展开的卡片才会在鼠标移开后自动收起 */
  const hoverOpenedRef = useRef(false);
  const hoverTimerRef = useRef<number | null>(null);

  // 音频管线：主进程控制开/停麦，下发 24k 音频块与打断指令；能量实时驱动光球
  useEffect(() => {
    if (!window.lingxi) return;
    const engine = new AudioEngine();
    engineRef.current = engine;
    const api = window.lingxi;
    const offs = [
      api.onAudioDelta((pcm) => {
        engine.enqueuePcm24k(pcm).catch((err: unknown) => {
          console.error('[audio] enqueuePcm24k failed', err);
        });
      }),
      api.onClearPlayback(() => void engine.clearPlayback()),
      api.onMicControl((active) => engine.setCallCapture(active)),
    ];
    const offEnergy = engine.onEnergy(setAudioEnergy);
    return () => {
      offs.forEach((off) => off());
      offEnergy();
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!window.lingxi) return;
    window.lingxi.getSnapshot().then(setSnapshot);
    return window.lingxi.onSnapshot(setSnapshot);
  }, []);

  // 鼠标穿透由主进程轮询系统光标决定，这里只负责上报当前可交互矩形（相对窗口左上角）。
  const reportRects = useCallback(() => {
    const api = window.lingxi;
    if (!api?.setInteractiveRects) return;
    const rects: WindowRect[] = [];
    document.querySelectorAll('.interactive-zone').forEach((node) => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        rects.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
      }
    });
    api.setInteractiveRects(rects);
  }, []);

  useEffect(() => {
    reportRects();
    const timer = window.setInterval(reportRects, 250);
    return () => window.clearInterval(timer);
  }, [reportRects]);

  useEffect(() => {
    reportRects();
  }, [snapshot, reportRects]);

  // 待机唤醒词：只在主进程确认（模型就绪、无会话、未按住说话）时上送唤醒帧
  useEffect(() => {
    engineRef.current?.setWakeCapture(Boolean(snapshot.wakeListening));
  }, [snapshot.wakeListening]);

  const handleDraggingChange = useCallback((dragging: boolean) => {
    window.lingxi?.setDragging(dragging);
  }, []);

  const handleBeforeVoiceStart = useCallback(() => {
    void engineRef.current?.warmupPlayback();
  }, []);

  const handleToggleExpand = useCallback(async () => {
    // 手动开合：之后不再被悬停收回去
    hoverOpenedRef.current = false;
    if (!window.lingxi) {
      setSnapshot((prev) => ({ ...prev, islandExpanded: !prev.islandExpanded }));
      return;
    }
    const next = await window.lingxi.setIslandExpanded(!snapshot.islandExpanded);
    setSnapshot(next);
  }, [snapshot.islandExpanded]);

  /**
   * 悬停自动下拉：主进程每 50ms 判一次光标落在哪，渲染层在穿透状态下收不到鼠标事件，
   * 所以「靠近就展开、移开就收起」全靠这条事件驱动。进场 150ms（路过不触发），离场 500ms（跨过矩形刷新间隔）。
   */
  const snapshotRef = useRef(snapshot);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    const api = window.lingxi;
    if (!api?.onCursorHover) return;
    const clearTimer = () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
    };
    const off = api.onCursorHover((inside) => {
      clearTimer();
      if (inside) {
        const current = snapshotRef.current;
        if (current.islandExpanded || current.boardOpen) return;
        hoverTimerRef.current = window.setTimeout(() => {
          hoverTimerRef.current = null;
          hoverOpenedRef.current = true;
          void window.lingxi?.setIslandExpanded(true).then(setSnapshot);
        }, 150);
        return;
      }
      if (!hoverOpenedRef.current) return;
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        if (!hoverOpenedRef.current) return;
        hoverOpenedRef.current = false;
        void window.lingxi?.setIslandExpanded(false).then(setSnapshot);
      }, 500);
    });
    return () => {
      clearTimer();
      off();
    };
  }, []);

  /**
   * 点球本体：开麦 / 挂断。球是唯一的语音入口。
   * 「看状态」和「跟它说话」彻底分开：展开面板走药丸其余区域、热键。
   */
  const handleMicToggle = useCallback(async () => {
    const api = window.lingxi;
    if (!api) return;
    const active = snapshot.voiceState !== 'STANDBY' && snapshot.voiceState !== 'ERROR';
    if (active) {
      await api.stopVoiceSession();
      return;
    }
    void engineRef.current?.warmupPlayback();
    await api.startVoiceSession({});
  }, [snapshot.voiceState]);

  /** 展开完整面板：顺手打一发冷青粒子，收起时不动 */
  const handleExpandWithBurst = useCallback(() => {
    setBurstKey((key) => key + 1);
    void handleToggleExpand();
  }, [handleToggleExpand]);

  // 态 2：语音会话活跃（LISTENING / SPEAKING / GREETING）且未手动展开完整抽屉时，药丸形变为双行条
  const sessionActive =
    snapshot.voiceState === 'LISTENING' ||
    snapshot.voiceState === 'SPEAKING' ||
    snapshot.voiceState === 'GREETING' ||
    SPEAKING_STATES.has(snapshot.orbState);
  const speaking = sessionActive && !snapshot.islandExpanded;

  // 双行条内容：取最新一条 user 与最新一条 assistant 字幕
  const { asrText, replyText } = useMemo(() => {
    let user: string | undefined;
    let ai: string | undefined;
    for (let i = snapshot.transcripts.length - 1; i >= 0; i -= 1) {
      const item = snapshot.transcripts[i];
      if (user === undefined && item.role === 'user') user = item.text;
      if (ai === undefined && item.role === 'assistant') ai = item.text;
      if (user !== undefined && ai !== undefined) break;
    }
    return { asrText: user, replyText: ai };
  }, [snapshot.transcripts]);

  // 态 1：运行中任务的计时基准；非 running 一律不显示秒表
  const taskStartedAt =
    snapshot.activeTask && snapshot.activeTask.status === 'running'
      ? snapshot.activeTask.startedAt
      : null;

  // 态 3：决策卡激活时（审批 / 续做预览）才挂键盘监听，平时绝不劫持键盘
  const decisionActive = Boolean(snapshot.pendingApproval || snapshot.resumePreview);

  /** 边缘流光只在「它在干活」时流动：语音会话中、任务在跑、或等你批准。 */
  const working =
    sessionActive ||
    decisionActive ||
    snapshot.activeTask?.status === 'running' ||
    snapshot.activeTask?.status === 'awaiting_approval';

  useEffect(() => {
    if (!decisionActive) return;
    const api = window.lingxi;
    if (!api) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      // 输入框/文本域聚焦时不劫持：用户可能在设置里打字
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const key = event.key;
      const isConfirm = key === 'y' || key === 'Y' || key === 'Enter';
      const isCancel = key === 'n' || key === 'N' || key === 'Escape';
      if (!isConfirm && !isCancel) return;

      event.preventDefault();
      event.stopPropagation();

      // 续做预览优先于审批：它是用户刚点出来的那一条
      if (snapshot.resumePreview) {
        const cardId = snapshot.resumePreview.cardId;
        if (isConfirm) void api.confirmResume(cardId);
        else void api.dismissResume();
        return;
      }
      void api.respondApproval(isConfirm);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [decisionActive, snapshot.pendingApproval, snapshot.resumePreview]);

  const handleHangup = useCallback(() => {
    void window.lingxi?.stopVoiceSession();
  }, []);

  return (
    <div className="lingxi-stage">
      {/* 顶部可拖拽药丸：DOM 与视觉均为第一顺位，收起/展开态都留在最上方作抓手 */}
      <JarvisOrb
        state={snapshot.orbState}
        audioEnergy={audioEnergy}
        statusLabel={STATE_LABELS[snapshot.orbState]}
        projectName={snapshot.activeProject?.name ?? null}
        expanded={snapshot.islandExpanded}
        speaking={speaking}
        working={working}
        asrText={asrText}
        replyText={replyText}
        taskStartedAt={taskStartedAt}
        onMicToggle={() => void handleMicToggle()}
        onToggleExpand={handleExpandWithBurst}
        onDraggingChange={handleDraggingChange}
        onHangup={handleHangup}
      />
      {burstKey > 0 && <ParticleBurst burstKey={burstKey} />}
      {snapshot.islandExpanded && (
        <DynamicIsland
          snapshot={snapshot}
          working={working}
          onCollapse={() => void handleToggleExpand()}
          onBeforeVoiceStart={handleBeforeVoiceStart}
          onDraggingChange={handleDraggingChange}
        />
      )}
    </div>
  );
}
