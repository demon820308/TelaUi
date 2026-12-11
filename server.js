'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { spawn } = require('child_process');
const cfg = require('./config');
const { JobManager } = require('./jobs');
const {
  PARAMS,
  GROUPS,
  SCENARIOS,
  QUANT_PARTS,
  SAMPLERS,
  REFMOD_CONCEPTS,
  REFMOD_RETENTIONS,
  QUANTIZE_FORMATS,
} = require('./schema');
const {
  buildArgs,
  validate,
  buildRefmodArgs,
  validateRefmod,
  buildQuantizeArgs,
  validateQuantize,
  prettyArgs,
} = require('./cmdbuilder');

const jobs = new JobManager();
const STORYBOARD_DIR = path.join(cfg.UPLOAD_DIR, 'storyboards');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.safetensors': 'application/octet-stream',
};

// ── 工具函数 ────────────────────────────────────────
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendErr(res, code, msg) {
  sendJson(res, code, { ok: false, error: msg });
}

function readBody(req, limit = 256 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 4 * 1024 * 1024) {
  const buf = await readBody(req, limit);
  const raw = buf.toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (e) {
    const err = new Error('JSON 解析失败: ' + e.message);
    err.statusCode = 400;
    throw err;
  }
}

/** 解析 multipart/form-data（零依赖实现） */
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) throw new Error('缺少 multipart boundary');
  const boundary = '--' + (m[1] || m[2]).trim();
  const fields = {};
  const files = [];

  const bBuf = Buffer.from(boundary);
  let start = buf.indexOf(bBuf);
  if (start === -1) throw new Error('multipart 格式错误');

  while (start !== -1) {
    const next = buf.indexOf(bBuf, start + bBuf.length);
    if (next === -1) break;
    // 跳过 boundary 与 CRLF
    let segStart = start + bBuf.length;
    if (buf[segStart] === 0x0d && buf[segStart + 1] === 0x0a) segStart += 2;
    const seg = buf.slice(segStart, next);
    const headerEnd = seg.indexOf('\r\n\r\n');
    if (headerEnd === -1) { start = next; continue; }
    const headerStr = seg.slice(0, headerEnd).toString('utf8');
    let content = seg.slice(headerEnd + 4);
    // 去掉结尾 CRLF
    if (content.length >= 2 && content[content.length - 2] === 0x0d && content[content.length - 1] === 0x0a) {
      content = content.slice(0, content.length - 2);
    }

    const nameM = /name="([^"]+)"/i.exec(headerStr);
    const fileM = /filename="([^"]*)"/i.exec(headerStr);
    const typeM = /Content-Type:\s*([^\r\n]+)/i.exec(headerStr);

    if (nameM) {
      if (fileM && fileM[1]) {
        files.push({ field: nameM[1], filename: fileM[1], mime: typeM ? typeM[1].trim() : 'application/octet-stream', data: content });
      } else {
        const key = nameM[1];
        const val = content.toString('utf8');
        if (fields[key] === undefined) fields[key] = val;
        else if (Array.isArray(fields[key])) fields[key].push(val);
        else fields[key] = [fields[key], val];
      }
    }
    start = next;
  }
  return { fields, files };
}

/** 安全拼接路径，阻止目录穿越 */
function safeJoin(base, rel) {
  const target = path.resolve(base, '.' + path.sep + rel);
  const baseResolved = path.resolve(base);
  if (target !== baseResolved && !target.startsWith(baseResolved + path.sep)) return null;
  return target;
}

function sanitizeFilename(name) {
  const base = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  return base.replace(/^\.+/, '') || 'upload.bin';
}

/** 支持 Range 的文件响应（视频拖动进度条必需） */
function serveFile(req, res, filePath, { download = false } = {}) {
  let st;
  try { st = fs.statSync(filePath); } catch (e) { return sendErr(res, 404, '文件不存在'); }
  if (!st.isFile()) return sendErr(res, 404, '不是文件');

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };
  if (download) {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filePath))}`;
  }

  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] === '' ? null : parseInt(m[1], 10);
      let end = m[2] === '' ? null : parseInt(m[2], 10);
      if (start === null && end !== null) {
        // 后缀范围
        start = Math.max(0, st.size - end);
        end = st.size - 1;
      } else {
        if (start === null) start = 0;
        if (end === null || end >= st.size) end = st.size - 1;
      }
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      return fs.createReadStream(filePath, { start, end }).pipe(res);
    }
  }

  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

// ── 状态缓存与本地资产扫描 ──────────────────────────
let statusCache = { at: 0, data: null };
let capCache = null;
const STATUS_TTL = 4000;
jobs.on('asset:changed', () => { statusCache.at = 0; });

function primaryModelsDir() {
  return process.env.TELA_MODELS || path.join(os.homedir(), '.tela', 'models');
}

function readSafetensorsMetadata(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const lenBuf = Buffer.alloc(8);
    if (fs.readSync(fd, lenBuf, 0, 8, 0) !== 8) return null;
    const headerLen = Number(lenBuf.readBigUInt64LE(0));
    if (!Number.isFinite(headerLen) || headerLen <= 0 || headerLen > 2 * 1024 * 1024) return null;
    const hdrBuf = Buffer.alloc(headerLen);
    if (fs.readSync(fd, hdrBuf, 0, headerLen, 8) !== headerLen) return null;
    const header = JSON.parse(hdrBuf.toString('utf8'));
    const meta = (header && header.__metadata__) || {};
    let parsedMeta = null;
    for (const k of ['refmod_meta', 'audio_refmod_meta']) {
      if (typeof meta[k] === 'string') {
        try { parsedMeta = JSON.parse(meta[k]); break; } catch (_) {}
      }
    }
    return {
      formatVersion: meta._format_version || (parsedMeta && parsedMeta._format_version) || null,
      conceptType: meta.concept_type || (parsedMeta && parsedMeta.concept_type) || '',
      description: meta.description || (parsedMeta && parsedMeta.description) || '',
      retention: meta.retention || (parsedMeta && parsedMeta.retention) || '',
      name: meta.name || (parsedMeta && parsedMeta.name) || '',
      kind: meta.kind || (parsedMeta && parsedMeta.kind) || '',
    };
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
  }
}

function normalizeShotsPayload(raw) {
  const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.shots) ? raw.shots : null);
  if (!arr || arr.length === 0) {
    const err = new Error('故事板需要非空 JSON 镜头数组');
    err.statusCode = 400;
    throw err;
  }
  const normalized = [];
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      const err = new Error(`第 ${i + 1} 个镜头必须是对象`);
      err.statusCode = 400;
      throw err;
    }
    const prompt = String(s.prompt || '').trim();
    if (!prompt) {
      const err = new Error(`第 ${i + 1} 个镜头缺少 prompt`);
      err.statusCode = 400;
      throw err;
    }
    if (s.frames !== undefined && s.frames !== '' && s.seconds !== undefined && s.seconds !== '') {
      const err = new Error(`第 ${i + 1} 个镜头不能同时设置 frames 与 seconds`);
      err.statusCode = 400;
      throw err;
    }
    const item = { prompt };
    if (s.prompt_neg) item.prompt_neg = String(s.prompt_neg);
    if (s.frames !== undefined && s.frames !== '') item.frames = Number(s.frames);
    if (s.seconds !== undefined && s.seconds !== '') item.seconds = Number(s.seconds);
    if (s.seed !== undefined && s.seed !== '') item.seed = Number(s.seed);
    if (s.cfg !== undefined && s.cfg !== '') item.cfg = Number(s.cfg);
    if (s.chain !== undefined) item.chain = Boolean(s.chain);
    if (s.refmod) item.refmod = s.refmod;
    if (s.refs) item.refs = s.refs;
    normalized.push(item);
  }
  return normalized;
}

function listStoryboards() {
  let entries = [];
  try { entries = fs.readdirSync(STORYBOARD_DIR, { withFileTypes: true }); } catch (_) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || !/\.json$/i.test(e.name)) continue;
    const full = path.join(STORYBOARD_DIR, e.name);
    let st;
    try { st = fs.statSync(full); } catch (_) { continue; }
    let count = 0;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (Array.isArray(parsed)) count = parsed.length;
    } catch (_) {}
    out.push({
      name: e.name,
      path: full.replace(/\\/g, '/'),
      shotsCount: count,
      size: st.size,
      mtime: st.mtimeMs,
    });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function detectCapabilities(force) {
  if (!force && capCache) return Promise.resolve(capCache);
  return new Promise((resolve) => {
    const p = spawn(cfg.TELA_BIN, ['--help'], { cwd: cfg.TELA_HOME, windowsHide: true });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { out += c; });
    p.on('error', () => {
      capCache = { controlnet: false, refmod: false, shots: false, quantize: false };
      resolve(capCache);
    });
    p.on('close', () => {
      capCache = {
        controlnet: /(?:^|\s)--controlnet\b|(?:^|\s)--control\b/i.test(out),
        refmod: /(?:^|\s)tela\s+refmod\b|--refmod\b/i.test(out),
        shots: /--shots\b/i.test(out),
        quantize: /(?:^|\s)tela\s+quantize\b/i.test(out),
      };
      resolve(capCache);
    });
  });
}

function scanPresets() {
  const dir = path.join(cfg.TELA_HOME, 'presets');
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || !/\.txt$/i.test(e.name)) continue;
    const name = e.name.replace(/\.txt$/i, '');
    const full = path.join(dir, e.name);
    const kv = {};
    try {
      const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const idx = line.indexOf('=');
        if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    } catch (_) { /* 读取摘要失败仍保留条目 */ }
    const bits = [];
    if (kv.steps) bits.push(`${kv.steps} 步`);
    else if (kv.knots) bits.push(`${Math.max(1, kv.knots.split(',').length - 1)} knots`);
    if (kv.sampler) bits.push(kv.sampler);
    if (kv.remake === 'on') bits.push('remake');
    if (kv.spark === 'on') bits.push('spark');
    out.push({
      value: name,
      name,
      file: e.name,
      path: full.replace(/\\/g, '/'),
      summary: bits.join(' · '),
      label: bits.length ? `${name} · ${bits.join(' · ')}` : name,
    });
  }
  return out.sort((a, b) => (a.name === 'default' ? -1 : b.name === 'default' ? 1 : a.name.localeCompare(b.name)));
}

function collectModelRoots(doctorData) {
  const raw = [];
  const primary = process.env.TELA_MODELS || path.join(os.homedir(), '.tela', 'models');
  raw.push(primary);
  if (doctorData && doctorData.models) {
    if (doctorData.models.write_dir) raw.push(doctorData.models.write_dir);
    if (Array.isArray(doctorData.models.roots)) {
      for (const r of doctorData.models.roots) if (r && r.path) raw.push(r.path);
    }
    if (doctorData.models.dir) raw.push(doctorData.models.dir);
  }
  if (cfg.TELA_MODELS_ENV) raw.push(cfg.TELA_MODELS_ENV);

  const seen = new Set();
  const roots = [];
  for (const p of raw) {
    if (!p) continue;
    const norm = path.resolve(p);
    const key = norm.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try { if (fs.statSync(norm).isDirectory()) roots.push(norm); } catch (_) {}
  }
  return roots;
}

function scanSubdirModels(roots, subdir) {
  const seen = new Set();
  const out = [];
  const walk = (baseDir, relPrefix, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(baseDir, e.name);
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.isDirectory() && depth < 2) {
        walk(full, rel, depth + 1);
      } else if (e.isFile() && /\.safetensors$/i.test(e.name)) {
        const key = rel.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        let st = null;
        try { st = fs.statSync(full); } catch (_) { continue; }
        out.push({
          name: e.name.replace(/\.safetensors$/i, ''),
          file: e.name,
          rel,
          path: full.replace(/\\/g, '/'),
          bytes: st.size,
          mtime: st.mtimeMs,
        });
      }
    }
  };
  for (const r of roots) {
    walk(path.join(r, subdir), '', 0);
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function scanActScales() {
  const dir = path.join(cfg.TELA_HOME, 'assets');
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || !/-act-scales\.safetensors$/i.test(e.name)) continue;
    const full = path.join(dir, e.name);
    let st = null;
    try { st = fs.statSync(full); } catch (_) { continue; }
    out.push({
      name: e.name,
      path: full.replace(/\\/g, '/'),
      bytes: st.size,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function scanLocalAssets(doctorData) {
  const roots = collectModelRoots(doctorData);
  const vaes = (doctorData && doctorData.models && Array.isArray(doctorData.models.vaes))
    ? doctorData.models.vaes.slice()
    : [];
  return {
    presets: scanPresets(),
    refmods: scanSubdirModels(roots, 'refmods'),
    platoKeys: scanSubdirModels(roots, 'plato_keys'),
    modelPatches: scanSubdirModels(roots, 'model_patches'),
    vaes,
    actScales: scanActScales(),
    roots: roots.map((r) => r.replace(/\\/g, '/')),
  };
}

function runDoctor() {
  return new Promise((resolve) => {
    const env = { ...process.env };
    if (cfg.TELA_MODELS_ENV) env.COMFYUI_MODELS = cfg.TELA_MODELS_ENV;
    const p = spawn(cfg.TELA_BIN, ['doctor', '--json'], { env, cwd: cfg.TELA_HOME, windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', (e) => resolve({ ok: false, error: `无法运行 tela: ${e.message}` }));
    p.on('close', (code) => {
      if (code !== 0) return resolve({ ok: false, error: (err || `doctor 退出码 ${code}`).trim() });
      try { resolve({ ok: true, data: JSON.parse(out) }); }
      catch (e) { resolve({ ok: false, error: 'doctor 输出解析失败', raw: out.slice(0, 2000) }); }
    });
  });
}

async function getStatus(force) {
  if (!force && statusCache.data && Date.now() - statusCache.at < STATUS_TTL) {
    return statusCache.data;
  }
  const [r, capabilities] = await Promise.all([runDoctor(), detectCapabilities(force)]);
  const assets = scanLocalAssets(r.ok ? r.data : null);
  const payload = r.ok
    ? { ...r, assets, capabilities }
    : { ok: false, error: r.error, assets, capabilities };
  statusCache = { at: Date.now(), data: payload };
  return payload;
}

/** 列出成片目录 */
function listOutputs() {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(cfg.OUTPUT_DIR, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const ext = path.extname(e.name).toLowerCase();
    if (!['.mp4', '.png', '.jpg', '.jpeg', '.webp', '.webm'].includes(ext)) continue;
    const full = path.join(cfg.OUTPUT_DIR, e.name);
    let st;
    try { st = fs.statSync(full); } catch (err) { continue; }
    out.push({
      name: e.name,
      url: '/files/' + encodeURIComponent(e.name),
      size: st.size,
      mtime: st.mtimeMs,
      kind: ['.mp4', '.webm'].includes(ext) ? 'video' : 'image',
    });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function listUploads() {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(cfg.UPLOAD_DIR, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const full = path.join(cfg.UPLOAD_DIR, e.name);
    let st;
    try { st = fs.statSync(full); } catch (err) { continue; }
    const ext = path.extname(e.name).toLowerCase();
    let kind = 'file';
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) kind = 'image';
    else if (['.mp4', '.webm', '.mov', '.mkv'].includes(ext)) kind = 'video';
    else if (['.wav', '.mp3', '.m4a', '.flac', '.ogg'].includes(ext)) kind = 'audio';
    out.push({ name: e.name, path: full.replace(/\\/g, '/'), size: st.size, mtime: st.mtimeMs, kind });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

// ── 路由 ────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  let u;
  try { u = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch (e) { return sendErr(res, 400, '非法 URL'); }
  const pathname = decodeURIComponent(u.pathname);
  const method = req.method;

  try {
    // ── API: schema ────────────────────────────────
    if (pathname === '/api/schema' && method === 'GET') {
      const capabilities = await detectCapabilities(false);
      const presets = scanPresets();
      return sendJson(res, 200, {
        ok: true,
        params: PARAMS,
        groups: GROUPS,
        scenarios: SCENARIOS,
        quantParts: QUANT_PARTS,
        samplers: SAMPLERS,
        refmodConcepts: REFMOD_CONCEPTS,
        refmodRetentions: REFMOD_RETENTIONS,
        quantizeFormats: QUANTIZE_FORMATS,
        presets,
        capabilities,
        config: {
          telaHome: cfg.TELA_HOME,
          uploadDir: cfg.UPLOAD_DIR,
          outputDir: cfg.OUTPUT_DIR,
          comfyModels: cfg.TELA_MODELS_ENV,
          assetsDir: path.join(cfg.TELA_HOME, 'assets'),
        },
      });
    }

    // ── API: draft (服务端兜底持久化) ───────────────
    const draftPath = cfg.DRAFT_FILE;
    if (pathname === '/api/draft' && method === 'GET') {
      let draft = null;
      try { draft = JSON.parse(fs.readFileSync(draftPath, 'utf8')); } catch (e) { draft = null; }
      return sendJson(res, 200, { ok: true, draft });
    }
    if (pathname === '/api/draft' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendErr(res, 400, '草稿内容必须是 JSON 对象');
      }
      cfg.atomicWriteFileSync(draftPath, JSON.stringify(body), 'utf8');
      return sendJson(res, 200, { ok: true });
    }
    if (pathname === '/api/draft' && method === 'DELETE') {
      try { fs.unlinkSync(draftPath); } catch (e) {}
      return sendJson(res, 200, { ok: true });
    }

    // ── API: status ────────────────────────────────
    if (pathname === '/api/status' && method === 'GET') {
      const st = await getStatus(u.searchParams.get('force') === '1');
      if (st && typeof st === 'object') st.resident = jobs.residentStatus();
      return sendJson(res, 200, st);
    }

    // ── API: 常驻推理服务控制 ──────────────────────
    if (pathname === '/api/resident' && method === 'GET') {
      return sendJson(res, 200, { ok: true, resident: await jobs.refreshResidentHealth() });
    }
    if (pathname === '/api/resident/stop' && method === 'POST') {
      return sendJson(res, 200, { ok: true, resident: jobs.stopResident() });
    }
    if (pathname === '/api/resident/free' && method === 'POST') {
      const result = await jobs.freeResident();
      return sendJson(res, 200, { ok: true, resident: result.resident, free: result.free });
    }
    if (pathname === '/api/resident/start' && method === 'POST') {
      const body = await readJson(req, 1024 * 1024);
      jobs.ensureResident({
        checkpoint: body.checkpoint || '',
        textEncoder: body.textEncoder || '',
        vramBudget: body.vramBudget || '',
        preloadCodecs: body.preloadCodecs || '',
      }).catch(() => {});
      return sendJson(res, 200, { ok: true, resident: jobs.residentStatus() });
    }

    // ── API: outputs ───────────────────────────────
    if (pathname === '/api/outputs' && method === 'GET') {
      return sendJson(res, 200, { ok: true, files: listOutputs() });
    }

    // ── API: uploads list ──────────────────────────
    if (pathname === '/api/uploads' && method === 'GET') {
      return sendJson(res, 200, { ok: true, files: listUploads() });
    }

    // ── API: 删除成片 / 素材 ───────────────────────
    let delM = pathname.match(/^\/api\/(outputs|uploads)\/(.+)$/);
    if (delM && method === 'DELETE') {
      const base = delM[1] === 'outputs' ? cfg.OUTPUT_DIR : cfg.UPLOAD_DIR;
      const fp = safeJoin(base, delM[2]);
      if (!fp) return sendErr(res, 403, '禁止访问');
      try {
        if (!fs.statSync(fp).isFile()) return sendErr(res, 404, '文件不存在');
        fs.unlinkSync(fp);
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        return sendErr(res, 404, '文件不存在或无法删除');
      }
    }

    // ── API: 预览命令（不执行）──────────────────────
    if (pathname === '/api/preview' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const form = body.form || {};
      if (form.outputPath && !path.isAbsolute(form.outputPath)) {
        form.outputPath = path.join(cfg.OUTPUT_DIR, form.outputPath);
      }
      if (Array.isArray(form.shots) && form.shots.length > 0 && !form.shotsPath) {
        const sbName = sanitizeFilename((form.storyboardName || 'storyboard').replace(/\.json$/i, '') + '.json');
        form.shotsPath = path.join(STORYBOARD_DIR, sbName).replace(/\\/g, '/');
      }
      const capabilities = await detectCapabilities(false);
      const { args, pretty } = buildArgs(form, { capabilities });
      const v = validate(form, { capabilities });
      return sendJson(res, 200, {
        ok: true,
        args,
        cmd: `tela render ${pretty}`,
        warnings: v.warnings,
        errors: v.errors,
      });
    }

    // ── API: RefMod 管理与烘焙 ─────────────────────
    if (pathname === '/api/refmods' && method === 'GET') {
      const roots = collectModelRoots(statusCache.data && statusCache.data.data);
      const writeDir = path.resolve(primaryModelsDir(), 'refmods').toLowerCase();
      const list = scanSubdirModels(roots, 'refmods').map((m) => ({
        ...m,
        writable: path.resolve(m.path).toLowerCase().startsWith(writeDir + path.sep),
        meta: readSafetensorsMetadata(m.path),
      }));
      return sendJson(res, 200, { ok: true, refmods: list, writeDir: writeDir.replace(/\\/g, '/') });
    }
    let rmDel = pathname.match(/^\/api\/refmods\/(.+)$/);
    if (rmDel && method === 'DELETE') {
      const writeDir = path.join(primaryModelsDir(), 'refmods');
      const fp = safeJoin(writeDir, rmDel[1]);
      if (!fp) return sendErr(res, 403, '禁止访问');
      try {
        if (!fs.statSync(fp).isFile()) return sendErr(res, 404, 'RefMod 不存在');
        fs.unlinkSync(fp);
        statusCache.at = 0;
        return sendJson(res, 200, { ok: true });
      } catch (_) {
        return sendErr(res, 404, 'RefMod 不存在或位于只读模型目录');
      }
    }
    if (pathname === '/api/refmod/preview' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const form = body.form || body || {};
      const { args, pretty } = buildRefmodArgs(form);
      const v = validateRefmod(form);
      return sendJson(res, 200, { ok: true, args, cmd: `tela refmod ${pretty}`, errors: v.errors, warnings: v.warnings });
    }
    if (pathname === '/api/refmod' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const form = body.form || body || {};
      const v = validateRefmod(form);
      if (v.errors.length) return sendJson(res, 400, { ok: false, errors: v.errors, warnings: v.warnings });
      const job = jobs.create(form, { kind: 'refmod' });
      return sendJson(res, 200, { ok: true, job: jobs.summary(job) });
    }

    // ── API: 模型量化 ──────────────────────────────
    if (pathname === '/api/quantize/preview' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const form = body.form || body || {};
      const { args, pretty } = buildQuantizeArgs(form);
      const v = validateQuantize(form);
      return sendJson(res, 200, { ok: true, args, cmd: `tela quantize ${pretty}`, errors: v.errors, warnings: v.warnings });
    }
    if (pathname === '/api/quantize' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const form = { ...(body.form || body || {}) };
      if (form.output && !/[\\/]/.test(String(form.output))) {
        const sub = /qwen/i.test(String(form.in || '')) ? 'text_encoders' : 'diffusion_models';
        form.output = path.join(primaryModelsDir(), sub, sanitizeFilename(form.output)).replace(/\\/g, '/');
      }
      const v = validateQuantize(form);
      if (v.errors.length) return sendJson(res, 400, { ok: false, errors: v.errors, warnings: v.warnings });
      const job = jobs.create(form, { kind: 'quantize' });
      return sendJson(res, 200, { ok: true, job: jobs.summary(job) });
    }

    // ── API: 多镜头故事板 ──────────────────────────
    if (pathname === '/api/storyboards' && method === 'GET') {
      return sendJson(res, 200, { ok: true, storyboards: listStoryboards(), dir: STORYBOARD_DIR.replace(/\\/g, '/') });
    }
    if (pathname === '/api/storyboards' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const shots = normalizeShotsPayload(body.shots || body);
      const rawName = String(body.name || `storyboard_${Date.now().toString(36)}`).replace(/\.json$/i, '');
      const safeName = sanitizeFilename(rawName) + '.json';
      const dest = safeJoin(STORYBOARD_DIR, safeName);
      if (!dest) return sendErr(res, 403, '非法文件名');
      cfg.atomicWriteFileSync(dest, JSON.stringify(shots, null, 2), 'utf8');
      return sendJson(res, 200, {
        ok: true,
        name: safeName,
        path: dest.replace(/\\/g, '/'),
        shots,
      });
    }
    let sbM = pathname.match(/^\/api\/storyboards\/(.+)$/);
    if (sbM && method === 'GET') {
      const fp = safeJoin(STORYBOARD_DIR, sbM[1]);
      if (!fp) return sendErr(res, 403, '禁止访问');
      try {
        const shots = JSON.parse(fs.readFileSync(fp, 'utf8'));
        return sendJson(res, 200, { ok: true, name: path.basename(fp), path: fp.replace(/\\/g, '/'), shots });
      } catch (_) {
        return sendErr(res, 404, '故事板不存在');
      }
    }
    if (sbM && method === 'DELETE') {
      const fp = safeJoin(STORYBOARD_DIR, sbM[1]);
      if (!fp) return sendErr(res, 403, '禁止访问');
      try { fs.unlinkSync(fp); return sendJson(res, 200, { ok: true }); }
      catch (_) { return sendErr(res, 404, '故事板不存在'); }
    }

    // ── API: 上传 ──────────────────────────────────
    if (pathname === '/api/upload' && method === 'POST') {
      const ct = req.headers['content-type'] || '';
      if (!ct.includes('multipart/form-data')) return sendErr(res, 400, '需要 multipart/form-data');
      const buf = await readBody(req);
      const { files } = parseMultipart(buf, ct);
      if (!files.length) return sendErr(res, 400, '没有收到文件');

      const saved = [];
      for (const f of files) {
        const safe = sanitizeFilename(f.filename);
        const stamp = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        const finalName = `${stamp}_${safe}`;
        const dest = safeJoin(cfg.UPLOAD_DIR, finalName);
        if (!dest) continue;
        fs.writeFileSync(dest, f.data);
        const ext = path.extname(safe).toLowerCase();
        let kind = 'file';
        if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) kind = 'image';
        else if (['.mp4', '.webm', '.mov', '.mkv'].includes(ext)) kind = 'video';
        else if (['.wav', '.mp3', '.m4a', '.flac', '.ogg'].includes(ext)) kind = 'audio';
        saved.push({
          name: safe,
          stored: finalName,
          path: dest.replace(/\\/g, '/'),
          url: '/uploads/' + encodeURIComponent(finalName),
          size: f.data.length,
          kind,
        });
      }
      return sendJson(res, 200, { ok: true, files: saved });
    }

    // ── API: 创建任务 ──────────────────────────────
    if (pathname === '/api/jobs' && method === 'POST') {
      const body = await readJson(req, 8 * 1024 * 1024);
      const kind = body.kind || (body.form && body.form.kind) || 'render';
      const form = { ...(body.form || {}) };
      if (kind === 'refmod') {
        const v = validateRefmod(form);
        if (v.errors.length) return sendJson(res, 400, { ok: false, errors: v.errors, warnings: v.warnings });
        const job = jobs.create(form, { kind: 'refmod' });
        return sendJson(res, 200, { ok: true, job: jobs.summary(job) });
      }
      if (kind === 'quantize') {
        const v = validateQuantize(form);
        if (v.errors.length) return sendJson(res, 400, { ok: false, errors: v.errors, warnings: v.warnings });
        const job = jobs.create(form, { kind: 'quantize' });
        return sendJson(res, 200, { ok: true, job: jobs.summary(job) });
      }
      if (Array.isArray(form.shots) && form.shots.length > 0 && !form.shotsPath) {
        const shots = normalizeShotsPayload(form.shots);
        const sbName = sanitizeFilename((form.storyboardName || `sb_${Date.now().toString(36)}`).replace(/\.json$/i, '')) + '.json';
        const dest = safeJoin(STORYBOARD_DIR, sbName);
        if (!dest) return sendErr(res, 403, '非法故事板文件名');
        cfg.atomicWriteFileSync(dest, JSON.stringify(shots, null, 2), 'utf8');
        form.shotsPath = dest.replace(/\\/g, '/');
        form.shots = shots;
      }
      const capabilities = await detectCapabilities(false);
      const v = validate(form, { capabilities });
      if (v.errors.length) {
        return sendJson(res, 400, { ok: false, errors: v.errors, warnings: v.warnings });
      }
      const job = jobs.create(form, { capabilities });
      return sendJson(res, 200, { ok: true, job: jobs.summary(job) });
    }

    // ── API: 任务列表 ──────────────────────────────
    if (pathname === '/api/jobs' && method === 'GET') {
      return sendJson(res, 200, { ok: true, jobs: jobs.list() });
    }

    // ── API: 单任务 ────────────────────────────────
    let m = pathname.match(/^\/api\/jobs\/([\w-]+)$/);
    if (m && method === 'GET') {
      const job = jobs.get(m[1]);
      if (!job) return sendErr(res, 404, '任务不存在');
      return sendJson(res, 200, { ok: true, job: jobs.summary(job), logs: job.logs.slice(-500) });
    }
    if (m && method === 'DELETE') {
      const df = u.searchParams.get('deleteFiles');
      const deleteFiles = df === '1' || df === 'true';
      const result = jobs.remove(m[1], { deleteFiles });
      return sendJson(res, result.ok ? 200 : (result.status || 400), {
        ok: result.ok,
        error: result.error,
        deletedFiles: result.deletedFiles,
        fileErrors: result.fileErrors,
      });
    }

    // ── API: 取消 ──────────────────────────────────
    m = pathname.match(/^\/api\/jobs\/([\w-]+)\/cancel$/);
    if (m && method === 'POST') {
      const ok = jobs.cancel(m[1]);
      return sendJson(res, ok ? 200 : 400, { ok, error: ok ? undefined : '无法取消' });
    }

    // ── API: SSE 事件流 ────────────────────────────
    m = pathname.match(/^\/api\/jobs\/([\w-]+)\/events$/);
    if (m && method === 'GET') {
      const job = jobs.get(m[1]);
      if (!job) return sendErr(res, 404, '任务不存在');

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const send = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      // 初始快照
      send('snapshot', { job: jobs.summary(job), logs: job.logs.slice(-300), preview: job._preview || null });

      const unsub = jobs.subscribe(job.id, (event, payload) => {
        if (event === 'job:log') send('log', payload);
        else if (event === 'job:state') send('state', payload);
        else if (event === 'job:update') send('update', payload);
        else if (event === 'job:preview') send('preview', payload);
      });
      const onResident = (r) => send('resident', r);
      jobs.on('resident:update', onResident);

      const ka = setInterval(() => res.write(': keepalive\n\n'), 15000);
      req.on('close', () => { clearInterval(ka); unsub(); jobs.off('resident:update', onResident); });
      return;
    }

    // ── 静态文件：成片 ─────────────────────────────
    if (pathname.startsWith('/files/') && (method === 'GET' || method === 'HEAD')) {
      const rel = pathname.slice('/files/'.length);
      const fp = safeJoin(cfg.OUTPUT_DIR, rel);
      if (!fp) return sendErr(res, 403, '禁止访问');
      return serveFile(req, res, fp, { download: u.searchParams.get('download') === '1' });
    }

    // ── 静态文件：上传的参考素材 ───────────────────
    if (pathname.startsWith('/uploads/') && (method === 'GET' || method === 'HEAD')) {
      const rel = pathname.slice('/uploads/'.length);
      const fp = safeJoin(cfg.UPLOAD_DIR, rel);
      if (!fp) return sendErr(res, 403, '禁止访问');
      return serveFile(req, res, fp);
    }

    // ── 前端静态资源 ───────────────────────────────
    if (method === 'GET' || method === 'HEAD') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fp = safeJoin(cfg.PUBLIC_DIR, rel);
      if (!fp) return sendErr(res, 403, '禁止访问');
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        return serveFile(req, res, fp);
      }
    }

    return sendErr(res, 404, '未找到: ' + pathname);
  } catch (e) {
    console.error('[server]', e);
    if (!res.headersSent) return sendErr(res, e.statusCode || 500, e.message || '服务器内部错误');
    try { res.end(); } catch (err) { /* 忽略 */ }
  }
});

server.listen(cfg.PORT, cfg.HOST, () => {
  console.log('┌──────────────────────────────────────────────┐');
  console.log('│  tela Web 控制台                              │');
  console.log('└──────────────────────────────────────────────┘');
  console.log(`  地址:   http://${cfg.HOST}:${cfg.PORT}`);
  console.log(`  tela:   ${cfg.TELA_BIN}`);
  console.log(`  模型:   ${cfg.TELA_MODELS_ENV || '(未设置 COMFYUI_MODELS)'}`);
  console.log(`  成片:   ${cfg.OUTPUT_DIR}`);
  console.log(`  上传:   ${cfg.UPLOAD_DIR}`);
  console.log('');
  console.log('  按 Ctrl+C 停止');
});

process.on('SIGINT', () => { console.log('\n正在停止…'); process.exit(0); });
