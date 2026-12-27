'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { compile, serializeDefs } = require('../workflow');

function makeBasicGraph(overrides = {}) {
  return {
    nodes: [
      { id: 'ck', type: 'CheckpointLoader', params: { checkpoint: 'model.safetensors' } },
      { id: 'pos', type: 'CLIPTextEncode', params: { text: 'a cinematic drone shot' } },
      { id: 'lat', type: 'EmptyLatent', params: { width: 832, height: 480, frames: overrides.frames ?? 73 } },
      { id: 'ks', type: 'KSampler', params: { steps: 4, cfg: overrides.cfg ?? 1.0, sampler: 'euler' } },
      { id: 'dec', type: 'VAEDecode', params: {} },
      { id: 'out', type: 'SaveVideo', params: { name: 'out.mp4' } },
    ],
    edges: [
      { from: 'ck', fromPort: 'model', to: 'ks', toPort: 'model' },
      { from: 'pos', fromPort: 'conditioning', to: 'ks', toPort: 'positive' },
      { from: 'lat', fromPort: 'latent', to: 'ks', toPort: 'latent' },
      { from: 'ks', fromPort: 'latent', to: 'dec', toPort: 'latent' },
      { from: 'dec', fromPort: 'image', to: 'out', toPort: 'image' },
    ],
  };
}

describe('workflow.compile()', () => {
  it('compiles a valid t2v graph into stages, args and nodeMap', () => {
    const res = compile(makeBasicGraph());
    assert.equal(res.errors.length, 0);
    assert.equal(res.stages.length, 1);
    const st = res.stages[0];
    assert.ok(st.args.includes('--checkpoint'));
    assert.ok(st.args.includes('model.safetensors'));
    assert.ok(st.args.includes('--prompt'));
    assert.ok(st.args.includes('a cinematic drone shot'));
    assert.ok(st.nodeMap.loading.includes('ck'));
    assert.ok(st.nodeMap.sampling.includes('ks'));
    assert.ok(st.nodeMap.decode.includes('dec'));
    assert.deepEqual(st.nodeMap.output, ['out']);
  });

  it('reports error when multi-frame graph has cfg > 1', () => {
    const res = compile(makeBasicGraph({ frames: 73, cfg: 3.5 }));
    assert.ok(res.errors.some((e) => /CFG/.test(e.msg)));
  });

  it('reports error when graph has no output node or dangling edges', () => {
    const res = compile({
      nodes: [{ id: 'n1', type: 'CLIPTextEncode', params: { text: 'hi' } }],
      edges: [{ from: 'n1', fromPort: 'cond', to: 'missing', toPort: 'positive' }],
    });
    assert.ok(res.errors.some((e) => /已删除/.test(e.msg)));
    assert.ok(res.errors.some((e) => /没有输出节点/.test(e.msg)));
  });

  it('expands PresetLoader and warns on unknown preset keys', () => {
    const g = makeBasicGraph();
    g.nodes.push({ id: 'pre', type: 'PresetLoader', params: { preset: 'fast' } });
    const res = compile(g, {
      presets: { fast: { steps: '6', spark: 'true', unknownFlag: '1' } },
    });
    assert.equal(res.errors.length, 0);
    assert.ok(res.warnings.some((w) => /unknownFlag/.test(w.msg)));
  });

  it('serializeDefs exposes sockets, defs and outputNodes', () => {
    const s = serializeDefs();
    assert.ok(s.sockets && typeof s.sockets === 'object');
    assert.ok(s.defs.KSampler);
    assert.ok(Array.isArray(s.outputNodes) && s.outputNodes.length > 0);
  });
});
