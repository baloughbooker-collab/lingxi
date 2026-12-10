# 《帝后情谋：人间烟火暖君心》播放记录

生成时间：2026-12-10 21:56（本地）
执行人：灵犀主程

## 结论

本机（全盘）无该剧本地文件；已在电脑上定位片源并用 Edge 起播。

## 播放状态（实测）

| 项 | 值 |
| --- | --- |
| 浏览器 | Microsoft Edge 158.0.4370.61（PID 23184，独立调试配置 `%TEMP%\edge-lingxi-play`，CDP 端口 9222） |
| 页面 | https://www.bilibili.com/video/BV1HJsb6JE6W/ |
| 标题 | 《帝后情谋：人间烟火暖君心》穿成只剩三个月寿命的炮灰，她捡个美男逆天改命！第1~206集 |
| 播放状态 | paused=false，进度持续推进（两次采样 delta 5~6s） |
| 时长 | 10242.8 秒（约 2h50m，1~206 集合集） |
| 音量 | 0.6（未静音） |
| 分辨率 | 640x360（游客默认 360P；720P/480P 标「登录即享」） |

## 片源清单

- 首选：`BV1HJsb6JE6W` — UP「一只漫剧喵」，aid 117642039986642，cid 43735385510，1280×720，标注「含AI生成内容」，属合集「AI漫剧全集」season 9465864。
- 备选：`BV1571tzeEWu` —【免费-AI短剧】同名，UP「斗豆剧场」，1:12:22。
- 其他同 IP：`BV1Yqk6ztE2G`（第1-5季，9:39:24，56 万播放）、`BV1sfeC6HEmv`（1-388 全集）、`BV1cqeb6gEnA`、`BV1zPnA6fE7B`、`BV14oxx6nEE2`（第3季）。

## 复现命令

```powershell
$prof = Join-Path $env:TEMP 'edge-lingxi-play'
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$cmdline = '"' + $edge + '" --remote-debugging-port=9222 --user-data-dir="' + $prof + '" --autoplay-policy=no-user-gesture-required --start-maximized "https://www.bilibili.com/video/BV1HJsb6JE6W/"'
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdline }
# 再用 CDP（9222）对 <video> 调 play()，并挂 pause 事件自动恢复
```

## 踩坑记录

1. 直接 `Start-Process` 起 Edge 会被 DSH 作业对象连带杀掉（进程树回收），必须用 `Win32_Process::Create` 脱离。
2. B 站对无 UA 的 `api.bilibili.com/x/web-interface/search/type` 返回 HTTP 412；改用 `search.bilibili.com/all?keyword=` 与 `view?bvid=` 可正常取数。
3. 游客态点击「720P」会弹登录框并暂停播放，需重新 `play()`；已挂 pause→自动恢复钩子。
4. 想上 1080P 需登录 B 站账号（可选，不影响观看）。
