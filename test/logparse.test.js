'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { parseLine, looksFatal, stripAnsi, isHudNoise, extractHudText } = require('../logparse');

describe('logparse', () => {
  it('strips ANSI sequences and extracts HUD text', () => {
    assert.equal(stripAnsi('\x1b[32mready in 2.5 s\x1b[0m'), 'ready in 2.5 s');
    assert.equal(extractHudText('▀▀▀▀▀▀  step 2/4'), 'step 2/4');
    assert.equal(isHudNoise('▀▀▀▀▀▀▀'), true);
    assert.equal(isHudNoise('▀▀▀▀▀▀  done 3/4'), false);
  });

  it('parses structured tela render lines into state patches', () => {
    assert.deepEqual(
      parseLine('model dit=minimax_h3.safetensors [local]'),
      { model: { role: 'dit', path: 'minimax_h3.safetensors', source: 'local' } },
    );

    const load = parseLine('dit_load budget_mib=8192 resident=18/32');
    assert.equal(load.phase, 'loading');
    assert.equal(load.budgetMib, 8192);
    assert.deepEqual(load.resident, { cur: 18, total: 32 });

    const ready = parseLine('ready in 4.25 s');
    assert.equal(ready.phase, 'ready');
    assert.equal(ready.readySec, 4.25);

    const sched = parseLine('schedule source=steps steps=4 shift=6/3');
    assert.equal(sched.totalSteps, 4);
    assert.equal(sched.schedule.shift, '6/3');

    const step = parseLine('▀▀▀▀▀▀  done 3/4');
    assert.equal(step.phase, 'sampling');
    assert.equal(step.step, 3);
    assert.equal(step.totalSteps, 4);

    const saved = parseLine('saved K:\\tela\\output\\demo.mp4 (v1)');
    assert.equal(saved.phase, 'done');
    assert.equal(saved.outputPath, 'K:/tela/output/demo.mp4');
  });

  it('detects fatal errors via looksFatal()', () => {
    assert.equal(looksFatal('\x1b[31merror: out of memory\x1b[0m'), true);
    assert.equal(looksFatal('model.safetensors not found (searched: K:\\tela)'), true);
    assert.equal(looksFatal('ready in 1.2 s'), false);
  });
});
