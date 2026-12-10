/**
 * 零 Token 事件驱动等待器：订阅 DS Bot 本地 SSE (/v1/runs/:id/events)，
 * 仅在 run 到达终态（completed/failed/stopped）且群空闲时退出，用于自动唤醒总控。
 * 用法：node scripts/dsh-wait-run.mjs <runId> [--group=灵犀AGI开发组] [--timeout=1200]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function discoverEndpoint() {
  const explicit = process.env.DS_BOT_API_ENDPOINT?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const home = os.homedir();
  const roots = [path.join(home, '.dsh', 'bot'), path.join(home, '.ds-bot', 'bot')];
  const appData = process.env.APPDATA;
  if (appData) {
    const loc = readJson(path.join(appData, 'DS Bot', 'locations.json'));
    if (typeof loc?.dataDir === 'string' && loc.dataDir.trim()) {
      roots.splice(1, 0, path.join(loc.dataDir.trim(), 'bot'));
    }
  }
  for (const dir of roots) {
    const parsed = readJson(path.join(dir, 'api-endpoint.json'));
    if (typeof parsed?.baseUrl === 'string' && parsed.baseUrl.trim()) {
      return parsed.baseUrl.trim().replace(/\/+$/, '');
    }
  }
  return null;
}

function resolveToken() {
  const env = process.env.DS_BOT_API_TOKEN?.trim();
  if (env) return env;
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  try {
    return fs.readFileSync(path.join(appData, 'lingxi-agi', 'ds-bot-token.txt'), 'utf8').trim();
  } catch {
    return '';
  }
}

const args = process.argv.slice(2);
const runId = args.find((a) => !a.startsWith('--')) || '';
const timeoutArg = args.find((a) => a.startsWith('--timeout='));
const timeoutSec = Math.max(30, Number(timeoutArg?.split('=')[1] || 1200) || 1200);

if (!runId) {
  console.error('Usage: node scripts/dsh-wait-run.mjs <runId> [--timeout=1200]');
  process.exit(2);
}

const baseUrl = discoverEndpoint();
const token = resolveToken();
if (!baseUrl || !token) {
  console.error('[dsh-wait] Missing DS Bot endpoint or ds-bot-token.txt');
  process.exit(2);
}

const TERMINAL = new Set(['completed', 'failed', 'stopped']);
const TERMINAL_EVENTS = new Set(['run.completed', 'run.failed', 'run.stopped']);
const headers = { Authorization: `Bearer ${token}` };

async function apiGet(route) {
  const res = await fetch(`${baseUrl}${route}`, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function waitGroupIdle(groupId, maxWaitMs = 25000) {
  if (!groupId) return;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const msg = await apiGet(`/v1/groups/${encodeURIComponent(groupId)}/messages?limit=1`);
      if (msg.running !== true && !msg.speaking) return;
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function waitViaSse(deadlineMs) {
  let lastEventId = '';
  let lastSummary = '';

  while (Date.now() < deadlineMs) {
    const run = await apiGet(`/v1/runs/${encodeURIComponent(runId)}`);
    if (TERMINAL.has(run.status)) {
      await waitGroupIdle(run.target?.id);
      return { status: run.status, groupId: run.target?.id, summary: lastSummary || run.output?.text || '' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, deadlineMs - Date.now()));
    try {
      const res = await fetch(`${baseUrl}/v1/runs/${encodeURIComponent(runId)}/events`, {
        headers: {
          ...headers,
          Accept: 'text/event-stream',
          ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
        },
        signal: controller.signal,
      });
      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let hitTerminal = false;
        while (!hitTerminal) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.search(/\r?\n\r?\n/)) !== -1) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
            let ev = 'message';
            let dataStr = '';
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith('id:')) lastEventId = line.slice(3).trim();
              else if (line.startsWith('event:')) ev = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).replace(/^ /, '');
            }
            if (ev === 'group.message' && dataStr) {
              try {
                const d = JSON.parse(dataStr);
                if (d?.message?.text) lastSummary = String(d.message.text).slice(0, 120);
              } catch {}
            }
            if (TERMINAL_EVENTS.has(ev)) {
              hitTerminal = true;
              break;
            }
          }
        }
      }
    } catch {
      // SSE 断开或超时后由外层重连或复查
    } finally {
      clearTimeout(timer);
    }

    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timeout waiting for ${runId} (${timeoutSec}s)`);
}

waitViaSse(Date.now() + timeoutSec * 1000)
  .then((res) => {
    console.log('[dsh-wait] DONE:', JSON.stringify(res));
    process.exit(0);
  })
  .catch((err) => {
    console.error('[dsh-wait] ERR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
