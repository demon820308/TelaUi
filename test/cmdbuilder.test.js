'use strict';
const assert = require('assert');
const {
  buildArgs,
  validate,
  buildRefmodArgs,
  validateRefmod,
  buildQuantizeArgs,
  validateQuantize,
  prettyArgs,
  loraSpec,
  refmodSpec,
  parseAudioWindowMs,
} = require('../cmdbuilder');

function hasErr(res, field, substr) {
  return res.errors.some((e) => (!field || e.field === field) && (!substr || e.msg.includes(substr)));
}
function hasWarn(res, field, substr) {
  return res.warnings.some((w) => (!field || w.field === field) && (!substr || w.msg.includes(substr)));
}

// 1. 基础 buildArgs 与 --seed -1 处理
{
  const { args, pretty } = buildArgs({
    prompt: 'a cat walking',
    seed: -1,
    frames: 73,
    size: '736x1280',
    audio: 'generate',
    outputPath: 'out.mp4',
  });
  assert.ok(args.includes('--seed') && args[args.indexOf('--seed') + 1] === '-1');
  assert.ok(pretty.includes('--seed -1'), 'prettyArgs 应保留负数值 -1');
  assert.ok(args.includes('-o') && args[args.indexOf('-o') + 1] === 'out.mp4');

  // 省略 -o 时支持 --name 模板
  const noOut = buildArgs({ prompt: 'a cat', nameTemplate: '%seed%_%prompt%' });
  assert.ok(!noOut.args.includes('-o'));
  assert.ok(noOut.args.includes('--name'));
}

// 2. --refmod 列表构建
{
  assert.strictEqual(refmodSpec({ name: 'dama' }), 'dama');
  assert.strictEqual(refmodSpec({ name: 'dama', strength: 0.8 }), 'dama:0.8');
  assert.strictEqual(refmodSpec({ name: 'dama', strength: 0.8, copies: 2 }), 'dama:0.8:2');
  assert.strictEqual(refmodSpec({ name: 'dama', copies: 3 }), 'dama:1:3');

  const { args } = buildArgs({
    prompt: 'test',
    refmods: [
      { name: 'hero', strength: 0.9, copies: 2 },
      { name: 'K:/models/refmods/style.safetensors', strength: 0.5 },
    ],
  });
  const idxs = args.reduce((acc, v, i) => (v === '--refmod' ? acc.concat(args[i + 1]) : acc), []);
  assert.deepStrictEqual(idxs, ['hero:0.9:2', 'K:/models/refmods/style.safetensors:0.5']);
}

// 3. --ref-tokens 子参数, --ref-mask, --ref-cache dna:<steps>, --ref :match/:max
{
  const { args } = buildArgs({
    prompt: 'test',
    refs: [{ path: 'a.png', kind: 'image', size: 'match', window: '0-1' }],
    refTokens: 'pcrg',
    refTokensDrop: 0.4,
    refTokensSigma: 0.85,
    refMask: 'keep.mp4',
    refCache: 'dna',
    refCacheSteps: 4,
  });
  assert.strictEqual(args[args.indexOf('--ref') + 1], 'a.png:match:w0-1');
  assert.strictEqual(args[args.indexOf('--ref-tokens') + 1], 'pcrg:0.4:0.85');
  assert.strictEqual(args[args.indexOf('--ref-mask') + 1], 'keep.mp4');
  assert.strictEqual(args[args.indexOf('--ref-cache') + 1], 'dna:4');
}

// 4. --audio 自定义路径与区间
{
  assert.deepStrictEqual(parseAudioWindowMs('0.4s-2.8s'), { start: 400, end: 2800 });
  assert.deepStrictEqual(parseAudioWindowMs('400ms-2800ms'), { start: 400, end: 2800 });
  assert.strictEqual(parseAudioWindowMs('3s-1s'), null);
  assert.strictEqual(parseAudioWindowMs('0.4-2.8'), null);

  const f1 = buildArgs({ prompt: 'test', audio: 'forced', audioWindow: '400ms-2800ms' });
  assert.strictEqual(f1.args[f1.args.indexOf('--audio') + 1], 'forced:400ms-2800ms');

  const f2 = buildArgs({ prompt: 'test', audio: 'custom', audioPath: 'K:/a.wav', audioWindow: '0.4s-2.8s' });
  assert.strictEqual(f2.args[f2.args.indexOf('--audio') + 1], 'K:/a.wav:0.4s-2.8s');
}

// 5. --upscaler 全量修饰符与自定义路径 + 新增 perf/output 参数
{
  const { args } = buildArgs({
    prompt: 'test',
    upscaler: '__custom__',
    upscalerPath: 'K:/up.safetensors',
    upscalerScale: 4,
    upscalerVae: 'relayvsr_flash_vae_x4_fp32.safetensors',
    upscalerQuant: 'bf16',
    upscalerDetail: 0.65,
    upscalerInterval: 2,
    upscalerColorFix: 'wavelet',
    upscalerBatch: 9,
    upscalerOverlap: 2,
    upscalerTile: 512,
    upscalerTileOverlap: 64,
    upscalerNoise: 0.1,
    upscalerSeed: 42,
    preloadCodecs: 'off',
    spillDir: 'K:/spill',
    previewScale: 1.5,
    captureHessians: 'K:/hess',
  });
  assert.strictEqual(
    args[args.indexOf('--upscaler') + 1],
    'K:/up.safetensors:x4:vae=relayvsr_flash_vae_x4_fp32.safetensors:quant=bf16:detail=0.65:interval=2:color-fix=wavelet:batch=9:overlap=2:tile=512:tile-overlap=64:noise=0.1:seed=42'
  );
  assert.strictEqual(args[args.indexOf('--preload-codecs') + 1], 'off');
  assert.strictEqual(args[args.indexOf('--spill-dir') + 1], 'K:/spill');
  assert.strictEqual(args[args.indexOf('--preview-scale') + 1], '1.5');
  assert.strictEqual(args[args.indexOf('--capture-hessians') + 1], 'K:/hess');
}

// 6. ControlNet 能力门控测试
{
  const base = { prompt: 'test', controlnet: 'cn.safetensors', controlVideo: 'edge.mp4' };
  const hiddenRes = buildArgs(base, { capabilities: { controlnet: false } });
  assert.ok(!hiddenRes.args.includes('--controlnet'), '未支持时不应输出 --controlnet');
  const shownRes = buildArgs(base, { capabilities: { controlnet: true } });
  assert.strictEqual(shownRes.args[shownRes.args.indexOf('--controlnet') + 1], 'cn.safetensors');
  assert.strictEqual(shownRes.args[shownRes.args.indexOf('--control-video') + 1], 'edge.mp4');
}

// 7. Incompatible Flags Matrix 校验矩阵
{
  // 窗口化 + keyframe-until > 0
  const vWinKf = validate({
    prompt: 'test', frames: 209, windowFrames: 141, firstFrame: 'a.png', keyframeUntil: 0.9,
  });
  assert.ok(hasErr(vWinKf, 'keyframeUntil', '窗口化'));

  // 窗口化 + ref-mask
  const vWinRm = validate({
    prompt: 'test', frames: 209, windowFrames: 141, refMask: 'm.mp4',
  });
  assert.ok(hasErr(vWinRm, 'refMask', '窗口化'));

  // firstFrame / lastFrame 与 pins 索引冲突
  const vPinFirst = validate({
    prompt: 'test', frames: 73,
    refs: [{ path: 'a.png', kind: 'image' }, { path: 'b.png', kind: 'image' }],
    firstFrame: 'f.png', pins: '0,none',
  });
  assert.ok(hasErr(vPinFirst, 'pins', '--first-frame'));

  const vPinLast = validate({
    prompt: 'test', frames: 73,
    refs: [{ path: 'a.png', kind: 'image' }],
    lastFrame: 'l.png', pins: '72',
  });
  assert.ok(hasErr(vPinLast, 'pins', '--last-frame'));

  const vPinMismatch = validate({
    prompt: 'test', frames: 73,
    refs: [{ path: 'a.png', kind: 'image' }, { path: 'b.png', kind: 'image' }],
    pins: '0',
  });
  assert.ok(hasErr(vPinMismatch, 'pins', '一致'));

  const vPinAllNone = validate({
    prompt: 'test', frames: 73,
    refs: [{ path: 'a.png', kind: 'image' }],
    pins: 'none',
  });
  assert.ok(hasErr(vPinAllNone, 'pins', 'none'));

  // steps 与 knots 互斥提示
  const vStepsKnots = validate({
    prompt: 'test', frames: 73, steps: 8, knots: '1.0,0.5,0.0',
  });
  assert.ok(hasWarn(vStepsKnots, 'knots', '互斥'));

  // 多视频 + refMask
  const vMultiRefMask = validate({
    prompt: 'test', frames: 73,
    refs: [{ path: 'v1.mp4', kind: 'video' }, { path: 'v2.mp4', kind: 'video' }],
    refMask: 'mask.mp4',
  });
  assert.ok(hasErr(vMultiRefMask, 'refMask', '多段参考视频'));

  // audioWindow 格式与约束
  const vAudioBad = validate({
    prompt: 'test', frames: 73, audio: 'forced',
    refs: [{ path: 'v1.mp4', kind: 'video' }],
    audioWindow: '3s-1s',
  });
  assert.ok(hasErr(vAudioBad, 'audioWindow'));

  // upscalerBatch 非 4k+1
  const vBatchBad = validate({
    prompt: 'test', frames: 73, upscaler: 'relayvsr', upscalerBatch: 6,
  });
  assert.ok(hasErr(vBatchBad, 'upscalerBatch', '4k+1'));

  // controlnet 互斥
  const vCnErr = validate({
    prompt: 'test', frames: 73, controlnet: 'cn.safetensors', remake: true,
  }, { capabilities: { controlnet: true } });
  assert.ok(hasErr(vCnErr, 'controlVideo'));
  assert.ok(hasErr(vCnErr, 'controlnet', '--remake'));

  const vCnUnsupported = validate({
    prompt: 'test', frames: 73, controlnet: 'cn.safetensors', controlVideo: 'v.mp4',
  }, { capabilities: { controlnet: false } });
  assert.ok(hasErr(vCnUnsupported, 'controlnet', '未探测到'));
}

// 8. P2: --refmod 边界 + --shots + tela refmod + tela quantize
{
  const vRmBad = validate({
    prompt: 'test',
    refmods: [{ name: 'dama', strength: 1.5, copies: 12 }],
  });
  assert.ok(hasErr(vRmBad, 'refmods', '[0, 1]'));
  assert.ok(hasErr(vRmBad, 'refmods', '1~10'));

  const vShotsRes = validate({
    engineMode: 'resident',
    shotsPath: 'K:/tela/uploads/storyboards/sb.json',
    shots: [{ prompt: 'shot 1' }],
  });
  assert.ok(hasErr(vShotsRes, 'shots', 'CLI'));

  const vShotsPrompt = validate({
    prompt: 'conflict',
    shotsPath: 'K:/sb.json',
    shots: [{ prompt: 'shot 1' }],
  });
  assert.ok(hasErr(vShotsPrompt, 'shots', '--prompt'));

  const shotsBuilt = buildArgs({
    shotsPath: 'K:/sb.json',
    shots: [{ prompt: 'shot 1' }],
    refmods: [{ name: 'dama', strength: 0.8 }],
  });
  assert.ok(shotsBuilt.args.includes('--shots'));
  assert.strictEqual(shotsBuilt.args[shotsBuilt.args.indexOf('--shots') + 1], '@K:/sb.json');
  assert.ok(!shotsBuilt.args.includes('--prompt'));

  // tela refmod
  const rmErr = validateRefmod({ refs: [], output: '' });
  assert.ok(hasErr(rmErr, 'refs'));
  assert.ok(hasErr(rmErr, 'output'));
  const rmWinErr = validateRefmod({ refs: [{ path: 'a.png', window: '0-1' }], output: 'dama' });
  assert.ok(hasErr(rmWinErr, 'refs', ':w'));
  const rmBuilt = buildRefmodArgs({
    refs: [{ path: 'face.png', size: '1mp' }],
    output: 'dama',
    name: 'Dama',
    concept: 'character',
    retention: 'fully_preserved',
    description: 'Young woman',
    dtype: 'bf16',
  });
  assert.deepStrictEqual(rmBuilt.args, [
    '--ref', 'face.png:1mp', '-o', 'dama', '--name', 'Dama',
    '--concept', 'character', '--description', 'Young woman',
    '--retention', 'fully_preserved', '--dtype', 'bf16',
  ]);

  // tela quantize
  const qErr = validateQuantize({
    in: 'qwen3vl_4b_bf16.safetensors',
    output: 'out.safetensors',
    format: 'nvfp4',
    loras: [{ file: 'foo.safetensors', strength: 1 }],
  });
  assert.ok(hasErr(qErr, 'loras', 'Qwen-VL'));
  assert.ok(hasWarn(qErr, 'actScales', 'NVFP4'));

  const qBuilt = buildQuantizeArgs({
    in: 'minimax_h3_fl2va_bf16.safetensors',
    output: 'out_nvfp4.safetensors',
    format: 'nvfp4',
    actScales: 'K:/tela/assets/h3-act-scales.safetensors',
    hadamard: '16',
    loras: [{ file: 'turbo.safetensors', strength: 0.8, mode: 'branch' }],
  });
  assert.ok(qBuilt.args.includes('--lora'));
  assert.strictEqual(qBuilt.args[qBuilt.args.indexOf('--lora') + 1], 'turbo.safetensors:0.8', 'quantize 折叠 LoRA 不带 :branch');
}

// 9. --quant 默认留空交给 tela 自适应 + 预量化模型拦截 dit=int8
{
  const autoBuilt = buildArgs({ prompt: 'test', quant: { dit: '', text: '' } });
  assert.ok(!autoBuilt.args.includes('--quant'), '全自动时不应强制传入 --quant dit=int8');

  const explicitBuilt = buildArgs({ prompt: 'test', quant: { dit: 'w4a8', text: 'auto' } });
  const qVals = explicitBuilt.args.reduce((acc, v, i) => (v === '--quant' ? acc.concat(explicitBuilt.args[i + 1]) : acc), []);
  assert.deepStrictEqual(qVals, ['dit=w4a8', 'text=auto']);

  const vInt4Bad = validate({
    prompt: 'test',
    checkpoint: 'minimax-h3-ref2va-int4.safetensors',
    quant: { dit: 'int8' },
  });
  assert.ok(hasErr(vInt4Bad, 'quant', '预量化'));

  const vInt4Auto = validate({
    prompt: 'test',
    checkpoint: 'minimax-h3-ref2va-int4.safetensors',
    quant: { dit: '' },
  });
  assert.ok(!hasErr(vInt4Auto, 'quant'));

  // LoRA 自动（none）在预量化权重下自动切为 :branch
  const int4Lora = buildArgs({
    prompt: 'test',
    checkpoint: 'minimax-h3-ref2va-int4.safetensors',
    loras: [{ file: 'pika.safetensors', strength: 1, mode: 'none' }],
  });
  assert.strictEqual(int4Lora.args[int4Lora.args.indexOf('--lora') + 1], 'pika.safetensors:1:branch');

  const bf16Lora = buildArgs({
    prompt: 'test',
    checkpoint: 'minimax-h3-bf16.safetensors',
    loras: [{ file: 'pika.safetensors', strength: 1, mode: 'none' }],
  });
  assert.strictEqual(bf16Lora.args[bf16Lora.args.indexOf('--lora') + 1], 'pika.safetensors:1');
  assert.strictEqual(
    bf16Lora.args[bf16Lora.args.indexOf('--knots') + 1],
    '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
    '自动采样方案下 Pika LoRA 应自动补全官方 6 步 sigma 表'
  );

  const pikaBuiltin = buildArgs({
    prompt: 'test',
    scheduleMode: 'builtin',
    loras: [{ file: 'pika.safetensors', strength: 1, mode: 'none' }],
  });
  assert.ok(!pikaBuiltin.args.includes('--knots'), '显式选 builtin 时不应强加 Pika knots');
}

console.log('ALL CMDBUILDER P1+P2 TESTS PASSED');
