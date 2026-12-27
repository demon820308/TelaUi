![tela banner](https://github.com/sfumato-ai/tela/raw/main/docs/assets/tela-banner-dark.png)

# TelaUi

基于 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 的轻量级本地 Web 控制台。零第三方 Node.js 依赖，提供可视化参数配置、实时渲染监控、成片库与素材管理、RefMod 烘焙及模型量化工作流。

> [!IMPORTANT]
> **🎨 配套创意画布接入：Muse-YoYo-Canvas**
>
> 将 TelaUi 的本地 **文生视频（`t2v`）/ 图生视频（`i2v`）/ 首尾帧 / 超分 / 静帧** 加速推理接入可视化节点画布工作流：
>
> [![直达 Muse-YoYo-Canvas 仓库](https://img.shields.io/badge/%F0%9F%91%89_%E7%9B%B4%E8%BE%BE_MUSE--YOYO--CANVAS_%E4%BB%93%E5%BA%93-DEMON820308%2FMUSE--YOYO--CANVAS-6366f1?style=for-the-badge&logo=github)](https://github.com/demon820308/Muse-YoYo-Canvas)
>
> **直达地址**：https://github.com/demon820308/Muse-YoYo-Canvas

![TelaUi 控制台界面](docs/screenshot.jpg)

---

## 什么是 `tela`？

[`sfumato-ai/tela`](https://github.com/sfumato-ai/tela) 是专为 **MiniMax-H3** 系列开源视频、音频与图像生成模型打造的纯 **C++20 / CUDA** 裸金属推理引擎：

- **单二进制、无 Python 图运行时开销**：摆脱传统重型推理框架，冷启动更快、显存占用更低。
- **低显存流式调度**：支持 Hugepage / 显存块流式传输，可在低至 6 GB 显存的消费级显卡到多卡/大显存专业卡上运行。
- **原生 CUDA / PTX 内核与加速**：支持 Blackwell `NVFP4` / `NVFP4A8`、`W4A8`、`INT8`、`INT4` 量化，内置 Spark 稀疏注意力、TeaCache、PiFlow / DWD 加速适配器与 Qwen3-VL 文本编码前缀缓存。
- **全媒体管线**：覆盖文生视频、图生视频、角色替换、首尾帧、多参考融合、高分辨率静态图（Ostris 2D Image VAE，最高 ~16MP）、局部重绘、视频超分及多镜头故事板。

> `tela` 本体的硬件要求与许可条款（NVIDIA GPU + CUDA 12.8+、`ffmpeg` 在 `PATH` 中、BUSL-1.1 协议等）以上游 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 仓库说明为准。

---

## TelaUi 功能特性

- **单一 Schema 驱动**：前后端共用 [`schema.js`](schema.js) 定义参数、条件显隐与默认值，[`cmdbuilder.js`](cmdbuilder.js) 负责参数校验与命令行构建。
- **9 大创作场景**：
  - `t2v` 文生视频 · `i2v` 图生视频 · `swap` 角色替换 · `keyframe` 首尾帧控制
  - `multiref` 多参考融合 · `still` 纯图片生成 · `upscale` 视频超分 · `inpaint` 局部重绘 · `storyboard` 多镜头故事板
- **三档推理运行模式**：
  - **实时预览（CLI HUD）**：按任务调用 `tela.exe` 并实时回传采样进度、阶段耗时与预览图。
  - **常驻推理（Resident Server）**：托管 `tela serve` 持久进程，复用已加载权重与 KV 前缀缓存，支持本地路径直通、SSE 实时进度与实时预览帧、多镜头故事板、按需加载（`--start-free`）、空闲卸载（`--idle-unload-seconds`）及显存释放（`/free`）。
  - **独立进程（Cold Start）**：每次生成启动独立进程执行渲染。
- **节点工作流与模板**：内置 [`workflow.js`](workflow.js) 图模型与编译器，支持工作流校验、编译、保存/加载，以及参数模板管理（`.templates.json`）。
- **环境检测与配置向导**：网页端「设置」弹窗支持自动探测 `tela` 目录、在线检查并一键安装官方 `tela`（自动校验 `SHA256SUMS.txt`），以及配置模型/输出/上传路径（保存至 `.tela-web.json`）。
- **实时监控主舞台**：基于 SSE 推送任务进度、阶段耗时（编码 / DiT / 解码）、显存/内存占用与硬件状态。
- **工具与资产管理**：
  - **成片库 / 素材库**：浏览、预览与拖拽上传参考图、引导视频与音频。
  - **RefMod 管理与烘焙**：查看现有 RefMod 与激活缩放，直接构建/烘焙自定义 RefMod。
  - **模型量化**：可视化配置并执行 `tela quantize`（`int4` / `nvfp4`）。
  - **无损解码与配方拉取**：支持 `tela decode` 多段隐空间无损拼接解码与 `tela pull` 官方模型配方拉取/校验。
  - **状态持久化**：自动保存当前草稿（`.draft.json`）与任务历史（`.jobs.json`）。

---

## 快速开始

### 前置条件

1. **Node.js**（内置 `http` / `fs` 等标准库，无需 `npm install`）。
2. 已安装可运行的 **`tela.exe`**（来自 [sfumato-ai/tela](https://github.com/sfumato-ai/tela)，也可在首次打开控制台后通过「设置」向导一键下载安装）以及对应的 MiniMax-H3 模型权重。
3. 系统 `PATH` 中包含 **`ffmpeg`**（`tela` 音视频封装与部分流程依赖）。

### Windows 一键启动

双击运行 [`start.bat`](start.bat)（或在终端执行）：

```bat
start.bat
```

启动后默认访问 `http://127.0.0.1:8189`。`tela` 与模型路径可在网页右上角「设置」中配置（持久化到 `.tela-web.json`），无需手动修改脚本。

### 手动启动

```bash
node server.js
```

### 环境变量

> 路径配置优先级：`网页设置 (.tela-web.json)` > `环境变量` > `自动默认探测`。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `TELA_HOME` | 自动探测 `./tela`、`~/.tela`、`K:\tela` | `tela` 根目录，二进制默认位于 `<TELA_HOME>\bin\tela.exe` |
| `COMFYUI_MODELS` | 空 | 模型根目录（兼容 ComfyUI `models/` 目录结构） |
| `TELA_OUTPUT_DIR` | `<TELA_HOME>\output` | 生成成片输出目录 |
| `TELA_WEB_UPLOADS` | `<TELA_HOME>\uploads` | 上传参考素材保存目录 |
| `TELA_WEB_CONFIG_FILE` | `./.tela-web.json` | 网页「设置」保存的本地路径配置文件 |
| `TELA_WEB_JOBS_FILE` | `./.jobs.json` | 任务历史记录文件 |
| `TELA_WEB_DRAFT_FILE` | `./.draft.json` | 表单草稿保存文件 |
| `TELA_WEB_TEMPLATES_FILE` | `./.templates.json` | 参数模板保存文件 |
| `TELA_WEB_WORKFLOWS_DIR` | `./.yoyo/workflows` | 保存的工作流文件目录 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `8189` | 监听端口 |
| `TELA_NO_BROWSER` | 未设置 | 设为任意值可禁止 `start.bat` 自动打开浏览器 |

---

## 项目结构

```text
.
├── server.js          # HTTP 服务、静态资源、API 路由与资产扫描
├── config.js          # 路径探测、端口与原子文件写入配置
├── schema.js          # 前后端共用的参数与场景 Schema
├── workflow.js        # 前后端共用的节点工作流图模型与编译器
├── cmdbuilder.js      # 参数校验与 tela CLI 命令构建
├── jobs.js            # 任务队列、CLI/常驻服务调度与 SSE 广播
├── logparse.js        # tela stderr/HUD 日志结构化解析
├── start.bat          # Windows 启动脚本
└── public/            # 原生前端（index.html, app.js, setup.js, studio-tools.js, style.css）
```

---

## 致谢与许可

- 核心推理引擎：[sfumato-ai/tela](https://github.com/sfumato-ai/tela)
- 配套画布接入：[demon820308/Muse-YoYo-Canvas](https://github.com/demon820308/Muse-YoYo-Canvas)
- 本仓库仅包含 TelaUi Web 控制台代码，不包含模型权重或 `tela` 二进制文件。
