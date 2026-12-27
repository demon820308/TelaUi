'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const cfg = require('./config');
const { parseLine, looksFatal, stripAnsi, isHudNoise, extractHudText } = require('./logparse');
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
  prettyArgs,
} = require('./cmdbuilder');
const workflowModel = require('./workflow');

const http = require('http');
const MAX_LOG_LINES = 4000;
const MAX_CLI_LINES = 20000;
const RESIDENT_PORT = 8765;
const HTTP_ALLOWED_OPTIONS = new Set([
  'sampler', 'shift', 'knots', 'prompt-neg', 'guidance', 'slg', 'spectral',
  'spark', 'spark-topk', 'spark-warmup', 'spark-reblock-reuse', 'spark-min-rows',
  'step-cache', 'step-cache-thresh', 'step-cache-alpha', 'swiglu-quant',
  'reuse', 'reuse-blocks', 'reuse-anchor', 'reuse-schedule',
  'window-frames', 'window-overlap', 'window-blend', 'window-rope', 'prefix-noise-aug',
  'guide-megapixels', 'sheet-megapixels',
  'ref-tokens', 'ref-cache', 'ref-vlm-drop', 'ref-mask', 'keyframe-until', 'pins',
  'first-frame', 'last-frame', 'canvas', 'mask', 'extend', 'dub',
  'controlnet', 'control', 'dial',
  'denoise', 'diff-diffusion', 'facefix', 'remake', 'resume-step',
  'crf', 'pix-fmt', 'video-codec', 'video-preset',
  'refmod', 'upscaler', 'latent-upscaler',
]);

function mediaMime(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
  };
  return map[ext] || 'application/octet-stream';
}

function buildMultipartBuffer(fields, files) {
  const boundary = '----telaWebBoundary' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const parts = [];
  for (const [name, val] of fields) {
    if (val === undefined || val === null || val === '') continue;
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(val)}\r\n`,
      'utf8'
    ));
  }
  for (const f of files) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${path.basename(f.filename)}"\r\nContent-Type: ${f.mime}\r\n\r\n`,
      'utf8'
    ));
    parts.push(f.buf);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts),
  };
}

class JobManager extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map();
    this.queue = [];
    this.running = null;
    this.seq = 0;
    this.resident = {
      state: 'stopped',
      proc: null,
      checkpoint: '',
      signature: '',
      port: RESIDENT_PORT,
      startFree: false,
      idleUnloadSeconds: 0,
      error: null,
      health: null,
    };
    this._load();
  }

  residentStatus() {
    const r = this.resident;
    const h = r.health;
    return {
      state: r.state,
      checkpoint: r.checkpoint,
      port: r.port,
      pid: r.proc ? r.proc.pid : null,
      error: r.error,
      ready: !!(h && h.ready),
      vramLoaded: h && h.vram_loaded !== undefined ? !!h.vram_loaded : (r.state === 'ready'),
      startFree: !!r.startFree,
      idleUnloadSeconds: h && h.idle_unload_seconds != null ? Number(h.idle_unload_seconds) : (r.idleUnloadSeconds || 0),
      vramFreeMb: h && h.vram_free_mb != null ? h.vram_free_mb : null,
      vramTotalMb: h && h.vram_total_mb != null ? h.vram_total_mb : null,
      jobsInProgress: h && h.jobs_in_progress != null ? h.jobs_in_progress : 0,
    };
  }

  _residentRequest(method, urlPath, body, opts = {}) {
    const port = this.resident.port;
    const timeoutMs = opts.timeoutMs || 15000;
    return new Promise((resolve, reject) => {
      let payload = null;
      const headers = { ...(opts.headers || {}) };
      if (Buffer.isBuffer(body)) {
        payload = body;
        if (!headers['Content-Length']) headers['Content-Length'] = payload.length;
      } else if (body !== undefined && body !== null) {
        payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
        if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (opts.onDone) opts.onDone();
          const buf = Buffer.concat(chunks);
          if (opts.raw) {
            return resolve({ status: res.statusCode, headers: res.headers, buf });
          }
          const text = buf.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) { /* 非 JSON 响应 */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      if (opts.onReq) opts.onReq(req);
      req.on('error', (err) => {
        if (opts.onDone) opts.onDone();
        reject(err);
      });
      req.setTimeout(timeoutMs, () => {
        const err = new Error(`常驻服务请求超时 (${method} ${urlPath})`);
        err.statusCode = 504;
        req.destroy(err);
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  async refreshResidentHealth() {
    const r = this.resident;
    if (!r.proc) return this.residentStatus();
    try {
      const resp = await this._residentRequest('GET', '/health', null, { timeoutMs: 2000 });
      if (resp.status === 200 && resp.json) {
        r.health = resp.json;
        if (resp.json.ready) r.state = 'ready';
        else if (resp.json.status === 'loading') r.state = 'starting';
      }
    } catch (_) { /* 探活失败保留现有状态 */ }
    return this.residentStatus();
  }

  async stopResident() {
    const r = this.resident;
    const proc = r.proc;
    r.proc = null;
    r.state = 'stopped';
    r.checkpoint = '';
    r.signature = '';
    r.error = null;
    r.health = null;
    if (proc) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        if (proc.exitCode !== null || proc.signalCode !== null) return finish();
        proc.once('exit', finish);
        proc.once('close', finish);
        const timer = setTimeout(finish, 3000);
        try { proc.kill(); } catch (_) { finish(); }
      });
    }
    this.emit('resident:update', this.residentStatus());
    return this.residentStatus();
  }

  _waitPortFree(port, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    const tryBind = () => new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', () => resolve(false));
      srv.listen(port, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    return (async () => {
      while (Date.now() < deadline) {
        if (await tryBind()) return true;
        await new Promise((res) => setTimeout(res, 80));
      }
      return tryBind();
    })();
  }

  _findMissingDefaultPresetCheckpoint() {
    const presetPath = path.join(cfg.TELA_HOME, 'presets', 'default.txt');
    let raw = '';
    try { raw = fs.readFileSync(presetPath, 'utf8'); } catch (_) { return null; }
    let ckpt = '';
    for (const line of raw.split(/\r?\n/)) {
      const clean = line.replace(/#.*$/, '').trim();
      const m = clean.match(/^checkpoint\s*=\s*(.+)$/i);
      if (m) { ckpt = m[1].trim(); break; }
    }
    if (!ckpt) return null;
    if (path.isAbsolute(ckpt)) return fs.existsSync(ckpt) ? null : ckpt;
    const roots = [
      cfg.TELA_MODELS_ENV,
      path.join(cfg.TELA_HOME, 'models'),
      path.join(os.homedir(), '.tela', 'models'),
      path.join(os.homedir(), 'ComfyUI', 'models'),
    ].filter(Boolean);
    for (const root of roots) {
      for (const sub of ['diffusion_models', 'checkpoints', '']) {
        const candidate = sub ? path.join(root, sub, ckpt) : path.join(root, ckpt);
        if (fs.existsSync(candidate)) return null;
      }
    }
    return ckpt;
  }

  async ensureResident(opts) {
    const r = this.resident;
    const cfgOpts = typeof opts === 'string' ? { checkpoint: opts } : (opts || {});
    const ck = cfgOpts.checkpoint || '';
    const preset = cfgOpts.preset || '';
    const te = cfgOpts.textEncoder || '';
    const vb = cfgOpts.vramBudget || '';
    const ramBudget = cfgOpts.ramBudget || '';
    const spillDir = cfgOpts.spillDir || '';
    const pc = cfgOpts.preloadCodecs || '';
    const cudaGraph = cfgOpts.cudaGraph || '';
    const qkvChunk = cfgOpts.qkvChunk || '';
    const dwdAdapter = cfgOpts.dwdAdapter || '';
    const platoKey = cfgOpts.platoKey || '';
    const imageVae = cfgOpts.imageVae || '';
    const startFree = !!cfgOpts.startFree;
    const idleUnloadSeconds = Number.isFinite(Number(cfgOpts.idleUnloadSeconds))
      ? Math.max(0, Math.min(31536000, Math.round(Number(cfgOpts.idleUnloadSeconds))))
      : (r.idleUnloadSeconds || 0);
    const quantArgs = Array.isArray(cfgOpts.quantArgs) ? cfgOpts.quantArgs : [];
    const loraArgs = Array.isArray(cfgOpts.loraArgs) ? cfgOpts.loraArgs : [];
    const sig = JSON.stringify({
      ck, preset, te, vb, ramBudget, spillDir, pc, cudaGraph, qkvChunk,
      dwdAdapter, platoKey, imageVae, startFree, idleUnloadSeconds, quantArgs, loraArgs,
    });

    if (r.state === 'ready' && r.proc && r.signature === sig) {
      try {
        const h = await this._residentRequest('GET', '/health', null, { timeoutMs: 2000 });
        if (h.status === 200 && h.json && h.json.ok && h.json.ready) {
          r.health = h.json;
          return;
        }
      } catch (_) { /* 重新拉起 */ }
    }
    if (!ck && !preset) {
      const missingCkpt = this._findMissingDefaultPresetCheckpoint();
      if (missingCkpt) {
        const msg = `默认预设权重缺失（${missingCkpt}），请先在左侧选择主模型`;
        r.state = 'error';
        r.error = msg;
        this.emit('resident:update', this.residentStatus());
        throw new Error(msg);
      }
    }

    if (r.proc) await this.stopResident();
    await this._waitPortFree(r.port);

    r.state = 'starting';
    r.checkpoint = ck;
    r.signature = sig;
    r.startFree = startFree;
    r.idleUnloadSeconds = idleUnloadSeconds;
    r.error = null;
    r.health = null;
    this.emit('resident:update', this.residentStatus());

    // 仅绑定 127.0.0.1 本地回环，安全启用 --allow-local-paths 以直通本地素材与修饰符
    const args = ['serve', '--listen', `127.0.0.1:${r.port}`, '--allow-local-paths'];
    if (startFree) args.push('--start-free');
    if (idleUnloadSeconds > 0) args.push('--idle-unload-seconds', String(idleUnloadSeconds));
    if (ck) args.push('--checkpoint', ck);
    if (preset) args.push('--preset', preset);
    if (te) args.push('--text-encoder', te);
    if (vb) args.push('--vram-budget', vb);
    if (ramBudget) args.push('--ram-budget', ramBudget);
    if (spillDir) args.push('--spill-dir', spillDir);
    if (pc) args.push('--preload-codecs', pc);
    if (cudaGraph && cudaGraph !== 'off') args.push('--cuda-graph', cudaGraph);
    if (qkvChunk && qkvChunk !== 'auto') args.push('--qkv-chunk', qkvChunk);
    if (dwdAdapter) args.push('--dwd-adapter', dwdAdapter);
    if (platoKey) args.push('--plato-key', platoKey);
    if (imageVae && imageVae !== 'auto') args.push('--image-vae', imageVae);
    for (const q of quantArgs) args.push('--quant', q);
    for (const l of loraArgs) args.push('--lora', l);
    const env = { ...process.env };
    if (cfg.TELA_MODELS_ENV) env.COMFYUI_MODELS = cfg.TELA_MODELS_ENV;
    if (cfg.OUTPUT_DIR) env.TELA_OUTPUT_DIR = cfg.OUTPUT_DIR;

    const proc = spawn(cfg.TELA_BIN, args, { env, cwd: cfg.TELA_HOME, windowsHide: true });
    r.proc = proc;
    let errTail = '';
    const onBootData = (chunk) => {
      errTail = (errTail + chunk.toString('utf8')).slice(-2000);
    };
    proc.stdout.on('data', onBootData);
    proc.stderr.on('data', onBootData);
    proc.on('exit', (code) => {
      if (r.proc === proc) {
        r.proc = null;
        r.health = null;
        if (r.state !== 'stopped') {
          r.state = code && code !== 0 ? 'error' : 'stopped';
          if (code && code !== 0 && !r.error) {
            r.error = errTail.trim().split(/\r?\n/).pop() || `常驻服务退出码 ${code}`;
          }
        }
        this.emit('resident:update', this.residentStatus());
      }
    });

    // 通过 GET /health 轮询等待 ready === true（最多 120s）
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      if (r.proc !== proc || r.state === 'stopped' || r.state === 'error') {
        throw new Error(r.error || '常驻服务已停止');
      }
      try {
        const resp = await this._residentRequest('GET', '/health', null, { timeoutMs: 2000 });
        if (resp.status === 200 && resp.json) {
          r.health = resp.json;
          if (resp.json.ok === true && resp.json.ready === true) {
            r.state = 'ready';
            this.emit('resident:update', this.residentStatus());
            return;
          }
        }
      } catch (_) { /* 尚未监听，继续等待 */ }
      await new Promise((res) => setTimeout(res, 800));
    }
    r.state = 'error';
    r.error = '常驻服务启动超时';
    this.emit('resident:update', this.residentStatus());
    throw new Error('常驻服务启动超时');
  }

  async freeResident() {
    const r = this.resident;
    if (!r.proc || r.state !== 'ready') {
      const err = new Error('常驻服务未就绪，无法释放显存');
      err.statusCode = 409;
      throw err;
    }
    if (this.running) {
      const err = new Error('有任务正在执行，请等待完成或停止后再释放显存');
      err.statusCode = 409;
      throw err;
    }
    const resp = await this._residentRequest('POST', '/free', {}, { timeoutMs: 120000 });
    if (resp.status < 200 || resp.status >= 300) {
      const msg = (resp.json && (resp.json.error?.message || resp.json.error)) || resp.text || `HTTP ${resp.status}`;
      const err = new Error(`释放显存失败: ${msg}`);
      err.statusCode = resp.status >= 400 ? resp.status : 502;
      throw err;
    }
    await this.refreshResidentHealth();
    this.emit('resident:update', this.residentStatus());
    return { resident: this.residentStatus(), free: resp.json || { ok: true } };
  }

  /** 启动时读回上次会话的任务记录（日志只保留尾部，避免文件膨胀） */
  _load() {
    try {
      if (!fs.existsSync(cfg.JOBS_FILE)) return;
      const arr = JSON.parse(fs.readFileSync(cfg.JOBS_FILE, 'utf8'));
      if (!Array.isArray(arr)) return;
      for (const r of arr.slice(-80)) {
        if (!r || !r.id) continue;
        // 上次退出时仍在跑的任务，标记为中断
        if (r.status === 'running' || r.status === 'queued') {
          r.status = 'failed';
          r.phase = 'failed';
          r.exitCode = r.exitCode ?? null;
          r.logs = (r.logs || []).concat([{ t: Date.now(), text: '服务重启，任务被中断', level: 'error' }]);
        }
        r.kind = r.kind || 'render';
        r._proc = null;
        r._subs = new Set();
        this.jobs.set(r.id, r);
      }
    } catch (e) { /* 记录损坏就忽略 */ }
  }

  /** 落盘任务记录 */
  _persist() {
    try {
      const arr = Array.from(this.jobs.values())
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-80)
        .map((j) => ({
          id: j.id,
          kind: j.kind || 'render',
          createdAt: j.createdAt,
          startedAt: j.startedAt,
          finishedAt: j.finishedAt,
          scenario: j.scenario,
          form: j.form,
          args: j.args,
          cmd: j.cmd,
          status: j.status,
          progress: j.progress,
          phase: j.phase,
          exitCode: j.exitCode,
          outputPath: j.outputPath,
          outputUrl: j.outputUrl,
          previewUrl: j.previewUrl || null,
          warnings: j.warnings,
          errors: j.errors,
          state: j.state,
          logs: j.logs.slice(-300),
        }));
      cfg.atomicWriteFileSync(cfg.JOBS_FILE, JSON.stringify(arr), 'utf8');
    } catch (e) { /* 持久化失败不影响执行 */ }
  }

  /** 创建任务（仅入队，不执行）。支持 kind: 'render' | 'refmod' | 'quantize' | 'decode' | 'pull' */
  create(form, opts) {
    const kind = (opts && opts.kind) || (form && form.kind) || 'render';
    if (!['render', 'refmod', 'quantize', 'decode', 'pull'].includes(kind)) {
      throw new Error(`不支持的任务类型: ${kind}`);
    }
    const id = 'job_' + Date.now().toString(36) + '_' + (++this.seq);
    let built;
    let v;
    if (kind === 'refmod') {
      built = buildRefmodArgs(form);
      v = validateRefmod(form);
    } else if (kind === 'quantize') {
      built = buildQuantizeArgs(form);
      v = validateQuantize(form);
    } else if (kind === 'decode') {
      if (form && form.output && !path.isAbsolute(form.output)) {
        form.output = path.join(cfg.OUTPUT_DIR, form.output);
      }
      built = buildDecodeArgs(form);
      v = validateDecode(form);
    } else if (kind === 'pull') {
      built = buildPullArgs(form);
      v = validatePull(form);
    } else if (opts && Array.isArray(opts.args)) {
      // 工作流阶段：命令已由 workflow.js 编译好，这里不再走场景式构建
      built = { args: opts.args, pretty: prettyArgs(opts.args) };
      v = { errors: [], warnings: [] };
    } else {
      // 相对的输出文件名一律落到输出目录：tela 的 cwd 是 TELA_HOME，
      // 直接传裸文件名会写进 tela 安装根目录，成片库就扫不到了
      if (form && form.outputPath && !path.isAbsolute(form.outputPath)) {
        form.outputPath = path.join(cfg.OUTPUT_DIR, form.outputPath);
      }
      // --stop-after-step 要求输出为 .safetensors；未指定时自动落到输出目录
      if (form && form.stopAfterStep !== undefined && form.stopAfterStep !== '' && form.stopAfterStep !== null) {
        const k = Math.round(Number(form.stopAfterStep));
        if (k >= 1 && (!form.outputPath || !/\.safetensors$/i.test(String(form.outputPath)))) {
          const ts = new Date();
          const p = (n) => String(n).padStart(2, '0');
          const stamp = `${ts.getFullYear()}${p(ts.getMonth() + 1)}${p(ts.getDate())}_${p(ts.getHours())}${p(ts.getMinutes())}${p(ts.getSeconds())}`;
          const base = form.outputPath
            ? path.join(path.dirname(form.outputPath), path.basename(form.outputPath, path.extname(form.outputPath)))
            : path.join(cfg.OUTPUT_DIR, `${stamp}_${form.scenario || 'render'}_step${k}`);
          form.outputPath = `${base}.safetensors`;
        }
      }
      built = buildArgs(form, opts);
      v = validate(form, opts);
    }

    let hfToken = '';
    if (kind === 'pull' && form && form.hfToken) {
      hfToken = String(form.hfToken).trim();
      form = { ...form };
      delete form.hfToken;
    }
    const job = {
      id,
      kind,
      createdAt: Date.now(),
      scenario: kind === 'render' ? (form.scenario || 'custom') : kind,
      form,
      args: built.args,
      cmd: `tela ${kind} ${built.pretty}`,
      status: 'queued',          // queued | running | done | failed | cancelled
      progress: 0,
      phase: 'queued',
      state: {},                 // 解析自日志的指标
      logs: [],                  // { t, text, level }
      warnings: v.warnings,
      errors: v.errors,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      outputPath: null,
      outputUrl: null,
      previewUrl: null,
      _capabilities: opts && opts.capabilities ? opts.capabilities : null,
      _hfToken: hfToken,
      _proc: null,
      _subs: new Set(),
    };

    if (opts && typeof opts.onFinish === 'function') job._onFinish = opts.onFinish;
    if (opts && typeof opts.onLog === 'function') job._onLog = opts.onLog;

    this.jobs.set(id, job);
    this.queue.push(id);
    this._persist();
    this.emit('job:created', job);
    this._pump();
    return job;
  }

  /**
   * 创建工作流任务：把一张图编译成若干阶段，排队串行执行。
   * 每个阶段作为普通 render 任务进入队列执行，因此日志、预览、取消、
   * 任务历史全部复用现有机制。
   */
  createWorkflow(graph, opts = {}) {
    const compiled = workflowModel.compile(graph, {
      engineMode: opts.engineMode,
      presets: opts.presets,
    });
    if (compiled.errors.length) {
      const e = new Error('工作流校验未通过');
      e.compiled = compiled;
      throw e;
    }
    const id = 'job_' + Date.now().toString(36) + '_' + (++this.seq);
    const job = {
      id,
      kind: 'workflow',
      createdAt: Date.now(),
      scenario: 'workflow',
      form: { engineMode: opts.engineMode || 'resident' },
      args: [],
      cmd: compiled.stages.map((s) => s.cmd).join(' && '),
      status: 'queued',
      progress: 0,
      phase: 'queued',
      state: {
        stages: compiled.stages.map((s) => ({ nodeId: s.nodeId, label: s.label, status: 'pending', nodeMap: s.nodeMap || null })),
      },
      logs: [],
      warnings: compiled.warnings,
      errors: [],
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      outputPath: null,
      outputUrl: null,
      stages: compiled.stages,
      stageJobIds: [],
      capabilities: opts.capabilities || null,
      _proc: null,
      _subs: new Set(),
    };
    this.jobs.set(id, job);
    this.queue.push(id);
    this._persist();
    this.emit('job:created', job);
    this._pump();
    return job;
  }

  /** 等待某个任务结束，返回是否成功 */
  _awaitJob(id) {
    return new Promise((resolve) => {
      const settle = (ok) => {
        if (unsub) unsub();
        resolve(ok);
      };
      const unsub = this.subscribe(id, (event, payload) => {
        if (event === 'job:update' && ['done', 'failed', 'cancelled'].includes(payload.status)) {
          settle(payload.status === 'done');
        }
      });
      // 兜底：任务可能在订阅建立前就已结束
      const j = this.get(id);
      if (j && ['done', 'failed', 'cancelled'].includes(j.status)) {
        settle(j.status === 'done');
      }
    });
  }

  _markStage(job, index, status) {
    const st = job.state?.stages?.[index];
    if (!st) return;
    st.status = status;
    this._broadcast(job, 'job:state', {
      id: job.id,
      state: job.state,
      progress: job.progress,
      phase: job.phase,
    });
  }

  get(id) { return this.jobs.get(id); }

  list() {
    return Array.from(this.jobs.values())
      .map((j) => this.summary(j))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  summary(j) {
    const kind = j.kind || 'render';
    const f = j.form || {};
    const titlePrompt = kind === 'refmod'
      ? `RefMod: ${f.output || f.name || ''}`
      : kind === 'quantize'
        ? `Quantize: ${path.basename(String(f.in || ''))} -> ${f.format || 'nvfp4'}`
        : (f.prompt || (f.shotsPath ? `多镜头 ${path.basename(String(f.shotsPath))}` : ''));
    return {
      id: j.id,
      kind,
      createdAt: j.createdAt,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      scenario: j.scenario,
      cmd: j.cmd,
      status: j.status,
      progress: j.progress,
      phase: j.phase,
      exitCode: j.exitCode,
      outputPath: j.outputPath,
      outputUrl: j.outputUrl,
      previewUrl: j.previewUrl || null,
      warnings: j.warnings,
      errors: j.errors,
      state: j.state,
      logCount: j.logs.length,
      pid: j._proc ? j._proc.pid : (j.status === 'running' && j.form && j.form.engineMode === 'resident' && this.resident.proc ? this.resident.proc.pid : null),
      form: j.form,
      prompt: String(titlePrompt).slice(0, 160),
      elapsedSec: j.startedAt
        ? ((j.finishedAt || Date.now()) - j.startedAt) / 1000
        : 0,
    };
  }

  /** 取消任务（排队中直接移除，运行中中止 CLI 进程或常驻任务） */
  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === 'queued') {
      this.queue = this.queue.filter((x) => x !== id);
      this._finishCancelled(job, '任务已取消');
      return true;
    }
    if (job.status === 'running') {
      job._cancelRequested = true;
      if (job.kind === 'workflow') {
        // 工作流自身不持有进程，需要中止当前正在跑的阶段任务
        if (job._activeChildId) {
          try { this.cancel(job._activeChildId); } catch (_) { /* 阶段可能已结束 */ }
        }
        this._log(job, '已请求中止工作流', 'warn');
        return true;
      }
      if (job._proc) {
        try { job._proc.kill(); } catch (e) { /* 已退出 */ }
        return true;
      }
      if (job.form && job.form.engineMode === 'resident') {
        if (job._pollAbort) job._pollAbort();
        if (job._residentReq) {
          try { job._residentReq.destroy(new Error('cancelled')); } catch (_) { /* 忽略 */ }
        }
        if (job._residentVideoId) {
          const vid = job._residentVideoId;
          this._residentRequest('DELETE', `/v1/videos/${encodeURIComponent(vid)}`, null, { timeoutMs: 5000 })
            .then((resp) => {
              if (resp.status >= 200 && resp.status < 300) {
                this._log(job, `已清理服务端常驻任务 ${vid}`, 'warn');
              } else if (resp.status === 409) {
                this._log(job, `已停止轮询；服务端当前帧推理中暂无法通过 DELETE 中断 ${vid}，如需立即中止请点击「停止进程」`, 'warn');
              }
            })
            .catch(() => { /* 清理失败忽略 */ });
        }
        this._finishCancelled(job, '任务已取消');
        if (this.running === job.id) {
          this.running = null;
          this._pump();
        }
        return true;
      }
    }
    return false;
  }

  _finishCancelled(job, msg) {
    if (job.status === 'cancelled' || job.status === 'done' || job.status === 'failed') return;
    job.status = 'cancelled';
    job.phase = 'cancelled';
    job.finishedAt = Date.now();
    if (msg) this._log(job, msg, 'warn');
    this._broadcast(job, 'job:update', this.summary(job));
    this._persist();
    if (typeof job._onFinish === 'function') {
      const cb = job._onFinish;
      job._onFinish = null;
      try { cb(false, job); } catch (_) { /* 回调异常不影响任务 */ }
    }
  }

  /** 删除已结束任务的记录（可选一并删除输出目录内的成片文件） */
  remove(id, { deleteFiles = false } = {}) {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, status: 404, error: '任务不存在', deletedFiles: [], fileErrors: [] };
    if (job.status === 'running' || job.status === 'queued') {
      return { ok: false, status: 400, error: '任务运行中，无法删除', deletedFiles: [], fileErrors: [] };
    }
    const deletedFiles = [];
    const fileErrors = [];
    if (deleteFiles && job.outputPath) {
      const base = path.resolve(cfg.OUTPUT_DIR);
      const target = path.resolve(base, String(job.outputPath));
      const normBase = process.platform === 'win32' ? base.toLowerCase() : base;
      const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
      if (!normTarget.startsWith(normBase + path.sep)) {
        fileErrors.push('输出文件不在输出目录内，已跳过删除');
      } else {
        try {
          const st = fs.lstatSync(target);
          if (st.isFile()) {
            fs.unlinkSync(target);
            deletedFiles.push(target);
          }
        } catch (err) {
          if (err && err.code !== 'ENOENT') {
            fileErrors.push(err.message || '无法删除输出文件');
          }
        }
      }
    }
    this.jobs.delete(id);
    this._persist();
    this.emit('job:removed', id);
    return { ok: true, deletedFiles, fileErrors };
  }

  /** 订阅某任务的实时事件（SSE 用） */
  subscribe(id, fn) {
    const job = this.jobs.get(id);
    if (!job) return null;
    job._subs.add(fn);
    return () => job._subs.delete(fn);
  }

  _broadcast(job, event, payload) {
    for (const fn of job._subs) {
      try { fn(event, payload); } catch (e) { /* 订阅者异常不影响任务 */ }
    }
    this.emit(event, job);
  }

  _log(job, text, level, replace) {
    const entry = { t: Date.now(), text, level: level || 'info', ...(replace ? { replace: true } : {}) };
    if (replace && job.logs.length) {
      job.logs[job.logs.length - 1] = entry;
    } else {
      if (job.logs.length >= MAX_LOG_LINES) job.logs.shift();
      job.logs.push(entry);
    }
    // 工作流父任务用这个钩子镜像子阶段日志（挂在 job 上，避免订阅竞态漏掉首条）
    if (typeof job._onLog === 'function') {
      try { job._onLog(entry); } catch (_) { /* 回调异常不影响任务 */ }
    }
    this._broadcast(job, 'job:log', { id: job.id, entry });
  }

  _cli(job, text, stream, partial) {
    if (!Array.isArray(job._cli)) job._cli = [];
    const s = stream || 'out';
    const entry = { t: Date.now(), text: String(text), stream: s, partial: !!partial };
    const last = job._cli[job._cli.length - 1];
    if (last && last.partial && last.stream === s) {
      job._cli[job._cli.length - 1] = entry;
    } else {
      if (job._cli.length >= MAX_CLI_LINES) job._cli.shift();
      job._cli.push(entry);
    }
    this._broadcast(job, 'job:cli', { id: job.id, entry });
  }

  _pump() {
    if (this.running) return;
    const nextId = this.queue.shift();
    if (!nextId) return;
    const job = this.jobs.get(nextId);
    if (!job) { this._pump(); return; }
    this._run(job);
  }

  _run(job) {
    this.running = job.id;
    job.status = 'running';
    job.phase = 'starting';
    job.startedAt = Date.now();
    job.progress = 0;
    this._broadcast(job, 'job:update', this.summary(job));

    const kind = job.kind || 'render';
    if (kind === 'workflow') {
      this._runWorkflow(job);
      return;
    }
    if (kind === 'render' && job.form && job.form.engineMode === 'resident') {
      this._runResident(job);
      return;
    }

    this._log(job, `$ tela ${kind} ${job.args.join(' ')}`, 'cmd');


    const env = { ...process.env };
    if (cfg.TELA_MODELS_ENV) env.COMFYUI_MODELS = cfg.TELA_MODELS_ENV;
    if (cfg.OUTPUT_DIR) env.TELA_OUTPUT_DIR = cfg.OUTPUT_DIR;
    if (!env.TELA_PREVIEW_PROTO) env.TELA_PREVIEW_PROTO = 'kitty';
    if (job.form && (job.form.overwrite === true || job.form.overwrite === 'true' || job.form.overwrite === 'on')) {
      env.TELA_OVERWRITE = '1';
    }
    if (kind === 'pull' && job.form) {
      if (job.form.hfEndpoint && String(job.form.hfEndpoint).trim()) {
        env.HF_ENDPOINT = String(job.form.hfEndpoint).trim();
      }
      if (job._hfToken) {
        env.HF_TOKEN = job._hfToken;
        job._hfToken = '';
      }
    }

    let proc;
    try {
      proc = spawn(cfg.TELA_BIN, [kind, ...job.args], {
        env,
        cwd: cfg.TELA_HOME,
        windowsHide: true,
      });
    } catch (e) {
      this._finish(job, 1, `无法启动 tela: ${e.message}`);
      return;
    }
    job._proc = proc;

    let stdoutBuf = '';
    let stderrBuf = '';
    let kittyBuf = '';
    let kittyMeta = null;
    let ansiFrame = [];
    let lastAnsiSig = '';
    let previewSeq = 0;
    let lastLogText = '';
    let lastHudStepKey = '';
    let fatalLine = null;
    const selfLiftSplit = (() => {
      const a = job.args || [];
      let luSpec = '';
      let knotSteps = 0;
      let explicitSteps = 0;
      for (let i = 0; i < a.length - 1; i++) {
        if (a[i] === '--latent-upscaler') luSpec = String(a[i + 1] || '');
        else if (a[i] === '--knots') {
          const pts = String(a[i + 1] || '').split(',').map((x) => x.trim()).filter(Boolean);
          if (pts.length >= 2) knotSteps = pts.length - 1;
        } else if (a[i] === '--steps') {
          const n = Number(a[i + 1]);
          if (Number.isFinite(n) && n >= 1) explicitSteps = Math.round(n);
        }
      }
      if (!luSpec) return null;
      const m = luSpec.match(/(?:^|:)(\d+)\+(\d+)(?=$|:)/);
      if (m) return { s1: Number(m[1]), s2: Number(m[2]), total: Number(m[1]) + Number(m[2]) };
      if (/(?:^|:)denoise=[^:]+/i.test(luSpec) || /(?:^|:)steps=\d+/i.test(luSpec)) {
        const s1 = knotSteps || explicitSteps || 6;
        const sm = luSpec.match(/(?:^|:)steps=(\d+)(?=$|:)/i);
        const s2 = sm ? Number(sm[1]) : 2;
        if (s1 >= 1 && s2 >= 1) return { s1, s2, total: s1 + s2 };
      }
      return null;
    })();
    const createSelfLiftFormatter = () => {
      const st = { stage: 1, sawS1End: false, lastKey: '', lastGlobal: 0 };
      return (line) => {
        if (!selfLiftSplit) return null;
        const m = line.match(/^\s*step\s+(\d+)\/(\d+)([\s\S]*)$/i);
        if (!m) return null;
        const cur = Number(m[1]);
        const tot = Number(m[2]);
        const rest = m[3];
        const { s1, s2, total } = selfLiftSplit;
        let stageStep = cur;
        let globalStep = cur;

        if (tot === total) {
          if (cur > s1) {
            st.stage = 2;
            st.sawS1End = true;
            stageStep = cur - s1;
            globalStep = cur;
          } else if (st.stage === 2 || (st.sawS1End && cur < st.lastGlobal)) {
            st.stage = 2;
            stageStep = Math.min(s2, cur);
            globalStep = Math.min(total, s1 + stageStep);
          } else {
            stageStep = Math.min(s1, cur);
            globalStep = cur;
            if (cur >= s1) st.sawS1End = true;
          }
        } else if (tot === s1 && st.stage === 1 && !(st.sawS1End && cur < st.lastGlobal)) {
          stageStep = cur;
          globalStep = cur;
          if (cur >= s1) st.sawS1End = true;
        } else if (tot === s2 && (st.stage === 2 || st.sawS1End || s1 !== s2)) {
          st.stage = 2;
          stageStep = cur;
          globalStep = Math.min(total, s1 + cur);
        } else {
          return null;
        }

        if (globalStep > st.lastGlobal) st.lastGlobal = globalStep;
        const label = st.stage === 1 ? '一采' : '二采';
        const stageTot = st.stage === 1 ? s1 : s2;
        const stepKey = `${st.stage}:${stageStep}`;
        const sameStep = stepKey === st.lastKey;
        st.lastKey = stepKey;
        const filled = Math.round((st.lastGlobal / total) * 24);
        const bar = '█'.repeat(filled) + '·'.repeat(24 - filled);
        const cleanRest = rest.replace(/[█▓▒░·]{8,}/, bar);
        return {
          text: `[${label} ${stageStep}/${stageTot} | 总 ${st.lastGlobal}/${total}]${cleanRest}`,
          sameStep,
          globalStep: st.lastGlobal,
          globalTotal: total,
        };
      };
    };
    const formatLogStep = createSelfLiftFormatter();
    this._cli(job, '$ ' + (job.cmd || 'tela ' + kind), 'cmd', false);

    const emitAnsiFrame = () => {
      if (!ansiFrame.length) return;
      const lines = ansiFrame;
      ansiFrame = [];
      const sig = lines.map((l) => l.split('\x1b[0m')[0]).join('\n');
      if (sig === lastAnsiSig) return;
      lastAnsiSig = sig;
      const payload = { id: job.id, seq: ++previewSeq, ansiLines: lines };
      job._preview = payload;
      this._broadcast(job, 'job:preview', payload);
    };

    const extractKitty = (text) => {
      let out = '';
      let i = 0;
      while (i < text.length) {
        const start = text.indexOf('\x1b_G', i);
        if (start === -1) { out += text.slice(i); break; }
        out += text.slice(i, start);
        const end = text.indexOf('\x1b\\', start + 3);
        if (end === -1) {
          // 未闭合的 Kitty 序列留到下一个 chunk
          return { rest: out, pending: text.slice(start) };
        }
        const body = text.slice(start + 3, end);
        const semi = body.indexOf(';');
        if (semi !== -1) {
          const header = body.slice(0, semi);
          const data = body.slice(semi + 1);
          if (!kittyMeta || /(?:^|,)a=T(?:,|$)/.test(header)) {
            const fm = header.match(/(?:^|,)f=(\d+)/);
            const sm = header.match(/(?:^|,)s=(\d+)/);
            const vm = header.match(/(?:^|,)v=(\d+)/);
            kittyMeta = {
              f: fm ? parseInt(fm[1], 10) : 100,
              s: sm ? parseInt(sm[1], 10) : 0,
              v: vm ? parseInt(vm[1], 10) : 0,
            };
            if (/(?:^|,)a=T(?:,|$)/.test(header)) kittyBuf = '';
          }
          kittyBuf += data;
          const more = /(?:^|,)m=1(?:,|$)/.test(header);
          if (!more && kittyBuf) {
            const meta = kittyMeta || { f: 100, s: 0, v: 0 };
            const payload = (meta.f === 24 || meta.f === 32) && meta.s > 0 && meta.v > 0
              ? { id: job.id, seq: ++previewSeq, kittyRgb: { format: meta.f, width: meta.s, height: meta.v, base64: kittyBuf } }
              : { id: job.id, seq: ++previewSeq, dataUrl: 'data:image/png;base64,' + kittyBuf };
            kittyBuf = '';
            kittyMeta = null;
            job._preview = payload;
            this._broadcast(job, 'job:preview', payload);
          }
        }
        i = end + 2;
      }
      return { rest: out, pending: '' };
    };

    const handleChunk = (chunk, isErr) => {
      let s = (isErr ? stderrBuf : stdoutBuf) + chunk.toString('utf8');
      if (isErr) stderrBuf = ''; else stdoutBuf = '';

      if (s.includes('\x1b_G')) {
        const k = extractKitty(s);
        s = k.rest;
        if (k.pending) {
          if (isErr) stderrBuf = k.pending; else stdoutBuf = k.pending;
        }
      }

      // 完整原样 CLI 输出流（仅剥离 Kitty 二进制帧与 ANSI 控制码，不丢弃 HUD/半块行、不改写、不覆盖 \r、不截断）
      const cliParts = s.split(/(\r?\n|\r)/);
      const cliTail = cliParts.pop() || '';
      const cliStream = isErr ? 'err' : 'out';
      for (let ci = 0; ci < cliParts.length; ci += 2) {
        const cleanPart = stripAnsi(cliParts[ci]);
        this._cli(job, cleanPart, cliStream, false);
      }
      if (cliTail) {
        const cleanTail = stripAnsi(cliTail);
        if (cleanTail) this._cli(job, cleanTail, cliStream, true);
      }

      const lines = s.split(/\r?\n|\r/);
      const tail = lines.pop() || '';
      if (isErr) stderrBuf = tail + stderrBuf; else stdoutBuf = tail + stdoutBuf;

      for (const raw of lines) {
        if (/\x1b\[(?:\d*A|H|\d+;\d+[Hf]|2J|\?25l)/.test(raw) && ansiFrame.length) emitAnsiFrame(false);
        const clean = stripAnsi(raw).replace(/\r/g, '').trim();
        if (!clean) continue;

        if (/[▀▄]{4,}/.test(clean)) {
          ansiFrame.push(raw);
          const hudText = extractHudText(raw);
          if (hudText) {
            const patch = parseLine(hudText, job.state);
            if (patch) this._applyPatch(job, patch);
            if (patch && (patch.step || patch.phase || /^✓/.test(hudText))) {
              const slLog = formatLogStep(hudText);
              if (slLog) {
                job._selfLiftProgress = { step: slLog.globalStep, total: slLog.globalTotal };
                this._log(job, slLog.text, isErr ? 'stderr' : 'info', slLog.sameStep);
              } else {
                const key = patch.step ? `step:${patch.step}/${patch.totalSteps}` : `phase:${patch.phase || hudText}`;
                if (key !== lastHudStepKey) {
                  lastHudStepKey = key;
                  this._log(job, hudText, isErr ? 'stderr' : 'info');
                }
              }
            }
          }
          continue;
        }
        if (isHudNoise(raw)) {
          ansiFrame.push(raw);
          continue;
        }
        if (ansiFrame.length) emitAnsiFrame(false);

        const patch = parseLine(raw, job.state);
        if (patch) this._applyPatch(job, patch);
        if (!fatalLine && looksFatal(raw)) fatalLine = clean;

        if (clean.length < 500 && clean !== lastLogText) {
          lastLogText = clean;
          const slLog = formatLogStep(clean);
          if (slLog) {
            job._selfLiftProgress = { step: slLog.globalStep, total: slLog.globalTotal };
            this._log(job, slLog.text, isErr ? 'stderr' : 'info', slLog.sameStep);
          } else {
            this._log(job, clean, isErr ? 'stderr' : 'info');
          }
        }
      }
    };

    proc.stdout.on('data', (c) => handleChunk(c, false));
    proc.stderr.on('data', (c) => handleChunk(c, true));

    proc.on('error', (err) => {
      fatalLine = fatalLine || `进程错误: ${err.message}`;
    });

    proc.on('close', (code, signal) => {
      job._proc = null;
      // 冲刷残留缓冲
      if (stdoutBuf.trim()) handleChunk('\n', false);
      if (stderrBuf.trim()) handleChunk('\n', true);

      if (job._cancelRequested) {
        job.status = 'cancelled';
        job.phase = 'cancelled';
        job.exitCode = code;
        job.finishedAt = Date.now();
        this._log(job, '任务已取消', 'warn');
        this._broadcast(job, 'job:update', this.summary(job));
        this._persist();
      } else if (code === 0) {
        this._finish(job, 0);
      } else {
        const reason = fatalLine || `tela 退出码 ${code}${signal ? '（信号 ' + signal + '）' : ''}`;
        this._finish(job, code === null ? 1 : code, reason);
      }
      this.running = null;
      this._pump();
    });
  }

  _formatResidentRef(r) {
    let spec = String(r.path || '').trim();
    if (!spec) return '';
    if (!fs.existsSync(spec)) throw new Error(`参考文件不存在: ${spec}`);
    if (r.size !== undefined && r.size !== null && String(r.size).trim()) {
      spec += ':' + String(r.size).trim();
    }
    if (r.window !== undefined && r.window !== null && String(r.window).trim()) {
      spec += ':w' + String(r.window).trim();
    }
    if (r.promptOnly) spec += ':prompt';
    return spec;
  }

  _extractStartupEngineArgs(args) {
    const quantArgs = [];
    const loraArgs = [];
    let preset = '';
    let ramBudget = '';
    let spillDir = '';
    let dwdAdapter = '';
    let platoKey = '';
    let imageVae = '';
    let cudaGraph = '';
    let qkvChunk = '';
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--quant' && args[i + 1]) quantArgs.push(args[++i]);
      else if (args[i] === '--lora' && args[i + 1]) loraArgs.push(args[++i]);
      else if (args[i] === '--preset' && args[i + 1]) preset = args[++i];
      else if (args[i] === '--ram-budget' && args[i + 1]) ramBudget = args[++i];
      else if (args[i] === '--spill-dir' && args[i + 1]) spillDir = args[++i];
      else if (args[i] === '--dwd-adapter' && args[i + 1]) dwdAdapter = args[++i];
      else if (args[i] === '--plato-key' && args[i + 1]) platoKey = args[++i];
      else if (args[i] === '--image-vae' && args[i + 1]) imageVae = args[++i];
      else if (args[i] === '--cuda-graph' && args[i + 1]) cudaGraph = args[++i];
      else if (args[i] === '--qkv-chunk' && args[i + 1]) qkvChunk = args[++i];
    }
    return { quantArgs, loraArgs, preset, ramBudget, spillDir, dwdAdapter, platoKey, imageVae, cudaGraph, qkvChunk };
  }

  _buildResidentOptions(args) {
    const isFlag = (s) => typeof s === 'string' && /^--[a-zA-Z]|^-[a-zA-Z]$/.test(s);
    const options = [];
    for (let i = 0; i < args.length; i++) {
      const tok = args[i];
      if (!tok.startsWith('--')) continue;
      const key = tok.slice(2);
      const next = args[i + 1];
      const hasVal = next !== undefined && !isFlag(next);
      if (!HTTP_ALLOWED_OPTIONS.has(key)) {
        if (hasVal) i++;
        continue;
      }
      if (hasVal) {
        options.push(`${key}=${next}`);
        i++;
      } else {
        options.push(`${key}=on`);
      }
    }
    return options;
  }

  _resolveOutputFile(job, defaultExt) {
    const f = job.form || {};
    if (f.outputPath) {
      // 相对文件名一律落到输出目录（与 CLI 进程路径保持一致）：
      // tela 的 cwd 是 TELA_HOME，直接传裸文件名会写到进程工作目录，成片库扫不到
      return path.isAbsolute(f.outputPath)
        ? f.outputPath
        : path.join(cfg.OUTPUT_DIR, f.outputPath);
    }
    const ts = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${ts.getFullYear()}${p(ts.getMonth() + 1)}${p(ts.getDate())}_${p(ts.getHours())}${p(ts.getMinutes())}${p(ts.getSeconds())}`;
    return path.join(cfg.OUTPUT_DIR, `${stamp}_${job.scenario || 'render'}${defaultExt}`);
  }

  async _fetchResidentPreview(job, videoId, previewSeq) {
    try {
      const resp = await this._residentRequest('GET', `/v1/videos/${encodeURIComponent(videoId)}/preview`, null, {
        raw: true,
        timeoutMs: 5000,
      });
      if (resp.status !== 200 || !resp.buf || !resp.buf.length) return;
      const step = parseInt(resp.headers['x-tela-preview-step'], 10);
      const steps = parseInt(resp.headers['x-tela-preview-steps'], 10);
      if (Number.isFinite(step) && step > 0) job.state.step = step;
      if (Number.isFinite(steps) && steps > 0) job.state.totalSteps = steps;
      const payload = {
        id: job.id,
        seq: previewSeq || Date.now(),
        dataUrl: 'data:image/png;base64,' + resp.buf.toString('base64'),
      };
      job._preview = payload;
      this._broadcast(job, 'job:preview', payload);
    } catch (_) { /* 预览帧拉取失败不影响主渲染 */ }
  }

  _streamResidentEvents(job, videoId, onProgressObj) {
    const port = this.resident.port;
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        job._residentReq = null;
        resolve(res);
      };
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: `/v1/videos/${encodeURIComponent(videoId)}/events`,
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
      }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return done({ supported: false, final: null });
        }
        let buf = '';
        let curEvent = 'message';
        let curData = [];
        const flush = () => {
          if (!curData.length) return;
          const raw = curData.join('\n');
          curData = [];
          try {
            const obj = JSON.parse(raw);
            onProgressObj(obj);
            if (curEvent === 'completed' || curEvent === 'failed' || obj.status === 'completed' || obj.status === 'failed' || obj.status === 'cancelled') {
              res.destroy();
              done({ supported: true, final: obj });
            }
          } catch (_) { /* 忽略非 JSON 心跳 */ }
          curEvent = 'message';
        };
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || '';
          for (const line of lines) {
            if (line === '') { flush(); continue; }
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) curEvent = line.slice(6).trim();
            else if (line.startsWith('data:')) curData.push(line.slice(5).trimStart());
          }
        });
        res.on('end', () => { flush(); done({ supported: true, final: null }); });
        res.on('error', () => done({ supported: true, final: null }));
      });
      job._residentReq = req;
      req.on('error', () => done({ supported: false, final: null }));
      req.end();
    });
  }

  async _runResident(job) {
    try {
      const f = job.form || {};
      const hasShots = Array.isArray(f.shots) && f.shots.length > 0;
      if (!f.prompt && !hasShots && f.scenario !== 'upscale') throw new Error('常驻推理需要 prompt');
      if (hasShots && job._capabilities && job._capabilities.serveShots === false) {
        throw new Error('当前 tela 版本常驻服务不支持 --shots 多镜头，请升级至 v0.5.26+ 或切换至 CLI 模式');
      }

      const engineArgs = this._extractStartupEngineArgs(job.args || []);
      this._log(job, '检查/启动常驻推理服务 (tela serve)…', 'cmd');
      await this.ensureResident({
        checkpoint: f.checkpoint || '',
        textEncoder: f.textEncoder || '',
        vramBudget: f.vramBudget || '',
        preloadCodecs: f.preloadCodecs || '',
        ...engineArgs,
      });
      if (job._cancelRequested) return;

      const framesNum = Number(f.frames);
      const isStill = !hasShots && (framesNum === 1 || /\.(png|jpe?g|webp)$/i.test(f.outputExt || f.outputPath || ''));
      const options = this._buildResidentOptions(job.args || []);
      const onReq = (req) => { job._residentReq = req; };
      const onDone = () => { job._residentReq = null; };

      if (isStill) {
        const outFile = this._resolveOutputFile(job, f.outputExt || '.png');
        const ext = path.extname(outFile).toLowerCase().replace('.', '');
        const outputFormat = ext === 'jpg' || ext === 'jpeg' ? 'jpeg' : ext === 'webp' ? 'webp' : 'png';
        const imageRefs = (Array.isArray(f.refs) ? f.refs : []).filter((r) => r && r.path && r.kind === 'image');
        const hasEditSource = imageRefs.length > 0 || !!f.canvas;

        job.phase = 'sampling';
        job.progress = 25;
        this._broadcast(job, 'job:state', { id: job.id, state: job.state, progress: job.progress, phase: job.phase });

        let resp;
        if (hasEditSource) {
          this._log(job, `常驻服务就绪 (127.0.0.1:${this.resident.port})，提交 POST /v1/images/edits…`, 'info');
          const fields = [
            ['prompt', f.prompt || ''],
            ['response_format', 'b64_json'],
            ['output_format', outputFormat],
          ];
          if (f.size) fields.push(['size', f.size]);
          // 静帧 edits 已通过 multipart 上传 canvas/mask 文件，避免在 options[] 重复下发
          for (const opt of options) {
            if (!opt.startsWith('canvas=') && !opt.startsWith('mask=')) fields.push(['options[]', opt]);
          }

          const files = [];
          const sources = f.canvas ? [f.canvas, ...imageRefs.map((r) => r.path)] : imageRefs.map((r) => r.path);
          const fieldName = sources.length > 1 ? 'image[]' : 'image';
          for (const src of sources) {
            if (!fs.existsSync(src)) throw new Error(`参考图不存在: ${src}`);
            files.push({ field: fieldName, filename: path.basename(src), mime: mediaMime(src), buf: fs.readFileSync(src) });
          }
          if (f.mask) {
            if (!fs.existsSync(f.mask)) throw new Error(`蒙版文件不存在: ${f.mask}`);
            files.push({ field: 'mask', filename: path.basename(f.mask), mime: mediaMime(f.mask), buf: fs.readFileSync(f.mask) });
          }
          const mp = buildMultipartBuffer(fields, files);
          resp = await this._residentRequest('POST', '/v1/images/edits', mp.body, {
            headers: { 'Content-Type': mp.contentType },
            timeoutMs: 600000,
            onReq,
            onDone,
          });
        } else {
          this._log(job, `常驻服务就绪 (127.0.0.1:${this.resident.port})，提交 POST /v1/images/generations…`, 'info');
          const body = {
            prompt: f.prompt || '',
            response_format: 'b64_json',
            output_format: outputFormat,
          };
          if (f.size) body.size = f.size;
          if (options.length) body.options = options;
          resp = await this._residentRequest('POST', '/v1/images/generations', body, {
            timeoutMs: 600000,
            onReq,
            onDone,
          });
        }

        if (job._cancelRequested) return;
        if (resp.status < 200 || resp.status >= 300) {
          const msg = (resp.json && (resp.json.error?.message || resp.json.error)) || resp.text.slice(0, 300);
          this._finish(job, 1, `常驻静帧渲染失败 (HTTP ${resp.status}): ${msg}`);
          return;
        }
        const b64 = resp.json && resp.json.data && resp.json.data[0] && resp.json.data[0].b64_json;
        if (!b64) {
          this._finish(job, 1, '常驻静帧响应缺少 b64_json 数据');
          return;
        }
        cfg.atomicWriteFileSync(outFile, Buffer.from(b64, 'base64'));
        job.outputPath = outFile;
        job.outputUrl = this._toUrl(outFile);
        this._log(job, `静帧已保存: ${outFile}`, 'ok');
        this._finish(job, 0);
        return;
      }

      // ── 异步视频路径：POST /v1/videos + SSE/轮询 + 实时预览帧 + /content + DELETE ──
      const outFile = this._resolveOutputFile(job, f.outputExt || '.mp4');
      const body = {};
      if (hasShots) {
        body.shots = f.shots;
      } else {
        body.prompt = f.prompt || '';
      }
      if (f.size) body.size = String(f.size);
      if (Number.isFinite(framesNum) && framesNum > 0) body.frames = framesNum;
      if (f.seed !== undefined && f.seed !== '' && Number.isFinite(Number(f.seed))) body.seed = Number(f.seed);
      if (f.cfg !== undefined && f.cfg !== '' && Number.isFinite(Number(f.cfg))) body.cfg = Number(f.cfg);
      if (f.steps !== undefined && f.steps !== '' && Number.isFinite(Number(f.steps))) body.steps = Number(f.steps);
      if (f.audio === 'custom' && f.audioPath) {
        body.audio = f.audioWindow ? `${f.audioPath}:${f.audioWindow}` : String(f.audioPath);
      } else if (f.audio === 'forced') {
        body.audio = f.audioWindow ? `forced:${f.audioWindow}` : 'forced';
      } else if (f.audio && f.audio !== 'custom') {
        body.audio = String(f.audio);
      }
      if (Array.isArray(f.refs) && f.refs.length) {
        body.refs = f.refs.filter((r) => r && r.path).map((r) => this._formatResidentRef(r)).filter(Boolean);
      }
      const reqPreview = f.previewMode ? String(f.previewMode).trim() : 'on';
      if (['on', 'auto', 'linear', 'vae'].includes(reqPreview)) {
        body.preview = reqPreview;
      } else if (reqPreview === 'off') {
        body.preview = 'off';
      }
      if (options.length) body.options = options;

      this._log(job, `常驻服务就绪 (127.0.0.1:${this.resident.port})，提交 POST /v1/videos${hasShots ? ` (${f.shots.length} 镜头)` : ''}…`, 'info');
      const submitResp = await this._residentRequest('POST', '/v1/videos', body, { timeoutMs: 30000, onReq, onDone });
      if (submitResp.status < 200 || submitResp.status >= 300 || !submitResp.json || !submitResp.json.id) {
        const msg = (submitResp.json && (submitResp.json.error?.message || submitResp.json.error)) || submitResp.text.slice(0, 300);
        this._finish(job, 1, `POST /v1/videos 失败 (HTTP ${submitResp.status}): ${msg}`);
        return;
      }

      const videoId = submitResp.json.id;
      job._residentVideoId = videoId;
      this._log(job, `已入队常驻任务 ${videoId}，订阅进度与实时预览…`, 'info');

      if (job._cancelRequested) {
        await this._residentRequest('DELETE', `/v1/videos/${encodeURIComponent(videoId)}`, null, { timeoutMs: 5000 }).catch(() => {});
        this._finishCancelled(job, '任务已取消');
        return;
      }

      let lastPct = -1;
      let lastPhase = '';
      let lastPreviewSeq = 0;
      let previewFetching = false;

      const applyVideoStatus = (st) => {
        if (!st || typeof st !== 'object') return;
        const pct = Math.max(0, Math.min(100, Math.round(Number(st.progress) || 0)));
        if (typeof st.elapsed_s === 'number') job.state.elapsedSec = st.elapsed_s;

        let phase = job.phase;
        if (st.status === 'queued') phase = 'queued';
        else if (st.status === 'in_progress') phase = pct < 15 ? 'encode' : pct < 85 ? 'sampling' : 'decode';
        else if (st.status === 'completed') phase = 'decode';

        if (pct !== lastPct || phase !== lastPhase) {
          lastPct = pct;
          lastPhase = phase;
          job.progress = pct;
          job.phase = phase;
          this._broadcast(job, 'job:state', { id: job.id, state: job.state, progress: job.progress, phase: job.phase });
        }

        if (st.status === 'in_progress' && st.preview_available && !previewFetching) {
          const seq = Number(st.preview_seq) || (lastPreviewSeq + 1);
          if (seq !== lastPreviewSeq) {
            lastPreviewSeq = seq;
            previewFetching = true;
            this._fetchResidentPreview(job, videoId, seq).finally(() => { previewFetching = false; });
          }
        }
      };

      // 优先使用 v0.5.26+ SSE 流 GET /v1/videos/{id}/events；断开或不支持时平滑回退轮询
      let finalSt = null;
      const sseRes = await this._streamResidentEvents(job, videoId, applyVideoStatus);
      if (sseRes.final) finalSt = sseRes.final;

      while (!finalSt && !job._cancelRequested) {
        const stResp = await this._residentRequest('GET', `/v1/videos/${encodeURIComponent(videoId)}`, null, {
          timeoutMs: 10000,
          onReq,
          onDone,
        });
        if (job._cancelRequested) break;
        if (stResp.status < 200 || stResp.status >= 300 || !stResp.json) {
          this._finish(job, 1, `查询任务状态失败 (HTTP ${stResp.status})`);
          break;
        }
        const st = stResp.json;
        applyVideoStatus(st);
        if (st.status === 'completed' || st.status === 'failed' || st.status === 'cancelled') {
          finalSt = st;
          break;
        }
        await new Promise((resolve) => {
          const timer = setTimeout(() => { job._pollAbort = null; resolve(); }, 600);
          job._pollAbort = () => { clearTimeout(timer); job._pollAbort = null; resolve(); };
        });
      }

      if (job._cancelRequested) {
        if (job.status === 'running') this._finishCancelled(job, '任务已取消');
        return;
      }

      if (finalSt && finalSt.status === 'completed') {
        if (finalSt.tela) {
          job.state.stages = {
            encode: finalSt.tela.encode_ms,
            sample: finalSt.tela.dit_ms,
            decode: finalSt.tela.decode_ms,
          };
          job.state.result = {
            totalSec: (finalSt.tela.wall_ms || 0) / 1000,
            encodeSec: (finalSt.tela.encode_ms || 0) / 1000,
            ditSec: (finalSt.tela.dit_ms || 0) / 1000,
            decodeSec: (finalSt.tela.decode_ms || 0) / 1000,
          };
          job.state.totalSec = (finalSt.tela.wall_ms || 0) / 1000;
        }
        this._log(job, `常驻推理完成 (${finalSt.elapsed_s ?? '?'} s)，正在拉取成片…`, 'info');
        const contentResp = await this._residentRequest('GET', `/v1/videos/${encodeURIComponent(videoId)}/content`, null, {
          raw: true,
          timeoutMs: 120000,
          onReq,
          onDone,
        });
        if (contentResp.status < 200 || contentResp.status >= 300 || !contentResp.buf || !contentResp.buf.length) {
          this._finish(job, 1, `拉取成片失败 (HTTP ${contentResp.status})`);
        } else {
          cfg.atomicWriteFileSync(outFile, contentResp.buf);
          job.outputPath = outFile;
          job.outputUrl = this._toUrl(outFile);
          this._log(job, `成片已落盘: ${outFile} (${contentResp.buf.length} 字节)`, 'ok');
          await this._residentRequest('DELETE', `/v1/videos/${encodeURIComponent(videoId)}`, null, { timeoutMs: 5000 }).catch(() => {});
          this._finish(job, 0);
        }
      } else if (finalSt && (finalSt.status === 'failed' || finalSt.status === 'cancelled')) {
        const errMsg = (finalSt.error && (finalSt.error.message || JSON.stringify(finalSt.error))) || `服务端状态 ${finalSt.status}`;
        await this._residentRequest('DELETE', `/v1/videos/${encodeURIComponent(videoId)}`, null, { timeoutMs: 5000 }).catch(() => {});
        if (finalSt.status === 'cancelled' || job._cancelRequested) {
          this._finishCancelled(job, '任务已取消');
        } else {
          this._finish(job, 1, `常驻渲染失败: ${errMsg}`);
        }
      }
    } catch (e) {
      if (job._cancelRequested) {
        this._finishCancelled(job, '任务已取消');
      } else {
        this._finish(job, 1, `常驻推理失败: ${e.message}`);
      }
    } finally {
      job._pollAbort = null;
      job._residentReq = null;
      if (this.running === job.id) {
        this.running = null;
        this._pump();
      }
    }
  }

  /**
   * 工作流执行：逐阶段串行。
   * 每个阶段作为普通 render 任务进入队列执行（复用日志解析、预览、落盘），
   * 父任务让出队列槽位并在阶段间镜像子任务日志与进度。
   */
  async _runWorkflow(job) {
    const stages = job.stages || [];
    job.phase = 'workflow';
    this._broadcast(job, 'job:update', this.summary(job));
    try {
      for (let i = 0; i < stages.length; i++) {
        if (job._cancelRequested) { this._finishCancelled(job, '任务已取消'); return; }
        const st = stages[i];
        this._log(job, `━━━ [${i + 1}/${stages.length}] ${st.label} ━━━`, 'cmd');
        this._markStage(job, i, 'running');

        // 让出队列槽位：阶段任务要真正进入队列才能执行
        if (this.running === job.id) this.running = null;

        let child;
        const stageForm = { ...(st.form || {}), engineMode: job.form?.engineMode || 'resident' };
        const finished = new Promise((resolve) => {
          child = this.create(stageForm, {
            capabilities: job.capabilities,
            args: st.args,
            onFinish: (_ok, cj) => resolve(cj),
            // 镜像子任务日志：走 job 钩子而不是订阅，避免漏掉子任务的第一条日志
            onLog: (entry) => {
              this._log(job, `  ${entry.text || ''}`, entry.level === 'cmd' ? 'info' : entry.level);
            },
          });
          child.parentId = job.id;
          child.stageIndex = i;
        });
        job.stageJobIds.push(child.id);
        job._activeChildId = child.id;

        // 进度同步
        const unsub = this.subscribe(child.id, (event, payload) => {
          if (event === 'job:state') {
            const p = Math.round(((i + (payload.progress || 0) / 100) / stages.length) * 100);
            if (p > job.progress) job.progress = p;
            job.phase = payload.phase || 'running';
          } else if (event === 'job:update') {
            const prevStages = job.state?.stages;
            job.state = { ...(payload.state || job.state), stages: prevStages };
            if (payload.outputPath) { job.outputPath = payload.outputPath; job.outputUrl = payload.outputUrl; }
          }
        });

        const cj = await finished;
        unsub();
        job._activeChildId = null;

        const ok = cj && cj.status === 'done';
        this._markStage(job, i, ok ? 'done' : 'failed');
        if (!ok) {
          this._log(job, `✗ 第 ${i + 1}/${stages.length} 阶段失败，工作流中止`, 'error');
          this._finish(job, 1, `第 ${i + 1} 阶段失败`);
          return;
        }
        this._log(job, `✓ 第 ${i + 1}/${stages.length} 阶段完成`, 'ok');
        if (cj.outputPath) { job.outputPath = cj.outputPath; job.outputUrl = cj.outputUrl; }
        job.progress = Math.round(((i + 1) / stages.length) * 100);
      }
      this._finish(job, 0, '');
    } catch (e) {
      this._finish(job, 1, `工作流执行失败: ${e.message}`);
    } finally {
      job._activeChildId = null;
      if (this.running === job.id) {
        this.running = null;
        this._pump();
      }
    }
  }

  _applyPatch(job, patch) {
    const st = job.state;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'model') {
        st.models = st.models || [];
        // 去重
        if (!st.models.some((m) => m.role === v.role && m.path === v.path)) st.models.push(v);
      } else if (k === 'stages') {
        st.stages = { ...(st.stages || {}), ...v };
      } else if (k === 'phase') {
        job.phase = v;
      } else if (k === 'error') {
        st.error = v;
      } else if (k === 'outputPath') {
        job.outputPath = v;
        st.outputPath = v;
        job.outputUrl = this._toUrl(v);
      } else {
        st[k] = v;
      }
    }

    // ── 进度估算 ──────────────────────────────────
    // 优先用 HUD 的 done n/m；否则按阶段权重推算（tela 不输出百分比）
    let p = job.progress;
    const total = st.totalSteps || (st.schedule && st.schedule.steps);
    const step = st.step;

    if (job.phase === 'starting') p = 2;
    else if (job.phase === 'loading') p = 8;
    else if (job.phase === 'ready') p = 12;
    else if (job.phase === 'encode') p = 20;
    else if (job.phase === 'sampling') {
      const sp = job._selfLiftProgress;
      if (sp && sp.step && sp.total) p = 25 + Math.round((sp.step / sp.total) * 60);
      else if (step && total) p = 25 + Math.round((step / total) * 60);
      else p = Math.max(p, 30);
    } else if (job.phase === 'decode') p = Math.max(p, 88);
    else if (job.phase === 'done') p = 100;

    if (p > job.progress) job.progress = p;

    this._broadcast(job, 'job:state', { id: job.id, state: st, progress: job.progress, phase: job.phase });
  }

  _finish(job, code, reason) {
    job.exitCode = code;
    job.finishedAt = Date.now();
    if (code === 0) {
      job.status = 'done';
      job.phase = 'done';
      job.progress = 100;
      const kind = job.kind || 'render';
      // 输出路径兜底：从 form 推断
      if (!job.outputPath && job.form.outputPath) {
        job.outputPath = job.form.outputPath;
        job.outputUrl = this._toUrl(job.outputPath);
      } else if (!job.outputPath && kind === 'decode' && job.form.output) {
        job.outputPath = job.form.output;
        job.outputUrl = this._toUrl(job.outputPath);
      } else if (!job.outputPath && kind === 'quantize' && job.form.output) {
        job.outputPath = job.form.output;
      }
      if (job.outputPath && /\.safetensors$/i.test(String(job.outputPath))) {
        const previewPath = String(job.outputPath).replace(/\.safetensors$/i, '_preview.mp4');
        if (fs.existsSync(previewPath)) {
          job.previewUrl = this._toUrl(previewPath);
        }
      }
      if (kind === 'refmod' || kind === 'quantize' || kind === 'pull') {
        this.emit('asset:changed', kind);
      }
      this._log(job, `完成，用时 ${((job.finishedAt - job.startedAt) / 1000).toFixed(1)} s`, 'ok');
    } else {
      job.status = 'failed';
      job.phase = 'failed';
      job._preview = null;
      this._log(job, reason || `失败，退出码 ${code}`, 'error');
    }
    this._broadcast(job, 'job:update', this.summary(job));
    this._persist();
    if (typeof job._onFinish === 'function') {
      const cb = job._onFinish;
      job._onFinish = null;
      try { cb(code === 0, job); } catch (_) { /* 回调异常不影响任务 */ }
    }
  }

  /** 把本机输出路径转成前端可访问的 URL */
  _toUrl(p) {
    if (!p) return null;
    const norm = String(p).replace(/\\/g, '/');
    const outNorm = cfg.OUTPUT_DIR.replace(/\\/g, '/').replace(/\/$/, '');
    if (norm.toLowerCase().startsWith(outNorm.toLowerCase() + '/')) {
      const rel = norm.slice(outNorm.length + 1);
      return '/files/' + rel.split('/').map(encodeURIComponent).join('/');
    }
    // 不在输出目录内：尝试匹配文件名（tela 可能写到别处）
    const base = path.basename(norm);
    const candidate = path.join(cfg.OUTPUT_DIR, base);
    if (fs.existsSync(candidate)) {
      return '/files/' + encodeURIComponent(base);
    }
    return null;
  }
}

module.exports = { JobManager };
