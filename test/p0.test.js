'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function httpReq(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined && body !== null
      ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
      : null;
    const headers = data
      ? { 'Content-Type': 'application/json', 'Content-Length': data.length }
      : {};
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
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

async function testServerDraftAndResidentErrors() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-web-p0-'));
  const port = 3198;
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    TELA_OUTPUT_DIR: path.join(tmpDir, 'output'),
    TELA_WEB_UPLOADS: path.join(tmpDir, 'uploads'),
    TELA_WEB_JOBS_FILE: path.join(tmpDir, 'jobs.json'),
    TELA_WEB_DRAFT_FILE: path.join(tmpDir, 'draft.json'),
  };
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, windowsHide: true });
  try {
    // 等待 server.js 就绪
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await httpReq(port, 'GET', '/api/resident');
        if (r.status === 200) { ready = true; break; }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.strictEqual(ready, true, 'server.js 未在预期时间内启动');

    // 1. P0-1: POST /api/draft 不再因 readJson 未定义崩溃
    const draftPayload = { savedAt: 12345, scenario: 't2v', form: { prompt: 'hello world' } };
    const postOk = await httpReq(port, 'POST', '/api/draft', draftPayload);
    assert.strictEqual(postOk.status, 200);
    assert.strictEqual(postOk.json.ok, true);

    const getOk = await httpReq(port, 'GET', '/api/draft');
    assert.strictEqual(getOk.status, 200);
    assert.deepStrictEqual(getOk.json.draft, draftPayload);

    // 边界：非法 JSON 和数组 JSON 应被 400 拒绝
    const postBadJson = await httpReq(port, 'POST', '/api/draft', '{broken');
    assert.strictEqual(postBadJson.status, 400);
    const postArr = await httpReq(port, 'POST', '/api/draft', '[1,2,3]');
    assert.strictEqual(postArr.status, 400);

    const delOk = await httpReq(port, 'DELETE', '/api/draft');
    assert.strictEqual(delOk.status, 200);

    // 2. P0-2: /api/resident & /api/resident/free 未就绪返回 409
    const resInit = await httpReq(port, 'GET', '/api/resident');
    assert.strictEqual(resInit.status, 200);
    assert.strictEqual(resInit.json.resident.state, 'stopped');

    const freeErr = await httpReq(port, 'POST', '/api/resident/free', {});
    assert.strictEqual(freeErr.status, 409);
    assert.strictEqual(freeErr.json.ok, false);

    console.log('PASS testServerDraftAndResidentErrors');
  } finally {
    try { srv.kill(); } catch (_) {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testJobManagerResidentProtocolMock() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-web-mock-'));
  process.env.TELA_OUTPUT_DIR = path.join(tmpDir, 'output');
  process.env.TELA_WEB_UPLOADS = path.join(tmpDir, 'uploads');
  process.env.TELA_WEB_JOBS_FILE = path.join(tmpDir, 'jobs.json');
  process.env.TELA_WEB_DRAFT_FILE = path.join(tmpDir, 'draft.json');

  // 清理缓存以加载新 env 配置
  delete require.cache[require.resolve('../config')];
  delete require.cache[require.resolve('../jobs')];
  const { JobManager } = require('../jobs');

  const calls = [];
  let deletedIds = [];
  let pollCount = 0;
  let holdJob = false;

  const mockSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      calls.push({ method: req.method, url: req.url, ct: req.headers['content-type'] || '', bodyLen: bodyStr.length });

      if (req.url === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, ready: true, status: 'ok', vram_free_mb: 8888, vram_total_mb: 10239 }));
      }
      if (req.url === '/free' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, status: 'ok', vram_free_mb: 9500, vram_total_mb: 10239 }));
      }
      if (req.url === '/v1/videos' && req.method === 'POST') {
        pollCount = 0;
        const parsed = JSON.parse(bodyStr);
        assert.ok(parsed.prompt, 'POST /v1/videos must include prompt');
        res.writeHead(202, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'vid_mock_1', status: 'queued', progress: 0, elapsed_s: 0 }));
      }
      if (req.url === '/v1/videos/vid_mock_1' && req.method === 'GET') {
        pollCount++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (holdJob || pollCount === 1) {
          return res.end(JSON.stringify({ id: 'vid_mock_1', status: 'in_progress', progress: 42, elapsed_s: 1.5 }));
        }
        return res.end(JSON.stringify({
          id: 'vid_mock_1',
          status: 'completed',
          progress: 100,
          elapsed_s: 2.5,
          tela: { encode_ms: 500, dit_ms: 1500, decode_ms: 500, wall_ms: 2500 },
        }));
      }
      if (req.url === '/v1/videos/vid_mock_1/content' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        return res.end(Buffer.from('MOCK_MP4_BYTES'));
      }
      if (req.url === '/v1/videos/vid_mock_1' && req.method === 'DELETE') {
        deletedIds.push('vid_mock_1');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ deleted: true, id: 'vid_mock_1' }));
      }
      if (req.url === '/v1/images/generations' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          data: [{ b64_json: Buffer.from('MOCK_PNG').toString('base64') }],
          output_format: 'png',
        }));
      }
      if (req.url === '/v1/images/edits' && req.method === 'POST') {
        assert.ok((req.headers['content-type'] || '').includes('multipart/form-data'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          data: [{ b64_json: Buffer.from('MOCK_EDIT_PNG').toString('base64') }],
          output_format: 'png',
        }));
      }
      res.writeHead(404);
      res.end('not found');
    });
  });

  await new Promise((resolve) => mockSrv.listen(0, '127.0.0.1', resolve));
  const mockPort = mockSrv.address().port;

  try {
    const jm = new JobManager();
    jm.resident.port = mockPort;
    jm.resident.state = 'ready';
    jm.resident.proc = { pid: 99999, kill() {} };

    // 1. 视频路径
    const vidJob = jm.create({
      scenario: 't2v',
      engineMode: 'resident',
      prompt: 'test video',
      size: '512x288',
      frames: 5,
      outputPath: 'mock_out.mp4',
      outputExt: '.mp4',
    });
    await new Promise((resolve) => {
      const check = () => (vidJob.status === 'done' || vidJob.status === 'failed') ? resolve() : setTimeout(check, 50);
      check();
    });
    assert.strictEqual(vidJob.status, 'done');
    assert.strictEqual(fs.readFileSync(vidJob.outputPath, 'utf8'), 'MOCK_MP4_BYTES');
    assert.ok(deletedIds.includes('vid_mock_1'), '完成后必须 DELETE 清理服务端任务');
    assert.strictEqual(vidJob.state.stages.sample, 1500);

    // 2. 静帧 generations 路径
    const imgJob = jm.create({
      scenario: 'still',
      engineMode: 'resident',
      prompt: 'test still',
      size: '512x288',
      frames: 1,
      outputPath: 'mock_still.png',
      outputExt: '.png',
    });
    await new Promise((resolve) => {
      const check = () => (imgJob.status === 'done' || imgJob.status === 'failed') ? resolve() : setTimeout(check, 50);
      check();
    });
    assert.strictEqual(imgJob.status, 'done');
    assert.strictEqual(fs.readFileSync(imgJob.outputPath, 'utf8'), 'MOCK_PNG');

    // 3. 静帧 edits 路径（带参考图）
    const refImg = path.join(tmpDir, 'ref.png');
    fs.writeFileSync(refImg, 'FAKE_PNG_DATA');
    const editJob = jm.create({
      scenario: 'still',
      engineMode: 'resident',
      prompt: 'test edit',
      size: '512x288',
      frames: 1,
      refs: [{ path: refImg, kind: 'image' }],
      outputPath: 'mock_edit.png',
      outputExt: '.png',
    });
    await new Promise((resolve) => {
      const check = () => (editJob.status === 'done' || editJob.status === 'failed') ? resolve() : setTimeout(check, 50);
      check();
    });
    assert.strictEqual(editJob.status, 'done');
    assert.strictEqual(fs.readFileSync(editJob.outputPath, 'utf8'), 'MOCK_EDIT_PNG');

    // 4. freeResident()
    const freeRes = await jm.freeResident();
    assert.strictEqual(freeRes.free.vram_free_mb, 9500);

    // 5. cancel() 中止运行中的常驻视频任务
    deletedIds = [];
    holdJob = true;
    const cancelJob = jm.create({
      scenario: 't2v',
      engineMode: 'resident',
      prompt: 'cancel me',
      size: '512x288',
      frames: 5,
      outputPath: 'mock_cancel.mp4',
      outputExt: '.mp4',
    });
    await new Promise((resolve) => {
      const check = () => cancelJob._residentVideoId ? resolve() : setTimeout(check, 20);
      check();
    });
    const okCancel = jm.cancel(cancelJob.id);
    assert.strictEqual(okCancel, true);
    assert.strictEqual(cancelJob.status, 'cancelled');
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(deletedIds.includes('vid_mock_1'), 'cancel() 必须调用 DELETE /v1/videos/{id}');

    // 6. remove()：仅删记录 / 连同输出文件删除 / 越界保护 / 运行中拒绝
    const recOnlyRes = jm.remove(editJob.id, { deleteFiles: false });
    assert.strictEqual(recOnlyRes.ok, true);
    assert.strictEqual(jm.get(editJob.id), undefined);
    assert.strictEqual(fs.existsSync(editJob.outputPath), true, '仅删除记录时应保留输出文件');

    const withFileJob = {
      id: 'job_del_with_file',
      kind: 'render',
      status: 'done',
      outputPath: editJob.outputPath,
      logs: [],
      form: {},
      _subs: new Set(),
    };
    jm.jobs.set(withFileJob.id, withFileJob);
    const withFileRes = jm.remove(withFileJob.id, { deleteFiles: true });
    assert.strictEqual(withFileRes.ok, true);
    assert.strictEqual(withFileRes.deletedFiles.length, 1);
    assert.strictEqual(fs.existsSync(editJob.outputPath), false, '勾选删除文件时应删除输出目录内的文件');

    const outsideFile = path.join(tmpDir, 'outside.txt');
    fs.writeFileSync(outsideFile, 'KEEP_ME');
    const outsideJob = {
      id: 'job_del_outside',
      kind: 'render',
      status: 'done',
      outputPath: outsideFile,
      logs: [],
      form: {},
      _subs: new Set(),
    };
    jm.jobs.set(outsideJob.id, outsideJob);
    const outsideRes = jm.remove(outsideJob.id, { deleteFiles: true });
    assert.strictEqual(outsideRes.ok, true);
    assert.strictEqual(outsideRes.fileErrors.length, 1, '输出目录外的文件应拒绝删除并返回提示');
    assert.strictEqual(fs.existsSync(outsideFile), true, '输出目录外的文件不得被删除');

    const runningJob = { id: 'job_running', kind: 'render', status: 'running', logs: [], form: {}, _subs: new Set() };
    jm.jobs.set(runningJob.id, runningJob);
    const runRes = jm.remove(runningJob.id, { deleteFiles: true });
    assert.strictEqual(runRes.ok, false);
    assert.strictEqual(runRes.status, 400);

    const missingRes = jm.remove('job_not_found', { deleteFiles: true });
    assert.strictEqual(missingRes.ok, false);
    assert.strictEqual(missingRes.status, 404);

    console.log('PASS testJobManagerResidentProtocolMock');
  } finally {
    mockSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  await testServerDraftAndResidentErrors();
  await testJobManagerResidentProtocolMock();
  console.log('ALL P0 TESTS PASSED');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
