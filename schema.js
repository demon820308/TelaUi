'use strict';
/**
 * tela 参数 schema —— 前后端共用的单一数据源。
 * 前端据此渲染表单，后端据此构建 CLI 命令，避免两处各写一份导致不一致。
 *
 * 字段说明：
 *   flag      对应的 CLI 参数名
 *   type      text | textarea | number | select | toggle | file | refs | loras | quants
 *   group     所属分组（见 GROUPS）
 *   default   默认值；undefined 表示不传该参数
 *   showIf    { key, in: [...] } 条件显示
 *   repeat    可重复传入
 *   noFlag    无值开关（如 --facefix），true 时只输出 flag
 */

const SAMPLERS = [
  { value: 'lcm', label: 'lcm · 0 历史（默认）' },
  { value: 'euler', label: 'euler · 0 历史' },
  { value: 'piflow', label: 'piflow · 0 历史' },
  { value: 'res_2s', label: 'res_2s · 2 阶 RK（2 NFE/步）' },
  { value: 'euler_ancestral', label: 'euler_ancestral · 0 历史' },
  { value: 'res_multistep', label: 'res_multistep · 1 步历史' },
  { value: 'dpmpp_2m', label: 'dpmpp_2m · 1 步历史' },
  { value: 'dpmpp_2m_sde', label: 'dpmpp_2m_sde · 1 步历史' },
  { value: 'er_sde', label: 'er_sde · 2 步历史' },
  { value: 'dpmpp_3m_sde', label: 'dpmpp_3m_sde · 2 步历史' },
];

const QUANT_PARTS = {
  dit: ['bf16', 'int8', 'w4a4', 'w4a8', 'nvfp4', 'nvfp4a8'],
  text: ['auto', 'int8', 'int4', 'w4a8', 'w4a16', 'nvfp4', 'nvfp4a8', 'bf16'],
  'vae-video-dec': ['int8', 'int8:bf16', 'int4', 'fp16'],
  'vae-video-enc': ['int8', 'fp16'],
  attn: ['fp4', 'fp8', 'int8'],
  'attn-dense': ['f16', 'fp4', 'fp8', 'int8'],
  'attn-sparse': ['fp4', 'fp8', 'int8'],
};

const REFMOD_CONCEPTS = [
  { value: 'character', label: 'character · 角色人物' },
  { value: 'object', label: 'object · 物体道具' },
  { value: 'style', label: 'style · 画面风格' },
  { value: 'scene', label: 'scene · 场景环境' },
  { value: 'motion', label: 'motion · 动作运动' },
  { value: 'audio', label: 'audio · 声音音色' },
];

const REFMOD_RETENTIONS = [
  { value: 'fully_preserved', label: 'fully_preserved · 完全保留' },
  { value: 'partially_preserved', label: 'partially_preserved · 部分保留' },
  { value: 'attribute_transfer', label: 'attribute_transfer · 属性迁移' },
  { value: 'weak_reference', label: 'weak_reference · 弱参考' },
];

const QUANTIZE_FORMATS = [
  { value: 'int4', label: 'int4 · W4A4 / INT4 压缩' },
  { value: 'nvfp4', label: 'nvfp4 · Blackwell NVFP4' },
];

const GROUPS = [
  { id: 'prompt', label: '提示词', open: true },
  { id: 'basic', label: '基础参数', open: true },
  { id: 'model', label: '模型与权重', open: true },
  { id: 'refs', label: '参考素材', open: true },
  { id: 'sampling', label: '采样与调度', open: false },
  { id: 'secondpass', label: '二次采样', open: false },
  { id: 'perf', label: '性能与显存', open: true },
  { id: 'lora', label: 'LoRA', open: false },
  { id: 'upscale', label: '超分', open: false },
  { id: 'inpaint', label: '局部重绘', open: false },
  { id: 'window', label: '长视频窗口', open: false },
  { id: 'refopt', label: '参考优化', open: false },
  { id: 'output', label: '输出编码', open: false },
  { id: 'extra', label: '附加参数', open: false },
];

const PARAMS = {
  // ── 提示词 ─────────────────────────────────────────
  prompt: {
    flag: '--prompt', type: 'textarea', group: 'prompt', required: true,
    label: '正向提示词',
    help: '可用 <Picture 1>、<Video 1>、<Audio 1> 引用参考素材，序号按添加顺序自动编号',
    placeholder: 'A barista pulling espresso in a sunlit Milan cafe, warm 35mm film look',
  },
  promptNeg: {
    flag: '--prompt-neg', type: 'textarea', group: 'prompt',
    label: '反向提示词', help: '仅在 cfg > 1.0 时生效',
    showIf: { key: 'cfg', notIn: ['1', '1.0', ''] },
  },

  // ── 基础参数 ───────────────────────────────────────
  input: {
    flag: '-i', type: 'file', group: 'basic', accept: 'image,video',
    label: '输入文件',
    help: '仅超分场景需要：待放大的视频或图片路径。留空表示不传 -i',
    placeholder: 'K:/tela/output/xxx.mp4',
    showIf: { key: 'scenario', in: ['upscale'] },
  },
  size: {
    flag: '--size', type: 'text', group: 'basic', default: '736x1280',
    label: '输出尺寸',
    help: 'WxH（宽高需为 32 的倍数）或像素数如 0.92mp、16mp',
    suggestions: ['512x288', '736x1280', '1280x704', '1024x1376', '0.92mp', '16mp'],
  },
  frames: {
    flag: '--frames', type: 'number', group: 'basic', default: 73, min: 1, max: 1433,
    label: '帧数',
    help: '视频需为 17k+5（22 / 39 / 73 / 124 / 192 / 209 / 243）；24fps 下 73 帧约 3 秒，192 帧约 8 秒。图片填 1',
    suggestions: [1, 22, 39, 73, 124, 192, 209, 243, 481],
  },
  seed: {
    flag: '--seed', type: 'number', group: 'basic', default: 0, min: -1,
    label: '种子', help: '默认每次随机；可切换为固定或每次递增 (+1)',
  },
  audio: {
    flag: '--audio', type: 'select', group: 'basic', default: 'generate',
    label: '音频',
    options: [
      { value: 'generate', label: '生成音频' },
      { value: 'forced', label: '沿用参考视频原声 (forced)' },
      { value: 'custom', label: '指定音频文件 (<path>)' },
      { value: 'none', label: '无音频' },
    ],
    help: 'forced 或指定音频文件支持 :start-end 时间窗；多条音频参考会自动切到 generate',
  },
  audioPath: {
    flag: '', type: 'file', accept: 'audio', group: 'basic',
    label: '音频文件',
    placeholder: '或输入/粘贴本地 .wav / .mp3 / .flac / .ogg 路径',
    help: '传入本地 .wav / .mp3 / .flac / .ogg 音轨路径',
    showIf: { key: 'audio', is: 'custom' },
  },
  audioWindow: {
    flag: '', type: 'text', group: 'basic',
    label: '音频时间窗 (:start-end)',
    placeholder: '0.4s-2.8s 或 400ms-2800ms',
    help: '仅 forced 或指定音频路径有效，需带显式 s 或 ms 单位且 0 <= start < end',
    showIf: { key: 'audio', in: ['forced', 'custom'] },
  },

  // ── 模型与权重 ─────────────────────────────────────
  checkpoint: {
    flag: '--checkpoint', type: 'modelselect', group: 'model',
    label: '主模型 (DiT)',
    help: '留空则使用预设默认模型。切换模型会重新加载约 20GB 权重',
  },
  textEncoder: {
    flag: '--text-encoder', type: 'encoderselect', group: 'model',
    label: '文本编码器',
    help: '本机缺少标准 qwen3vl_32b_minimax_h3_int8_convrot 时，需在此手动指定替代文件',
  },
  preset: {
    flag: '--preset', type: 'presetselect', group: 'model',
    label: '预设 (--preset)',
    options: [
      { value: '', label: '不使用预设（手动指定全部参数）' },
      { value: 'default', label: 'default · Singularity Ref2VA + Pika 6 步' },
      { value: 'anyflow2-ref2va', label: 'anyflow2-ref2va · 4 步 Ref2VA' },
      { value: 'anyflow2-t2va', label: 'anyflow2-t2va · 4 步文生视频' },
      { value: 'ideogram4.6', label: 'ideogram4.6 · Ideogram 4.6 静帧' },
      { value: 'viggle-remake', label: 'viggle-remake · Viggle Remake 流程' },
    ],
    help: '从 K:/tela/presets/*.txt 动态扫描；显式指定 checkpoint 时预设内模型会被覆盖',
  },
  imageVae: {
    flag: '--image-vae', type: 'vaeselect', group: 'model', default: 'auto',
    label: '图像 VAE (--image-vae)',
    options: [
      { value: 'auto', label: 'auto · 优先 Ostris，回退官方' },
      { value: 'off', label: 'off · 强制用 3D 视频 VAE' },
    ],
    help: '仅对 --frames 1 的静帧生效，可从本地 VAE 列表选择或保留 auto/off',
  },
  dwdAdapter: {
    flag: '--dwd-adapter', type: 'text', group: 'model',
    label: 'pi-H3 DWD 适配器',
    help: 'pi-H3 1.5 权重路径；启用后绕过 2.4B 视频 VAE，且要求 cfg = 1.0',
  },
  platoKey: {
    flag: '--plato-key', type: 'platokeyselect', group: 'model',
    label: 'Plato Key (--plato-key)',
    placeholder: '选择扫描到的 plato_keys 或输入路径',
    help: '配合小尺寸 Qwen3-VL（2B/4B/8B）编码器使用，把小模型投影到 H3 的 5120 维空间',
  },
  controlnet: {
    flag: '--controlnet', type: 'text', group: 'model',
    requiresCapability: 'controlnet',
    label: 'ControlNet 权重 (--controlnet)',
    placeholder: 'model[:strength[:start[:end]]]',
    help: '仅当本地 tela --help 支持 --controlnet 时可用',
  },
  controlVideo: {
    flag: '--control', type: 'file', group: 'model', accept: 'image,video',
    requiresCapability: 'controlnet',
    label: 'ControlNet 控制图/视频 (--control)',
    showIf: { key: 'controlnet', notEmpty: true },
  },
  dial: {
    flag: '--dial', type: 'text', group: 'model',
    label: 'Steering 向量 (--dial)',
    placeholder: 'none | <name|path>[:strength[:hold]]',
    help: '0.5.20 新增；裸名会从 dials/ 或 loras/dials/ 查找，:hold 可正交化其他 dial',
  },

  // ── 采样与调度 ─────────────────────────────────────
  sampler: {
    flag: '--sampler', type: 'select', group: 'sampling', default: 'lcm',
    label: '采样器', options: SAMPLERS,
    help: '带历史的采样器（res_multistep / dpmpp_* / er_sde）在窗口化渲染时只能用 pin 混合模式',
  },
  steps: {
    flag: '--steps', type: 'number', group: 'sampling', min: 1, max: 100,
    label: '步数', help: '留空则沿用调度长度。基础模型常用 25，蒸馏 LoRA 用 4~8',
  },
  cfg: {
    flag: '--cfg', type: 'number', group: 'sampling', default: 1.0, min: 0, max: 20, step: 0.1,
    label: 'CFG', help: '大于 1.0 时启用反向提示词；窗口化渲染要求必须为 1.0',
  },
  shift: {
    flag: '--shift', type: 'text', group: 'sampling', default: '12/3',
    label: 'Shift（视频/音频）',
    help: '双时钟偏移。默认与 pi-H3 用 12/3；LightX2V 8 步 FL2VA 用 6/3',
    suggestions: ['12/3', '6/3'],
  },
  knots: {
    flag: '--knots', type: 'text', group: 'sampling',
    label: 'Knots（自定义 sigma 阶梯）',
    help: '逗号分隔，必须以 0.0 结尾；会覆盖 --shift 对视频调度的作用',
  },
  guidance: {
    flag: '--guidance', type: 'text', group: 'sampling',
    requiresCapability: 'guidance',
    label: 'CFG 引导策略 (--guidance)',
    placeholder: 'linear / apg / zero-star / tcfg',
    suggestions: ['off', 'linear', 'zero-star', 'apg', 'tcfg', 'norm=1.0:post'],
    help: '0.5.21 新增；支持 off|linear|zero-star[:zero-init]|apg[:eta[:norm_thresh[:momentum]]]|tcfg|norm=<f>[:pre|:post]',
  },
  slg: {
    flag: '--slg', type: 'text', group: 'sampling',
    requiresCapability: 'slg',
    label: '跳层引导 (--slg)',
    placeholder: 'off 或 <blocks>[:scale=f][:range=a..b][:rescale=0..1]',
    help: '0.5.21 新增；Skip-Layer Guidance',
  },

  // ── 性能与显存 ─────────────────────────────────────
  vramBudget: {
    flag: '--vram-budget', type: 'select', group: 'perf', default: 'auto',
    label: '显存预算',
    options: [
      { value: 'auto', label: 'auto · 自动' },
      { value: '3gb', label: '3gb · 极低（约慢 18%）' },
      { value: '4gb', label: '4gb' },
      { value: '6gb', label: '6gb · 稳妥' },
      { value: '8gb', label: '8gb · 10GB 卡推荐' },
      { value: '12gb', label: '12gb' },
      { value: '16gb', label: '16gb' },
      { value: '24gb', label: '24gb' },
    ],
    help: '本机 RTX 3080 为 10GB：建议 8gb 起步，报错再降到 6gb；不要设 12gb（实测峰值 11.41GiB 会溢出）',
  },
  ramBudget: {
    flag: '--ram-budget', type: 'select', group: 'perf', default: '',
    label: '内存预算',
    options: [
      { value: '', label: 'auto · 自动（默认）' },
      { value: '12gb', label: '12gb · 低内存/积极溢写' },
      { value: '16gb', label: '16gb' },
      { value: '20gb', label: '20gb' },
      { value: '24gb', label: '24gb · 32G 内存推荐' },
      { value: '28gb', label: '28gb · 32G 激进（少保留）' },
      { value: '32gb', label: '32gb' },
      { value: '48gb', label: '48gb · 64G 内存推荐' },
      { value: '64gb', label: '64gb' },
    ],
    help: '主机 RAM 预算；默认 auto 会为系统保留约 12.5% 内存。32G 内存建议 24gb 或配合溢出暂存目录',
  },
  gpuLimit: {
    flag: '--gpu-limit', type: 'select', group: 'perf', default: '',
    label: 'GPU 占空比限制',
    options: [
      { value: '', label: 'auto · 不限制（默认）' },
      { value: '100', label: '100% · 全速' },
      { value: '80', label: '80% · 降温降噪' },
      { value: '60', label: '60% · 静音省电' },
      { value: 'off', label: 'off · 关闭限制' },
    ],
    help: '10~100（百分比）、off 或 auto。用于降低噪音或温度',
  },
  spark: {
    flag: '--spark', type: 'toggle', group: 'perf', default: true,
    label: 'Spark 稀疏注意力',
    help: '块稀疏注意力，单次可支持最长 651 帧；短片段会自动回退为 dense',
  },
  sparkTopk: {
    flag: '--spark-topk', type: 'number', group: 'perf', min: 0, max: 1, step: 0.01,
    label: 'Spark topk', help: '稀疏保留比例，如 0.15',
    showIf: { key: 'spark', is: true },
  },
  sparkWarmup: {
    flag: '--spark-warmup', type: 'number', group: 'perf', min: 0, max: 1, step: 0.01,
    label: 'Spark warmup', help: '前若干比例的步数使用 dense，如 0.12',
    showIf: { key: 'spark', is: true },
  },
  sparkReblockReuse: {
    flag: '--spark-reblock-reuse', type: 'select', group: 'perf', default: '',
    label: 'Spark 重分块复用',
    options: [
      { value: '', label: '默认' },
      { value: 'on', label: 'on' },
      { value: 'off', label: 'off' },
    ],
    showIf: { key: 'spark', is: true },
  },
  stepCache: {
    flag: '--step-cache', type: 'select', group: 'perf', default: 'off',
    label: '步缓存',
    options: [
      { value: 'off', label: 'off · 关闭' },
      { value: 'reuse', label: 'reuse · 复用上一批结果' },
      { value: 'tea', label: 'tea · TeaCache' },
      { value: 'taylor', label: 'taylor · 泰勒展开近似' },
      { value: 'reuse+tea', label: 'reuse+tea · 组合' },
      { value: 'reuse+taylor', label: 'reuse+taylor · 组合' },
      { value: 'liteca', label: 'liteca · LiteCa（10+ 步确定性 ODE 提速 1.7x）' },
    ],
    help: '复用相邻步的计算结果以加速；25 步 Euler 可用 tea (0.30) 或 liteca（零额外参数，仅确定性 ODE 采样器）',
  },
  stepCacheThresh: {
    flag: '--step-cache-thresh', type: 'number', group: 'perf', min: 0, max: 1, step: 0.01,
    label: '步缓存阈值', showIf: { key: 'stepCache', in: ['tea', 'taylor', 'reuse+tea', 'reuse+taylor'] },
  },
  spectral: {
    flag: '--spectral', type: 'select', group: 'perf', default: 'off',
    requiresCapability: 'spectral',
    label: 'Spectral Tracing (--spectral)',
    options: [
      { value: 'off', label: 'off · 关闭' },
      { value: 'on', label: 'on · 粗到精 DCT 加速' },
      { value: 'speed', label: 'speed · 连同参考图/视频一起粗步压缩（+0B 显存）' },
    ],
    help: 'v0.5.24+；仅限 lcm/euler/piflow/res_multistep/dpmpp_2m，且不能与窗口/重绘/配音/续写/ControlNet/Latent 超分同用',
  },
  spectralSpec: {
    flag: '', type: 'text', group: 'perf',
    requiresCapability: 'spectral',
    label: 'Spectral 自定义后缀',
    placeholder: '如 0.01 或 0.65@0,1.0@2',
    help: '可选：附加到 --spectral on|speed 后，格式 :<delta>[:<min_scale>] 或 :<schedule>',
    showIf: { key: 'spectral', in: ['on', 'speed'] },
  },
  cudaGraph: {
    flag: '--cuda-graph', type: 'select', group: 'perf', default: 'auto',
    label: 'CUDA Graph',
    options: [
      { value: 'off', label: 'off' },
      { value: 'on', label: 'on' },
      { value: 'auto', label: 'auto · ≤16384 token 时启用' },
    ],
    help: '静态形状捕获，与 eager 模式逐位一致',
  },
  swigluQuant: {
    flag: '--swiglu-quant', type: 'toggle', group: 'perf', default: true,
    label: 'SwiGLU 融合量化',
    help: '关闭后激活值以 BF16 写出再单独量化，肤质和颗粒更细腻，但会改变 INT8 数值且更慢',
  },
  qkvChunk: {
    flag: '--qkv-chunk', type: 'text', group: 'perf', default: 'auto',
    label: 'QKV 分块', help: 'auto / off / 64 的倍数',
  },
  preloadCodecs: {
    flag: '--preload-codecs', type: 'select', group: 'perf', default: 'off', emitDefault: true,
    label: '预加载编解码器 (--preload-codecs)',
    options: [
      { value: '', label: '默认' },
      { value: 'on', label: 'on · 常驻内存（低内存主机慎用）' },
      { value: 'off', label: 'off · 按需加载' },
    ],
  },
  spillDir: {
    flag: '--spill-dir', type: 'dir', group: 'perf',
    label: '溢出暂存目录 (--spill-dir)',
    placeholder: '例如 K:/tela/spill',
    help: '主机内存不足时将张量/阶段缓存暂存到指定 NVMe 目录',
  },
  captureHessians: {
    flag: '--capture-hessians', type: 'dir', group: 'perf',
    label: '采集 Hessian (--capture-hessians)',
    placeholder: '输出 Hessian 目录',
    help: '采集 DiT 层 Hessian 统计到目录，供 tela quantize --hessians 使用（仅单卡）',
  },
  refinerResidency: {
    flag: '--refiner-residency', type: 'select', group: 'perf', default: 'auto',
    requiresCapability: 'refinerResidency',
    label: 'Refiner 驻留 (--refiner-residency)',
    options: [
      { value: 'auto', label: 'auto · 默认' },
      { value: 'host', label: 'host · 驻留内存（约 1.5 GiB RAM，省显存）' },
    ],
    help: '0.5.21 新增（仅 H3）：设为 host 可节省显存',
  },
  device: {
    flag: '--device', type: 'number', group: 'perf', default: 0, min: 0, max: 15,
    label: 'GPU 序号',
  },

  // ── LoRA ──────────────────────────────────────────
  loras: {
    flag: '--lora', type: 'loras', group: 'lora', repeat: true,
    label: 'LoRA 列表',
    help: '格式 file[:强度[:fold|branch|ref]]。预量化 INT4/NVFP4 权重必须用 branch；fold 需要 INT8/BF16 基座',
  },
  refmods: {
    flag: '--refmod', type: 'refmods', group: 'refs', repeat: true,
    label: 'RefMod 预编码模块 (--refmod)',
    help: '格式 name|path[:strength[:copies]]。跳过参考 VAE 编码，直接注入预烘焙模块',
  },
  extends: {
    flag: '--extend', type: 'extends', group: 'refs', repeat: true,
    requiresCapability: 'extend',
    label: '视频/音频续写 (--extend)',
    help: '支持视频或无损 .safetensors 隐空间续写；格式 <path>[:<frames>][:at=<idx>][:head|:tail][:no-audio][:soft]',
  },

  // ── 二次采样（SelfLift / RefVSR / 停步导出）────────
  latentUpscaler: {
    flag: '--latent-upscaler', type: 'latentupscalerselect', group: 'secondpass',
    requiresCapability: 'latentUpscaler',
    label: 'Latent 放大权重 (--latent-upscaler)',
    placeholder: '如 minimax_h3_latent_upscaler_3d_conv_v2_fp16.safetensors',
    help: '从 latent_upscale_models/ 自动扫描；含 spatial_residual 的 TaoMate-RefVSR 权重会自动识别',
  },
  latentUpscalerSpec: {
    flag: '', type: 'text', group: 'secondpass',
    requiresCapability: 'latentUpscaler',
    label: 'Latent 放大修饰符',
    placeholder: '如 :4+2:size=1920x1088 或 :denoise=0.5:steps=2',
    help: ':<S1>+<S2>[:split=<sigma>] 为分段二采，:denoise=<d>[:steps=<n>] 为重绘二采，none:denoise=<d> 为同尺寸原地重绘；支持 :sampler=<name> 与 :spark-warmup=<0..1>',
    showIf: { key: 'latentUpscaler', notEmpty: true },
  },
  stopAfterStep: {
    flag: '--stop-after-step', type: 'number', group: 'secondpass', min: 1, max: 100, step: 1,
    requiresCapability: 'stopAfterStep',
    label: '停步导出 Latent (--stop-after-step)',
    placeholder: '如 4',
    help: '在第 k 步暂停并输出 latent.safetensors，确认后再用 --canvas + --resume-step 续跑',
  },
  stopPreview: {
    flag: '--stop-preview', type: 'toggle', group: 'secondpass',
    requiresCapability: 'stopAfterStep',
    label: '同时导出停步预览视频 (--stop-preview)',
    help: '自动生成同名 _preview.mp4，便于在主舞台确认构图后再送入二采',
    showIf: { key: 'stopAfterStep', notEmpty: true },
  },
  upscaler: {
    flag: '--upscaler', type: 'select', group: 'upscale', default: 'off',
    label: '放大器',
    options: [
      { value: 'off', label: 'off · 不放大' },
      { value: 'relayvsr', label: 'relayvsr · 默认 ×2' },
      { value: 'seedvr2', label: 'seedvr2 · 3B' },
      { value: 'seedvr2-7b', label: 'seedvr2-7b · 7B' },
      { value: '__custom__', label: '自定义放大器路径…' },
    ],
  },
  upscalerPath: {
    flag: '', type: 'text', group: 'upscale',
    label: '自定义放大器路径',
    placeholder: 'K:/path/to/upscaler.safetensors',
    showIf: { key: 'upscaler', is: '__custom__' },
  },
  upscalerScale: {
    flag: ':x', type: 'number', group: 'upscale', default: 2, min: 1, max: 8,
    label: '放大倍数', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerVae: {
    flag: ':vae', type: 'vaeselect', group: 'upscale',
    label: '超分 VAE (:vae=)',
    help: '可选指定放大阶段使用的 VAE 权重，从本地 models.vaes 下拉选择',
    showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerQuant: {
    flag: ':quant', type: 'select', group: 'upscale', default: 'auto',
    label: '放大器量化',
    options: [
      { value: 'auto', label: 'auto · 默认 (INT8-ConvRot)' },
      { value: 'int8', label: 'int8' },
      { value: 'bf16', label: 'bf16 · 更高保真' },
      { value: 'fp16', label: 'fp16' },
    ],
    showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerDetail: {
    flag: ':detail', type: 'number', group: 'upscale', min: 0, max: 1, step: 0.01,
    label: '细节强度 (:detail=)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerInterval: {
    flag: ':interval', type: 'number', group: 'upscale', min: 1, max: 100, step: 1,
    label: '间隔 (:interval=)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerColorFix: {
    flag: ':color-fix', type: 'select', group: 'upscale',
    label: '色彩校正 (:color-fix=)',
    options: [
      { value: '', label: '默认' },
      { value: 'lab', label: 'lab' },
      { value: 'wavelet', label: 'wavelet' },
      { value: 'adain', label: 'adain' },
      { value: 'off', label: 'off' },
    ],
    showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerBatch: {
    flag: ':batch', type: 'number', group: 'upscale', min: 1, max: 101, step: 4,
    label: '批帧数 (:batch=4k+1)', placeholder: '如 5 / 9 / 13',
    help: '必须满足 4k+1',
    showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerOverlap: {
    flag: ':overlap', type: 'number', group: 'upscale', min: 0, max: 64, step: 1,
    label: '批重叠 (:overlap=)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerTile: {
    flag: ':tile', type: 'number', group: 'upscale', min: 64, max: 4096, step: 16,
    label: '分块尺寸 (:tile=px)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerTileOverlap: {
    flag: ':tile-overlap', type: 'number', group: 'upscale', min: 0, max: 512, step: 8,
    label: '分块重叠 (:tile-overlap=px)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerNoise: {
    flag: ':noise', type: 'number', group: 'upscale', min: 0, max: 2, step: 0.01,
    label: '噪声 (:noise=)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },
  upscalerSeed: {
    flag: ':seed', type: 'number', group: 'upscale', min: -1, step: 1,
    label: '超分种子 (:seed=)', showIf: { key: 'upscaler', notIn: ['off', ''] },
  },

  // ── 局部重绘 ───────────────────────────────────────
  canvas: {
    flag: '--canvas', type: 'file', group: 'inpaint', accept: 'image,video',
    label: '画布', help: '局部重绘的底图/底视频、--resume-step 续跑的 .safetensors，或 RefVSR 直超底视频；denoise < 1.0 时必须提供',
  },
  resumeStep: {
    flag: '--resume-step', type: 'number', group: 'inpaint', min: 1, max: 100, step: 1,
    requiresCapability: 'resumeStep',
    label: '停步续跑步数 (--resume-step)',
    placeholder: '与导出时的 k 一致',
    help: '配合 --stop-after-step 导出的 .safetensors 画布无损续跑（不可设 --denoise < 1）',
    showIf: { key: 'canvas', notEmpty: true },
  },
  mask: {
    flag: '--mask', type: 'file', group: 'inpaint', accept: 'image,video',
    label: '蒙版', help: '读取 RGB 亮度（忽略 alpha）：白 = 重绘，黑 = 保留，灰 = 羽化过渡',
    showIf: { key: 'canvas', notEmpty: true },
  },
  maskFeather: {
    flag: ':feather', type: 'number', group: 'inpaint', min: 0, max: 200,
    label: '蒙版羽化（像素）', showIf: { key: 'mask', notEmpty: true },
  },
  maskGrow: {
    flag: ':grow', type: 'number', group: 'inpaint', min: -200, max: 200,
    label: '蒙版扩张（像素）', showIf: { key: 'mask', notEmpty: true },
  },
  maskInvert: {
    flag: ':invert', type: 'toggle', group: 'inpaint',
    label: '反转蒙版', showIf: { key: 'mask', notEmpty: true },
  },
  denoise: {
    flag: '--denoise', type: 'number', group: 'inpaint', default: 1.0, min: 0, max: 1, step: 0.01,
    label: '重绘强度', help: '小于 1.0 时必须提供画布',
    showIf: { key: 'canvas', notEmpty: true },
  },
  diffDiffusion: {
    flag: '--diff-diffusion', type: 'select', group: 'inpaint', default: 'auto',
    label: 'Differential Diffusion',
    options: [
      { value: 'auto', label: 'auto · 蒙版含灰度时自动启用' },
      { value: 'on', label: 'on' },
      { value: 'off', label: 'off' },
    ],
    showIf: { key: 'canvas', notEmpty: true },
  },
  facefix: {
    flag: '--facefix', type: 'toggle', group: 'inpaint',
    label: 'FaceFix 面部修复',
    help: '围绕蒙版包围盒裁切、高细节重绘后无缝贴回画布。需要画布和蒙版，且不能与 remake / 首尾帧 / pins 同用',
    showIf: { key: 'mask', notEmpty: true },
  },
  dubVideo: {
    flag: '--dub', type: 'file', group: 'inpaint', accept: 'video',
    requiresCapability: 'dub',
    label: '视频配音 (--dub)',
    help: '0.5.21 新增；传入目标视频进行配音/对口型',
  },

  // ── 长视频窗口 ─────────────────────────────────────
  windowFrames: {
    flag: '--window-frames', type: 'number', group: 'window', min: 0, max: 1433,
    label: '窗口帧数', help: '0 表示显存允许时单次渲染；长视频可设 141 之类',
  },
  windowOverlap: {
    flag: '--window-overlap', type: 'number', group: 'window', min: 0, max: 500,
    label: '窗口重叠帧数', help: '如 39',
    showIf: { key: 'windowFrames', notEmpty: true },
  },
  windowBlend: {
    flag: '--window-blend', type: 'select', group: 'window', default: 'auto',
    label: '重叠混合模式',
    options: [
      { value: 'auto', label: 'auto · 文生/图生用 pin，参考视频用 average' },
      { value: 'pin', label: 'pin · 固定首帧' },
      { value: 'pin:2', label: 'pin:2 · 固定前 2 帧' },
      { value: 'average', label: 'average · 线性平均' },
      { value: 'warmup', label: 'warmup · 预热后联合精修' },
      { value: 'warmup:2', label: 'warmup:2 · 预热 2 步' },
    ],
    help: 'average / warmup 不能与带历史的采样器同用；窗口化要求 cfg = 1.0',
    showIf: { key: 'windowFrames', notEmpty: true },
  },
  windowRope: {
    flag: '--window-rope', type: 'select', group: 'window', default: 'local',
    label: '窗口 RoPE',
    options: [
      { value: 'local', label: 'local' },
      { value: 'global', label: 'global' },
    ],
    showIf: { key: 'windowFrames', notEmpty: true },
  },
  prefixNoiseAug: {
    flag: '--prefix-noise-aug', type: 'number', group: 'window', min: 0, max: 0.5, step: 0.01,
    requiresCapability: 'prefixNoiseAug',
    label: '前缀噪声增强 (--prefix-noise-aug)',
    placeholder: '0.05 ~ 0.10',
    suggestions: [0, 0.05, 0.08, 0.1],
    help: 'v0.6.0+；为 --extend 与 --window-blend pin/warmup 的固定前缀帧注入非对称噪声，减轻接缝僵硬（不可与 --dub/--canvas/--mask/--facefix 同用）',
  },

  // ── 参考优化 ───────────────────────────────────────
  firstFrame: {
    flag: '--first-frame', type: 'file', group: 'refs', accept: 'image',
    label: '首帧关键帧',
    help: '对应第 0 帧，会按画布比例居中裁切；要求 frames ≥ 5。与 --first-frame 相同的文件传给尾帧可生成无缝循环',
  },
  lastFrame: {
    flag: '--last-frame', type: 'file', group: 'refs', accept: 'image',
    label: '尾帧关键帧',
    help: '对应最后一帧；要求 frames ≥ 5',
  },
  pins: {
    flag: '--pins', type: 'text', group: 'refs',
    label: 'Pins（把参考图钉为关键帧）',
    help: '每个 --ref 图片对应一项，指定输出帧序号；none 表示该图只作角色参考。例如 "none,0" 表示只钉第二张图到第 0 帧',
    placeholder: 'none,0',
  },
  keyframeUntil: {
    flag: '--keyframe-until', type: 'number', group: 'refs', min: 0, max: 1, step: 0.01,
    label: '关键帧保留阈值',
    help: '在 sigma 小于该值的步上丢弃钉住的关键帧。0 表示全程保留，0.9 表示保留前 4 步、释放后 2 步',
  },
  remake: {
    flag: '--remake', type: 'toggle', group: 'refs',
    label: 'Viggle Remake 流程',
    help: '纯文本 2fps 条件化；需要恰好 1 段引导视频、至少 1 张角色图、显式指定 checkpoint，且 frames ≥ 5',
  },
  refTokens: {
    flag: '--ref-tokens', type: 'select', group: 'refopt', default: 'full',
    label: '参考 token 裁剪',
    options: [
      { value: 'full', label: 'full · 保留全部' },
      { value: 'codec', label: 'codec · CodecOPSD（需配套 :ref LoRA）' },
      { value: 'pcrg', label: 'pcrg · 免训练' },
    ],
    help: '多参考视频时不能用 pcrg；窗口化时只能用 full',
  },
  refTokensDrop: {
    flag: ':drop', type: 'number', group: 'refopt', min: 0.01, max: 0.99, step: 0.05,
    label: '裁剪比例 (:drop)', placeholder: '0.5',
    help: 'codec[:drop] 或 pcrg[:drop[:sigma]] 的丢弃比例 (0, 1)',
    showIf: { key: 'refTokens', in: ['codec', 'pcrg'] },
  },
  refTokensSigma: {
    flag: ':sigma', type: 'number', group: 'refopt', min: 0, max: 1, step: 0.05,
    label: '生效阈值 (:sigma)', placeholder: '0.8',
    help: 'pcrg 启用的 sigma 阈值 [0, 1]',
    showIf: { key: 'refTokens', is: 'pcrg' },
  },
  refMask: {
    flag: '--ref-mask', type: 'text', group: 'refopt',
    label: '参考蒙版 (--ref-mask)',
    placeholder: 'off 或 蒙版文件路径',
    help: '参考视频空间保留蒙版（<path|off>）；多参考视频与窗口化渲染不可用',
  },
  refCache: {
    flag: '--ref-cache', type: 'select', group: 'refopt', default: 'auto',
    label: '参考 KV 缓存 (DnA)',
    options: [
      { value: 'off', label: 'off' },
      { value: 'auto', label: 'auto · 可复用 token ≥35% 时启用' },
      { value: 'dna', label: 'dna' },
    ],
    help: '窗口化渲染会自动禁用',
  },
  refCacheSteps: {
    flag: ':steps', type: 'number', group: 'refopt', min: 1, max: 100, step: 1,
    label: 'DnA 缓存步数 (dna:<steps>)', placeholder: '例如 4',
    help: '可选，传入后生成 --ref-cache dna:<steps>',
    showIf: { key: 'refCache', is: 'dna' },
  },
  refVlmDrop: {
    flag: '--ref-vlm-drop', type: 'toggle', group: 'refopt', default: true,
    label: 'VLM 侧参考裁剪', showIf: { key: 'refTokens', is: 'codec' },
  },

  // ── 输出编码 ───────────────────────────────────────
  outputPath: {
    flag: '-o', type: 'text', group: 'output',
    label: '输出文件名 (-o)',
    placeholder: '留空自动命名，如 scene_01.mp4',
    help: '填相对文件名自动落入输出目录；留空且未填 --name 时按时间戳生成',
  },
  crf: {
    flag: '--crf', type: 'number', group: 'output', default: 16, min: 0, max: 51,
    label: 'CRF', help: 'H.264 质量，0 为无损，越大体积越小',
  },
  pixFmt: {
    flag: '--pix-fmt', type: 'select', group: 'output', default: 'yuv420p',
    label: '像素格式',
    options: [
      { value: 'yuv420p', label: 'yuv420p · 兼容性最好' },
      { value: 'yuv444p', label: 'yuv444p · 色度无抽样' },
    ],
  },
  videoCodec: {
    flag: '--video-codec', type: 'select', group: 'output', default: 'libx264',
    requiresCapability: 'videoCodec',
    label: '视频编码器 (--video-codec)',
    options: [
      { value: 'libx264', label: 'libx264 · 默认（位精确）' },
      { value: 'h264_nvenc', label: 'h264_nvenc · NVENC 硬件编码' },
      { value: 'auto', label: 'auto · 优先 NVENC，失败回退 libx264' },
    ],
    help: 'v0.5.24+；h264_nvenc 推荐搭配 --video-preset p4（47.23 dB PSNR）',
  },
  videoPreset: {
    flag: '--video-preset', type: 'text', group: 'output',
    requiresCapability: 'videoCodec',
    label: '编码速度预设 (--video-preset)',
    placeholder: 'NVENC: p1..p7（推荐 p4）；x264: ultrafast..placebo',
    showIf: { key: 'videoCodec', in: ['libx264', 'h264_nvenc', 'auto'] },
  },
  previewMode: {
    flag: '', type: 'select', group: 'output', default: '',
    label: '实时预览模式 (--preview)',
    options: [
      { value: '', label: '默认（跟随运行模式：HUD=on，其它=off）' },
      { value: 'on', label: 'on · TAEH3 自动发现/下载 + 线性回退' },
      { value: 'linear', label: 'linear · 仅快速线性预览（不联网下载）' },
      { value: 'vae', label: 'vae · 强制 TAEH3 神经预览' },
      { value: 'off', label: 'off · 完全关闭预览' },
    ],
    help: 'v0.5.22+；选 linear 可避免在线自动下载 9.9MB taeh3_decoder_int8.safetensors',
  },
  previewScale: {
    flag: '--preview-scale', type: 'number', group: 'output', min: 0.5, max: 4, step: 0.25,
    label: '预览缩放 (--preview-scale)', placeholder: '1',
    help: '0.5 ~ 4.0（默认 1），缩放 CLI 实时预览与 Kitty 预览图',
  },
  nameTemplate: {
    flag: '--name', type: 'text', group: 'output',
    label: '文件名模板',
    help: '省略 -o 时生效。支持 %date:yyyy-MM-dd% %time:HHmmss% %counter% %prompt% %seed% %model% %w% %h% %frames% 等占位符',
    placeholder: '%date:yyyy-MM-dd%_%counter%_%prompt%_s%seed%',
  },
  overwrite: {
    flag: '', type: 'toggle', group: 'output', default: false,
    label: '覆盖同名文件 (TELA_OVERWRITE=1)',
    help: 'tela 默认不覆盖已存在的输出文件；开启后重跑同名 -o 将直接覆盖',
  },
  metadata: {
    flag: '--metadata', type: 'select', group: 'output', default: 'embed',
    requiresCapability: 'metadata',
    label: '元数据写入 (--metadata)',
    options: [
      { value: 'embed', label: 'embed · 内嵌（默认）' },
      { value: 'sidecar', label: 'sidecar · 同名 JSON' },
      { value: 'none', label: 'none · 不写入' },
    ],
  },
  offline: {
    flag: '--offline', type: 'toggle', group: 'output', default: false, noFlag: true,
    requiresCapability: 'offline',
    label: '离线模式 (--offline)',
    help: '0.5.21 新增；禁止联网拉取模型或资源',
  },

  // ── 附加 ──────────────────────────────────────────
  fromFile: {
    flag: '--from', type: 'file', group: 'extra', accept: 'image,video',
    requiresCapability: 'from',
    label: '复用参数文件 (--from)',
    help: '0.5.21 新增；从 .png / .json / .mp4 / .safetensors 恢复生成参数',
  },
  extraArgs: {
    flag: '', type: 'text', group: 'extra',
    label: '附加参数（原样追加）',
    help: '任何未在表单中覆盖的 tela 参数，直接写在这里，例如：--ref-mask keep.mp4 --keyframe-until 0.9',
    placeholder: '--ref-mask keep.mp4',
  },
};

/**
 * 场景模板：选定后自动带出推荐参数，并只显示相关分组。
 * defaults 会覆盖表单初始值；hide 里的分组不显示。
 */
const SCENARIOS = [
  {
    id: 't2v',
    label: '文生视频',
    desc: '纯文字生成视频，无需任何参考素材',
    hide: ['refs', 'inpaint'],
    defaults: {
      checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      size: '736x1280', frames: 73, audio: 'generate',
      sampler: 'lcm', cfg: 1.0, shift: '12/3', spark: true, vramBudget: 'auto',
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'fold' }],
    },
    presetCmd: '--checkpoint minimax_h3_fl2va_pruned_int8_convrot.safetensors --quant dit=int8 --quant text=int8 --vram-budget 8gb --size 736x1280 --frames 73 --audio generate',
  },
  {
    id: 'i2v',
    label: '图生视频',
    desc: '用一张起始图驱动生成视频',
    hide: ['inpaint'],
    defaults: {
      checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
      size: '736x1024', frames: 73, audio: 'generate',
      sampler: 'lcm', cfg: 1.0, spark: true, vramBudget: 'auto',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
    },
    requiresRefs: { min: 1, kinds: ['image'] },
    hint: '在提示词中用 <Picture 1> 引用上传的起始图',
  },
  {
    id: 'swap',
    label: '角色替换',
    desc: '把参考视频中的人物换成参考图里的角色，保留运镜与口型',
    hide: ['inpaint'],
    defaults: {
      checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
      size: '736x1280', frames: 73, audio: 'forced',
      sampler: 'lcm', cfg: 1.0, spark: true, vramBudget: 'auto',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
    },
    requiresRefs: { min: 2, kinds: ['image', 'video'] },
    hint: '先加角色图（<Picture 1>），再加引导视频（<Video 1>）；audio 设为 forced 可保留原声',
  },
  {
    id: 'keyframe',
    label: '首尾帧控制',
    desc: '指定开头和结尾关键帧，生成中间过渡',
    hide: ['refs', 'inpaint'],
    defaults: {
      checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      size: '736x1280', frames: 124, audio: 'generate',
      sampler: 'euler', cfg: 1.0, shift: '6/3', spark: true, vramBudget: 'auto',
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'fold' }],
    },
    hint: '首尾帧图片相同可生成无缝循环视频',
  },
  {
    id: 'multiref',
    label: '多参考融合',
    desc: '融合多个角色图与多段参考视频（最多 16 段）',
    hide: ['inpaint'],
    defaults: {
      checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
      size: '736x1024', frames: 73, audio: 'generate',
      sampler: 'lcm', cfg: 1.0, spark: true, vramBudget: 'auto',
      refTokens: 'full',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
    },
    requiresRefs: { min: 2, kinds: ['image', 'video'] },
    hint: '多段视频时 ref-tokens 只能用 full 或 codec，不能用 pcrg',
  },
  {
    id: 'still',
    label: '纯图片生成',
    desc: '生成静态图片，最高约 16MP',
    hide: ['refs', 'window', 'upscale'],
    defaults: {
      checkpoint: 'minimax_h3_image_pruned_int8_convrot.safetensors',
      size: '1024x1376', frames: 1, audio: 'none',
      sampler: 'lcm', cfg: 1.0, spark: true, vramBudget: 'auto',
      imageVae: 'auto',
    },
    hint: 'frames 必须为 1，且输出扩展名用 .png / .jpg / .webp',
  },
  {
    id: 'upscale',
    label: '视频超分',
    desc: '对已有视频做放大，不重新生成内容',
    hide: ['refs', 'prompt', 'sampling', 'lora', 'window', 'inpaint', 'refopt', 'model'],
    defaults: {
      upscaler: 'relayvsr', upscalerScale: 2, upscalerQuant: 'int8',
      vramBudget: 'auto', frames: 0, audio: 'none',
    },
    needsInput: true,
    hint: '需在「输入文件」中指定待放大的视频',
  },
  {
    id: 'inpaint',
    label: '局部重绘',
    desc: '在画布上按蒙版区域重新生成',
    hide: ['refs', 'window', 'upscale'],
    defaults: {
      checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
      size: '736x1280', frames: 73, audio: 'none',
      sampler: 'lcm', cfg: 1.0, spark: true, vramBudget: 'auto',
      denoise: 0.8, diffDiffusion: 'auto',
    },
    hint: '蒙版读取 RGB 亮度：白色区域会被重绘，黑色保留，灰色做羽化过渡',
  },
  {
    id: 'storyboard',
    label: '多镜头故事板',
    desc: '编排多个分镜，一条命令生成连续多镜头视频',
    hide: ['prompt', 'window', 'upscale', 'inpaint'],
    defaults: {
      checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      size: '736x1280', frames: 73, audio: 'generate',
      sampler: 'lcm', cfg: 1.0, shift: '12/3', spark: true, vramBudget: 'auto',
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'fold' }],
    },
    hint: '每个镜头单独写提示词与时长；勾选「承接上镜」可把上一镜头的尾帧接到下一镜头（v0.5.26+ 常驻模式也支持多镜头）',
  },
];

module.exports = {
  PARAMS,
  GROUPS,
  SCENARIOS,
  SAMPLERS,
  QUANT_PARTS,
  REFMOD_CONCEPTS,
  REFMOD_RETENTIONS,
  QUANTIZE_FORMATS,
};
