import fs from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import type { AgentTaskEvent, CodingAgentAdapter, StartTaskInput } from './adapter';

function getTaskkillPath(): string {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
}

function getWherePath(): string {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe');
}

function killProcessTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const killer = spawn(getTaskkillPath(), ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
      });
      killer.once('exit', () => resolve());
      killer.once('error', () => resolve());
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    resolve();
  });
}

export function extractConversationId(payload: Record<string, unknown>): string | undefined {
  const stepUpdate = payload.step_update as Record<string, unknown> | undefined;
  const result = payload.result as Record<string, unknown> | undefined;
  const candidates = [
    payload.conversation_id,
    payload.conversationId,
    stepUpdate?.conversation_id,
    result?.conversation_id,
    payload.session_id,
    payload.sessionId,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

export function extractProgressSummary(payload: Record<string, unknown>): string | undefined {
  const eventName = String(payload.event ?? payload.type ?? '');
  if (eventName === 'init') {
    return '已初始化 agy 会话上下文';
  }
  if (eventName === 'step_update') {
    const step = payload.step_update as Record<string, unknown> | undefined;
    const stepType = String(step?.step_type ?? 'step');
    const textDelta = typeof step?.text_delta === 'string' ? step.text_delta.trim() : '';
    if (textDelta) {
      return textDelta.slice(0, 140);
    }
    return `执行阶段: ${stepType} (${String(step?.state ?? 'RUNNING')})`;
  }
  if (eventName === 'result') {
    const result = payload.result as Record<string, unknown> | undefined;
    if (typeof result?.response === 'string' && result.response.trim()) {
      return result.response.trim();
    }
  }
  return undefined;
}

export class AgyAdapter implements CodingAgentAdapter {
  readonly id = 'agy';
  readonly displayName = 'Antigravity (agy)';
  private readonly activeProcesses = new Map<string, ChildProcessWithoutNullStreams>();

  async resolveExecutable(): Promise<string | undefined> {
    if (process.platform !== 'win32') {
      return 'agy';
    }

    const fromWhere = await new Promise<string | undefined>((resolve) => {
      const probe = spawn(getWherePath(), ['agy'], { windowsHide: true });
      let out = '';
      probe.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf-8');
      });
      probe.once('exit', (code) => {
        if (code === 0) {
          const first = out
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean);
          resolve(first);
        } else {
          resolve(undefined);
        }
      });
      probe.once('error', () => resolve(undefined));
    });

    if (fromWhere && fs.existsSync(fromWhere)) {
      return fromWhere;
    }

    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const fallback = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (fs.existsSync(fallback)) {
        return fallback;
      }
    }

    return undefined;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.resolveExecutable()) !== undefined;
  }

  async startTask(input: StartTaskInput, onEvent: (ev: AgentTaskEvent) => void): Promise<void> {
    const agyExe = (await this.resolveExecutable()) ?? 'agy';
    const args = [
      '-p',
      input.instruction,
      '--output-format',
      'stream-json',
      '--mode',
      'accept-edits',
      '--add-dir',
      input.projectPath,
    ];
    if (input.resumeConversationId) {
      args.push('--resume', input.resumeConversationId);
    }

    const child = spawn(agyExe, args, {
      cwd: input.projectPath,
      windowsHide: true,
    });
    this.activeProcesses.set(input.taskId, child);

    let conversationId = input.resumeConversationId;
    let finalSummary = '';
    let stderrText = '';
    let buffer = '';
    let completedEmitted = false;

    onEvent({ type: 'started', taskId: input.taskId, conversationId });

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        try {
          const payload = JSON.parse(trimmed) as Record<string, unknown>;
          const foundConv = extractConversationId(payload);
          if (foundConv) {
            conversationId = foundConv;
          }

          const eventName = String(payload.event ?? payload.type ?? 'update');
          const summary = extractProgressSummary(payload);
          if (summary) {
            finalSummary = summary;
            onEvent({
              type: 'progress',
              taskId: input.taskId,
              summary,
              step: eventName,
            });
          }

          if (eventName === 'error') {
            // agy 显式报错：必须以 failed 收口，禁止落到后续 exit(0) 的 completed 兜底
            completedEmitted = true;
            const errObj =
              typeof payload.error === 'object' && payload.error !== null
                ? (payload.error as Record<string, unknown>)
                : undefined;
            const errorText =
              (typeof errObj?.message === 'string' && errObj.message.trim()) ||
              (typeof payload.message === 'string' && payload.message.trim()) ||
              trimmed.slice(0, 300);
            onEvent({ type: 'failed', taskId: input.taskId, error: errorText });
            return;
          }

          if (eventName === 'result') {
            completedEmitted = true;
            const resultObj =
              typeof payload.result === 'object' && payload.result !== null
                ? (payload.result as Record<string, unknown>)
                : undefined;
            const status = String(resultObj?.status ?? '').toUpperCase();
            const isError = Boolean(payload.is_error) || (status !== '' && status !== 'SUCCESS');
            const responseText =
              typeof resultObj?.response === 'string'
                ? resultObj.response.trim()
                : typeof payload.result === 'string'
                  ? payload.result.trim()
                  : '';

            if (isError) {
              onEvent({
                type: 'failed',
                taskId: input.taskId,
                error: responseText || `agy 执行返回状态: ${status || 'ERROR'}`,
              });
            } else {
              onEvent({
                type: 'completed',
                taskId: input.taskId,
                conversationId,
                summary: responseText || finalSummary || '任务已完成',
              });
            }
          }
        } catch {
          // 非 JSON 行时仅做进度日志转发
          onEvent({
            type: 'progress',
            taskId: input.taskId,
            summary: trimmed.slice(0, 140),
          });
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf-8');
    });

    await new Promise<void>((resolve) => {
      child.once('error', (err) => {
        this.activeProcesses.delete(input.taskId);
        if (!completedEmitted) {
          onEvent({ type: 'failed', taskId: input.taskId, error: err.message });
        }
        resolve();
      });

      child.once('exit', (code) => {
        this.activeProcesses.delete(input.taskId);
        if (!completedEmitted) {
          if (code === 0) {
            // stream-json 正常收口必然带 result 事件；退出码 0 却没有 result 视为异常，不伪装成功
            onEvent({
              type: 'failed',
              taskId: input.taskId,
              error: stderrText.trim() || 'agy 进程已退出但未返回 result 事件',
            });
          } else {
            onEvent({
              type: 'failed',
              taskId: input.taskId,
              error: stderrText.trim() || `agy 进程异常退出 (code=${code ?? 'null'})`,
            });
          }
        }
        resolve();
      });
    });
  }

  async respondApproval(_taskId: string, _approvalId: string, _approved: boolean): Promise<void> {
    // V1.5 升级为 agy acp 后支持进程内实时双向审批应答
  }

  async cancelTask(taskId: string): Promise<void> {
    const proc = this.activeProcesses.get(taskId);
    if (!proc || !proc.pid) return;
    this.activeProcesses.delete(taskId);
    await killProcessTree(proc.pid);
  }

  async disposeAll(): Promise<void> {
    const ids = Array.from(this.activeProcesses.keys());
    await Promise.all(ids.map((id) => this.cancelTask(id)));
  }
}
