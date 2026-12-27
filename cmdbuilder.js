'use strict';
const { PARAMS, QUANT_PARTS } = require('./schema');

const BOOL_TRUE = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';

function isEmpty(v) {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

/** 数值比较：允许字符串形式 */
function num(v) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : NaN;
}

function isImageExt(p) {
  return /\.(png|jpe?g|webp)$/i.test(String(p || ''));
}

function isFlagToken(s) {
  return typeof s === 'string' && /^--[a-zA-Z]|^-[a-zA-Z]$/.test(s);
}

function parseAudioWindowMs(spec) {
  const m = /^(\d+(?:\.\d+)?)(ms|s)-(\d+(?:\.\d+)?)(ms|s)$/i.exec(String(spec || '').trim());
  if (!m) return null;
  const start = parseFloat(m[1]) * (m[2].toLowerCase() === 's' ? 1000 : 1);
  const end = parseFloat(m[3]) * (m[4].toLowerCase() === 's' ? 1000 : 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= end) return null;
  return { start, end };
}

/**
 * 校验参数组合。返回 { errors: [], warnings: [] }。
 * 依据 sfumato-ai/tela 0.5.19 原生校验与 Incompatible Flags Matrix。
 */
function validate(form, opts) {
  const errors = [];
  const warnings = [];
  const f = form || {};
  const caps = (opts && opts.capabilities) || {};

  const frames = num(f.frames);
  const isStill = frames === 1 || (f.outputExt && isImageExt(f.outputExt));
  const hasShots = (Array.isArray(f.shots) && f.shots.length > 0) || !isEmpty(f.shotsPath);
  const hasFrom = !isEmpty(f.fromFile);

  if (hasShots) {
    if (f.engineMode === 'resident' && caps.serveShots === false) {
      errors.push({ field: 'shots', msg: '当前 tela 版本常驻服务不支持 --shots 多镜头，请升级至 v0.5.26+ 或切换至 CLI 模式' });
    }
    if (!isEmpty(f.prompt)) {
      errors.push({ field: 'shots', msg: '--shots 多镜头故事板不能与 --prompt 同用' });
    }
    if (!isEmpty(f.input)) {
      errors.push({ field: 'shots', msg: '--shots 不能与 -i 输入文件同用' });
    }
    if (/--request\b/.test(String(f.extraArgs || ''))) {
      errors.push({ field: 'shots', msg: '--shots 不能与 --request 同用' });
    }
    if (Array.isArray(f.shots)) {
      f.shots.forEach((sh, idx) => {
        if (!sh || isEmpty(sh.prompt)) {
          errors.push({ field: 'shots', msg: `第 ${idx + 1} 个镜头缺少 prompt` });
        }
        if (sh && !isEmpty(sh.frames) && !isEmpty(sh.seconds)) {
          errors.push({ field: 'shots', msg: `第 ${idx + 1} 个镜头不能同时设置 frames 与 seconds` });
        }
      });
    }
  } else if (isEmpty(f.prompt) && f.scenario !== 'upscale' && !hasFrom) {
    errors.push({ field: 'prompt', msg: '提示词不能为空' });
  }

  // frames 建议 17k+5
  if (!Number.isNaN(frames) && frames > 1) {
    if ((frames - 5) % 17 !== 0) {
      const near = Math.max(5, Math.round((frames - 5) / 17) * 17 + 5);
      warnings.push({
        field: 'frames',
        msg: `视频帧数建议为 17k+5（如 22、39、73、124、209、243），当前 ${frames} 会被 tela 内部取整。最接近：${near}`,
      });
    }
  }

  // 图片 checkpoint + 多帧
  const ck = String(f.checkpoint || '');
  if (/image/i.test(ck) && !Number.isNaN(frames) && frames > 1) {
    errors.push({
      field: 'frames',
      msg: '图片专用模型没有时序与音频头，帧数必须为 1。请改用 --frames 1 并输出 .png/.jpg/.webp',
    });
  }

  const refs = Array.isArray(f.refs) ? f.refs : [];
  const imageRefs = refs.filter((r) => r && r.kind !== 'video' && r.kind !== 'audio');
  const videoRefs = refs.filter((r) => r && r.kind === 'video');
  const audioRefs = refs.filter((r) => r && r.kind === 'audio');
  const refmods = Array.isArray(f.refmods) ? f.refmods.filter((m) => m && !isEmpty(m.name)) : [];

  // frames=1 但带了视频类参考或关键帧
  if (isStill) {
    if (videoRefs.length > 0) errors.push({ field: 'refs', msg: '静帧（frames=1）不能使用参考视频；请改用多帧视频输出' });
    if (!isEmpty(f.firstFrame) || !isEmpty(f.lastFrame)) {
      errors.push({ field: 'frames', msg: '首尾帧关键帧需要多帧视频时间线（frames >= 5）' });
    }
  } else if (!Number.isNaN(frames) && frames > 0 && frames < 5) {
    if (!isEmpty(f.firstFrame) || !isEmpty(f.lastFrame)) {
      errors.push({ field: 'frames', msg: '首尾帧关键帧要求 frames >= 5' });
    }
  }

  // --pins 与首尾帧索引冲突及边界校验
  if (!isEmpty(f.pins)) {
    if (isStill || (!Number.isNaN(frames) && frames > 0 && frames < 5)) {
      errors.push({ field: 'pins', msg: '--pins 需要多帧视频生成（frames >= 5）' });
    } else {
      const tokens = String(f.pins).split(',').map((s) => s.trim()).filter((s) => s !== '');
      if (imageRefs.length > 0 && tokens.length !== imageRefs.length) {
        errors.push({ field: 'pins', msg: `--pins 项数（${tokens.length}）必须与参考图片数量（${imageRefs.length}）一致` });
      }
      const seenIdx = new Set();
      let pinnedCount = 0;
      for (const tok of tokens) {
        if (tok.toLowerCase() === 'none') continue;
        if (!/^\d+$/.test(tok)) {
          errors.push({ field: 'pins', msg: `--pins 项「${tok}」无效，需为非负整数或 none` });
          continue;
        }
        const idx = parseInt(tok, 10);
        pinnedCount++;
        if (!Number.isNaN(frames) && frames >= 5 && idx >= frames) {
          errors.push({ field: 'pins', msg: `--pins 帧索引 ${idx} 超出范围 [0, ${frames - 1}]` });
        }
        if (seenIdx.has(idx)) {
          errors.push({ field: 'pins', msg: `--pins 存在重复关键帧索引 ${idx}` });
        }
        seenIdx.add(idx);
        if (idx === 0 && !isEmpty(f.firstFrame)) {
          errors.push({ field: 'pins', msg: '--pins 索引 0 与首帧关键帧 --first-frame 冲突' });
        }
        if (!Number.isNaN(frames) && frames >= 5 && idx === frames - 1 && !isEmpty(f.lastFrame)) {
          errors.push({ field: 'pins', msg: `--pins 索引 ${idx} 与尾帧关键帧 --last-frame 冲突` });
        }
      }
      if (tokens.length > 0 && pinnedCount === 0) {
        errors.push({ field: 'pins', msg: '--pins 全部为 none（所有参考图都未固定），请直接留空不要传 --pins' });
      }
    }
  }

  // audio forced / custom / 时间窗约束
  if (f.audio === 'custom' && isEmpty(f.audioPath)) {
    errors.push({ field: 'audioPath', msg: '指定音频文件模式需要填写音频文件路径' });
  }
  if (!isEmpty(f.audioWindow)) {
    if (f.audio !== 'forced' && f.audio !== 'custom') {
      errors.push({ field: 'audioWindow', msg: '音频时间窗仅对 forced 或指定音频路径有效' });
    }
    if (isStill || (!Number.isNaN(frames) && frames > 0 && frames < 5)) {
      errors.push({ field: 'audioWindow', msg: '音频时间窗需要视频生成（frames >= 5）' });
    }
    if (!parseAudioWindowMs(f.audioWindow)) {
      errors.push({ field: 'audioWindow', msg: '音频时间窗格式需为 START-END 并带 s 或 ms 单位（如 0.4s-2.8s 或 400ms-2800ms），且 start < end' });
    }
  }
  if (f.audio === 'forced') {
    if (videoRefs.length === 0 && audioRefs.length === 0 && isEmpty(f.canvas)) {
      errors.push({ field: 'audio', msg: 'forced 需要恰好一条参考视频或音频作为原声来源；没有可用音轨，请改用 generate 或 none' });
    }
    if (audioRefs.length >= 2) {
      errors.push({ field: 'audio', msg: '多条独立音频参考时不能用 forced（没有单一音轨可沿用），请改用 generate' });
    }
    if (videoRefs.length >= 2) {
      errors.push({ field: 'audio', msg: '多段参考视频时不能用 forced，请改用 generate' });
    }
  }

  // facefix / canvas / mask 约束
  const isLatentCanvas = /\.safetensors$/i.test(String(f.canvas || '').trim());
  if (isLatentCanvas && (!isEmpty(f.mask) || BOOL_TRUE(f.facefix))) {
    errors.push({ field: 'canvas', msg: '隐空间画布 (.safetensors) 不能与 --mask 或 --facefix 同用' });
  }
  if (BOOL_TRUE(f.facefix)) {
    if (isEmpty(f.canvas) || isEmpty(f.mask)) {
      errors.push({ field: 'facefix', msg: 'FaceFix 需要同时提供画布和蒙版' });
    }
    if (BOOL_TRUE(f.remake) || !isEmpty(f.firstFrame) || !isEmpty(f.lastFrame) || !isEmpty(f.pins)) {
      errors.push({ field: 'facefix', msg: 'FaceFix 不能与 remake、首尾帧或 --pins 同用' });
    }
  }

  // denoise < 1 需要 canvas
  const denoise = num(f.denoise);
  if (!Number.isNaN(denoise) && denoise < 1 && isEmpty(f.canvas)) {
    errors.push({ field: 'denoise', msg: '重绘强度小于 1.0 时必须提供画布' });
  }
  if (!isEmpty(f.mask) && isEmpty(f.canvas)) {
    errors.push({ field: 'mask', msg: '蒙版需要配合画布使用' });
  }

  // steps 与 knots 互斥提示
  if (!isEmpty(f.steps) && !isEmpty(f.knots)) {
    warnings.push({ field: 'knots', msg: '--steps 与 --knots 互斥：tela 会以 --knots 为准并覆盖 --steps / --shift，建议只保留一项' });
  }

  // dwd-adapter 约束
  const preQuantizedCk = /int4|nvfp4/.test(String(f.checkpoint || '').toLowerCase());
  if (!isEmpty(f.dwdAdapter)) {
    if (preQuantizedCk) {
      errors.push({
        field: 'dwdAdapter',
        msg: 'pi-H3 / DWD 适配器包含 DiT 权重覆写，必须搭配 INT8 / BF16 基座使用，不支持 INT4 / NVFP4 预量化权重',
      });
    }
    if (!Number.isNaN(num(f.cfg)) && num(f.cfg) > 1.0) {
      errors.push({ field: 'dwdAdapter', msg: 'pi-H3 DWD 直接解码蒸馏后的终步隐状态，要求 cfg = 1.0' });
    }
    const wf = num(f.windowFrames);
    if (!Number.isNaN(wf) && wf > 0) {
      errors.push({ field: 'dwdAdapter', msg: 'DWD 适配器不支持窗口化渲染；请去掉窗口帧数，或改用 --lora 方式加载适配器' });
    }
  }

  // 窗口化约束
  const windowFrames = num(f.windowFrames);
  const windowed = !Number.isNaN(windowFrames) && windowFrames > 0;
  const hasRefMask = !isEmpty(f.refMask) && String(f.refMask).trim().toLowerCase() !== 'off';
  if (windowed) {
    if (!Number.isNaN(num(f.cfg)) && num(f.cfg) > 1.0) {
      errors.push({ field: 'cfg', msg: '窗口化渲染要求 cfg = 1.0（当前会被 tela 提前拒绝）' });
    }
    const ku = num(f.keyframeUntil);
    if (!Number.isNaN(ku) && ku > 0 && (!isEmpty(f.firstFrame) || !isEmpty(f.lastFrame) || !isEmpty(f.pins))) {
      errors.push({ field: 'keyframeUntil', msg: '窗口化渲染不支持 --keyframe-until > 0 与关键帧同用；请设为 0 或关闭窗口分窗' });
    }
    const blend = String(f.windowBlend || 'auto');
    const multistep = ['res_multistep', 'dpmpp_2m', 'dpmpp_2m_sde', 'er_sde', 'dpmpp_3m_sde'];
    if ((blend === 'average' || blend.startsWith('warmup')) && multistep.includes(String(f.sampler))) {
      errors.push({
        field: 'windowBlend',
        msg: `${blend} 混合会破坏多步采样器的历史状态；请改用 pin，或换用 0 历史采样器（lcm / euler / piflow / res_2s / euler_ancestral）`,
      });
    }
    if (['codec', 'pcrg'].includes(String(f.refTokens).split(':')[0])) {
      errors.push({ field: 'refTokens', msg: '窗口化渲染的参考视频只能用 ref-tokens full' });
    }
    if (hasRefMask) {
      errors.push({ field: 'refMask', msg: '窗口化渲染不支持 --ref-mask；请留空或设为 off' });
    }
    if (f.stepCache && f.stepCache !== 'off') {
      warnings.push({ field: 'stepCache', msg: '窗口化渲染会自动禁用步缓存（tela 会打印 windowed_cache_disable）' });
    }
    if (f.refCache && f.refCache !== 'off') {
      warnings.push({ field: 'refCache', msg: '窗口化渲染会自动禁用参考缓存' });
    }
  }

  // GAP-A：短阶梯配步缓存提示 & LiteCa 采样器检查
  if (f.stepCache && f.stepCache !== 'off') {
    const isLiteca = f.stepCache === 'liteca';
    let estSteps = null;
    if (!isEmpty(f.steps) && !Number.isNaN(num(f.steps))) {
      estSteps = num(f.steps);
    } else if (!isEmpty(f.knots)) {
      const pts = String(f.knots).split(',').map((s) => s.trim()).filter(Boolean);
      if (pts.length >= 2) estSteps = pts.length - 1;
    } else if (/default|anyflow2|viggle-remake/i.test(String(f.preset || ''))) {
      estSteps = 6;
    }
    if (isLiteca) {
      const smp = String(f.sampler || 'lcm');
      if (!['euler', 'dpmpp_2m', 'res_multistep', 'piflow'].includes(smp)) {
        warnings.push({ field: 'stepCache', msg: `LiteCa 仅对确定性 ODE 采样器（euler/dpmpp_2m/res_multistep/piflow）生效，当前 ${smp} 会被自动跳过` });
      } else if (estSteps !== null && estSteps < 10) {
        warnings.push({ field: 'stepCache', msg: `LiteCa 面向 10+ 步非蒸馏调度，当前仅约 ${estSteps} 步，加速有限` });
      }
    } else if (estSteps !== null && estSteps <= 8) {
      warnings.push({
        field: 'stepCache',
        msg: `TeaCache 标定区间为 25 步 Euler，当前仅约 ${estSteps} 步，跳步空间有限`,
      });
    }
  }

  // --spectral 互斥与采样器校验（v0.5.24+）
  if (f.spectral && f.spectral !== 'off') {
    const smp = String(f.sampler || 'lcm');
    if (!['lcm', 'euler', 'piflow', 'res_multistep', 'dpmpp_2m'].includes(smp)) {
      errors.push({ field: 'spectral', msg: `--spectral 不支持采样器 ${smp}（仅支持 lcm/euler/piflow/res_multistep/dpmpp_2m）` });
    }
    const conflicts = [];
    if (windowed) conflicts.push('--window-frames');
    if (BOOL_TRUE(f.remake)) conflicts.push('--remake');
    if (!isEmpty(f.dubVideo)) conflicts.push('--dub');
    if (Array.isArray(f.extends) && f.extends.some((e) => e && !isEmpty(e.path))) conflicts.push('--extend');
    if (!isEmpty(f.guidance) && f.guidance !== 'linear' && f.guidance !== 'off') conflicts.push('--guidance');
    if (!isEmpty(f.slg) && f.slg !== 'off') conflicts.push('--slg');
    if (f.diffDiffusion === 'on') conflicts.push('--diff-diffusion on');
    if (!isEmpty(f.canvas)) conflicts.push('--canvas');
    if (!isEmpty(f.mask)) conflicts.push('--mask');
    if (BOOL_TRUE(f.facefix)) conflicts.push('--facefix');
    if (!isEmpty(f.controlnet)) conflicts.push('--controlnet');
    if (!isEmpty(f.latentUpscaler)) conflicts.push('--latent-upscaler');
    if (!isEmpty(f.keyframeUntil) && num(f.keyframeUntil) > 0) conflicts.push('--keyframe-until > 0');
    if (!isEmpty(f.denoise) && num(f.denoise) < 1) conflicts.push('--denoise < 1');
    if (conflicts.length) {
      errors.push({ field: 'spectral', msg: `--spectral 不能与 ${conflicts.join('、')} 同用` });
    }
  }

  // --latent-upscaler 官方互斥与参数校验（对齐 options.cpp / upscale.cpp）
  const hasLatentUp = !isEmpty(f.latentUpscaler);
  const luSpec = String(f.latentUpscalerSpec || '').trim();
  const luHeadLower = String(f.latentUpscaler || '').trim().toLowerCase();
  const luSameSize = luHeadLower === 'none' || luHeadLower === 'off';
  const selfLiftSplit = hasLatentUp ? luSpec.match(/(?:^|:)(\d+)\+(\d+)(?=$|:)/) : null;
  const luSplitSigmaM = hasLatentUp ? luSpec.match(/(?:^|:)split=([^:]+)/i) : null;
  const luHasDenoise = hasLatentUp && /(?:^|:)denoise=[^:]+/i.test(luSpec);
  const luTwoStage = !!(selfLiftSplit || luHasDenoise);

  if (hasLatentUp) {
    if (luSameSize && !luHasDenoise) {
      errors.push({ field: 'latentUpscalerSpec', msg: '同尺寸原地重绘（none）必须指定 :denoise=<d>' });
    }
    if (selfLiftSplit && luHasDenoise) {
      errors.push({ field: 'latentUpscalerSpec', msg: '分段模式 :<S1>+<S2> 不能与 :denoise=<d> 同用' });
    }
    if (luSplitSigmaM && !selfLiftSplit) {
      errors.push({ field: 'latentUpscalerSpec', msg: ':split=<sigma> 只能配合分段模式 :<S1>+<S2> 使用，不能用于 :denoise= 重绘模式' });
    }
    if (selfLiftSplit && windowed) {
      errors.push({ field: 'latentUpscalerSpec', msg: '--latent-upscaler split 模式（:<S1>+<S2>）不能与 --window-frames 同用' });
    }
    if (!isEmpty(f.upscaler) && f.upscaler !== 'off') {
      errors.push({ field: 'upscaler', msg: '--latent-upscaler 不能与像素级 --upscaler 同用' });
    }
    if (BOOL_TRUE(f.remake)) {
      errors.push({ field: 'remake', msg: '--latent-upscaler 不能与 --remake 同用' });
    }
    if (BOOL_TRUE(f.facefix)) {
      errors.push({ field: 'facefix', msg: '--latent-upscaler 不能与 --facefix 同用' });
    }
    if (luTwoStage && !isEmpty(f.controlnet)) {
      errors.push({ field: 'controlnet', msg: '--latent-upscaler 两段模式（split/refine）不能与 --controlnet 同用' });
    }
    if (!isEmpty(f.stopAfterStep) || !isEmpty(f.resumeStep)) {
      errors.push({ field: 'stopAfterStep', msg: '--latent-upscaler 不能与 --stop-after-step 或 --resume-step 同用' });
    }
  }
  if (selfLiftSplit) {
    const s1 = Number(selfLiftSplit[1]);
    const s2 = Number(selfLiftSplit[2]);
    if (!isEmpty(f.knots)) {
      const pts = String(f.knots).split(',').map((s) => s.trim()).filter(Boolean);
      if (pts.length >= 2 && pts.length - 1 !== s1 + s2) {
        errors.push({ field: 'knots', msg: `SelfLift split ${s1}+${s2} 要求采样表步数为 ${s1 + s2}（当前 --knots 为 ${pts.length - 1} 步）` });
      }
      if (luSplitSigmaM && pts.length >= s1) {
        const sp = Number(luSplitSigmaM[1]);
        const prevSigma = Number(pts[s1 - 1]);
        if (!Number.isFinite(sp) || sp <= 0 || sp >= prevSigma) {
          errors.push({ field: 'latentUpscalerSpec', msg: `:split=${luSplitSigmaM[1]} 必须小于一采倒数节点 sigma（当前应 < ${prevSigma}）` });
        }
      }
    } else if (!isEmpty(f.steps) && num(f.steps) !== s1 + s2) {
      errors.push({ field: 'steps', msg: `SelfLift split ${s1}+${s2} 要求总步数 --steps=${s1 + s2}（当前为 ${f.steps}）` });
    }
  }
  // split + --dwd-adapter 实测可用（tela 0.5.26+）；只挂 LoRA 不挂 DWD 头会走普通 VAE 解码，画质明显下降
  if (hasLatentUp && isEmpty(f.dwdAdapter) && Array.isArray(f.loras) && f.loras.some((l) => l && /dwd_adapter/i.test(String(l.file || '')))) {
    warnings.push({ field: 'dwdAdapter', msg: 'DWD 适配器只作为 --lora 加载时不会启用 DWD 解码头，最终走普通 VAE 解码，画质会明显变差；请在「DWD 适配器」里选中同一文件' });
  }
  if (hasLatentUp && /:sampler=/i.test(luSpec) && !caps.latentUpscalerSampler) {
    errors.push({ field: 'latentUpscalerSpec', msg: '当前 tela 版本不支持 :sampler= 修饰符，请升级至 v0.5.26+' });
  }
  if (hasLatentUp) {
    const swM = luSpec.match(/(?:^|:)spark-warmup=([^:]+)/i);
    if (swM) {
      const swv = num(swM[1]);
      if (Number.isNaN(swv) || swv < 0 || swv > 1) {
        errors.push({ field: 'latentUpscalerSpec', msg: ':spark-warmup=<0..1> 必须为 0 ~ 1 之间的数值' });
      } else if (!luTwoStage) {
        errors.push({ field: 'latentUpscalerSpec', msg: ':spark-warmup 仅用于两段模式（:<S1>+<S2> 或 :denoise=），不能用于仅放大模式' });
      }
    }
    if (luTwoStage && !luSameSize && Array.isArray(f.extends) && f.extends.some((e) => e && /\.safetensors$/i.test(String(e.path || '').trim()))) {
      errors.push({ field: 'latentUpscalerSpec', msg: '无损 Latent --extend (.safetensors) 不能与改变尺寸的两段式 --latent-upscaler 同用；请改用仅放大、同尺寸重绘 (none:denoise=) 或视频 --extend' });
    }
  }
  if (!isEmpty(f.dwdAdapter) && Array.isArray(f.loras)) {
    const dwdBase = String(f.dwdAdapter).trim().replace(/^.*[\\/]/, '').toLowerCase();
    if (dwdBase && f.loras.some((l) => l && !isEmpty(l.file) && String(l.file).trim().replace(/^.*[\\/]/, '').toLowerCase() === dwdBase)) {
      warnings.push({ field: 'loras', msg: '--dwd-adapter 与 --lora 包含同名权重，构建命令时将自动跳过重复的 --lora' });
    }
  }

  // --prefix-noise-aug（v0.6.0+）
  if (!isEmpty(f.prefixNoiseAug)) {
    const aug = num(f.prefixNoiseAug);
    if (Number.isNaN(aug) || aug < 0 || aug > 0.5) {
      errors.push({ field: 'prefixNoiseAug', msg: '--prefix-noise-aug 必须为 0 ~ 0.5 之间的数值（推荐 0.05 ~ 0.10）' });
    } else if (aug > 0) {
      const pnaConflicts = [];
      if (!isEmpty(f.dubVideo)) pnaConflicts.push('--dub');
      if (!isEmpty(f.canvas)) pnaConflicts.push('--canvas');
      if (!isEmpty(f.mask)) pnaConflicts.push('--mask');
      if (BOOL_TRUE(f.facefix)) pnaConflicts.push('--facefix');
      if (pnaConflicts.length) {
        errors.push({ field: 'prefixNoiseAug', msg: `--prefix-noise-aug 不能与 ${pnaConflicts.join('、')} 同用` });
      }
    }
  }

  // --extend 锚点校验
  if (Array.isArray(f.extends)) {
    for (const e of f.extends) {
      if (e && !isEmpty(e.anchor) && !['head', 'tail'].includes(String(e.anchor).trim().toLowerCase())) {
        errors.push({ field: 'extends', msg: `--extend 锚点仅支持 head 或 tail（当前为 ${e.anchor}）` });
      }
    }
  }

  if (!isEmpty(f.stopAfterStep)) {
    const k = num(f.stopAfterStep);
    if (Number.isNaN(k) || !Number.isInteger(k) || k < 1) {
      errors.push({ field: 'stopAfterStep', msg: '--stop-after-step 必须为 ≥ 1 的整数' });
    }
    if (!isEmpty(f.dwdAdapter)) {
      errors.push({ field: 'dwdAdapter', msg: '--stop-after-step 不能与 --dwd-adapter 同用；请清空 DWD 适配器' });
    }
    if (BOOL_TRUE(f.remake)) {
      errors.push({ field: 'remake', msg: '--stop-after-step 不能与 --remake 同用' });
    }
    if (!isEmpty(f.dubVideo)) {
      errors.push({ field: 'dubVideo', msg: '--stop-after-step 不能与 --dub 同用' });
    }
    if (!isEmpty(f.outputPath) && !/\.safetensors$/i.test(String(f.outputPath))) {
      warnings.push({ field: 'outputPath', msg: '--stop-after-step 需要输出 .safetensors 文件，提交时将自动改写扩展名' });
    }
  }

  if (!isEmpty(f.resumeStep)) {
    const k = num(f.resumeStep);
    if (Number.isNaN(k) || !Number.isInteger(k) || k < 1) {
      errors.push({ field: 'resumeStep', msg: '--resume-step 必须为 ≥ 1 的整数' });
    }
    if (isEmpty(f.canvas) || !/\.safetensors$/i.test(String(f.canvas).trim())) {
      errors.push({ field: 'canvas', msg: '--resume-step 需要指定 --stop-after-step 导出的 .safetensors 画布' });
    }
    if (!isEmpty(f.denoise) && num(f.denoise) < 1) {
      errors.push({ field: 'denoise', msg: '--resume-step 不能与 --denoise < 1.0 同用' });
    }
    if (!isEmpty(f.spectral) && f.spectral !== 'off') {
      errors.push({ field: 'spectral', msg: '--resume-step 不能与 --spectral 同用' });
    }
  }

  // 多视频 + pcrg / ref-mask
  if (videoRefs.length >= 2 && String(f.refTokens || '').split(':')[0] === 'pcrg') {
    errors.push({ field: 'refTokens', msg: '多段参考视频时不能用 pcrg；请改用 full 或 codec' });
  }
  if (videoRefs.length >= 2 && hasRefMask) {
    errors.push({ field: 'refMask', msg: '多段参考视频时不支持 --ref-mask；请清空或设为 off' });
  }

  // ref-tokens 子参数范围
  if (!isEmpty(f.refTokensDrop)) {
    const drop = num(f.refTokensDrop);
    if (Number.isNaN(drop) || drop <= 0 || drop >= 1) {
      errors.push({ field: 'refTokensDrop', msg: '--ref-tokens :drop 必须在 (0, 1) 开区间内' });
    }
  }
  if (!isEmpty(f.refTokensSigma)) {
    const sig = num(f.refTokensSigma);
    if (Number.isNaN(sig) || sig < 0 || sig > 1) {
      errors.push({ field: 'refTokensSigma', msg: '--ref-tokens :sigma 必须在 [0, 1] 范围内' });
    }
  }

  // remake 约束
  if (BOOL_TRUE(f.remake)) {
    if (imageRefs.length === 0 && refmods.length === 0) {
      errors.push({ field: 'remake', msg: 'Viggle Remake 需要至少 1 张参考图或 1 个 RefMod' });
    }
    if (isStill || (!Number.isNaN(frames) && frames > 0 && frames < 5)) {
      errors.push({ field: 'remake', msg: 'Viggle Remake 需要多帧视频（frames >= 5）' });
    }
    if (isEmpty(f.checkpoint)) {
      errors.push({ field: 'checkpoint', msg: 'Viggle Remake 需要显式指定 --checkpoint（如 viggle_remake_swap_*）' });
    }
  }

  // LoRA mode 与量化权重
  const ckLower = ck.toLowerCase();
  const preQuantized = /int4|nvfp4/.test(ckLower);
  const loras = Array.isArray(f.loras) ? f.loras : [];
  for (const l of loras) {
    if (!l || isEmpty(l.file)) continue;
    if (preQuantized && /pi[-_]?h3|dwd_adapter/i.test(String(l.file))) {
      errors.push({
        field: 'loras',
        msg: `「${l.file}」包含 DiT 权重覆写（pi-H3），必须以 :fold 加载在 INT8 / BF16 基座上，不支持 INT4 / NVFP4 预量化权重`,
      });
      continue;
    }
    if (l.mode === 'fold' && preQuantized) {
      errors.push({
        field: 'loras',
        msg: `fold 模式需要 INT8/BF16 基座模型；当前 checkpoint 是预量化权重，请把「${l.file}」改为 branch`,
      });
    }
  }
  if (preQuantized && f.quant && f.quant.dit === 'int8') {
    errors.push({
      field: 'quant',
      msg: '当前 checkpoint 为预量化权重，dit 精度不能选 int8，请改为「自动」或对应的 w4a8 / w4a4 / nvfp4',
    });
  }
  if (String(f.refTokens || '').split(':')[0] === 'codec') {
    const hasRef = loras.some((l) => l && l.mode === 'ref');
    if (!hasRef) {
      errors.push({ field: 'refTokens', msg: 'codec 裁剪需要配套的 CodecOPSD :ref LoRA，请在 LoRA 列表中添加并把模式设为 ref' });
    }
  }

  // refmod 强弱与副本范围校验
  for (const m of refmods) {
    if (!isEmpty(m.strength)) {
      const s = num(m.strength);
      if (Number.isNaN(s) || s < 0 || s > 1) {
        errors.push({ field: 'refmods', msg: `--refmod「${m.name}」的强度必须在 [0, 1] 范围内` });
      }
    }
    if (!isEmpty(m.copies)) {
      const c = num(m.copies);
      if (!Number.isInteger(c) || c < 1 || c > 10) {
        errors.push({ field: 'refmods', msg: `--refmod「${m.name}」的副本数必须为 1~10 的整数` });
      }
    }
  }

  // upscaler 校验
  if (f.upscaler === '__custom__' && isEmpty(f.upscalerPath)) {
    errors.push({ field: 'upscalerPath', msg: '请选择或输入自定义放大器路径' });
  }
  if (!isEmpty(f.upscalerBatch)) {
    const b = num(f.upscalerBatch);
    if (!Number.isInteger(b) || b < 1 || (b - 1) % 4 !== 0) {
      errors.push({ field: 'upscalerBatch', msg: '--upscaler :batch 必须为 4k+1（如 5 / 9 / 13 / 17）' });
    }
  }
  if (f.upscaler && f.upscaler !== 'off' && f.scenario !== 'upscale') {
    if (!Number.isNaN(frames) && frames === 1 && !isImageExt(f.outputExt || '')) {
      warnings.push({ field: 'upscaler', msg: '静帧放大建议输出 .png 扩展名' });
    }
  }

  // preview-scale 校验
  if (!isEmpty(f.previewScale)) {
    const ps = num(f.previewScale);
    if (Number.isNaN(ps) || ps < 0.5 || ps > 4) {
      errors.push({ field: 'previewScale', msg: '--preview-scale 必须在 [0.5, 4] 之间' });
    }
  }

  // controlnet 互斥规则（探测支持时启用或参数存在时拦截）
  if (!isEmpty(f.controlnet)) {
    if (caps.controlnet === false) {
      errors.push({ field: 'controlnet', msg: '当前本地 tela 版本未探测到 --controlnet 支持' });
    }
    if (isEmpty(f.controlVideo)) {
      errors.push({ field: 'controlVideo', msg: '--controlnet 需要配套指定 --control' });
    }
    if (BOOL_TRUE(f.remake)) {
      errors.push({ field: 'controlnet', msg: '--controlnet 不能与 --remake 同用' });
    }
    if (BOOL_TRUE(f.facefix)) {
      errors.push({ field: 'controlnet', msg: '--controlnet 不能与 --facefix 同用' });
    }
    if (f.scenario === 'upscale') {
      errors.push({ field: 'controlnet', msg: '--controlnet 不能用于纯超分模式' });
    }
    if (f.stepCache && f.stepCache !== 'off') {
      errors.push({ field: 'stepCache', msg: '--controlnet 不能与 --step-cache 同用（上游会 upfront 拒绝）' });
    }
  }

  // --extend 约束
  const exts = Array.isArray(f.extends) ? f.extends.filter((e) => e && !isEmpty(e.path)) : [];
  if (exts.length > 0) {
    if (f.scenario === 'upscale') {
      errors.push({ field: 'extends', msg: '--extend 不能用于纯超分模式' });
    } else if (isStill || (!Number.isNaN(frames) && frames > 0 && frames < 5)) {
      errors.push({ field: 'extends', msg: '--extend 需要多帧视频生成（frames >= 5）' });
    }
    if (hasShots) {
      errors.push({ field: 'extends', msg: '--extend 不能与 --shots 同用' });
    }
    exts.forEach((ex, idx) => {
      if (!isEmpty(ex.frames)) {
        const ef = num(ex.frames);
        if (!Number.isInteger(ef) || ef < 1) {
          errors.push({ field: 'extends', msg: `第 ${idx + 1} 条 --extend 的帧数必须为正整数` });
        }
      }
      if (!isEmpty(ex.at)) {
        const ea = num(ex.at);
        if (!Number.isInteger(ea) || ea < 0) {
          errors.push({ field: 'extends', msg: `第 ${idx + 1} 条 --extend 的起始帧 at 必须为非负整数` });
        }
      }
    });
  }

  // --dub 约束
  if (!isEmpty(f.dubVideo)) {
    if (f.scenario === 'upscale') {
      errors.push({ field: 'dubVideo', msg: '--dub 不能用于纯超分模式' });
    } else if (isStill || (!Number.isNaN(frames) && frames > 0 && frames < 5)) {
      errors.push({ field: 'dubVideo', msg: '--dub 需要多帧视频生成（frames >= 5）' });
    }
  }

  // 显存预算提醒
  const vb = String(f.vramBudget || '');
  if (vb === '12gb' || vb === '16gb' || vb === '24gb') {
    warnings.push({ field: 'vramBudget', msg: '本机为 10GB 显存，12gb 档实测峰值约 11.41GiB 会溢出；建议用 8gb' });
  }

  return { errors, warnings };
}

/** 把 LoRA 条目拼成 --lora 的值 */
function loraSpec(l) {
  const parts = [String(l.file).trim()];
  const s = l.strength;
  if (s !== undefined && s !== null && s !== '' && !Number.isNaN(num(s))) parts.push(String(num(s)));
  if (l.mode && l.mode !== 'none') {
    if (parts.length === 1) parts.push('1.0');
    parts.push(String(l.mode));
  }
  return parts.join(':');
}

/** 把 RefMod 条目拼成 --refmod 的值：name|path[:strength[:copies]] */
function refmodSpec(m) {
  const parts = [String(m.name).trim()];
  const hasStr = !isEmpty(m.strength) && !Number.isNaN(num(m.strength));
  const hasCop = !isEmpty(m.copies) && !Number.isNaN(num(m.copies));
  if (hasCop) {
    parts.push(hasStr ? String(num(m.strength)) : '1');
    parts.push(String(Math.round(num(m.copies))));
  } else if (hasStr) {
    parts.push(String(num(m.strength)));
  }
  return parts.join(':');
}

/** 把 Extend 条目拼成 --extend 的值：<path>[:<frames>][:at=<idx>][:head|:tail][:no-audio][:soft] */
function extendSpec(e) {
  let spec = String(e.path).trim();
  if (!isEmpty(e.frames) && !Number.isNaN(num(e.frames))) spec += `:${Math.round(num(e.frames))}`;
  if (!isEmpty(e.at) && !Number.isNaN(num(e.at))) spec += `:at=${Math.round(num(e.at))}`;
  if (!isEmpty(e.anchor)) {
    const a = String(e.anchor).trim().toLowerCase();
    if (a === 'head' || a === 'tail') spec += `:${a}`;
  }
  if (BOOL_TRUE(e.noAudio)) spec += ':no-audio';
  if (BOOL_TRUE(e.soft)) spec += ':soft';
  return spec;
}

/**
 * 构建 tela render 的 argv（不含可执行文件本身）。
 * 返回 { args: string[], pretty: string }
 */
function buildArgs(form, opts) {
  const f = form || {};
  const caps = (opts && opts.capabilities) || {};
  const args = [];
  const quants = [];

  const push = (flag, value) => { args.push(flag, String(value)); };
  const pushRepeat = (flag, values) => { for (const v of values) args.push(flag, String(v)); };

  const isUpscaleOnly = f.scenario === 'upscale';

  // ── 参考素材 → --ref ─────────────────────────────
  if (!isUpscaleOnly && Array.isArray(f.refs)) {
    for (const r of f.refs) {
      if (!r || isEmpty(r.path)) continue;
      let spec = String(r.path);
      if (!isEmpty(r.size)) spec += ':' + String(r.size).trim();
      if (!isEmpty(r.window)) spec += ':w' + String(r.window).trim();
      args.push('--ref', spec);
    }
  }

  // ── RefMod → --refmod ───────────────────────────
  if (!isUpscaleOnly && Array.isArray(f.refmods)) {
    const specs = f.refmods.filter((m) => m && !isEmpty(m.name)).map(refmodSpec);
    pushRepeat('--refmod', specs);
  }

  // ── 视频/音频续写 → --extend ────────────────────
  if (!isUpscaleOnly && caps.extend !== false && Array.isArray(f.extends)) {
    const specs = f.extends.filter((e) => e && !isEmpty(e.path)).map(extendSpec);
    pushRepeat('--extend', specs);
  }

  // ── 多镜头故事板 → --shots ──────────────────────
  const hasShotsPath = !isUpscaleOnly && !isEmpty(f.shotsPath);
  if (hasShotsPath) {
    const sp = String(f.shotsPath).trim();
    args.push('--shots', sp.startsWith('@') ? sp : `@${sp}`);
  }

  // ── 输入文件（超分场景）──────────────────────────
  if (!isEmpty(f.input)) {
    args.push('-i', String(f.input));
  }

  // ── 关键帧 / pins ────────────────────────────────
  if (!isUpscaleOnly) {
    if (!isEmpty(f.firstFrame)) args.push('--first-frame', String(f.firstFrame));
    if (!isEmpty(f.lastFrame)) args.push('--last-frame', String(f.lastFrame));
    if (!isEmpty(f.pins)) args.push('--pins', String(f.pins));
    if (!isEmpty(f.keyframeUntil)) args.push('--keyframe-until', String(f.keyframeUntil));
    if (BOOL_TRUE(f.remake)) args.push('--remake', 'on');
  }

  // ── 音频 ─────────────────────────────────────────
  if (!isUpscaleOnly) {
    const audioWin = !isEmpty(f.audioWindow) ? String(f.audioWindow).trim() : '';
    if (f.audio === 'custom' && !isEmpty(f.audioPath)) {
      const ap = String(f.audioPath).trim();
      args.push('--audio', audioWin ? `${ap}:${audioWin}` : ap);
    } else if (f.audio === 'forced') {
      args.push('--audio', audioWin ? `forced:${audioWin}` : 'forced');
    } else if (!isEmpty(f.audio) && f.audio !== 'custom') {
      args.push('--audio', String(f.audio));
    }
  }

  // ── 场景化参数 ───────────────────────────────────
  const HANDLED = new Set([
    'input', 'refs', 'refmods', 'extends', 'loras', 'shots', 'shotsPath',
    'audio', 'audioPath', 'audioWindow',
    'firstFrame', 'lastFrame', 'pins', 'keyframeUntil', 'remake',
    'refTokens', 'refTokensDrop', 'refTokensSigma', 'refCache', 'refCacheSteps',
    'mask', 'maskInvert', 'maskGrow', 'maskFeather',
    'upscaler', 'upscalerPath', 'upscalerScale', 'upscalerVae', 'upscalerQuant',
    'upscalerDetail', 'upscalerInterval', 'upscalerColorFix', 'upscalerBatch',
    'upscalerOverlap', 'upscalerTile', 'upscalerTileOverlap', 'upscalerNoise', 'upscalerSeed',
    'latentUpscaler', 'latentUpscalerSpec', 'stopAfterStep', 'stopPreview', 'spectral', 'spectralSpec', 'previewMode',
    'controlnet', 'controlVideo',
    'quant', 'outputPath', 'outputExt', 'overwrite', 'offline', 'extraArgs', 'scenario', 'lorasExplicitNone', 'loraNone', 'engineMode',
  ]);

  for (const [key, def] of Object.entries(PARAMS)) {
    if (HANDLED.has(key)) continue;
    if (isUpscaleOnly && !['seed', 'vramBudget', 'device', 'ramBudget', 'gpuLimit'].includes(key)) continue;
    if (key === 'prompt' && hasShotsPath) continue;
    if (def.requiresCapability && !caps[def.requiresCapability]) continue;
    if (!def.flag || def.flag.startsWith(':') || def.type === 'loras' || def.type === 'refs' || def.type === 'refmods') continue;

    const raw = f[key];
    if (isEmpty(raw)) continue;

    // 条件显示的字段未启用时跳过
    if (def.showIf && !showIfSatisfied(def.showIf, f)) continue;

    if (def.type === 'toggle') {
      if (def.noFlag) {
        if (BOOL_TRUE(raw)) args.push(def.flag);
        else if (raw === false || raw === 'off' || raw === 'false') args.push(def.flag + '=off');
        continue;
      }
      if (BOOL_TRUE(raw)) args.push(def.flag, 'on');
      else args.push(def.flag, 'off');
      continue;
    }

    if (def.type === 'number') {
      const n = num(raw);
      if (Number.isNaN(n)) continue;
      if (def.default !== undefined && !def.required && n === num(def.default) && key !== 'frames' && key !== 'seed') continue;
      push(def.flag, n);
      continue;
    }

    if (def.type === 'select' || def.type === 'vaeselect' || def.type === 'presetselect') {
      if (def.default !== undefined && !def.emitDefault && String(raw) === String(def.default)) continue;
      push(def.flag, String(raw));
      continue;
    }

    push(def.flag, String(raw));
  }

  // ── 采样方案为自动时，挂载 Pika LoRA 自动补全官方 6 步 sigma 表
  if (
    !isUpscaleOnly &&
    isEmpty(f.knots) &&
    isEmpty(f.steps) &&
    f.scheduleMode !== 'builtin' &&
    Array.isArray(f.loras) &&
    f.loras.some((l) => l && !isEmpty(l.file) && /pika/i.test(String(l.file)))
  ) {
    push('--knots', '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0');
  }

  // ── ControlNet（仅探测支持时输出）───────────────
  if (!isUpscaleOnly && caps.controlnet && !isEmpty(f.controlnet)) {
    args.push('--controlnet', String(f.controlnet));
    if (!isEmpty(f.controlVideo)) args.push('--control', String(f.controlVideo));
  }

  // ── 参考 token 裁剪与缓存 ────────────────────────
  if (!isUpscaleOnly && !isEmpty(f.refTokens) && (f.refTokens !== 'full')) {
    let rt = String(f.refTokens);
    if (rt === 'codec' && !isEmpty(f.refTokensDrop)) {
      rt += `:${num(f.refTokensDrop)}`;
    } else if (rt === 'pcrg') {
      if (!isEmpty(f.refTokensSigma)) {
        const drop = !isEmpty(f.refTokensDrop) ? num(f.refTokensDrop) : 0.5;
        rt += `:${drop}:${num(f.refTokensSigma)}`;
      } else if (!isEmpty(f.refTokensDrop)) {
        rt += `:${num(f.refTokensDrop)}`;
      }
    }
    args.push('--ref-tokens', rt);
  }
  if (!isUpscaleOnly && !isEmpty(f.refCache) && f.refCache !== 'off') {
    let rc = String(f.refCache);
    if (rc === 'dna' && !isEmpty(f.refCacheSteps)) {
      rc = `dna:${Math.round(num(f.refCacheSteps))}`;
    }
    args.push('--ref-cache', rc);
  }

  // ── LoRA ─────────────────────────────────────────
  if (!isUpscaleOnly) {
    if (Array.isArray(f.loras)) {
      const preQuantized = /int4|nvfp4/.test(String(f.checkpoint || '').toLowerCase());
      const dwdBase = !isEmpty(f.dwdAdapter) ? String(f.dwdAdapter).trim().replace(/^.*[\\/]/, '').toLowerCase() : '';
      const specs = f.loras
        .filter((l) => l && !isEmpty(l.file))
        .filter((l) => !dwdBase || String(l.file).trim().replace(/^.*[\\/]/, '').toLowerCase() !== dwdBase)
        .map((l) => loraSpec(preQuantized && (!l.mode || l.mode === 'none') ? { ...l, mode: 'branch' } : l));
      if (specs.length === 0 && f.lorasExplicitNone) {
        args.push('--lora', 'none');
      } else {
        pushRepeat('--lora', specs);
      }
    } else if (f.loraNone) {
      args.push('--lora', 'none');
    }
  }

  // ── 量化 ─────────────────────────────────────────
  if (!isUpscaleOnly) {
    const q = f.quant || {};
    for (const [part, type] of Object.entries(q)) {
      if (isEmpty(type)) continue;
      if (!QUANT_PARTS[part]) continue;
      if (!QUANT_PARTS[part].includes(String(type))) continue;
      quants.push(`${part}=${type}`);
    }
    pushRepeat('--quant', quants);
  }

  // ── Spectral Tracing（v0.5.24+）──────────────────
  if (!isUpscaleOnly && caps.spectral && f.spectral && f.spectral !== 'off') {
    let spec = String(f.spectral);
    const suffix = String(f.spectralSpec || '').trim().replace(/^:+/, '');
    if (suffix) spec += `:${suffix}`;
    args.push('--spectral', spec);
  }

  // ── 二次采样：Latent 超分 / SelfLift / TaoMate-RefVSR ─
  if (!isUpscaleOnly && caps.latentUpscaler && !isEmpty(f.latentUpscaler)) {
    let spec = String(f.latentUpscaler).trim();
    const mod = String(f.latentUpscalerSpec || '').trim();
    if (mod) spec += mod.startsWith(':') ? mod : `:${mod}`;
    args.push('--latent-upscaler', spec);
  }

  // ── 二次采样：停步导出 Latent（v0.5.26+）─────
  if (!isUpscaleOnly && caps.stopAfterStep && !isEmpty(f.stopAfterStep)) {
    args.push('--stop-after-step', String(Math.round(num(f.stopAfterStep))));
    if (BOOL_TRUE(f.stopPreview) && !isEmpty(f.outputPath)) {
      const previewPath = String(f.outputPath).replace(/\.safetensors$/i, '_preview.mp4');
      args.push('--stop-preview', previewPath);
    } else if (typeof f.stopPreview === 'string' && f.stopPreview.trim() && !/^(off|false|0|on|true|1)$/i.test(f.stopPreview.trim())) {
      args.push('--stop-preview', f.stopPreview.trim());
    }
  }

  // 这些模式与自动分窗互斥：用户未显式设置 windowFrames 时强制单窗
  const extraHasWindowFrames = !isEmpty(f.extraArgs) && /(?:^|\s)--window-frames(?:\s|=|$)/.test(String(f.extraArgs));
  if (!isUpscaleOnly && !args.includes('--window-frames') && !extraHasWindowFrames) {
    const hasLatentUp = caps.latentUpscaler && !isEmpty(f.latentUpscaler);
    const isSelfLiftSplit = hasLatentUp && /(?:^|:)\d+\+\d+(?=$|:)/.test(String(f.latentUpscalerSpec || ''));
    const hasDwd = !isEmpty(f.dwdAdapter);
    const hasSpectral = caps.spectral && f.spectral && f.spectral !== 'off';
    const isPiH3 = hasDwd && (/^pih3_/i.test(String(f.scheduleMode || '')) || /pi[-_]?h3/i.test(String(f.dwdAdapter || '')));
    const rawFrames = isEmpty(f.frames) ? 73 : num(f.frames);
    if (isPiH3 && hasLatentUp && !hasShotsPath && !Number.isNaN(rawFrames) && rawFrames >= 5) {
      // shortcut: tela 0.5.26~0.6.1 二采 plan_windows 在 window_frames==0 时仍会走 fit_fn 自动分窗导致 DWD 报错；传覆盖全片的正帧数可折叠回单窗，待上游修复后回退为 '0'
      const fullWindowFrames = Math.min(1433, Math.max(22, 5 + 17 * Math.ceil((rawFrames - 5) / 17)));
      args.push('--window-frames', String(fullWindowFrames));
    } else if (isSelfLiftSplit || hasDwd || hasSpectral) {
      args.push('--window-frames', '0');
    }
  }

  // ── 超分修饰符 ───────────────────────────────────
  const upBase = f.upscaler === '__custom__' ? String(f.upscalerPath || '').trim() : String(f.upscaler || '');
  if (upBase && upBase !== 'off') {
    let spec = upBase;
    const sc = num(f.upscalerScale);
    if (!Number.isNaN(sc) && sc !== 2) spec += `:x${sc}`;
    if (!isEmpty(f.upscalerVae)) spec += `:vae=${String(f.upscalerVae).trim()}`;
    if (f.upscalerQuant && f.upscalerQuant !== 'auto') spec += `:quant=${f.upscalerQuant}`;
    if (!isEmpty(f.upscalerDetail)) spec += `:detail=${num(f.upscalerDetail)}`;
    if (!isEmpty(f.upscalerInterval)) spec += `:interval=${Math.round(num(f.upscalerInterval))}`;
    if (!isEmpty(f.upscalerColorFix)) spec += `:color-fix=${f.upscalerColorFix}`;
    if (!isEmpty(f.upscalerBatch)) spec += `:batch=${Math.round(num(f.upscalerBatch))}`;
    if (!isEmpty(f.upscalerOverlap)) spec += `:overlap=${Math.round(num(f.upscalerOverlap))}`;
    if (!isEmpty(f.upscalerTile)) spec += `:tile=${Math.round(num(f.upscalerTile))}`;
    if (!isEmpty(f.upscalerTileOverlap)) spec += `:tile-overlap=${Math.round(num(f.upscalerTileOverlap))}`;
    if (!isEmpty(f.upscalerNoise)) spec += `:noise=${num(f.upscalerNoise)}`;
    if (!isEmpty(f.upscalerSeed)) spec += `:seed=${Math.round(num(f.upscalerSeed))}`;
    args.push('--upscaler', spec);
  }

  // ── 蒙版修饰符 ───────────────────────────────────
  if (!isUpscaleOnly && !isEmpty(f.mask)) {
    let spec = String(f.mask);
    if (BOOL_TRUE(f.maskInvert)) spec += ':invert';
    if (!isEmpty(f.maskGrow) && num(f.maskGrow) !== 0) spec += `:grow=${num(f.maskGrow)}`;
    if (!isEmpty(f.maskFeather) && num(f.maskFeather) !== 0) spec += `:feather=${num(f.maskFeather)}`;
    args.push('--mask', spec);
  }

  // ── 离线模式 ─────────────────────────────────────
  if (caps.offline !== false && BOOL_TRUE(f.offline)) {
    args.push('--offline');
  }

  // ── 附加参数 ─────────────────────────────────────
  if (!isEmpty(f.extraArgs)) {
    const extra = String(f.extraArgs).trim();
    const tokens = tokenize(extra);
    for (const t of tokens) args.push(t);
  }

  // ── 输出 ─────────────────────────────────────────
  if (!isEmpty(f.outputPath)) {
    args.push('-o', String(f.outputPath));
  }

  // ── 预览：优先使用显式 previewMode；否则 hud 开启实时 HUD，其它关闭 ─
  if (!args.includes('--preview')) {
    const pm = !isEmpty(f.previewMode) ? String(f.previewMode) : (f.engineMode === 'hud' ? 'on' : 'off');
    args.push('--preview', pm);
  }
  const activePreview = args[args.indexOf('--preview') + 1];
  if (activePreview && activePreview !== 'off' && f.engineMode === 'hud' && !args.includes('--preview-scale')) {
    args.push('--preview-scale', '3');
  }

  return { args, pretty: prettyArgs(args) };
}

function showIfSatisfied(showIf, f) {
  const v = f[showIf.key];
  if (showIf.is !== undefined) {
    if (typeof showIf.is === 'boolean') return BOOL_TRUE(v) === showIf.is;
    return String(v) === String(showIf.is);
  }
  if (showIf.notEmpty) return !isEmpty(v);
  if (showIf.in) return showIf.in.includes(String(v));
  if (showIf.notIn) return !showIf.notIn.includes(String(v));
  return true;
}

/** 简易 shell 风格分词，支持引号 */
function tokenize(s) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** 生成可读的等效命令（用于界面上的「命令预览」与复制） */
function prettyArgs(args) {
  const parts = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (isFlagToken(a)) {
      const next = args[i + 1];
      if (next !== undefined && !isFlagToken(next)) {
        parts.push(`${a} ${quoteIfNeeded(next)}`);
        i++;
      } else {
        parts.push(a);
      }
    } else {
      parts.push(quoteIfNeeded(a));
    }
  }
  return parts.join(' ');
}

function quoteIfNeeded(v) {
  const s = String(v);
  if (s === '') return '""';
  if (/[\s"&|<>^%!]/.test(s)) return '"' + s.replace(/"/g, '\\"') + '"';
  return s;
}

const VALID_RETENTIONS = new Set(['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference']);

function validateRefmod(form) {
  const errors = [];
  const warnings = [];
  const f = form || {};
  const refs = Array.isArray(f.refs) ? f.refs.filter((r) => r && !isEmpty(r.path)) : [];
  if (refs.length === 0) {
    errors.push({ field: 'refs', msg: 'tela refmod 至少需要 1 个参考素材 (--ref)' });
  } else if (refs.length > 256) {
    errors.push({ field: 'refs', msg: 'tela refmod 单次最多支持 256 个参考素材' });
  }
  for (const r of refs) {
    if (!isEmpty(r.window)) {
      errors.push({ field: 'refs', msg: 'tela refmod 的 --ref 不支持 :w<range> 窗口后缀' });
    }
  }
  if (isEmpty(f.output)) {
    errors.push({ field: 'output', msg: 'RefMod 输出名称或路径 (-o) 不能为空' });
  } else if (String(f.output).includes('..')) {
    errors.push({ field: 'output', msg: '输出路径不能包含 ..' });
  }
  if (!isEmpty(f.retention)) {
    const raw = String(f.retention).trim();
    if (!VALID_RETENTIONS.has(raw)) {
      const n = num(raw);
      if (Number.isNaN(n) || n < 0 || n > 1) {
        errors.push({ field: 'retention', msg: '--retention 需为 0~1 的数值或 preset 预设名' });
      }
    }
  }
  if (!isEmpty(f.frames)) {
    const fr = num(f.frames);
    if (!Number.isInteger(fr) || fr < 0) errors.push({ field: 'frames', msg: '--frames 必须为 >= 0 的整数' });
  }
  if (!isEmpty(f.maxSeconds)) {
    const ms = num(f.maxSeconds);
    if (Number.isNaN(ms) || ms <= 0) errors.push({ field: 'maxSeconds', msg: '--max-seconds 必须大于 0' });
  }
  if (!isEmpty(f.dtype) && !['f32', 'f16', 'bf16'].includes(String(f.dtype))) {
    errors.push({ field: 'dtype', msg: '--dtype 仅支持 f32 / f16 / bf16' });
  }
  return { errors, warnings };
}

function buildRefmodArgs(form) {
  const f = form || {};
  const args = [];
  const refs = Array.isArray(f.refs) ? f.refs : [];
  for (const r of refs) {
    if (!r || isEmpty(r.path)) continue;
    let spec = String(r.path).trim();
    if (!isEmpty(r.size)) spec += ':' + String(r.size).trim();
    args.push('--ref', spec);
  }
  if (!isEmpty(f.output)) args.push('-o', String(f.output).trim());
  if (!isEmpty(f.name)) args.push('--name', String(f.name).trim());
  if (!isEmpty(f.mask)) args.push('--mask', String(f.mask).trim());
  if (!isEmpty(f.concept)) args.push('--concept', String(f.concept).trim());
  if (!isEmpty(f.description)) args.push('--description', String(f.description).trim());
  if (!isEmpty(f.retention)) args.push('--retention', String(f.retention).trim());
  if (!isEmpty(f.maxSeconds)) args.push('--max-seconds', String(num(f.maxSeconds)));
  if (!isEmpty(f.frames)) args.push('--frames', String(Math.round(num(f.frames))));
  if (!isEmpty(f.size)) args.push('--size', String(f.size).trim());
  if (!isEmpty(f.dtype)) args.push('--dtype', String(f.dtype).trim());
  if (!isEmpty(f.models)) args.push('--models', String(f.models).trim());
  if (!isEmpty(f.device) && num(f.device) !== 0) args.push('--device', String(Math.round(num(f.device))));
  return { args, pretty: prettyArgs(args) };
}

function validateQuantize(form) {
  const errors = [];
  const warnings = [];
  const f = form || {};
  if (isEmpty(f.in)) errors.push({ field: 'in', msg: '请选择或输入待量化模型 (--in)' });
  if (isEmpty(f.output)) errors.push({ field: 'output', msg: '请指定量化输出路径 (-o <out.safetensors>)' });
  else if (String(f.output).includes('..')) errors.push({ field: 'output', msg: '输出路径不能包含 ..' });
  if (!isEmpty(f.format) && !['int4', 'nvfp4'].includes(String(f.format))) {
    errors.push({ field: 'format', msg: '--format 仅支持 int4 或 nvfp4' });
  }
  if (!isEmpty(f.hadamard) && !['none', '16'].includes(String(f.hadamard))) {
    errors.push({ field: 'hadamard', msg: '--hadamard 仅支持 none 或 16' });
  }
  const loras = Array.isArray(f.loras) ? f.loras.filter((l) => l && !isEmpty(l.file)) : [];
  if (loras.length > 0 && /qwen/i.test(String(f.in || ''))) {
    errors.push({ field: 'loras', msg: 'Qwen-VL 文本编码器不支持 --lora 融合量化' });
  }
  if (String(f.format || 'nvfp4') === 'nvfp4' && isEmpty(f.actScales)) {
    warnings.push({ field: 'actScales', msg: 'NVFP4 量化通常需要配套 --act-scales 激活缩放文件' });
  }
  return { errors, warnings };
}

function buildQuantizeArgs(form) {
  const f = form || {};
  const args = [];
  if (!isEmpty(f.in)) args.push('--in', String(f.in).trim());
  if (!isEmpty(f.output)) args.push('-o', String(f.output).trim());
  if (!isEmpty(f.format)) args.push('--format', String(f.format).trim());
  if (!isEmpty(f.actScales)) args.push('--act-scales', String(f.actScales).trim());
  if (!isEmpty(f.hessians)) args.push('--hessians', String(f.hessians).trim());
  if (!isEmpty(f.hadamard)) args.push('--hadamard', String(f.hadamard).trim());
  if (Array.isArray(f.loras)) {
    for (const l of f.loras) {
      if (!l || isEmpty(l.file)) continue;
      // tela quantize 会把 LoRA 直接折叠进量化权重，不接收 :branch
      const s = !isEmpty(l.strength) && !Number.isNaN(num(l.strength)) ? `:${num(l.strength)}` : '';
      args.push('--lora', String(l.file).trim() + s);
    }
  }
  if (!isEmpty(f.models)) args.push('--models', String(f.models).trim());
  if (!isEmpty(f.device) && num(f.device) !== 0) args.push('--device', String(Math.round(num(f.device))));
  return { args, pretty: prettyArgs(args) };
}

function validateDecode(form) {
  const errors = [];
  const warnings = [];
  const f = form || {};
  const inputs = Array.isArray(f.inputs) ? f.inputs.filter((it) => it && !isEmpty(it.path)) : [];
  if (inputs.length === 0) {
    errors.push({ field: 'inputs', msg: 'tela decode 至少需要 1 个 .safetensors 隐空间分段文件' });
  } else if (inputs.length > 64) {
    errors.push({ field: 'inputs', msg: 'tela decode 最多支持拼接 64 个分段' });
  }
  inputs.forEach((it, idx) => {
    const p = String(it.path).trim();
    if (p.includes('..')) errors.push({ field: 'inputs', msg: `第 ${idx + 1} 段路径不能包含 ..` });
    if (!/\.safetensors$/i.test(p)) errors.push({ field: 'inputs', msg: `第 ${idx + 1} 段必须是 .safetensors 文件` });
    if (!isEmpty(it.overlap)) {
      const ov = String(it.overlap).trim().toLowerCase();
      if (idx === 0) {
        errors.push({ field: 'inputs', msg: '第 1 段不支持设置 :overlap=' });
      } else if (ov !== 'auto') {
        const n = num(ov);
        if (!Number.isInteger(n) || n <= 0) {
          errors.push({ field: 'inputs', msg: `第 ${idx + 1} 段 overlap 需为 auto 或正整数 (5+17k)` });
        } else if ((n - 5) % 17 !== 0) {
          warnings.push({ field: 'inputs', msg: `第 ${idx + 1} 段 overlap=${n} 不是 5+17k（如 5/22/39）` });
        }
      }
    }
  });
  if (isEmpty(f.output)) {
    errors.push({ field: 'output', msg: '请指定输出文件路径 (-o <out.mp4|out.png|out.safetensors>)' });
  } else {
    const o = String(f.output).trim();
    if (o.includes('..')) errors.push({ field: 'output', msg: '输出路径不能包含 ..' });
    if (!/\.(mp4|png|safetensors)$/i.test(o)) {
      errors.push({ field: 'output', msg: '输出扩展名仅支持 .mp4 / .png / .safetensors' });
    }
  }
  if (!isEmpty(f.overlap)) {
    const ov = String(f.overlap).trim().toLowerCase();
    if (ov !== 'auto') {
      const n = num(ov);
      if (!Number.isInteger(n) || n <= 0) {
        errors.push({ field: 'overlap', msg: '全局 --overlap 需为 auto 或正整数 (5+17k)' });
      } else if ((n - 5) % 17 !== 0) {
        warnings.push({ field: 'overlap', msg: `全局 --overlap=${n} 建议为 5+17k（如 5/22/39）` });
      }
    }
  }
  if (!isEmpty(f.crf)) {
    const c = num(f.crf);
    if (!Number.isInteger(c) || c < 0 || c > 51) errors.push({ field: 'crf', msg: '--crf 必须为 0 ~ 51 的整数' });
  }
  if (!isEmpty(f.pixFmt) && !['yuv420p', 'yuv444p'].includes(String(f.pixFmt))) {
    errors.push({ field: 'pixFmt', msg: '--pix-fmt 仅支持 yuv420p 或 yuv444p' });
  }
  if (!isEmpty(f.videoCodec) && !['libx264', 'h264_nvenc', 'auto'].includes(String(f.videoCodec))) {
    errors.push({ field: 'videoCodec', msg: '--video-codec 仅支持 libx264 / h264_nvenc / auto' });
  }
  if (!isEmpty(f.vaeDecQuant) && !QUANT_PARTS['vae-video-dec'].includes(String(f.vaeDecQuant))) {
    errors.push({ field: 'vaeDecQuant', msg: '不支持的视频 VAE 解码精度' });
  }
  return { errors, warnings };
}

function buildDecodeArgs(form) {
  const f = form || {};
  const args = [];
  const inputs = Array.isArray(f.inputs) ? f.inputs.filter((it) => it && !isEmpty(it.path)) : [];
  inputs.forEach((it, idx) => {
    let spec = String(it.path).trim();
    if (idx > 0 && !isEmpty(it.overlap)) {
      spec += `:overlap=${String(it.overlap).trim()}`;
    }
    args.push(spec);
  });
  if (!isEmpty(f.output)) args.push('-o', String(f.output).trim());
  if (!isEmpty(f.overlap)) args.push('--overlap', String(f.overlap).trim());
  if (!isEmpty(f.crf) && num(f.crf) !== 16) args.push('--crf', String(Math.round(num(f.crf))));
  if (!isEmpty(f.pixFmt) && String(f.pixFmt) !== 'yuv420p') args.push('--pix-fmt', String(f.pixFmt));
  if (!isEmpty(f.videoCodec) && String(f.videoCodec) !== 'libx264') args.push('--video-codec', String(f.videoCodec));
  if (!isEmpty(f.videoPreset)) args.push('--video-preset', String(f.videoPreset).trim());
  if (!isEmpty(f.vramBudget) && String(f.vramBudget) !== 'auto') args.push('--vram-budget', String(f.vramBudget));
  if (!isEmpty(f.ramBudget)) args.push('--ram-budget', String(f.ramBudget));
  if (!isEmpty(f.spillDir)) args.push('--spill-dir', String(f.spillDir).trim());
  if (!isEmpty(f.vaeDecQuant)) args.push('--quant', `vae-video-dec=${String(f.vaeDecQuant).trim()}`);
  if (!isEmpty(f.models)) args.push('--models', String(f.models).trim());
  if (!isEmpty(f.device) && num(f.device) !== 0) args.push('--device', String(Math.round(num(f.device))));
  if (BOOL_TRUE(f.offline)) args.push('--offline');
  return { args, pretty: prettyArgs(args) };
}

function validatePull(form) {
  const errors = [];
  const warnings = [];
  const f = form || {};
  const recipe = String(f.recipe || '').trim();
  if (!recipe) {
    errors.push({ field: 'recipe', msg: '请选择或输入配方名称（如 ref2va）' });
  } else if (!/^[A-Za-z0-9._-]+$/.test(recipe)) {
    errors.push({ field: 'recipe', msg: '配方名称仅允许字母、数字及 . _ -' });
  }
  if (!isEmpty(f.gpu)) {
    const g = String(f.gpu).trim().toLowerCase();
    if (g !== 'auto' && g !== 'off' && !/^sm_\d+$/.test(g)) {
      errors.push({ field: 'gpu', msg: '--gpu 仅支持 auto / off / sm_<n>（如 sm_86、sm_89、sm_120）' });
    }
  }
  if (f.quants && typeof f.quants === 'object') {
    for (const [k, v] of Object.entries(f.quants)) {
      if (isEmpty(v)) continue;
      if (!/^[a-z0-9-]+$/i.test(k) || !/^[a-z0-9:._-]+$/i.test(String(v).trim())) {
        errors.push({ field: 'quants', msg: `无效的 --quant 参数：${k}=${v}` });
      }
    }
  }
  if (!isEmpty(f.hfEndpoint)) {
    const ep = String(f.hfEndpoint).trim();
    if (!/^https?:\/\/[^\s]+$/i.test(ep)) {
      errors.push({ field: 'hfEndpoint', msg: 'HF_ENDPOINT 需为 http:// 或 https:// 地址（如 https://hf-mirror.com）' });
    }
  }
  return { errors, warnings };
}

function buildPullArgs(form) {
  const f = form || {};
  const args = [];
  const recipe = String(f.recipe || '').trim();
  if (recipe) args.push(recipe);
  if (!isEmpty(f.models)) args.push('--models', String(f.models).trim());
  if (!isEmpty(f.gpu) && String(f.gpu).trim().toLowerCase() !== 'off') {
    args.push('--gpu', String(f.gpu).trim().toLowerCase());
  }
  if (f.quants && typeof f.quants === 'object') {
    for (const [k, v] of Object.entries(f.quants)) {
      if (isEmpty(v)) continue;
      args.push('--quant', `${k}=${String(v).trim()}`);
    }
  }
  if (BOOL_TRUE(f.offline)) args.push('--offline');
  else args.push('--yes');
  return { args, pretty: prettyArgs(args) };
}

module.exports = {
  buildArgs,
  validate,
  buildRefmodArgs,
  validateRefmod,
  buildQuantizeArgs,
  validateQuantize,
  buildDecodeArgs,
  validateDecode,
  buildPullArgs,
  validatePull,
  prettyArgs,
  tokenize,
  loraSpec,
  refmodSpec,
  extendSpec,
  parseAudioWindowMs,
};
