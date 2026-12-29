# 回家一键复现成片指南（SeeInside · 01）

为了保持 Git 仓库轻量，**大体积的成片视频（`outputs/*.mp4`）和无损母带音频（`voice.wav` / `master.wav` / `draft.mp4`）不纳入 Git 管理**；但仓库完整保留了：

- 全套蓝图渲染引擎与质检脚本（`engine/`）
- 本期所有事实核查、逐秒分镜、物理仿真与拟音混音源码（`episodes/001-pin-tumbler-lock/`）
- 仅 **448 KB** 的 13 句旁白分句 MP3（`episodes/001-pin-tumbler-lock/04_audio/sentences/*.mp3`）
- 3:4 封面、36 格总览图、字幕与质检报告（`episodes/001-pin-tumbler-lock/outputs/`）

因此回到家后，**无需联网重新配音、不会出现音画漂移**，大约 **20～30 秒**就能离线把完全一模一样的 62.5 秒终版成片（1080×1920 · 30fps · BT.709 · -16.0 LUFS）在本地跑出来。

---

## 一、环境前提（macOS）

确认家里电脑已安装以下基础工具：

- **Node.js**（推荐 v20+）
- **FFmpeg / ffprobe**（`brew install ffmpeg`）
- **Python 3**，且安装 `numpy` 与 `pillow`（用于程序化金属拟音混音与硬指标质检）：
  ```bash
  python3 -m pip install numpy pillow
  ```
  > 注：如果只是复现当前成片，**不需要**装 `edge-tts`；只有改了台词想重新合成旁白时才需要 `python3 -m pip install edge-tts`。

---

## 二、回家 3 步一键出片

在终端进入 `SeeInside` 仓库目录，依次执行：

```bash
# 1. 拉取最新代码与分句音频
git pull origin main

# 2. 安装 @napi-rs/canvas 依赖（首次或 lockfile 变更时执行一次即可）
npm ci

# 3. 一键重建旁白母带、混音、渲染成片、自动质检并输出到 outputs/
npm run build:001
```

跑完后直接播放终版成片：

```bash
open episodes/001-pin-tumbler-lock/outputs/final.mp4
```

---

## 三、`npm run build:001` 内部执行了什么

如果你想单步调试，对应拆解命令如下：

```bash
# 1. 离线复用 sentences/*.mp3，重建 48kHz voice.wav + timestamps.json + subtitles.srt
node engine/audio/tts.mjs episodes/001-pin-tumbler-lock

# 2. 导出精确到帧的机械拟音事件时间点（05_render/events.json）
node episodes/001-pin-tumbler-lock/05_render/render.cjs events

# 3. 合成程序化金属拟音 + 低调氛围脉冲 + 旁白混音，二遍 loudnorm 锁定 -16.0 LUFS
python3 episodes/001-pin-tumbler-lock/05_render/mix.py

# 4. 多进程 Canvas 2D 渲染 1875 帧并封装 BT.709 成片（05_render/draft.mp4）+ 3:4 封面
node episodes/001-pin-tumbler-lock/05_render/render.cjs

# 5. 运行全项硬指标质检（分辨率/BT.709/PTS/响度/字幕/安全区图/36格总览）
python3 engine/checks/check_release.py episodes/001-pin-tumbler-lock
```

---

## 四、如果后续改了台词或充好了阿里百炼想重配音

默认执行 `node engine/audio/tts.mjs ...` 会优先复用已有的 `sentences/*.mp3`。如果你修改了 `03_storyboard.json` 或希望重新调用 TTS 合成（例如百炼充值后切回百炼音色），只需加上 `--force`：

```bash
node engine/audio/tts.mjs episodes/001-pin-tumbler-lock "+2%" "zh-CN-YunjianNeural" --force
npm run build:001
```
