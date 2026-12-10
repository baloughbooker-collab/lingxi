/**
 * 零 Token 群/Bot 新消息守望器：本地回环监听 DS Bot 群消息与指定 Bot 历史，
 * 平时消耗 0 LLM Token；仅当出现新消息且当前说话轮次静止时输出摘要并 exit(0)，自动唤醒总控。
 *
 * 用法：
 *   node scripts/dsh-watch-group.mjs [--group=灵犀AGI开发组] [--bots=灵犀主程,灵犀质检] [--interval=3000] [--timeout=3600]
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

function parseArg(prefix, fallback) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const groupNameOrId = parseArg('--group=', '灵犀AGI开发组');
const botNamesRaw = parseArg('--bots=', '灵犀主程,灵犀质检');
const intervalMs = Math.max(1000, Number(parseArg('--interval=', '3000')) || 3000);
const timeoutSec = Math.max(5, Number(parseArg('--timeout=', '3600')) || 3600);
const dryBaseline = process.argv.includes('--dry-baseline');

const baseUrl = discoverEndpoint();
const token = resolveToken();
if (!baseUrl || !token) {
  console.error('[dsh-watch] Missing DS Bot endpoint or ds-bot-token.txt');
  process.exit(2);
}

const headers = { Authorization: `Bearer ${token}` };

async function apiGet(route) {
  const res = await fetch(`${baseUrl}${route}`, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${route}`);
  return res.json();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function resolveTargets() {
  const [groupsRes, botsRes] = await Promise.all([apiGet('/v1/groups'), apiGet('/v1/bots')]);
  const groups = groupsRes.groups ?? [];
  const bots = botsRes.bots ?? [];

  const group = groups.find((g) => g.id === groupNameOrId || g.name === groupNameOrId) || null;
  const wantedBots = botNamesRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const botTargets = wantedBots
    .map((name) => bots.find((b) => b.id === name || b.name === name))
    .filter(Boolean);

  return { group, botTargets };
}

async function main() {
  const { group, botTargets } = await resolveTargets();
  if (!group && botTargets.length === 0) {
    console.error('[dsh-watch] No matching group or bots found');
    process.exit(2);
  }

  // 记录基线游标（不触发历史消息）
  const seenGroupIds = new Set();
  let baselineGroupTime = 0;
  if (group) {
    const gMsg = await apiGet(`/v1/groups/${encodeURIComponent(group.id)}/messages?limit=15`);
    for (const item of gMsg.items ?? []) {
      if (item.id) seenGroupIds.add(item.id);
      if (typeof item.time === 'number' && item.time > baselineGroupTime) {
        baselineGroupTime = item.time;
      }
    }
  }

  const botBaselineSeq = new Map();
  for (const bot of botTargets) {
    const bMsg = await apiGet(`/v1/bots/${encodeURIComponent(bot.id)}/messages?limit=10`);
    let maxSeq = 0;
    for (const item of bMsg.items ?? []) {
      if (typeof item.seq === 'number' && item.seq > maxSeq) maxSeq = item.seq;
    }
    botBaselineSeq.set(bot.id, maxSeq);
  }

  if (dryBaseline) {
    console.log(
      '[dsh-watch] BASELINE_OK:',
      JSON.stringify({
        group: group ? { id: group.id, name: group.name, seen: seenGroupIds.size } : null,
        bots: botTargets.map((b) => ({ id: b.id, name: b.name, seq: botBaselineSeq.get(b.id) ?? 0 })),
      }),
    );
    process.exit(0);
  }

  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    await sleep(intervalMs);

    const newGroupItems = [];
    let groupBusy = false;
    if (group) {
      try {
        const gMsg = await apiGet(`/v1/groups/${encodeURIComponent(group.id)}/messages?limit=10`);
        groupBusy = Boolean(gMsg.running || gMsg.speaking);
        for (const item of gMsg.items ?? []) {
          if (item.kind !== 'bot' && item.kind !== 'user') continue;
          if (item.id && seenGroupIds.has(item.id)) continue;
          if (typeof item.time === 'number' && item.time <= baselineGroupTime) continue;
          newGroupItems.push({
            id: item.id,
            name: item.name || item.kind,
            time: item.time,
            text: String(item.text || '').slice(0, 200),
          });
        }
      } catch {
        // 本地服务短暂重启时忽略单次失败
      }
    }

    const newBotItems = [];
    for (const bot of botTargets) {
      try {
        const bMsg = await apiGet(`/v1/bots/${encodeURIComponent(bot.id)}/messages?limit=8`);
        const baseSeq = botBaselineSeq.get(bot.id) ?? 0;
        for (const item of bMsg.items ?? []) {
          if (item.kind !== 'bot') continue;
          if (typeof item.seq === 'number' && item.seq <= baseSeq) continue;
          newBotItems.push({
            bot: bot.name,
            seq: item.seq,
            time: item.time,
            text: String(item.text || '').slice(0, 200),
          });
        }
      } catch {
        // 忽略单次失败
      }
    }

    if ((newGroupItems.length > 0 || newBotItems.length > 0) && !groupBusy) {
      // 等 1.2s 让同轮尾包落齐
      await sleep(1200);
      console.log(
        '[dsh-watch] NEW_MESSAGES:',
        JSON.stringify({
          event: 'new_messages',
          group: group ? group.name : null,
          groupItems: newGroupItems,
          botItems: newBotItems,
        }),
      );
      process.exit(0);
    }
  }

  console.log('[dsh-watch] IDLE_TIMEOUT:', JSON.stringify({ event: 'idle_timeout', timeoutSec }));
  process.exit(0);
}

main().catch((err) => {
  console.error('[dsh-watch] ERR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
