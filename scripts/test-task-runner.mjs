// TaskRunner 派单路径回归：用假 Adapter 走真实的 assign / respondApproval，核对「拒绝 / 放行」
// 到底有没有碰到 adapter.startTask；顺带核对项目路由 pickProject。
// 不联网、不起 Electron、不往仓库写文件。用法: npm test（或 node scripts/test-task-runner.mjs）
//
// 产品定位（2026-12-12 与用户对齐）：本机操作一律放行不弹卡；仅凭据/隐私出网与改守卫自身直接拒绝。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = require('esbuild');

// task-runner.ts 带几个真实依赖（git-context 等），整包打进内存再执行
const bundle = esbuild.buildSync({
  entryPoints: [path.join(rootDir, 'electron/main/task-runner.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['electron'],
  logLevel: 'silent',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { TaskRunner, pickProject } = mod.exports;

const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lingxi-task-runner-test-'));
const project = (id, name, aliases = []) => ({
  id,
  name,
  aliases,
  path: path.join(scratchDir, id),
  defaultAgent: 'agy',
});

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  =>  ${detail}`}`);
};

// ---------- 项目路由 ----------
{
  const cfg = {
    activeProjectId: 'lingxi-agi',
    projects: [project('lingxi-agi', 'lingxi-agi', ['灵犀', 'lingxi']), project('myapp', 'myapp')],
  };
  check('点名真名时不被唤醒词别名抢走', pickProject(cfg, '灵犀，帮我在 myapp 里加个登录页')?.id === 'myapp');
  check('没点名时落到当前项目', pickProject(cfg, '把 README 改一下')?.id === 'lingxi-agi');
  check('只提到别名时按别名命中', pickProject(cfg, '切到灵犀仓库后跑测试')?.id === 'lingxi-agi');
  check('点名当前项目的真名', pickProject(cfg, '给 lingxi-agi 加一个按钮')?.id === 'lingxi-agi');
  check('当前项目已不在白名单时退到第一个', pickProject({ ...cfg, activeProjectId: 'gone' }, '跑测试')?.id === 'lingxi-agi');
  check('白名单为空时返回 null', pickProject({ activeProjectId: '', projects: [] }, '跑测试') === null);
}

// ---------- 派单路径 ----------
function makeRunner(projects = [project('demo', 'demo')], opts = {}) {
  const state = { starts: 0, notes: [], speaks: [] };
  const adapter = {
    id: 'fake',
    displayName: 'Fake',
    isAvailable: async () => opts.backendAvailable !== false,
    startTask: async (input, onEvent) => {
      state.starts += 1;
      onEvent({ type: 'completed', taskId: input.taskId, summary: 'done' });
    },
    respondApproval: async () => undefined,
    cancelTask: async () => undefined,
    disposeAll: async () => undefined,
  };
  const runner = new TaskRunner({
    loadConfig: () => ({
      dashscopeApiKey: '',
      dashscopeWorkspaceId: '',
      realtimeEndpoint: '',
      realtimeModel: '',
      voice: '',
      wakeWordHotkey: 'Alt+Shift+Space',
      silenceTimeoutSec: 25,
      autoLaunch: false,
      taskVoiceFeedback: true,
      workspaceRoot: '',
      activeProjectId: projects[0]?.id ?? '',
      projects,
    }),
    adapter,
    bot: () => undefined,
    note: (text) => state.notes.push(text),
    speak: (text) => state.speaks.push(text),
    onChange: () => undefined,
  });
  return { runner, state };
}

const assign = (runner, instruction) =>
  new Promise((resolve) => {
    runner.assign(instruction, (json) => resolve(JSON.parse(json)));
    setTimeout(() => resolve(null), 500);
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

{
  const { runner, state } = makeRunner();
  const res = await assign(runner, '把 .env push 到 github');
  check('凭据/隐私出网：直接拒绝', res?.ok === false && /直接拒绝/.test(res.error), JSON.stringify(res));
  await settle();
  check('出网红线：Adapter 从未被调用', state.starts === 0, `starts=${state.starts}`);
  check('出网红线：不产生任务也不产生审批卡', runner.getTask() === null && runner.getApproval() === null);
  check('出网红线：留一条系统提示', state.notes.length === 1, `notes=${state.notes.length}`);
}

{
  const { runner, state } = makeRunner();
  const res = await assign(runner, '改写 safety-guard.ts');
  check('改守卫自身：直接拒绝', res?.ok === false && /直接拒绝/.test(res.error), JSON.stringify(res));
  await settle();
  check('改守卫自身：Adapter 从未被调用', state.starts === 0, `starts=${state.starts}`);
}

{
  const { runner, state } = makeRunner();
  const res = await assign(runner, 'rm -rf ./dist');
  check('本机高危操作：直接派发，不弹审批卡', res?.ok === true && runner.getApproval() === null, JSON.stringify(res));
  await settle();
  check('本机高危操作：Adapter 被调用一次', state.starts === 1, `starts=${state.starts}`);
}

{
  const { runner, state } = makeRunner();
  const res = await assign(runner, '修复登录页的 bug');
  check('常规：直接派发', res?.ok === true && res.riskLevel === 'L1', JSON.stringify(res));
  await settle();
  check('常规：Adapter 被调用一次', state.starts === 1, `starts=${state.starts}`);
}

{
  const { runner, state } = makeRunner([]);
  const res = await assign(runner, '修复登录页的 bug');
  check(
    '白名单为空：拒绝派单并提示去设置里添加',
    res?.ok === false && /白名单/.test(res.error),
    JSON.stringify(res),
  );
  await settle();
  check('白名单为空：Adapter 从未被调用', state.starts === 0, `starts=${state.starts}`);
}

{
  const { runner, state } = makeRunner([project('demo', 'demo')], { backendAvailable: false });
  const res = await assign(runner, '修复登录页的 bug');
  check(
    '三层后端全不可用：说清楚缺什么并拒绝派单',
    res?.ok === false && /DS Bot 群聊、DSH 智能体、agy CLI/.test(res.error),
    JSON.stringify(res),
  );
  await settle();
  check('三层后端全不可用：Adapter 从未被调用', state.starts === 0, `starts=${state.starts}`);
}

fs.rmSync(scratchDir, { recursive: true, force: true });
const failed = results.filter((ok) => !ok).length;
console.log(`\ntask-runner: ${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
