'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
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
  tokenize,
  loraSpec,
  refmodSpec,
  extendSpec,
  parseAudioWindowMs,
} = require('../cmdbuilder');

describe('cmdbuilder helpers', () => {
  it('parseAudioWindowMs parses valid ranges and rejects invalid ones', () => {
    assert.deepEqual(parseAudioWindowMs('0s-5s'), { start: 0, end: 5000 });
    assert.deepEqual(parseAudioWindowMs('500ms-2.5s'), { start: 500, end: 2500 });
    assert.equal(parseAudioWindowMs('5s-5s'), null);
    assert.equal(parseAudioWindowMs('6s-2s'), null);
    assert.equal(parseAudioWindowMs('bad'), null);
  });

  it('tokenize handles quoted arguments and spaces', () => {
    assert.deepEqual(tokenize('--prompt "hello world" --steps 4'), ['--prompt', 'hello world', '--steps', '4']);
    assert.deepEqual(tokenize("--foo 'bar baz'"), ['--foo', 'bar baz']);
  });

  it('loraSpec / refmodSpec / extendSpec format specs cleanly', () => {
    assert.equal(loraSpec({ file: 'a.safetensors', strength: 0.8, mode: 'branch' }), 'a.safetensors:0.8:branch');
    assert.equal(loraSpec({ file: 'a.safetensors', strength: 1, mode: 'fold' }), 'a.safetensors:1:fold');
    assert.equal(loraSpec({ file: 'a.safetensors', strength: 1, mode: 'none' }), 'a.safetensors:1');
    assert.equal(refmodSpec({ name: 'hero', strength: 0.7, copies: 2 }), 'hero:0.7:2');
    assert.equal(extendSpec({ path: 'clip.mp4', frames: 22, noAudio: true }), 'clip.mp4:22:no-audio');
    assert.equal(extendSpec({ path: 'seg1.safetensors', frames: 39, anchor: 'tail' }), 'seg1.safetensors:39:tail');
    assert.equal(extendSpec({ path: 'clip.mp4', at: 0, anchor: 'head', soft: true }), 'clip.mp4:at=0:head:soft');
  });
});

describe('validate()', () => {
  it('requires prompt for standard render unless upscale or fromFile', () => {
    const r1 = validate({ scenario: 't2v', frames: 73 });
    assert.ok(r1.errors.some((e) => e.field === 'prompt'));

    const r2 = validate({ scenario: 'upscale', input: 'a.mp4', upscaler: 'relayvsr' });
    assert.ok(!r2.errors.some((e) => e.field === 'prompt'));

    const r3 = validate({ scenario: 't2v', fromFile: 'req.json' });
    assert.ok(!r3.errors.some((e) => e.field === 'prompt'));
  });

  it('warns when video frames do not match 17k+5', () => {
    const r = validate({ prompt: 'a cat', frames: 50 });
    assert.ok(r.warnings.some((w) => w.field === 'frames'));
    const ok = validate({ prompt: 'a cat', frames: 73 });
    assert.ok(!ok.warnings.some((w) => w.field === 'frames'));
  });

  it('rejects multi-frame with image checkpoint', () => {
    const r = validate({ prompt: 'portrait', checkpoint: 'minimax_image_v1.safetensors', frames: 22 });
    assert.ok(r.errors.some((e) => e.field === 'frames'));
  });

  it('rejects --shots conflicts with old resident mode and prompt, allows resident on v0.5.26+', () => {
    const r = validate({
      engineMode: 'resident',
      prompt: 'conflict',
      shots: [{ prompt: 'shot 1', frames: 22, seconds: 2 }],
    }, { capabilities: { serveShots: false } });
    const msgs = r.errors.map((e) => e.msg).join('\n');
    assert.match(msgs, /CLI/);
    assert.match(msgs, /--prompt/);
    assert.match(msgs, /frames 与 seconds/);

    const rNew = validate({
      engineMode: 'resident',
      shots: [{ prompt: 'shot 1', frames: 22 }],
    }, { capabilities: { serveShots: true } });
    assert.equal(rNew.errors.length, 0);
  });

  it('validates --pins bounds and conflicts with firstFrame/lastFrame', () => {
    const r = validate({
      prompt: 'test',
      frames: 22,
      firstFrame: 'first.png',
      lastFrame: 'last.png',
      refs: [{ path: 'a.png', kind: 'image' }, { path: 'b.png', kind: 'image' }],
      pins: '0,21',
    });
    const msgs = r.errors.map((e) => e.msg).join('\n');
    assert.match(msgs, /--first-frame/);
    assert.match(msgs, /--last-frame/);

    const allNone = validate({
      prompt: 'test',
      frames: 22,
      refs: [{ path: 'a.png', kind: 'image' }],
      pins: 'none',
    });
    assert.ok(allNone.errors.some((e) => e.field === 'pins'));
  });

  it('rejects video refs and keyframes in still mode (frames=1)', () => {
    const r = validate({
      prompt: 'still',
      frames: 1,
      firstFrame: 'a.png',
      refs: [{ path: 'v.mp4', kind: 'video' }],
    });
    assert.ok(r.errors.some((e) => e.field === 'refs'));
    assert.ok(r.errors.some((e) => e.field === 'frames'));
  });
});

describe('buildArgs()', () => {
  it('builds basic t2v args with prompt, checkpoint, steps and lora', () => {
    const { args, pretty } = buildArgs({
      prompt: 'a sunset over ocean',
      checkpoint: 'model.safetensors',
      steps: 4,
      frames: 73,
      loras: [{ file: 'turbo.safetensors', strength: 0.9, mode: 'fold' }],
    });
    assert.ok(args.includes('--prompt'));
    assert.ok(args.includes('a sunset over ocean'));
    assert.ok(args.includes('--checkpoint'));
    assert.ok(args.includes('model.safetensors'));
    assert.ok(args.includes('--lora'));
    assert.ok(args.includes('turbo.safetensors:0.9:fold'));
    assert.ok(pretty.includes('a sunset over ocean'));
  });

  it('emits --preload-codecs off even though off is the UI default', () => {
    const withOff = buildArgs({ prompt: 'test', preloadCodecs: 'off' }).args;
    const idx = withOff.indexOf('--preload-codecs');
    assert.ok(idx >= 0 && withOff[idx + 1] === 'off');

    const withEmpty = buildArgs({ prompt: 'test', preloadCodecs: '' }).args;
    assert.ok(!withEmpty.includes('--preload-codecs'));
  });

  it('emits and validates --prefix-noise-aug (v0.6.0+) and never emits removed --tst', () => {
    const clean = buildArgs({ prompt: 'test', frames: 73, tstEnabled: true, tst: 0.2 }, { capabilities: { prefixNoiseAug: true } }).args;
    assert.ok(!clean.includes('--tst'));

    const withAug = buildArgs({ prompt: 'test', frames: 73, prefixNoiseAug: 0.08 }, { capabilities: { prefixNoiseAug: true } }).args;
    const idx = withAug.indexOf('--prefix-noise-aug');
    assert.ok(idx >= 0 && withAug[idx + 1] === '0.08');

    const badRange = validate({ prompt: 'test', prefixNoiseAug: 0.8 }, { capabilities: { prefixNoiseAug: true } });
    assert.ok(badRange.errors.some((e) => e.field === 'prefixNoiseAug'));

    const conflict = validate({ prompt: 'test', prefixNoiseAug: 0.05, canvas: 'a.mp4' }, { capabilities: { prefixNoiseAug: true } });
    assert.ok(conflict.errors.some((e) => e.field === 'prefixNoiseAug' && /--canvas/.test(e.msg)));
  });

  it('keeps --size verbatim for --latent-upscaler and enforces official mutual exclusions', () => {
    const built = buildArgs({
      prompt: 'test',
      size: '960x544',
      steps: 6,
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':4+2',
    }, { capabilities: { latentUpscaler: true } }).args;
    const szIdx = built.indexOf('--size');
    assert.equal(built[szIdx + 1], '960x544');
    const luIdx = built.indexOf('--latent-upscaler');
    assert.equal(built[luIdx + 1], 'up.safetensors:4+2');
    assert.equal(built[built.indexOf('--window-frames') + 1], '0');

    // pi-H3 DWD + latentUpscaler dedicated route: emit full-clip positive --window-frames to bypass tela 0.5.26 stage-2 auto-window bug
    const pih3TwoStage = buildArgs({
      prompt: 'test',
      size: '960x544',
      frames: 192,
      dwdAdapter: 'pi_h3_4step_dwd_adapter_int8_convrot.safetensors',
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':2+2:size=1920x1088',
    }, { capabilities: { latentUpscaler: true } }).args;
    assert.equal(pih3TwoStage[pih3TwoStage.indexOf('--window-frames') + 1], '192');

    // pi-H3 DWD without latentUpscaler keeps --window-frames 0
    const pih3SingleStage = buildArgs({
      prompt: 'test',
      frames: 192,
      dwdAdapter: 'pi_h3_4step_dwd_adapter_int8_convrot.safetensors',
    }, { capabilities: { latentUpscaler: true } }).args;
    assert.equal(pih3SingleStage[pih3SingleStage.indexOf('--window-frames') + 1], '0');

    const badSplit = validate({
      prompt: 'test',
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':denoise=0.5:split=0.8',
    }, { capabilities: { latentUpscaler: true } });
    assert.ok(badSplit.errors.some((e) => e.field === 'latentUpscalerSpec' && /split/.test(e.msg)));

    const badSplitBound = validate({
      prompt: 'test',
      knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':4+2:split=0.8',
    }, { capabilities: { latentUpscaler: true } });
    assert.ok(badSplitBound.errors.some((e) => e.field === 'latentUpscalerSpec' && /0\.8/.test(e.msg)));

    const conflict = validate({
      prompt: 'test',
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':4+2',
      stopAfterStep: 4,
      upscaler: 'relayvsr',
      controlnet: 'cn.safetensors',
    }, { capabilities: { latentUpscaler: true, stopAfterStep: true, controlnet: true } });
    assert.ok(conflict.errors.some((e) => e.field === 'stopAfterStep'));
    assert.ok(conflict.errors.some((e) => e.field === 'upscaler'));
    assert.ok(conflict.errors.some((e) => e.field === 'controlnet'));

    const sameSizeNoDenoise = validate({
      prompt: 'test',
      latentUpscaler: 'none',
      latentUpscalerSpec: ':x2',
    }, { capabilities: { latentUpscaler: true } });
    assert.ok(sameSizeNoDenoise.errors.some((e) => e.field === 'latentUpscalerSpec'));

    const badSparkWarmup = validate({
      prompt: 'test',
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':x2:spark-warmup=0.1',
    }, { capabilities: { latentUpscaler: true } });
    assert.ok(badSparkWarmup.errors.some((e) => e.field === 'latentUpscalerSpec' && /spark-warmup/.test(e.msg)));

    const latentExtendConflict = validate({
      prompt: 'test',
      extends: [{ path: 'seg1.safetensors', frames: 39 }],
      latentUpscaler: 'up.safetensors',
      latentUpscalerSpec: ':4+2',
    }, { capabilities: { latentUpscaler: true, extend: true } });
    assert.ok(latentExtendConflict.errors.some((e) => e.field === 'latentUpscalerSpec' && /Latent --extend/.test(e.msg)));
  });

  it('emits and validates --resume-step', () => {
    const args = buildArgs({
      prompt: 'test',
      canvas: 'pass1.safetensors',
      resumeStep: 4,
    }, { capabilities: { resumeStep: true } }).args;
    const idx = args.indexOf('--resume-step');
    assert.ok(idx >= 0 && args[idx + 1] === '4');

    const bad = validate({
      prompt: 'test',
      canvas: 'pass1.mp4',
      denoise: 0.5,
      resumeStep: 4,
      spectral: 'on',
    }, { capabilities: { resumeStep: true, spectral: true } });
    assert.ok(bad.errors.some((e) => e.field === 'canvas'));
    assert.ok(bad.errors.some((e) => e.field === 'denoise'));
    assert.ok(bad.errors.some((e) => e.field === 'spectral'));
  });
});

describe('refmod & quantize builders', () => {
  it('validates and builds refmod args', () => {
    const bad = validateRefmod({ refs: [{ path: 'a.mp4', window: '0-2s' }], output: '../bad.safetensors' });
    assert.ok(bad.errors.length >= 2);

    const good = validateRefmod({ refs: [{ path: 'a.png', size: '512' }], output: 'hero.safetensors', retention: '0.8' });
    assert.equal(good.errors.length, 0);
    const { args } = buildRefmodArgs({ refs: [{ path: 'a.png', size: '512' }], output: 'hero.safetensors', retention: '0.8' });
    assert.deepEqual(args, ['--ref', 'a.png:512', '-o', 'hero.safetensors', '--retention', '0.8']);
  });

  it('validates and builds quantize args', () => {
    const bad = validateQuantize({ in: 'qwen3vl.safetensors', output: 'out.safetensors', loras: [{ file: 'x.safetensors' }] });
    assert.ok(bad.errors.some((e) => e.field === 'loras'));

    const warn = validateQuantize({ in: 'dit.safetensors', output: 'out.safetensors', format: 'nvfp4' });
    assert.equal(warn.errors.length, 0);
    assert.ok(warn.warnings.some((w) => w.field === 'actScales'));

    const { args } = buildQuantizeArgs({
      in: 'dit.safetensors',
      output: 'out.safetensors',
      format: 'int4',
      loras: [{ file: 'l.safetensors', strength: 0.5 }],
    });
    assert.deepEqual(args, ['--in', 'dit.safetensors', '-o', 'out.safetensors', '--format', 'int4', '--lora', 'l.safetensors:0.5']);
  });
});

describe('decode & pull builders (v0.5.26+ / v0.6.0+)', () => {
  it('validates and builds tela decode args', () => {
    const bad = validateDecode({
      inputs: [{ path: 'seg1.safetensors', overlap: '22' }, { path: 'bad.mp4' }],
      output: '../out.avi',
    });
    assert.ok(bad.errors.length >= 3);

    const form = {
      inputs: [{ path: 'seg1.safetensors' }, { path: 'seg2.safetensors', overlap: '22' }],
      output: 'continued.mp4',
      overlap: 'auto',
      videoCodec: 'h264_nvenc',
      vaeDecQuant: 'fp16',
    };
    const v = validateDecode(form);
    assert.equal(v.errors.length, 0);
    const { args } = buildDecodeArgs(form);
    assert.deepEqual(args, [
      'seg1.safetensors',
      'seg2.safetensors:overlap=22',
      '-o', 'continued.mp4',
      '--overlap', 'auto',
      '--video-codec', 'h264_nvenc',
      '--quant', 'vae-video-dec=fp16',
    ]);
  });

  it('validates and builds tela pull args', () => {
    const bad = validatePull({ recipe: '../bad', gpu: 'invalid', hfEndpoint: 'ftp://bad' });
    assert.ok(bad.errors.length >= 3);

    const form = {
      recipe: 'ref2va',
      gpu: 'auto',
      quants: { dit: 'w4a8', text: 'w4a8' },
      offline: false,
    };
    assert.equal(validatePull(form).errors.length, 0);
    assert.deepEqual(buildPullArgs(form).args, [
      'ref2va', '--gpu', 'auto', '--quant', 'dit=w4a8', '--quant', 'text=w4a8', '--yes',
    ]);

    const offlineArgs = buildPullArgs({ recipe: 'ref2va', offline: true }).args;
    assert.ok(offlineArgs.includes('--offline'));
    assert.ok(!offlineArgs.includes('--yes'));
  });
});
