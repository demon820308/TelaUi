'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function api(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined && body !== null
      ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
      : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runP2ServerTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-web-p2-'));
  const port = 3196;
  const jobsFile = path.join(tmpDir, 'jobs.json');
  const modelsDir = path.join(tmpDir, 'models');
  fs.mkdirSync(path.join(modelsDir, 'refmods'), { recursive: true });

  // 写入一条旧版无 kind 字段的历史任务，验证向后兼容
  fs.writeFileSync(jobsFile, JSON.stringify([
    { id: 'legacy_1', createdAt: 1000, scenario: 't2v', form: { prompt: 'old' }, args: [], cmd: 'tela render', status: 'done', progress: 100, phase: 'done', logs: [] },
  ]), 'utf8');

  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    COMFYUI_MODELS: 'K:\\ComfyUi\\ComfyUI\\ComfyUI\\models',
    TELA_MODELS: modelsDir,
    TELA_OUTPUT_DIR: path.join(tmpDir, 'output'),
    TELA_WEB_UPLOADS: path.join(tmpDir, 'uploads'),
    TELA_WEB_JOBS_FILE: jobsFile,
    TELA_WEB_DRAFT_FILE: path.join(tmpDir, 'draft.json'),
  };

  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, windowsHide: true });
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await api(port, 'GET', '/api/jobs'); if (r.status === 200) { ready = true; break; } } catch (_) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.strictEqual(ready, true, 'server.js 启动超时');

    // 1. 历史记录兼容 kind === 'render'
    const jobsRes = await api(port, 'GET', '/api/jobs');
    assert.strictEqual(jobsRes.json.jobs[0].kind, 'render');

    // 2. Storyboard CRUD & 校验 & preview
    const badSb = await api(port, 'POST', '/api/storyboards', { name: 'bad', shots: [{ frames: 73 }] });
    assert.strictEqual(badSb.status, 400);

    const sbSave = await api(port, 'POST', '/api/storyboards', {
      name: 'demo_story',
      shots: {
        shots: [
          { prompt: 'Shot 1 sunrise', frames: 73, chain: true },
          { prompt: 'Shot 2 night', seconds: 3.0, chain: false, refmod: 'dama:0.8' },
        ],
      },
    });
    assert.strictEqual(sbSave.status, 200);
    assert.strictEqual(sbSave.json.shots.length, 2);
    assert.strictEqual(sbSave.json.shots[1].chain, false);

    const sbList = await api(port, 'GET', '/api/storyboards');
    assert.strictEqual(sbList.status, 200);
    assert.strictEqual(sbList.json.storyboards.length, 1);

    const sbPreview = await api(port, 'POST', '/api/preview', {
      form: { shots: sbSave.json.shots, storyboardName: 'demo_story', frames: 73 },
    });
    assert.strictEqual(sbPreview.status, 200);
    assert.strictEqual(sbPreview.json.errors.length, 0);
    assert.ok(sbPreview.json.cmd.includes('--shots @'));
    assert.ok(!sbPreview.json.cmd.includes('--prompt'));

    // 3. RefMod preview & 校验 & 删除防穿越
    const rmPrev = await api(port, 'POST', '/api/refmod/preview', {
      form: {
        refs: [{ path: 'K:/tela/uploads/face.png', size: '1mp' }],
        output: 'dama',
        concept: 'character',
        retention: 'fully_preserved',
      },
    });
    assert.strictEqual(rmPrev.status, 200);
    assert.strictEqual(rmPrev.json.errors.length, 0);
    assert.ok(rmPrev.json.cmd.startsWith('tela refmod '));

    const rmBad = await api(port, 'POST', '/api/refmod', { form: { refs: [], output: '' } });
    assert.strictEqual(rmBad.status, 400);

    const rmTrav = await api(port, 'DELETE', '/api/refmods/..%2F..%2Fsecret.safetensors');
    assert.ok(rmTrav.status === 403 || rmTrav.status === 404);

    // 4. Quantize preview & 校验
    const qPrev = await api(port, 'POST', '/api/quantize/preview', {
      form: {
        in: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        output: 'out_nvfp4.safetensors',
        format: 'nvfp4',
        actScales: 'K:/tela/assets/h3-act-scales.safetensors',
        hadamard: '16',
      },
    });
    assert.strictEqual(qPrev.status, 200);
    assert.strictEqual(qPrev.json.errors.length, 0);
    assert.ok(qPrev.json.cmd.startsWith('tela quantize '));

    const qBad = await api(port, 'POST', '/api/quantize', {
      form: { in: 'qwen3vl_4b.safetensors', output: 'o.safetensors', loras: [{ file: 'x.safetensors' }] },
    });
    assert.strictEqual(qBad.status, 400);

    // 5. 真实执行一次轻量 tela refmod（1 张 64x64 PNG）验证真实 0.5.19 CLI 集成 + safetensors 元数据解析
    const pngPath = path.join(tmpDir, 'tiny.png');
    // 最小有效 1x1 RGB PNG（在内存中通过 zlib 构造，不依赖外部工具）
    const zlib = require('zlib');
    function crc32(buf) {
      let c = 0xffffffff;
      for (const b of buf) {
        c ^= b;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      }
      return (c ^ 0xffffffff) >>> 0;
    }
    function chunk(type, data) {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
      const t = Buffer.from(type, 'ascii');
      const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
      return Buffer.concat([len, t, data, crcBuf]);
    }
    const w = 32, h = 32;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc(h * (1 + w * 3), 128);
    for (let y = 0; y < h; y++) raw[y * (1 + w * 3)] = 0;
    const pngBuf = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    fs.writeFileSync(pngPath, pngBuf);

    const rmSubmit = await api(port, 'POST', '/api/refmod', {
      form: {
        refs: [{ path: pngPath }],
        output: 'p2_probe_refmod',
        name: 'P2 Probe',
        concept: 'character',
        retention: 'fully_preserved',
        description: 'p2 verification refmod',
        dtype: 'bf16',
      },
    });
    assert.strictEqual(rmSubmit.status, 200);
    assert.strictEqual(rmSubmit.json.job.kind, 'refmod');

    let finalRm = null;
    for (let i = 0; i < 60; i++) {
      const jr = await api(port, 'GET', `/api/jobs/${rmSubmit.json.job.id}`);
      finalRm = jr.json.job;
      if (finalRm.status === 'done' || finalRm.status === 'failed') {
        console.log('REFMOD JOB LOGS:\n' + jr.json.logs.map((l) => l.text).join('\n'));
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.strictEqual(finalRm.status, 'done', '真实 tela refmod 任务应成功完成');

    const rmList = await api(port, 'GET', '/api/refmods');
    assert.strictEqual(rmList.status, 200);
    const created = rmList.json.refmods.find((m) => m.name === 'p2_probe_refmod');
    assert.ok(created, 'GET /api/refmods 应扫描出新生成的 p2_probe_refmod');
    assert.strictEqual(created.writable, true);
    assert.strictEqual(created.meta.conceptType, 'character');
    console.log('Scanned baked RefMod metadata:', created.meta);

    const rmDel = await api(port, 'DELETE', `/api/refmods/${encodeURIComponent(created.file)}`);
    assert.strictEqual(rmDel.status, 200);

    const sbDel = await api(port, 'DELETE', '/api/storyboards/demo_story.json');
    assert.strictEqual(sbDel.status, 200);

    console.log('ALL P2 INTEGRATION TESTS PASSED');
  } finally {
    try { srv.kill(); } catch (_) {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runP2ServerTests().catch((e) => {
  console.error(e);
  process.exit(1);
});
