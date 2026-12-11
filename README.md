![tela banner](https://github.com/sfumato-ai/tela/raw/main/docs/assets/tela-banner-dark.png)

# TelaUi

基于 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 的轻量级本地 Web 控制台。零第三方 Node.js 依赖，提供可视化参数配置、实时渲染监控、成片库与素材管理、RefMod 烘焙及模型量化工作流。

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
- **双引擎运行模式**：
  - **CLI 进程模式**：按任务调用 `tela.exe` 执行渲染。
  - **常驻服务模式（Resident Server）**：托管 `tela serve` 持久进程，复用已加载权重与 KV 前缀缓存，支持健康检查与显存释放。
- **实时监控主舞台**：基于 SSE 推送任务进度、阶段耗时（编码 / DiT / 解码）、显存/内存占用与硬件状态。
- **工具与资产管理**：
  - **成片库 / 素材库**：浏览、预览与拖拽上传参考图、引导视频与音频。
  - **RefMod 管理与烘焙**：查看现有 RefMod 与激活缩放，直接构建/烘焙自定义 RefMod。
  - **模型量化**：可视化配置并执行 `tela quantize`（`int4` / `nvfp4`）。
  - **状态持久化**：自动保存当前草稿（`.draft.json`）与任务历史（`.jobs.json`）。

---

## 快速开始

### 前置条件

1. **Node.js**（内置 `http` / `fs` / `node:test`，无需 `npm install`）。
2. 已安装可运行的 **`tela.exe`**（来自 [sfumato-ai/tela](https://github.com/sfumato-ai/tela)）以及对应的 MiniMax-H3 模型权重。
3. 系统 `PATH` 中包含 **`ffmpeg`**（`tela` 音视频封装与部分流程依赖）。

### Windows 一键启动

编辑 [`start.bat`](start.bat) 中的路径后双击运行（或直接在终端执行）：

```bat
start.bat
```

默认配置：
- `TELA_HOME=K:\tela`（程序会查找 `%TELA_HOME%\bin\tela.exe`）
- `COMFYUI_MODELS=K:\ComfyUi\ComfyUI\ComfyUI\models`
- `TELA_OUTPUT_DIR=%TELA_HOME%\output`
- 访问地址：`http://127.0.0.1:3000`

### 手动启动

```bash
node server.js
```

### 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `TELA_HOME` | `K:\tela` | `tela` 根目录，二进制默认位于 `<TELA_HOME>\bin\tela.exe` |
| `COMFYUI_MODELS` | 空 | 模型根目录（兼容 ComfyUI `models/` 目录结构） |
| `TELA_OUTPUT_DIR` | `<TELA_HOME>\output` | 生成成片输出目录 |
| `TELA_WEB_UPLOADS` | `<TELA_HOME>\uploads` | 上传参考素材保存目录 |
| `TELA_WEB_JOBS_FILE` | `./.jobs.json` | 任务历史记录文件 |
| `TELA_WEB_DRAFT_FILE` | `./.draft.json` | 表单草稿保存文件 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3000` | 监听端口 |
| `TELA_NO_BROWSER` | 未设置 | 设为任意值可禁止 `start.bat` 自动打开浏览器 |

---

## 项目结构

```text
.
├── server.js          # HTTP 服务、静态资源、API 路由与资产扫描
├── config.js          # 路径、端口与原子文件写入配置
├── schema.js          # 前后端共用的参数与场景 Schema
├── cmdbuilder.js      # 参数校验与 tela CLI 命令构建
├── jobs.js            # 任务队列、CLI/常驻服务调度与 SSE 广播
├── logparse.js        # tela stderr/HUD 日志结构化解析
├── start.bat          # Windows 启动脚本
├── public/            # 原生前端（index.html, app.js, studio-tools.js, style.css）
└── test/              # 单元测试（cmdbuilder.test.js, p0.test.js, p2.test.js）
```

---

## 测试

使用 Node.js 内置测试运行器执行测试：

```bash
node --test test/*.test.js
```

---

## 致谢与许可

- 核心推理引擎：[sfumato-ai/tela](https://github.com/sfumato-ai/tela)
- 本仓库仅包含 TelaUi Web 控制台代码，不包含模型权重或 `tela` 二进制文件。
