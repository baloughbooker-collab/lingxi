import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LingxiSnapshot, TranscriptItem } from '../../shared/types';
import { formatClock } from '../format';
import { VoiceControls } from './VoiceControls';

const FALLBACK: LingxiSnapshot = {
  voiceState: 'STANDBY',
  taskState: 'IDLE',
  orbState: 'STANDBY',
  islandExpanded: false,
  activeProject: null,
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

function speakerLabel(item: TranscriptItem): string {
  if (item.role === 'user') return '你';
  if (item.role === 'assistant') return '灵犀';
  if (item.role === 'bot') return item.source ? `DSH · ${item.source}` : 'DSH';
  return '系统';
}

/** 拖拽移动：整窗任意位置按住左键都能拖；按钮、缩放角和滚动条除外。 */
function useWindowDrag(): { start: (event: React.PointerEvent) => void } {
  const origin = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const active = useRef(false);
  const moved = useRef(false);
  const start = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, .chat-window-grip')) return;
    // 落在列表滚动条上：让给滚动，别抢
    const list = target?.closest('.chat-window-list') as HTMLElement | null;
    if (list) {
      const rect = list.getBoundingClientRect();
      if (event.clientX - rect.left > list.clientWidth) return;
    }
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    origin.current = { x: event.screenX, y: event.screenY };
    active.current = true;
    moved.current = false;
  };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!active.current) return;
      if (!moved.current) {
        if (Math.hypot(event.screenX - origin.current.x, event.screenY - origin.current.y) <= 2) return;
        moved.current = true;
        window.lingxi?.beginWindowDrag();
      }
      window.lingxi?.moveWindow();
    };
    const end = () => {
      if (!active.current) return;
      active.current = false;
      // 松手位置落在灵动岛卡片上就吸附回去
      if (moved.current) window.lingxi?.snapChat();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, []);
  return { start };
}

function useWindowResize(): { start: (event: React.PointerEvent) => void } {
  const last = useRef<{ x: number; y: number } | null>(null);
  const start = (event: React.PointerEvent) => {
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    last.current = { x: event.screenX, y: event.screenY };
  };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!last.current) return;
      const dx = event.screenX - last.current.x;
      const dy = event.screenY - last.current.y;
      if (dx === 0 && dy === 0) return;
      last.current = { x: event.screenX, y: event.screenY };
      window.lingxi?.resizeWindow(dx, dy);
    };
    const end = () => {
      last.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, []);
  return { start };
}

export function ChatPanel() {
  const [snapshot, setSnapshot] = useState<LingxiSnapshot>(FALLBACK);
  const listRef = useRef<HTMLDivElement | null>(null);
  const drag = useWindowDrag();
  const resize = useWindowResize();

  useEffect(() => {
    const api = window.lingxi;
    if (!api) return;
    void api.getSnapshot().then(setSnapshot);
    return api.onSnapshot(setSnapshot);
  }, []);

  const lastItem = snapshot.transcripts[snapshot.transcripts.length - 1];
  const scrollSignal = `${snapshot.transcripts.length}:${lastItem?.id ?? ''}:${lastItem?.text.length ?? 0}:${snapshot.cueDraft ?? ''}`;

  // 新消息、流式追加或窗口缩放时，始终自动滚到最新消息底部
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const raf = requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollSignal]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="chat-window" onPointerDown={drag.start}>
      <div className="chat-window-bar">
        <span className="chat-window-dot" />
        <span className="chat-window-title">灵犀 · 聊天记录</span>
        <button
          className="chat-window-close"
          onClick={() => window.lingxi?.closeChat()}
        >
          收回
        </button>
      </div>
      <div className="chat-window-list" ref={listRef}>
        {snapshot.transcripts.length === 0 ? (
          <div className="chat-window-empty">还没有对话</div>
        ) : (
          snapshot.transcripts.map((item) => (
            <div key={item.id} className={`chat-line chat-line-${item.role}`}>
              <span className="chat-line-time">{formatClock(item.timestamp)}</span>
              <span className="chat-line-speaker">{speakerLabel(item)}</span>
              <span className="chat-line-text">
                {item.text}
                {!item.final && <span className="transcript-caret">…</span>}
              </span>
            </div>
          ))
        )}
      </div>
      <div className="chat-window-voice">
        <VoiceControls snapshot={snapshot} />
      </div>
      <div
        className="chat-window-grip"
        onPointerDown={resize.start}
      />
    </div>
  );
}
