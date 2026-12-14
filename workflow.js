'use strict';
/**
 * 工作流（图）模型 —— 前后端共用的单一事实源。
 *
 * 职责：
 *   1. 节点类型注册表（标题、端口、字段、贡献逻辑）
 *   2. 图 → 命令的编译器（输出驱动：从输出节点反向拉取）
 *   3. 图校验（错误锚定到具体节点）
 *
 * 前端只负责渲染与交互，编译一律走服务端，避免前后端两份规则漂移。
 * 节点体系对齐 ComfyUI：MODEL / CLIP / VAE / CONDITIONING / LATENT / IMAGE 六种核心类型，
 * 按 H3 扩展 VIDEO / AUDIO / MASK / UPSCALE / STRING。
 */

const { SAMPLERS, QUANT_PARTS } = require('./schema');

// ── Socket 类型 ──────────────────────────────────────────────────────
const SOCKETS = {
  MODEL: { color: '#f97316', label: '模型' },
  CLIP: { color: '#22d3ee', label: '文本编码' },
  VAE: { color: '#e879f9', label: 'VAE' },
  CONDITIONING: { color: '#facc15', label: '条件' },
  LATENT: { color: '#60a5fa', label: '潜空间' },
  IMAGE: { color: '#a78bfa', label: '图像' },
  VIDEO: { color: '#4ade80', label: '视频' },
  AUDIO: { color: '#f472b6', label: '音频' },
  MASK: { color: '#94a3b8', label: '蒙版' },
  UPSCALE: { color: '#fdba74', label: '放大器' },
  STRING: { color: '#e2e8f0', label: '文本' },
};

// ── 节点类型注册表 ───────────────────────────────────────────────────
// contribute(ctx, node, sock)：把本节点的参数写进编译上下文
// ins/outs：端口定义（type 决定连线颜色与兼容性）

const NODE_DEFS = {
  // ── 模型 ─────────────────────────────────────────────────────────
  CheckpointLoader: {
    title: '模型加载', cat: '模型', color: '#f97316',
    ins: [],
    outs: [{ id: 'model', type: 'MODEL' }],
    fields: [
      { key: 'checkpoint', label: '主模型 (DiT)', type: 'modelselect',
        help: '留空则使用预设默认模型。选项来自本机 models 目录，标注了图/视频/音频能力与量化格式' },
      { key: 'quant', label: '量化', type: 'quant', help: '按部件分别指定量化格式；留空用 checkpoint 自带' },
    ],
    contribute(ctx, node) {
      ctx.model.checkpoint = node.params.checkpoint || '';
      ctx.model.quants = node.params.quant || {};
    },
  },
  LoraLoader: {
    title: 'LoRA 加载', cat: '模型', color: '#f97316',
    ins: [{ id: 'model', type: 'MODEL' }],
    outs: [{ id: 'model', type: 'MODEL' }],
    fields: [
      { key: 'file', label: 'LoRA 文件', type: 'loraselect', help: '来自本机 models/loras' },
      { key: 'strength', label: '强度', type: 'number', min: 0, max: 2, step: 0.05, default: 1 },
      { key: 'mode', label: '模式', type: 'select', default: 'fold', options: [
        { value: 'fold', label: 'fold · 折叠（需 INT8/BF16 基座）' },
        { value: 'branch', label: 'branch · 分支（预量化权重必需）' },
        { value: 'ref', label: 'ref · 参考专用' },
      ], help: '多个 LoRA 节点可串联，顺序即叠加顺序' },
    ],
    contribute(ctx, node) {
      pull(node.id, 'model', ctx);              // 先拉上游，保证 LoRA 叠加顺序
      const f = node.params.file;
      if (f) ctx.model.loras.push({ file: f, strength: node.params.strength ?? 1, mode: node.params.mode || 'fold' });
    },
  },
  PresetLoader: {
    title: '预设加载', cat: '模型', color: '#f97316',
    ins: [],
    outs: [{ id: 'model', type: 'MODEL' }],
    fields: [
      { key: 'preset', label: '预设 (--preset)', type: 'presetselect',
        help: '来自 TELA_HOME/presets/*.txt。预设内的 checkpoint 会被显式的「模型加载」节点覆盖' },
    ],
    contribute(ctx, node) {
      ctx.model.preset = node.params.preset || '';
    },
  },
  UpscaleModelLoader: {
    title: '放大器加载', cat: '模型', color: '#fdba74',
    ins: [],
    outs: [{ id: 'upscaler', type: 'UPSCALE' }],
    fields: [
      { key: 'name', label: '放大器', type: 'upscalerselect',
        help: '本机 models 中的放大器权重，或 tela 内置的 relayvsr / seedvr2' },
      { key: 'scale', label: '倍数', type: 'number', min: 1, max: 8, step: 1, default: 2 },
      { key: 'quant', label: '量化', type: 'select', default: 'int8',
        options: [{ value: 'int8', label: 'int8 · 默认' }, { value: 'bf16', label: 'bf16 · 更高保真' }] },
      { key: 'detail', label: '细节强度', type: 'number', min: 0, max: 1, step: 0.01, default: 0 },
    ],
    contribute(ctx, node) {
      ctx.upscaler.name = node.params.name || 'off';
      ctx.upscaler.scale = node.params.scale || 2;
      ctx.upscaler.quant = node.params.quant || 'int8';
      ctx.upscaler.detail = node.params.detail || 0;
    },
  },
  ModelSampling: {
    title: '模型采样配置', cat: '模型', color: '#f97316',
    ins: [{ id: 'model', type: 'MODEL' }],
    outs: [{ id: 'model', type: 'MODEL' }],
    fields: [
      { key: 'shift', label: 'Shift（视频/音频）', type: 'text', default: '12/3', placeholder: '12/3',
        help: '双时钟偏移；pi-H3 用 12/3，LightX2V 8 步 FL2VA 用 6/3' },
      { key: 'knots', label: 'Knots（sigma 阶梯）', type: 'text', placeholder: '1.0,0.97,...,0.0',
        help: '逗号分隔，必须以 0.0 结尾；会覆盖 shift 对视频调度的作用' },
    ],
    contribute(ctx, node) {
      pull(node.id, 'model', ctx);
      if (node.params.shift) ctx.model.shift = node.params.shift;
      if (node.params.knots) ctx.model.knots = node.params.knots;
    },
  },
  TextEncoderLoader: {
    title: '文本编码器', cat: '模型', color: '#22d3ee',
    ins: [],
    outs: [{ id: 'clip', type: 'CLIP' }],
    fields: [
      { key: 'textEncoder', label: '文本编码器', type: 'encoderselect',
        help: '本机 models 中的文本编码器。缺少标准 qwen3vl_32b 时选一个替代品' },
      { key: 'platoKey', label: 'Plato Key', type: 'platokeyselect',
        help: '配合小尺寸 Qwen3-VL（2B/4B/8B）编码器，把小模型投影到 H3 的 5120 维空间' },
    ],
    contribute(ctx, node) {
      ctx.clip.textEncoder = node.params.textEncoder || '';
      ctx.clip.platoKey = node.params.platoKey || '';
    },
  },
  VAELoader: {
    title: 'VAE 加载', cat: '模型', color: '#e879f9',
    ins: [],
    outs: [{ id: 'vae', type: 'VAE' }],
    fields: [
      { key: 'imageVae', label: '图像 VAE', type: 'vaeselect', default: 'auto',
        help: 'auto 优先 Ostris 回退官方；off 强制用 3D 视频 VAE。仅对 --frames 1 的静帧生效，3D 视频 VAE 由 checkpoint 固定' },
    ],
    contribute(ctx, node) {
      ctx.vae.imageVae = node.params.imageVae || 'auto';
    },
  },

  // ── 条件 ─────────────────────────────────────────────────────────
  CLIPTextEncode: {
    title: '提示词编码', cat: '条件', color: '#facc15',
    ins: [{ id: 'clip', type: 'CLIP' }],
    outs: [{ id: 'conditioning', type: 'CONDITIONING' }],
    fields: [
      { key: 'role', label: '角色', type: 'select', default: 'prompt',
        options: [{ value: 'prompt', label: '正向提示词' }, { value: 'negative', label: '反向提示词' }] },
      { key: 'text', label: '文本', type: 'textarea', default: '',
        placeholder: 'A barista pulling espresso in a sunlit Milan cafe',
        help: '正向提示词在 cfg > 1.0 时配反向提示词生效' },
    ],
    contribute(ctx, node, _fromPort, toPort) {
      pull(node.id, 'clip', ctx);
      const t = node.params.text || '';
      if (!t) return;
      if (toPort === 'negative') ctx.negative = t;
      else if (toPort === 'positive') ctx.positive = t;
      else if (node.params.role === 'negative') ctx.negative = t;
      else ctx.positive = t;
    },
  },

  // ── 采样 ─────────────────────────────────────────────────────────
  EmptyLatent: {
    title: '空潜空间', cat: '采样', color: '#60a5fa',
    ins: [],
    outs: [{ id: 'latent', type: 'LATENT' }],
    fields: [
      { key: 'width', label: '宽度', type: 'number', min: 64, max: 4096, step: 32, default: 736 },
      { key: 'height', label: '高度', type: 'number', min: 64, max: 4096, step: 32, default: 1280 },
      { key: 'megapixels', label: '像素量', type: 'text', placeholder: '0.92mp',
        help: '填 megapixels（如 0.92mp / 16mp）时覆盖宽高' },
      { key: 'frames', label: '帧数（时长）', type: 'number', min: 1, max: 1433, step: 1, default: 73,
        help: '视频需为 17k+5（22/39/73/124/192/209/243）；24fps 下 73 帧约 3 秒。图片填 1' },
    ],
    contribute(ctx, node) {
      ctx.latent.megapixels = node.params.megapixels || '';
      ctx.latent.width = node.params.width;
      ctx.latent.height = node.params.height;
      ctx.latent.frames = node.params.frames;
    },
  },
  VAEEncode: {
    title: 'VAE 编码', cat: '采样', color: '#60a5fa',
    ins: [{ id: 'image', type: 'IMAGE' }, { id: 'vae', type: 'VAE' }],
    outs: [{ id: 'latent', type: 'LATENT' }],
    fields: [
      { key: 'denoise', label: '重绘强度', type: 'number', min: 0, max: 1, step: 0.01, default: 1,
        help: '小于 1.0 时按蒙版重绘，仅保留部分原图信息' },
      { key: 'diffDiffusion', label: '差分扩散', type: 'select', default: 'auto',
        options: [{ value: 'auto', label: 'auto' }, { value: 'on', label: 'on' }, { value: 'off', label: 'off' }] },
    ],
    contribute(ctx, node) {
      pull(node.id, 'image', ctx, (src) => {
        if (src.params?.path) ctx.media.canvas = src.params.path;
      });
      pull(node.id, 'vae', ctx);
      ctx.latent.denoise = node.params.denoise ?? 1;
      ctx.latent.diffDiffusion = node.params.diffDiffusion || 'auto';
    },
  },
  KSampler: {
    title: '采样器', cat: '采样', color: '#60a5fa',
    ins: [
      { id: 'model', type: 'MODEL' },
      { id: 'positive', type: 'CONDITIONING' },
      { id: 'negative', type: 'CONDITIONING' },
      { id: 'latent', type: 'LATENT' },
      { id: 'ref_image', type: 'IMAGE', multi: true, optional: true },
      { id: 'ref_video', type: 'VIDEO', multi: true, optional: true },
      { id: 'ref_audio', type: 'AUDIO', multi: true, optional: true },
      { id: 'first_frame', type: 'IMAGE', optional: true },
      { id: 'last_frame', type: 'IMAGE', optional: true },
      { id: 'canvas', type: 'IMAGE', optional: true },
      { id: 'mask', type: 'MASK', optional: true },
      { id: 'source', type: 'IMAGE', optional: true, accepts: ['IMAGE', 'VIDEO'] },
      { id: 'upscaler', type: 'UPSCALE', optional: true },
      { id: 'controlnet', type: 'STRING', optional: true },
    ],
    outs: [{ id: 'latent', type: 'LATENT' }],
    fields: [
      { key: 'sampler', label: '采样器', type: 'samplerselect', default: 'lcm' },
      { key: 'steps', label: '步数', type: 'number', min: 1, max: 100, default: 0,
        help: '留空沿用调度长度；基础模型常用 25，蒸馏 LoRA 用 4~8' },
      { key: 'cfg', label: 'CFG', type: 'number', min: 0, max: 20, step: 0.1, default: 1,
        help: '大于 1.0 时启用反向提示词；窗口化渲染要求必须为 1.0' },
      { key: 'seed', label: '随机种子', type: 'number', min: -1, default: -1,
        help: '固定值可复现；-1 表示每次随机' },
    ],
    contribute(ctx, node) {
      pull(node.id, 'model', ctx);
      pull(node.id, 'positive', ctx);
      pull(node.id, 'negative', ctx);
      pull(node.id, 'latent', ctx);
      // 参考素材：多连接端口，按连线顺序决定 <Picture N> 编号
      pullMulti(node.id, 'ref_image', ctx, (src) => ctx.refs.push({ path: src.params.path, kind: 'image' }));
      pullMulti(node.id, 'ref_video', ctx, (src) => ctx.refs.push({ path: src.params.path, kind: 'video' }));
      pullMulti(node.id, 'ref_audio', ctx, (src) => ctx.refs.push({ path: src.params.path, kind: 'audio' }));
      pull(node.id, 'first_frame', ctx, (src) => { ctx.media.firstFrame = src.params.path; });
      pull(node.id, 'last_frame', ctx, (src) => { ctx.media.lastFrame = src.params.path; });
      pull(node.id, 'canvas', ctx, (src) => { ctx.media.canvas = src.params.path; });
      pull(node.id, 'mask', ctx, (src) => { ctx.media.mask = src.params.path; });
      pull(node.id, 'source', ctx, (src) => { ctx.media.source = src.params.path; });
      pull(node.id, 'upscaler', ctx);
      pull(node.id, 'controlnet', ctx);

      ctx.sampler.name = node.params.sampler || 'lcm';
      ctx.sampler.steps = node.params.steps || 0;
      ctx.sampler.cfg = node.params.cfg ?? 1;
      ctx.sampler.seed = node.params.seed ?? -1;
    },
  },
  LatentUpscaler: {
    title: '潜空间超分', cat: '采样', color: '#60a5fa',
    ins: [{ id: 'latent', type: 'LATENT' }, { id: 'upscaler', type: 'UPSCALE' }],
    outs: [{ id: 'latent', type: 'LATENT' }],
    fields: [],
    contribute(ctx, node) {
      pull(node.id, 'latent', ctx);
      pull(node.id, 'upscaler', ctx);
    },
  },

  // ── 素材 ─────────────────────────────────────────────────────────
  LoadImage: {
    title: '加载图像', cat: '素材', color: '#a78bfa',
    ins: [],
    outs: [{ id: 'image', type: 'IMAGE' }, { id: 'mask', type: 'MASK' }],
    fields: [
      { key: 'path', label: '图片', type: 'mediapick', kind: 'image',
        help: '从素材库 / 成片库选择，或直接填本地路径' },
    ],
    contribute() {},
  },
  LoadVideo: {
    title: '加载视频', cat: '素材', color: '#4ade80',
    ins: [],
    outs: [{ id: 'video', type: 'VIDEO' }],
    fields: [
      { key: 'path', label: '视频', type: 'mediapick', kind: 'video',
        help: '从素材库 / 成片库选择，或直接填本地路径' },
    ],
    contribute() {},
  },
  LoadAudio: {
    title: '加载音频', cat: '素材', color: '#f472b6',
    ins: [],
    outs: [{ id: 'audio', type: 'AUDIO' }],
    fields: [
      { key: 'path', label: '音频', type: 'mediapick', kind: 'audio',
        help: '从素材库选择，或直接填本地路径' },
      { key: 'window', label: '时间窗 (:start-end)', type: 'text', placeholder: '0.4s-2.8s' },
    ],
    contribute(ctx, node) {
      if (node.params.path) {
        ctx.audio.mode = 'custom';
        ctx.audio.path = node.params.path;
        ctx.audio.window = node.params.window || '';
      }
    },
  },
  ControlNetLoader: {
    title: 'ControlNet 加载', cat: '素材', color: '#a78bfa',
    ins: [],
    outs: [{ id: 'controlnet', type: 'STRING' }],
    fields: [
      { key: 'path', label: '权重路径', type: 'text', placeholder: 'model[:strength[:start[:end]]]' },
      { key: 'video', label: '控制图/视频 (--control)', type: 'mediapick', kind: 'video' },
    ],
    contribute(ctx, node) {
      if (node.params.path) ctx.controlnet.path = node.params.path;
      if (node.params.video) ctx.controlnet.video = node.params.video;
    },
  },

  // ── 输出 ─────────────────────────────────────────────────────────
  VAEDecode: {
    title: 'VAE 解码', cat: '输出', color: '#e879f9',
    ins: [{ id: 'latent', type: 'LATENT' }, { id: 'vae', type: 'VAE' }],
    outs: [{ id: 'image', type: 'IMAGE' }],
    fields: [],
    contribute(ctx, node) {
      pull(node.id, 'latent', ctx);
      pull(node.id, 'vae', ctx);
    },
  },
  SaveVideo: {
    title: '保存视频', cat: '输出', color: '#f472b6',
    ins: [{ id: 'image', type: 'IMAGE' }],
    outs: [],
    fields: [
      { key: 'name', label: '文件名 (-o)', type: 'text', placeholder: '留空自动命名' },
      { key: 'crf', label: 'CRF', type: 'number', min: 0, max: 51, default: 16 },
      { key: 'pixFmt', label: '像素格式', type: 'select', default: 'yuv420p',
        options: [{ value: 'yuv420p', label: 'yuv420p' }, { value: 'yuv444p', label: 'yuv444p' }] },
    ],
    contribute(ctx, node) {
      pull(node.id, 'image', ctx);
      ctx.output.name = node.params.name || '';
      ctx.output.crf = node.params.crf ?? 16;
      ctx.output.pixFmt = node.params.pixFmt || 'yuv420p';
    },
  },
  SaveImage: {
    title: '保存图像', cat: '输出', color: '#f472b6',
    ins: [{ id: 'image', type: 'IMAGE' }],
    outs: [],
    fields: [
      { key: 'name', label: '文件名 (-o)', type: 'text', placeholder: '留空自动命名' },
    ],
    contribute(ctx, node) {
      pull(node.id, 'image', ctx);
      ctx.output.name = node.params.name || '';
      ctx.output.ext = 'png';
    },
  },
  SaveLatent: {
    title: '保存潜空间', cat: '输出', color: '#60a5fa',
    ins: [{ id: 'latent', type: 'LATENT' }],
    outs: [],
    fields: [
      { key: 'name', label: '文件名', type: 'text', placeholder: 'out.safetensors' },
    ],
    contribute(ctx, node) {
      pull(node.id, 'latent', ctx);
      ctx.output.name = node.params.name || '';
      ctx.output.latent = true;
    },
  },
  Preview: {
    title: '预览', cat: '输出', color: '#fbbf24',
    ins: [{ id: 'image', type: 'IMAGE' }],
    outs: [],
    fields: [],
    contribute(ctx, node) {
      pull(node.id, 'image', ctx);
      ctx.output.preview = true;
    },
  },
};

const OUTPUT_NODES = new Set(['SaveVideo', 'SaveImage', 'SaveLatent', 'Preview']);

// ── 编译上下文 ──────────────────────────────────────────────────────
function newCtx() {
  return {
    model: { checkpoint: '', preset: '', quants: {}, loras: [], shift: '', knots: '' },
    clip: { textEncoder: '', platoKey: '' },
    vae: { imageVae: 'auto' },
    positive: '', negative: '',
    latent: { megapixels: '', width: 0, height: 0, frames: 0, denoise: 1, diffDiffusion: 'auto', keyframeUntil: 0 },
    sampler: { name: 'lcm', steps: 0, cfg: 1, seed: -1 },
    upscaler: { name: 'off', scale: 2, quant: 'int8', detail: 0 },
    controlnet: {},
    refs: [],
    media: {},
    audio: { mode: 'generate', path: '', window: '' },
    output: { name: '', crf: 16, pixFmt: 'yuv420p' },
    spark: true,
    remake: false,
  };
}

// ── 反向拉取（与 ComfyUI 的执行模型一致）────────────────────────────
// contribute() 定义在模块作用域，需要访问当前这次编译的解析器。
// compile() 是同步的，模块级单例不会跨编译串味。
let RESOLVER = { pull: () => null, pullMulti: () => null };

function pull(nodeId, socketId, ctx, onSource) {
  return RESOLVER.pull(nodeId, socketId, ctx, onSource);
}
function pullMulti(nodeId, socketId, ctx, onSource) {
  return RESOLVER.pullMulti(nodeId, socketId, ctx, onSource);
}

function makeResolver(graph) {
  const byId = new Map((graph.nodes || []).map((n) => [n.id, n]));
  const visited = new Set();
  const touched = new Set();

  function resolveSource(edge, ctx, onSource) {
    const src = byId.get(edge.from);
    if (!src) return null;
    if (src.mode === 2) return null; // 禁用（Mute）
    const def = NODE_DEFS[src.type];
    // 旁路（Bypass）：跳过本节点，沿同类型输入端口继续向上游拉取
    if (src.mode === 4) {
      const outPort = def?.outs?.find((p) => p.id === edge.fromPort);
      const passIn = outPort && def?.ins?.find((p) => p.type === outPort.type);
      if (passIn) return pull(src.id, passIn.id, ctx, onSource);
      return null;
    }
    touched.add(src.id);
    const key = src.id + '::' + edge.fromPort + '::' + (edge.toPort || '');
    if (visited.has(key)) {
      if (onSource) onSource(src, edge.fromPort);
      return src;
    }
    visited.add(key);
    if (def?.contribute) def.contribute(ctx, src, edge.fromPort, edge.toPort);
    if (onSource) onSource(src, edge.fromPort);
    return src;
  }

  /** 从消费端沿边找到供给端 */
  function pull(nodeId, socketId, ctx, onSource) {
    const edge = (graph.edges || []).find((e) => e.to === nodeId && e.toPort === socketId);
    if (!edge) return null;
    return resolveSource(edge, ctx, onSource);
  }

  /** 多连接端口：按连线顺序拉取，保证 <Picture N> 编号稳定 */
  function pullMulti(nodeId, socketId, ctx, onSource) {
    const edges = (graph.edges || [])
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.to === nodeId && e.toPort === socketId)
      .sort((a, b) => a.i - b.i);
    for (const { e } of edges) resolveSource(e, ctx, onSource);
  }

  return { pull, pullMulti, byId, touched };
}

// ── 预设展开 ────────────────────────────────────────────────────────
/**
 * 预设是 tela 的 CLI 概念（--preset name），常驻服务不认它。
 * 这里把预设展开成显式参数，使两种引擎模式行为一致。
 * 展开出来的值属于"默认值"，会被图里的显式节点覆盖。
 */
function expandPreset(keys) {
  const ctx = newCtx();
  if (!keys) return ctx;
  if (keys.checkpoint) ctx.model.checkpoint = keys.checkpoint;
  if (keys.lora) {
    const [file, strength] = String(keys.lora).split(':');
    ctx.model.loras.push({ file, strength: Number(strength) || 1, mode: 'fold' });
  }
  if (keys.knots) ctx.model.knots = keys.knots;
  if (keys.sampler) ctx.sampler.name = keys.sampler;
  if (keys.cfg) ctx.sampler.cfg = Number(keys.cfg);
  if (keys.shift) ctx.model.shift = keys.shift;
  if (keys.steps) ctx.sampler.steps = Number(keys.steps);
  if (keys.megapixels) ctx.latent.megapixels = keys.megapixels;
  if (keys.audio) ctx.audio.mode = keys.audio;
  if (keys.spark) ctx.spark = String(keys.spark) !== 'off';
  if (keys.remake) ctx.remake = String(keys.remake) !== 'off';
  if (keys['keyframe-until']) ctx.latent.keyframeUntil = Number(keys['keyframe-until']);
  return ctx;
}

/** 把编译上下文装配成 render form（常驻模式 /v1/videos 需要完整表单） */
function buildForm(ctx) {
  const f = {};
  const set = (k, v) => { if (v !== undefined && v !== null && v !== '') f[k] = v; };
  set('checkpoint', ctx.model.checkpoint);
  if (ctx.model.quants && Object.keys(ctx.model.quants).length) f.quants = { ...ctx.model.quants };
  set('textEncoder', ctx.clip.textEncoder);
  set('platoKey', ctx.clip.platoKey);
  if (ctx.vae.imageVae && ctx.vae.imageVae !== 'auto') f.imageVae = ctx.vae.imageVae;
  set('prompt', ctx.positive);
  set('promptNeg', ctx.negative);
  if (ctx.latent.megapixels) f.size = ctx.latent.megapixels;
  else if (ctx.latent.width && ctx.latent.height) f.size = `${ctx.latent.width}x${ctx.latent.height}`;
  if (ctx.latent.frames) f.frames = ctx.latent.frames;
  set('sampler', ctx.sampler.name);
  if (ctx.sampler.steps) f.steps = ctx.sampler.steps;
  if (ctx.sampler.cfg !== 1) f.cfg = ctx.sampler.cfg;
  set('seed', ctx.sampler.seed);
  set('shift', ctx.model.shift);
  set('knots', ctx.model.knots);
  if (ctx.refs.length) f.refs = ctx.refs.map((r) => ({ path: r.path, kind: r.kind }));
  set('firstFrame', ctx.media.firstFrame);
  set('lastFrame', ctx.media.lastFrame);
  set('canvas', ctx.media.canvas);
  set('mask', ctx.media.mask);
  set('source', ctx.media.source);
  if (ctx.latent.denoise < 1) f.denoise = ctx.latent.denoise;
  if (ctx.audio.mode === 'custom' && ctx.audio.path) {
    f.audio = 'custom';
    f.audioPath = ctx.audio.path;
    f.audioWindow = ctx.audio.window || '';
  } else if (ctx.audio.mode && ctx.audio.mode !== 'generate') {
    f.audio = ctx.audio.mode;
  }
  if (ctx.model.loras.length) {
    f.loras = ctx.model.loras.map((l) => ({
      file: l.file, strength: l.strength, mode: l.mode,
    }));
  }
  if (ctx.upscaler.name && ctx.upscaler.name !== 'off') {
    f.upscaler = ctx.upscaler.name;
    f.upscalerScale = ctx.upscaler.scale;
    f.upscalerQuant = ctx.upscaler.quant;
    if (ctx.upscaler.detail) f.upscalerDetail = ctx.upscaler.detail;
  }
  if (ctx.controlnet.path) f.controlnet = ctx.controlnet.path;
  if (ctx.controlnet.video) f.controlVideo = ctx.controlnet.video;
  if (ctx.controlnet.mask) f.controlMask = ctx.controlnet.mask;
  if (ctx.spark === false) f.spark = false;
  if (ctx.remake) f.remake = true;
  if (ctx.latent.keyframeUntil) f.keyframeUntil = ctx.latent.keyframeUntil;
  set('outputPath', ctx.output.name);
  if (ctx.output.crf !== 16) f.crf = ctx.output.crf;
  if (ctx.output.pixFmt && ctx.output.pixFmt !== 'yuv420p') f.pixFmt = ctx.output.pixFmt;
  if (ctx.output.ext) f.outputExt = '.' + ctx.output.ext;
  return f;
}

// ── 命令构建 ────────────────────────────────────────────────────────
function buildArgs(ctx) {  const a = [];
  const p = (flag, v) => { if (v !== undefined && v !== null && v !== '') a.push(flag, String(v)); };
  p('--checkpoint', ctx.model.checkpoint);
  for (const [part, type] of Object.entries(ctx.model.quants || {})) {
    if (type) a.push('--quant', `${part}=${type}`);
  }
  for (const l of ctx.model.loras) a.push('--lora', `${l.file}:${l.strength}:${l.mode}`);
  p('--text-encoder', ctx.clip.textEncoder);
  p('--plato-key', ctx.clip.platoKey);
  if (ctx.vae.imageVae && ctx.vae.imageVae !== 'auto') p('--image-vae', ctx.vae.imageVae);
  p('--prompt', ctx.positive);
  p('--prompt-neg', ctx.negative);
  if (ctx.latent.megapixels) p('--size', ctx.latent.megapixels);
  else if (ctx.latent.width && ctx.latent.height) p('--size', `${ctx.latent.width}x${ctx.latent.height}`);
  if (ctx.latent.frames) p('--frames', ctx.latent.frames);
  p('--sampler', ctx.sampler.name);
  if (ctx.sampler.steps) p('--steps', ctx.sampler.steps);
  if (ctx.sampler.cfg !== 1) p('--cfg', ctx.sampler.cfg);
  p('--seed', ctx.sampler.seed);
  if (ctx.model.shift) p('--shift', ctx.model.shift);
  if (ctx.model.knots) p('--knots', ctx.model.knots);
  for (const r of ctx.refs) a.push('--ref', r.path);
  p('--first-frame', ctx.media.firstFrame);
  p('--last-frame', ctx.media.lastFrame);
  p('--canvas', ctx.media.canvas);
  if (ctx.media.mask) p('--mask', ctx.media.mask);
  if (ctx.latent.denoise < 1) p('--denoise', ctx.latent.denoise);
  if (ctx.media.source) a.push('-i', ctx.media.source);
  if (ctx.upscaler.name && ctx.upscaler.name !== 'off') {
    a.push('--upscaler', `${ctx.upscaler.name}:x${ctx.upscaler.scale}:quant=${ctx.upscaler.quant}` +
      (ctx.upscaler.detail ? `:detail=${ctx.upscaler.detail}` : ''));
  }
  if (ctx.controlnet.path) p('--controlnet', ctx.controlnet.path);
  if (ctx.controlnet.video) p('--control', ctx.controlnet.video);
  if (ctx.spark === false) p('--spark', 'off');
  if (ctx.remake) p('--remake', 'on');
  if (ctx.latent.keyframeUntil) p('--keyframe-until', ctx.latent.keyframeUntil);
  if (ctx.audio.mode === 'custom' && ctx.audio.path) {
    p('--audio', ctx.audio.window ? `${ctx.audio.path}:${ctx.audio.window}` : ctx.audio.path);
  } else if (ctx.audio.mode && ctx.audio.mode !== 'generate') {
    p('--audio', ctx.audio.mode);
  }
  if (ctx.output.name) a.push('-o', ctx.output.name);
  if (ctx.output.crf !== 16) p('--crf', ctx.output.crf);
  if (ctx.output.pixFmt && ctx.output.pixFmt !== 'yuv420p') p('--pix-fmt', ctx.output.pixFmt);
  return a;
}

// ── 图格式归一化 ──────────────────────────────────────────────
/**
 * 兼容两种输入：
 *   A. 内部简写 { nodes:[{id,type,x,y,params}], edges:[{from,fromPort,to,toPort}] }
 *   B. ComfyUI workflow 格式 { nodes:[{id,type,pos:[x,y],params,inputs,outputs}],
 *                              links:[[id,origin_id,origin_slot,target_id,target_slot,type]] }
 * 存盘一律用 B（ComfyUI 风格），以便与 ComfyUI 生态互通。
 */
function normalizeGraph(graph) {
  const g = graph || {};
  const nodes = (Array.isArray(g.nodes) ? g.nodes : []).map((n) => ({
    id: String(n.id),
    type: n.type,
    x: Number.isFinite(n.x) ? n.x : (Array.isArray(n.pos) ? n.pos[0] : 0),
    y: Number.isFinite(n.y) ? n.y : (Array.isArray(n.pos) ? n.pos[1] : 0),
    mode: Number.isFinite(n.mode) ? n.mode : 0,
    params: n.params && typeof n.params === 'object' ? n.params : {},
  }));

  let edges = [];
  if (Array.isArray(g.edges) && g.edges.length) {
    edges = g.edges.map((e) => ({
      id: String(e.id || ''), from: String(e.from), fromPort: e.fromPort,
      to: String(e.to), toPort: e.toPort,
    }));
  } else if (Array.isArray(g.links)) {
    // ComfyUI：links 是元组 [id, origin_id, origin_slot, target_id, target_slot, type]
    for (const l of g.links) {
      if (!Array.isArray(l) || l.length < 6) continue;
      const [id, originId, originSlot, targetId, targetSlot, type] = l;
      const src = nodes.find((n) => n.id === String(originId));
      const dst = nodes.find((n) => n.id === String(targetId));
      const sp = src ? (NODE_DEFS[src.type]?.outs || [])[originSlot] : null;
      const tp = dst ? (NODE_DEFS[dst.type]?.ins || [])[targetSlot] : null;
      if (!sp || !tp) continue;
      edges.push({
        id: String(id), from: String(originId), fromPort: sp.id,
        to: String(targetId), toPort: tp.id, type,
      });
    }
  }
  return { nodes, edges };
}

// ── 编译入口 ────────────────────────────────────────────────────────
/**
 * @param {object} graph  { nodes:[{id,type,x,y,params}], edges:[{from,fromPort,to,toPort}] }
 * @param {object} opts   { engineMode }
 * @returns {{stages:Array, errors:Array, warnings:Array}}
 */
function compile(graph, opts = {}) {
  const errors = [];
  const warnings = [];
  const { nodes, edges } = normalizeGraph(graph);
  const { pull: _pull, pullMulti: _pullMulti, byId, touched } = makeResolver({ nodes, edges });
  RESOLVER = { pull: _pull, pullMulti: _pullMulti };

  // 悬空边校验
  for (const e of edges) {
    const src = byId.get(e.from);
    const dst = byId.get(e.to);
    if (!src || !dst) { errors.push({ nodeId: e.to || null, msg: '连线指向了已删除的节点' }); continue; }
    const outs = NODE_DEFS[src.type]?.outs || [];
    const ins = NODE_DEFS[dst.type]?.ins || [];
    if (!outs.some((p) => p.id === e.fromPort)) {
      errors.push({ nodeId: e.from, msg: `不存在的输出端口「${e.fromPort}」` });
    }
    if (!ins.some((p) => p.id === e.toPort)) {
      errors.push({ nodeId: e.to, msg: `不存在的输入端口「${e.toPort}」` });
    }
  }

  const outs = nodes.filter((n) => OUTPUT_NODES.has(n.type));
  if (!outs.length && nodes.length) {
    errors.push({ nodeId: null, msg: '没有输出节点，无法确定要生成什么' });
  }

  const stages = [];
  for (const out of outs) {
    const ctx = newCtx();

    // ── 第 1 遍：确定预设并展开成默认值 ──
    // 预设在 CLI 里是 --preset，但常驻服务不认它，因此统一展开成显式参数，
    // 保证两种引擎模式行为一致；图里的显式节点随后会覆盖预设值。
    const presetNode = nodes.find((n) => n.type === 'PresetLoader' && n.params?.preset);
    if (presetNode) {
      const keys = opts.presets?.[presetNode.params.preset];
      if (keys) {
        const seeded = expandPreset(keys);
        Object.assign(ctx.model, seeded.model);
        Object.assign(ctx.sampler, seeded.sampler);
        Object.assign(ctx.latent, seeded.latent);
        Object.assign(ctx.audio, seeded.audio);
        ctx.spark = seeded.spark;
        ctx.remake = seeded.remake;
        // 预设里出现未覆盖的键时如实提示，避免"以为生效了"
        const known = new Set(['checkpoint', 'lora', 'knots', 'spark', 'sampler', 'cfg',
          'shift', 'steps', 'remake', 'audio', 'megapixels', 'keyframe-until']);
        const unknown = Object.keys(keys).filter((k) => !known.has(k));
        if (unknown.length) {
          warnings.push({ nodeId: presetNode.id, msg: `预设中的 ${unknown.join('、')} 未被工作流支持，已忽略` });
        }
      } else {
        warnings.push({ nodeId: presetNode.id, msg: `未找到预设「${presetNode.params.preset}」，已忽略` });
      }
    }

    // ── 第 2 遍：沿图收集各节点的显式贡献 ──
    const def = NODE_DEFS[out.type];
    if (def?.contribute) def.contribute(ctx, out, null);

    // ── 校验（错误锚定到节点，必要时锚定到具体端口/字段）──
    if (!ctx.positive) errors.push({ nodeId: out.id, msg: '缺少正向提示词', port: 'positive' });
    if (ctx.latent.frames > 1 && ctx.sampler.cfg > 1) {
      errors.push({ nodeId: out.id, msg: '多帧渲染要求 CFG 必须为 1.0', field: 'cfg' });
    }
    if (ctx.media.mask && !ctx.media.canvas) {
      errors.push({ nodeId: out.id, msg: '提供蒙版时必须同时提供画布', port: 'mask' });
    }
    if (ctx.latent.denoise < 1 && !ctx.media.canvas) {
      errors.push({ nodeId: out.id, msg: '重绘强度小于 1.0 时必须提供画布', port: 'canvas' });
    }
    if (!ctx.model.checkpoint && !ctx.model.preset) {
      warnings.push({ nodeId: out.id, msg: '未指定模型，将使用 tela 的预设默认模型' });
    }
    if (ctx.refs.length && ctx.latent.frames === 1 && ctx.refs.some((r) => r.kind === 'video')) {
      errors.push({ nodeId: out.id, msg: '静帧（frames=1）不能使用参考视频', port: 'ref_video' });
    }

    const args = buildArgs(ctx);
    const form = buildForm(ctx);
    const nodeMap = { loading: [], encode: [], sampling: [], decode: [], output: [out.id] };
    for (const nid of touched) {
      const n = byId.get(nid);
      if (!n) continue;
      if (['CheckpointLoader', 'LoraLoader', 'PresetLoader', 'ModelSampling', 'TextEncoderLoader', 'VAELoader', 'UpscaleModelLoader'].includes(n.type)) {
        nodeMap.loading.push(nid);
      } else if (['CLIPTextEncode', 'VAEEncode', 'EmptyLatent', 'LoadImage', 'LoadVideo', 'LoadAudio', 'ControlNetLoader'].includes(n.type)) {
        nodeMap.encode.push(nid);
      } else if (['KSampler', 'LatentUpscaler'].includes(n.type)) {
        nodeMap.sampling.push(nid);
      } else if (n.type === 'VAEDecode') {
        nodeMap.decode.push(nid);
      }
    }
    touched.clear();
    stages.push({
      nodeId: out.id,
      type: out.type,
      label: def?.title || out.type,
      args,
      form,
      cmd: `tela render ${args.join(' ')}`,
      nodeMap,
      ctx,
    });
  }

  return { stages, errors, warnings };
}

// ── 序列化节点定义（供前端渲染）─────────────────────────────────────
function serializeDefs() {
  const defs = {};
  for (const [type, d] of Object.entries(NODE_DEFS)) {
    defs[type] = {
      type,
      title: d.title,
      cat: d.cat,
      color: d.color,
      ins: d.ins.map((p) => ({ ...p })),
      outs: d.outs.map((p) => ({ ...p })),
      fields: d.fields.map((f) => ({ ...f, options: f.options ? f.options.map((o) => ({ ...o })) : undefined })),
    };
  }
  // 把 schema 的选项列表解析进来，前端不必再单独取
  if (defs.KSampler) {
    const f = defs.KSampler.fields.find((x) => x.key === 'sampler');
    if (f) f.options = SAMPLERS.map((s) => ({ ...s }));
  }
  if (defs.CheckpointLoader) {
    const f = defs.CheckpointLoader.fields.find((x) => x.key === 'quant');
    if (f) f.parts = QUANT_PARTS;
  }
  return { sockets: SOCKETS, defs, outputNodes: Array.from(OUTPUT_NODES) };
}

module.exports = {
  SOCKETS,
  NODE_DEFS,
  OUTPUT_NODES,
  compile,
  buildArgs,
  buildForm,
  expandPreset,
  serializeDefs,
  normalizeGraph,
};
