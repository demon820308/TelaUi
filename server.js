'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { spawn } = require('child_process');
const cfg = require('./config');
const { JobManager } = require('./jobs');
const workflowModel = require('./workflow');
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
const getStoryboardDir = () => path.join(cfg.UPLOAD_DIR, 'storyboards');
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
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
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
  const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
  const lastMod = st.mtime.toUTCString();
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    ETag: etag,
    'Last-Modified': lastMod,
  };
  if (download) {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filePath))}`;
  }

  const range = req.headers.range;
  if (!range && !download && req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Last-Modified': lastMod, 'Cache-Control': 'no-cache' });
    return res.end();
  }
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
let releaseCache = { at: 0, data: null };
const RELEASE_TTL = 10 * 60 * 1000;

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
]);

let installTask = {
  state: 'idle', // idle | downloading | extracting | done | error
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  message: '',
  targetDir: '',
  error: null,
};

function assertAllowedDownloadUrl(rawUrl) {
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(u.hostname)) {
    throw new Error(`不允许的下载域名: ${u.hostname}`);
  }
  return u;
}

async function fetchAllowlisted(rawUrl, maxRedirects = 6, timeoutMs = 0) {
  let cur = rawUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    assertAllowedDownloadUrl(cur);
    const opts = {
      redirect: 'manual',
      headers: { 'User-Agent': 'TelaUi-Setup/1.0' },
    };
    if (timeoutMs > 0 && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
      opts.signal = AbortSignal.timeout(timeoutMs);
    }
    const resp = await fetch(cur, opts);
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      cur = new URL(resp.headers.get('location'), cur).toString();
      continue;
    }
    return resp;
  }
  throw new Error('下载重定向次数过多');
}

const GITHUB_MIRRORS = new Set([
  '',
  'https://ghfast.top',
  'https://gh-proxy.com',
  'https://ghproxy.net',
]);

function normalizeMirror(raw) {
  if (raw === undefined || raw === null) return undefined;
  const v = String(raw).trim().replace(/\/+$/, '');
  return GITHUB_MIRRORS.has(v) ? v : null;
}

function withGithubMirror(rawUrl, mirrorOverride) {
  const mirror = mirrorOverride !== undefined
    ? mirrorOverride
    : String(process.env.TELA_GITHUB_MIRROR || '').trim().replace(/\/+$/, '');
  return mirror && rawUrl.startsWith('https://github.com/') ? `${mirror}/${rawUrl}` : rawUrl;
}

function downloadViaCurl(url, destPath, timeoutSec = 20, onProgress) {
  return new Promise((resolve, reject) => {
    const p = spawn('curl.exe', [
      '-L', '--fail', '--progress-bar', '--connect-timeout', String(timeoutSec),
      '-A', 'TelaUi-Setup/1.0', '-o', destPath, url,
    ], { windowsHide: true });
    let errTail = '';
    const poll = onProgress ? setInterval(() => {
      try {
        const size = fs.statSync(destPath).size;
        onProgress(null, size);
      } catch (_) {}
    }, 500) : null;
    const stopPoll = () => { if (poll) clearInterval(poll); };
    p.stderr.on('data', (c) => {
      const text = String(c);
      if (onProgress) {
        const matches = text.match(/(\d+(?:\.\d+)?)%/g);
        if (matches && matches.length) {
          const pct = parseFloat(matches[matches.length - 1]);
          if (Number.isFinite(pct)) onProgress(pct, null);
        }
      }
      errTail = (errTail + text).slice(-600);
    });
    p.on('error', (e) => { stopPoll(); reject(e); });
    p.on('close', (code) => {
      stopPoll();
      if (code === 0) return resolve();
      const cleanErr = errTail.replace(/[#=\s\r]+/g, ' ').trim();
      reject(new Error(cleanErr || `curl 退出码 ${code}`));
    });
  });
}

function parseVersionNums(v) {
  const m = String(v || '').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

function compareSemver(a, b) {
  const pa = parseVersionNums(a);
  const pb = parseVersionNums(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

async function fetchLatestRelease(force = false) {
  if (!force && releaseCache.data && Date.now() - releaseCache.at < RELEASE_TTL) {
    return releaseCache.data;
  }
  const apiUrl = 'https://api.github.com/repos/sfumato-ai/tela/releases/latest';
  try {
    let json;
    try {
      const resp = await fetchAllowlisted(apiUrl, 4, 4000);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      json = await resp.json();
    } catch (fetchErr) {
      const curlRes = await execQuick('curl.exe', [
        '-sL', '--fail', '--connect-timeout', '4', '-A', 'TelaUi-Setup/1.0', apiUrl,
      ], 5000);
      if (!curlRes.ok || !curlRes.out) throw fetchErr;
      json = JSON.parse(curlRes.out);
    }
    const tag = String(json.tag_name || '').trim();
    const out = {
      ok: !!tag,
      latestVersion: tag,
      releaseUrl: json.html_url || 'https://github.com/sfumato-ai/tela/releases/latest',
      error: null,
    };
    releaseCache = { at: Date.now(), data: out };
    return out;
  } catch (e) {
    // REST API 匿名限流时回退解析 Atom 源
    try {
      const atomUrl = 'https://github.com/sfumato-ai/tela/releases.atom';
      const resp = await fetchAllowlisted(atomUrl, 4, 5000);
      if (resp.ok) {
        const xml = await resp.text();
        const entry = (xml.match(/<entry>[\s\S]*?<\/entry>/i) || [''])[0];
        const tag = ((entry.match(/<title>\s*([^<]+?)\s*<\/title>/i) || [])[1] || '').trim();
        const link = ((entry.match(/href="(https:\/\/github\.com\/sfumato-ai\/tela\/releases\/tag\/[^"]+)"/i) || [])[1] || 'https://github.com/sfumato-ai/tela/releases/latest');
        if (tag) {
          const out = { ok: true, latestVersion: tag, releaseUrl: link, error: null };
          releaseCache = { at: Date.now(), data: out };
          return out;
        }
      }
    } catch (_) {}
    return { ok: false, latestVersion: '', releaseUrl: 'https://github.com/sfumato-ai/tela/releases/latest', error: e.message || '检查失败' };
  }
}

function findFileRecursive(dir, filename) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === filename.toLowerCase()) return full;
    if (e.isDirectory()) {
      const hit = findFileRecursive(full, filename);
      if (hit) return hit;
    }
  }
  return null;
}

function copyDirMerge(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDirMerge(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

const CUSTOM_PATCH_ZIP = 'tela-custom-patch-cu134.zip';
const CUSTOM_PATCH_URL = `https://github.com/demon820308/TelaUi/releases/latest/download/${CUSTOM_PATCH_ZIP}`;

function isCu134OfficialHome(officialHome) {
  if (!officialHome) return false;
  const binDir = path.join(officialHome, 'bin');
  return fs.existsSync(path.join(binDir, 'cublasLt64_13.dll'))
    && fs.existsSync(path.join(binDir, 'cudart64_13.dll'));
}

function linkOrCopyFile(src, dst) {
  try {
    if (fs.existsSync(dst)) fs.unlinkSync(dst);
    fs.linkSync(src, dst);
  } catch (_) {
    fs.copyFileSync(src, dst);
  }
}

async function downloadArchiveTo(downloadUrl, zipName, zipPath, mirrorOverride) {
  const targetUrl = withGithubMirror(downloadUrl, mirrorOverride);
  const viaMirror = targetUrl !== downloadUrl ? new URL(targetUrl).host : '';
  const srcLabel = viaMirror ? `通过 ${viaMirror} ` : '';
  let downloadedByCurl = false;
  installTask.progress = Math.max(installTask.progress || 0, 5);
  installTask.message = `正在连接 ${viaMirror || 'GitHub Releases'} (${zipName})…`;
  try {
    const resp = !viaMirror
      ? await fetchAllowlisted(targetUrl, 6, 15000)
      : await fetch(targetUrl, { headers: { 'User-Agent': 'TelaUi-Setup/1.0' }, signal: AbortSignal.timeout(15000) });
    if (!resp.ok || !resp.body) {
      throw new Error(`下载失败: HTTP ${resp.status}`);
    }
    const total = Number(resp.headers.get('content-length') || 0);
    installTask.totalBytes = total;
    installTask.message = `正在${srcLabel}下载 ${zipName}…`;

    const ws = fs.createWriteStream(zipPath);
    const reader = resp.body.getReader();
    let received = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        ws.write(Buffer.from(value));
        installTask.downloadedBytes = received;
        if (total > 0) installTask.progress = Math.max(5, Math.min(85, Math.round(5 + (received / total) * 80)));
      }
    } finally {
      await new Promise((res) => ws.end(res));
    }
  } catch (fetchErr) {
    installTask.message = `${viaMirror ? `${viaMirror} 连接受阻` : '直连受阻'}，尝试系统代理${srcLabel}下载 ${zipName}…`;
    installTask.progress = Math.max(installTask.progress || 0, 8);
    try {
      await downloadViaCurl(targetUrl, zipPath, 20, (pct, size) => {
        if (size != null && size >= 0) installTask.downloadedBytes = size;
        if (pct != null) {
          installTask.progress = Math.max(8, Math.min(85, Math.round(8 + (pct / 100) * 77)));
          installTask.message = `正在通过系统代理${srcLabel}下载 ${zipName}…`;
        }
      });
      downloadedByCurl = true;
    } catch (curlErr) {
      throw new Error(`${fetchErr.message}；代理回退失败: ${curlErr.message}（可切换国内镜像线路、设置 HTTPS_PROXY 或手动下载）`);
    }
  }
  if (downloadedByCurl) installTask.progress = 85;
}

async function extractZipTo(zipPath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  await new Promise((resolve, reject) => {
    const ps = spawn('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ], { windowsHide: true });
    let err = '';
    ps.stderr.on('data', (c) => { err += c; });
    ps.on('error', reject);
    ps.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `解压退出码 ${code}`))));
  });
}

async function runOneClickInstall(targetHome, cudaVariant, mirrorOverride) {
  const variant = cudaVariant === 'cu128' ? 'cu128' : 'cu134';
  const zipName = `tela-windows-x86_64-${variant}.zip`;
  const downloadUrl = `https://github.com/sfumato-ai/tela/releases/latest/download/${zipName}`;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-install-'));
  const zipPath = path.join(tmpRoot, zipName);
  const extractDir = path.join(tmpRoot, 'extracted');

  installTask = {
    state: 'downloading',
    progress: 2,
    downloadedBytes: 0,
    totalBytes: 0,
    message: `准备下载 (${zipName})…`,
    targetDir: targetHome,
    error: null,
  };

  try {
    await downloadArchiveTo(downloadUrl, zipName, zipPath, mirrorOverride);

    installTask.state = 'extracting';
    installTask.progress = 88;
    installTask.message = '正在解压 tela.exe…';

    await extractZipTo(zipPath, extractDir);

    const exeFound = findFileRecursive(extractDir, 'tela.exe');
    if (!exeFound) throw new Error('压缩包中未找到 tela.exe');

    const binDir = path.join(targetHome, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    installTask.progress = 92;
    installTask.message = '正在停止旧的常驻服务…';
    // Windows 下若常驻进程占用了旧 tela.exe，先停止再覆盖
    if (jobs.resident && jobs.resident.proc) {
      await jobs.stopResident();
    }
    installTask.progress = 95;
    installTask.message = '正在复制程序与运行库…';
    // v0.5.24+ Windows 包随 tela.exe 附带共享 DLL（如 codec_gazer），整目录合并复制
    const exeDir = path.dirname(exeFound);
    if (path.basename(exeDir).toLowerCase() === 'bin') {
      copyDirMerge(exeDir, binDir);
    } else {
      fs.copyFileSync(exeFound, path.join(binDir, 'tela.exe'));
    }
    const presetsSrc = findFileRecursive(extractDir, 'default.txt');
    if (presetsSrc && path.basename(path.dirname(presetsSrc)).toLowerCase() === 'presets') {
      copyDirMerge(path.dirname(presetsSrc), path.join(targetHome, 'presets'));
    }

    installTask.progress = 98;
    installTask.message = '正在更新配置…';
    cfg.saveUserConfig({ telaHome: targetHome });
    capCache = null;
    statusCache = { at: 0, data: null };

    installTask.state = 'done';
    installTask.progress = 100;
    installTask.message = `安装完成：${path.join(binDir, 'tela.exe')}`;
  } catch (e) {
    installTask.state = 'error';
    installTask.error = e.message || String(e);
    installTask.message = `安装失败：${installTask.error}`;
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
  }
}

async function runCustomPatchInstall(officialHome, customTargetDir, mirrorOverride) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-custom-patch-'));
  const zipPath = path.join(tmpRoot, CUSTOM_PATCH_ZIP);
  const extractDir = path.join(tmpRoot, 'extracted');

  installTask = {
    state: 'downloading',
    progress: 2,
    downloadedBytes: 0,
    totalBytes: 0,
    message: '正在检查官方 CUDA 13.4 环境…',
    targetDir: customTargetDir,
    error: null,
  };

  try {
    if (!isCu134OfficialHome(officialHome)) {
      throw new Error('当前自定义核心补丁仅支持 CUDA 13.4，请先安装官方 CUDA 13.4 版本。');
    }
    await downloadArchiveTo(CUSTOM_PATCH_URL, CUSTOM_PATCH_ZIP, zipPath, mirrorOverride);

    installTask.state = 'extracting';
    installTask.progress = 88;
    installTask.message = '正在解压补丁包…';

    await extractZipTo(zipPath, extractDir);

    const exeFound = findFileRecursive(extractDir, 'tela.exe');
    if (!exeFound) throw new Error('补丁包中未找到 tela.exe');

    const officialBin = path.join(officialHome, 'bin');
    const customBin = path.join(customTargetDir, 'bin');
    fs.mkdirSync(customBin, { recursive: true });
    installTask.progress = 92;
    installTask.message = '正在停止旧的常驻服务…';
    if (jobs.resident && jobs.resident.proc) {
      await jobs.stopResident();
    }

    installTask.progress = 94;
    installTask.message = '正在写入补丁文件 (tela.exe / tela.dll / tela_w4a4.dll)…';
    const patchDir = path.dirname(exeFound);
    const patchNames = new Set(fs.readdirSync(patchDir).map((n) => n.toLowerCase()));
    copyDirMerge(patchDir, customBin);

    installTask.progress = 96;
    installTask.message = '正在关联 CUDA 13.4 与依赖 DLL（硬链接/复制）…';
    // 复用官方 bin 中的 CUDA/ffmpeg DLL（硬链接优先，跨盘回退复制）
    for (const name of fs.readdirSync(officialBin)) {
      if (!name.toLowerCase().endsWith('.dll') || patchNames.has(name.toLowerCase())) continue;
      linkOrCopyFile(path.join(officialBin, name), path.join(customBin, name));
    }
    installTask.progress = 98;
    installTask.message = '正在同步资源目录并更新配置…';
    for (const sub of ['assets', 'presets']) {
      const src = path.join(officialHome, sub);
      const dst = path.join(customTargetDir, sub);
      if (fs.existsSync(src) && !fs.existsSync(dst)) copyDirMerge(src, dst);
    }

    const customTelaBin = path.join(customBin, 'tela.exe');
    cfg.saveUserConfig({ customTelaBin, activeCore: 'custom' });
    capCache = null;
    statusCache = { at: 0, data: null };

    installTask.state = 'done';
    installTask.progress = 100;
    installTask.message = `自定义核心安装完成：${customTelaBin}`;
  } catch (e) {
    installTask.state = 'error';
    installTask.error = e.message || String(e);
    installTask.message = `安装失败：${installTask.error}`;
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
  }
}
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
  try { entries = fs.readdirSync(getStoryboardDir(), { withFileTypes: true }); } catch (_) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || !/\.json$/i.test(e.name)) continue;
    const full = path.join(getStoryboardDir(), e.name);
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
  const emptyCaps = {
    controlnet: false, refmod: false, shots: false, quantize: false,
    extend: false, guidance: false, slg: false, dub: false,
    from: false, metadata: false, offline: false, refinerResidency: false,
    spectral: false, liteca: false, videoCodec: false, latentUpscaler: false, previewVae: false,
  };
  if (!fs.existsSync(cfg.TELA_HOME) || !fs.existsSync(cfg.TELA_BIN)) {
    return Promise.resolve(emptyCaps);
  }
  return new Promise((resolve) => {
    const p = spawn(cfg.TELA_BIN, ['--help'], { cwd: cfg.TELA_HOME, windowsHide: true });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { out += c; });
    p.on('error', () => {
      resolve(emptyCaps);
    });
    p.on('close', () => {
      const caps = {
        controlnet: /(?:^|\s)--controlnet\b|(?:^|\s)--control\b/i.test(out),
        refmod: /(?:^|\s)tela\s+refmod\b|--refmod\b/i.test(out),
        shots: /--shots\b/i.test(out),
        quantize: /(?:^|\s)tela\s+quantize\b/i.test(out),
        extend: /--extend\b/i.test(out),
        guidance: /--guidance\b/i.test(out),
        slg: /--slg\b/i.test(out),
        dub: /--dub\b/i.test(out),
        from: /--from\b/i.test(out),
        metadata: /--metadata\b/i.test(out),
        offline: /--offline\b/i.test(out),
        refinerResidency: /--refiner-residency\b/i.test(out),
        spectral: /--spectral\b/i.test(out),
        liteca: /\bliteca\b/i.test(out),
        videoCodec: /--video-codec\b/i.test(out),
        latentUpscaler: /--latent-upscaler\b/i.test(out),
        previewVae: /--preview\b[\s\S]{0,120}\b(?:vae|linear)\b/i.test(out),
      };
      if (out.trim()) capCache = caps;
      resolve(caps);
    });
  });
}

function pih3Template(id, name, scenario, steps, checkpoint, formExtra = {}) {
  const file = `pi_h3_${steps}step_dwd_adapter_int8_convrot.safetensors`;
  return {
    id,
    name,
    scenario,
    builtin: true,
    snapshot: {
      scenario,
      engineMode: 'hud',
      scheduleMode: `pih3_${steps}`,
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file, strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        dwdAdapter: file,
        audio: 'generate',
        sampler: 'piflow',
        steps,
        cfg: 1.0,
        shift: '12/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
        ...formExtra,
      },
    },
  };
}

const CK_FL2VA = 'minimax_h3_fl2va_pruned_int8_convrot.safetensors';
const CK_REF2VA = 'minimax_h3_ref2va_pruned_int8_convrot.safetensors';

const BUILTIN_TEMPLATES = [
  {
    id: 'builtin_t2v_draft',
    name: '文生视频 · LightX2V 4 步',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'steps',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 4,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_t2v_8step',
    name: '文生视频 · Turbo 8 步',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'fl2va8',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 8,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  pih3Template('builtin_t2v_pih3_4step', '文生视频 · pi-H3 4 步', 't2v', 4, CK_FL2VA),
  pih3Template('builtin_t2v_pih3_2step', '文生视频 · pi-H3 2 步', 't2v', 2, CK_FL2VA),
  pih3Template('builtin_i2v_pih3_4step', '参考生成 · pi-H3 4 步', 'i2v', 4, CK_REF2VA),
  pih3Template('builtin_i2v_pih3_2step', '参考生成 · pi-H3 2 步', 'i2v', 2, CK_REF2VA),
  {
    id: 'builtin_i2v_pika6',
    name: '参考生成 · Pika 6 步',
    scenario: 'i2v',
    builtin: true,
    snapshot: {
      scenario: 'i2v',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_multiref_fusion',
    name: '多参考融合 · Pika 6 步',
    scenario: 'multiref',
    builtin: true,
    snapshot: {
      scenario: 'multiref',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        refTokens: 'full',
        refVlmDrop: true,
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_multiref_spectral_speed',
    name: '多参考融合 · Spectral Speed (v0.5.24+)',
    scenario: 'multiref',
    builtin: true,
    snapshot: {
      scenario: 'multiref',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        refTokens: 'full',
        refVlmDrop: true,
        vramBudget: '8gb',
        spark: true,
        spectral: 'speed',
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_swap_character',
    name: '角色替换 · Pika 6 步原声',
    scenario: 'swap',
    builtin: true,
    snapshot: {
      scenario: 'swap',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'forced',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_int4_low_vram',
    name: '文生视频 · INT4 模型 8 步',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'fl2va8',
      accelMode: 'tela',
      seedMode: 'random',
      quant: {},
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'branch' }],
      form: {
        checkpoint: 'minimax-h3-fl2va-int4.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int4.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 8,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '6gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_keyframe_transition',
    name: '首尾帧 · Turbo 8 步过渡',
    scenario: 'keyframe',
    builtin: true,
    snapshot: {
      scenario: 'keyframe',
      engineMode: 'hud',
      scheduleMode: 'fl2va8',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: CK_FL2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 8,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  pih3Template('builtin_keyframe_pih3_4step', '首尾帧 · pi-H3 4 步', 'keyframe', 4, CK_FL2VA),
  pih3Template('builtin_keyframe_pih3_2step', '首尾帧 · pi-H3 2 步', 'keyframe', 2, CK_FL2VA),
  {
    id: 'builtin_keyframe_lightx2v_4step',
    name: '首尾帧 · LightX2V 4 步',
    scenario: 'keyframe',
    builtin: true,
    snapshot: {
      scenario: 'keyframe',
      engineMode: 'hud',
      scheduleMode: 'steps',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'minimax_h3_fl2v_lightx2v_turbo_4step_v0.1_comfy.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: CK_FL2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 4,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_keyframe_int4_low_vram',
    name: '首尾帧 · INT4 模型 8 步',
    scenario: 'keyframe',
    builtin: true,
    snapshot: {
      scenario: 'keyframe',
      engineMode: 'hud',
      scheduleMode: 'fl2va8',
      accelMode: 'tela',
      seedMode: 'random',
      quant: {},
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'branch' }],
      form: {
        checkpoint: 'minimax-h3-fl2va-int4.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int4.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 8,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '6gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_keyframe_teacache_25',
    name: '首尾帧 · 25 步 TeaCache',
    scenario: 'keyframe',
    builtin: true,
    snapshot: {
      scenario: 'keyframe',
      engineMode: 'hud',
      scheduleMode: 'fl2va25',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: CK_FL2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '6/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: true,
        stepCache: 'tea',
        stepCacheThresh: 0.3,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_keyframe_baseline_25',
    name: '首尾帧 · 25 步基线 (无加速)',
    scenario: 'keyframe',
    builtin: true,
    snapshot: {
      scenario: 'keyframe',
      engineMode: 'hud',
      scheduleMode: 'steps',
      accelMode: 'normal',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: CK_FL2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '6/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: false,
        stepCache: 'off',
        cudaGraph: 'off',
        swigluQuant: false,
      },
    },
  },
  pih3Template('builtin_multiref_pih3_4step', '多参考融合 · pi-H3 4 步', 'multiref', 4, CK_REF2VA, { refTokens: 'full', refVlmDrop: true }),
  pih3Template('builtin_multiref_pih3_2step', '多参考融合 · pi-H3 2 步', 'multiref', 2, CK_REF2VA, { refTokens: 'full', refVlmDrop: true }),
  pih3Template('builtin_swap_pih3_4step', '角色替换 · pi-H3 4 步原声', 'swap', 4, CK_REF2VA, { audio: 'forced' }),
  pih3Template('builtin_swap_pih3_2step', '角色替换 · pi-H3 2 步原声', 'swap', 2, CK_REF2VA, { audio: 'forced' }),
  {
    id: 'builtin_i2v_teacache_25',
    name: '参考生成 · 25 步 TeaCache',
    scenario: 'i2v',
    builtin: true,
    snapshot: {
      scenario: 'i2v',
      engineMode: 'hud',
      scheduleMode: 'ref2va25',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: CK_REF2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '12/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: true,
        stepCache: 'tea',
        stepCacheThresh: 0.3,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_inpaint_pika6',
    name: '局部重绘 · Pika 6 步',
    scenario: 'inpaint',
    builtin: true,
    snapshot: {
      scenario: 'inpaint',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: CK_REF2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'none',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        denoise: 0.8,
        diffDiffusion: 'auto',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  pih3Template('builtin_inpaint_pih3_4step', '局部重绘 · pi-H3 4 步', 'inpaint', 4, CK_REF2VA, { audio: 'none', denoise: 0.8, diffDiffusion: 'auto' }),
  {
    id: 'builtin_storyboard_8step',
    name: '多镜头故事板 · Turbo 8 步',
    scenario: 'storyboard',
    builtin: true,
    snapshot: {
      scenario: 'storyboard',
      engineMode: 'hud',
      scheduleMode: 'fl2va8',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: CK_FL2VA,
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 8,
        cfg: 1.0,
        shift: '6/3',
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  pih3Template('builtin_storyboard_pih3_4step', '多镜头故事板 · pi-H3 4 步', 'storyboard', 4, CK_FL2VA),
  {
    id: 'builtin_t2v_teacache_25',
    name: '文生视频 · 25 步 TeaCache',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'fl2va25',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '6/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: true,
        stepCache: 'tea',
        stepCacheThresh: 0.3,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_t2v_liteca_25',
    name: '文生视频 · 25 步 LiteCa (v0.5.24+)',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'fl2va25',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '6/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: true,
        stepCache: 'liteca',
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_t2v_taomate_refvsr_2k',
    name: '文生视频 · TaoMate-RefVSR 2K (v0.5.24+)',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'fold' }],
      form: {
        checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        vramBudget: '8gb',
        spark: true,
        latentUpscaler: 'taomate_refvsr_2k.safetensors',
        latentUpscalerSpec: ':denoise=0.5:steps=2',
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_i2v_int4_low_vram',
    name: '参考生成 · INT4 模型 Pika 6 步',
    scenario: 'i2v',
    builtin: true,
    snapshot: {
      scenario: 'i2v',
      engineMode: 'hud',
      scheduleMode: 'pika6',
      accelMode: 'tela',
      seedMode: 'random',
      quant: {},
      loras: [{ file: 'pika_h3_flex_ref2va_v1_bf16.safetensors', strength: 1.0, mode: 'branch' }],
      form: {
        checkpoint: 'minimax-h3-ref2va-int4.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int4.safetensors',
        audio: 'generate',
        sampler: 'lcm',
        knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0',
        cfg: 1.0,
        shift: '12/3',
        vramBudget: '6gb',
        spark: true,
        cudaGraph: 'auto',
        swigluQuant: true,
      },
    },
  },
  {
    id: 'builtin_i2v_baseline_25',
    name: '参考生成 · 25 步基线 (无加速)',
    scenario: 'i2v',
    builtin: true,
    snapshot: {
      scenario: 'i2v',
      engineMode: 'hud',
      scheduleMode: 'ref2va25',
      accelMode: 'normal',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '12/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: false,
        stepCache: 'off',
        cudaGraph: 'off',
        swigluQuant: false,
      },
    },
  },
  {
    id: 'builtin_t2v_baseline_25',
    name: '文生视频 · 25 步基线 (无加速)',
    scenario: 't2v',
    builtin: true,
    snapshot: {
      scenario: 't2v',
      engineMode: 'hud',
      scheduleMode: 'steps',
      accelMode: 'normal',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        audio: 'generate',
        sampler: 'euler',
        steps: 25,
        cfg: 1.0,
        shift: '6/3',
        lorasExplicitNone: true,
        loraNone: true,
        vramBudget: '8gb',
        spark: false,
        stepCache: 'off',
        cudaGraph: 'off',
        swigluQuant: false,
      },
    },
  },
  {
    id: 'builtin_still_hq',
    name: '纯图片生成 · 高清静帧',
    scenario: 'still',
    builtin: true,
    snapshot: {
      scenario: 'still',
      engineMode: 'hud',
      scheduleMode: '',
      accelMode: 'tela',
      seedMode: 'random',
      loras: [],
      form: {
        checkpoint: 'minimax_h3_image_pruned_int8_convrot.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        frames: 1,
        audio: 'none',
        outputExt: '.png',
        imageVae: 'auto',
        sampler: 'lcm',
        steps: 8,
        cfg: 1.0,
        vramBudget: '8gb',
        spark: true,
        cudaGraph: 'auto',
      },
    },
  },
  {
    id: 'builtin_upscale_2x',
    name: '视频超分 · 2x 放大 (RelayVSR)',
    scenario: 'upscale',
    builtin: true,
    snapshot: {
      scenario: 'upscale',
      engineMode: 'hud',
      scheduleMode: '',
      accelMode: 'normal',
      seedMode: 'random',
      loras: [],
      form: {
        upscaler: 'relayvsr',
        upscalerScale: 2,
        upscalerQuant: 'int8',
        vramBudget: '8gb',
        frames: 0,
        audio: 'none',
      },
    },
  },
];

function usageFilePath() {
  return path.join(path.dirname(cfg.TEMPLATES_FILE), `${path.basename(cfg.TEMPLATES_FILE, '.json')}.usage.json`);
}

function readUsageMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(usageFilePath(), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (_) {
    return {};
  }
}

function readTemplates() {
  try {
    const raw = JSON.parse(fs.readFileSync(cfg.TEMPLATES_FILE, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((t) => t && typeof t === 'object' && t.id && (t.deleted || (t.name && t.snapshot)));
  } catch (_) {
    return [];
  }
}

function allTemplates() {
  const usage = readUsageMap();
  const rawList = readTemplates();
  const builtinIds = new Set(BUILTIN_TEMPLATES.map((t) => t.id));
  const overrideMap = new Map();
  for (const t of rawList) {
    if (builtinIds.has(t.id)) overrideMap.set(t.id, t);
  }
  const userList = rawList
    .filter((t) => !builtinIds.has(t.id) && !t.deleted)
    .map((t, i) => ({
      ...t,
      _order: i,
      useCount: Number(usage[t.id]?.count || 0),
      lastUsedAt: Number(usage[t.id]?.lastUsedAt || 0),
    }));
  const builtinList = BUILTIN_TEMPLATES.reduce((acc, t, i) => {
    const ov = overrideMap.get(t.id);
    if (ov?.deleted) return acc;
    const merged = ov ? { ...t, ...ov, builtin: true } : t;
    acc.push({
      ...merged,
      _order: i,
      useCount: Number(usage[t.id]?.count || 0),
      lastUsedAt: Number(usage[t.id]?.lastUsedAt || 0),
    });
    return acc;
  }, []);
  return [...userList, ...builtinList]
    .sort((a, b) => {
      if (b.useCount !== a.useCount) return b.useCount - a.useCount;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      if (!!a.builtin !== !!b.builtin) return a.builtin ? 1 : -1;
      if (!a.builtin && !b.builtin) return (b.updatedAt || 0) - (a.updatedAt || 0);
      return a._order - b._order;
    })
    .map(({ _order, ...t }) => t);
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
      keys: kv,
      summary: bits.join(' · '),
      label: bits.length ? `${name} · ${bits.join(' · ')}` : name,
    });
  }
  return out.sort((a, b) => (a.name === 'default' ? -1 : b.name === 'default' ? 1 : a.name.localeCompare(b.name)));
}

/** 预设映射：名称 → 预设文件里的键值对（供工作流编译器展开预设） */
function presetMap() {
  const out = {};
  for (const p of scanPresets()) {
    if (p.keys) out[p.value] = p.keys;
  }
  return out;
}

/** 列出已保存的工作流 */
function listWorkflows() {
  let entries = [];
  try { entries = fs.readdirSync(cfg.WORKFLOWS_DIR, { withFileTypes: true }); } catch (e) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile() || !/\.json$/i.test(e.name)) continue;
    const full = path.join(cfg.WORKFLOWS_DIR, e.name);
    let st = null;
    try { st = fs.statSync(full); } catch (_) { continue; }
    let meta = {};
    try {
      const d = JSON.parse(fs.readFileSync(full, 'utf8'));
      meta = {
        name: d.name || e.name.replace(/\.json$/i, ''),
        savedAt: d.savedAt || st.mtimeMs,
        nodeCount: (d.graph?.nodes || []).length,
      };
    } catch (_) { /* 解析失败仍列出文件，由前端提示 */ }
    out.push({
      file: e.name,
      name: meta.name || e.name.replace(/\.json$/i, ''),
      savedAt: meta.savedAt || st.mtimeMs,
      nodeCount: meta.nodeCount || 0,
      bytes: st.size,
    });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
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
    // ComfyUI 的 VAELoader 同时列 vae 与 vae_approx；tela --image-vae 接受任意路径
    vaeApprox: scanSubdirModels(roots, 'vae_approx'),
    // 放大器权重分处多个目录，--upscaler 接受 name 或 path
    upscaleModels: [
      ...scanSubdirModels(roots, 'latent_upscale_models'),
      ...scanSubdirModels(roots, 'h3_latent_upscalers'),
      ...scanSubdirModels(roots, 'SEEDVR2'),
    ],
    actScales: scanActScales(),
    roots: roots.map((r) => r.replace(/\\/g, '/')),
  };
}

function execQuick(cmd, args, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, out: out.trim() });
    };
    let p;
    try {
      p = spawn(cmd, args, { windowsHide: true });
    } catch (_) {
      return resolve({ ok: false, out: '' });
    }
    const timer = setTimeout(() => { try { p.kill(); } catch (_) {} done(false); }, timeoutMs);
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { out += c; });
    p.on('error', () => done(false));
    p.on('close', (code) => done(code === 0));
  });
}

function hasCheckpointFiles(root) {
  for (const sub of ['diffusion_models', 'checkpoints', '']) {
    const dir = sub ? path.join(root, sub) : root;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      if (entries.some((e) => e.isFile() && /\.(safetensors|gguf|bin|pt)$/i.test(e.name))) return true;
    } catch (_) {}
  }
  return false;
}

async function runSetupCheck() {
  const paths = cfg.resolvePaths();
  const homeExists = fs.existsSync(paths.telaHome);
  const binExists = homeExists && fs.existsSync(paths.telaBin);
  const [gpuRes, ffmpegRes, ffprobeRes, relInfo] = await Promise.all([
    execQuick('nvidia-smi', ['--query-gpu=name,compute_cap,driver_version,memory.total', '--format=csv,noheader']),
    execQuick('where', ['ffmpeg']),
    execQuick('where', ['ffprobe']),
    binExists ? fetchLatestRelease(false) : Promise.resolve(null),
  ]);
  let localVersion = (statusCache.data && statusCache.data.data && (statusCache.data.data.version || (statusCache.data.data.build && statusCache.data.data.build.version))) || '';
  if (binExists && !localVersion) {
    const verRes = await execQuick(paths.telaBin, ['--version'], 2000);
    if (verRes.ok && verRes.out) {
      const m = verRes.out.match(/\d+\.\d+(?:\.\d+)?/);
      if (m) localVersion = m[0];
    }
  }
  let updateInfo = null;
  if (binExists && relInfo) {
    const cmp = (localVersion && relInfo.latestVersion) ? compareSemver(relInfo.latestVersion, localVersion) : null;
    updateInfo = {
      localVersion,
      latestVersion: relInfo.latestVersion || '',
      isLatest: cmp !== null && cmp <= 0,
      updateAvailable: cmp !== null && cmp > 0,
      releaseUrl: relInfo.releaseUrl,
      error: relInfo.error || null,
    };
  }
  const gpuLines = gpuRes.ok && gpuRes.out ? gpuRes.out.split(/\r?\n/)[0].split(',').map((s) => s.trim()) : null;
  const gpu = gpuLines && gpuLines.length >= 2
    ? { ok: true, name: gpuLines[0], cc: gpuLines[1], driver: gpuLines[2] || '', memory: gpuLines[3] || '' }
    : { ok: false };

  const candidates = [
    paths.modelsDir,
    path.join(paths.telaHome, 'models'),
    path.join(os.homedir(), '.tela', 'models'),
    path.join(os.homedir(), 'ComfyUI', 'models'),
    'K:\\ComfyUi\\ComfyUI\\ComfyUI\\models',
  ].filter(Boolean);
  const seen = new Set();
  const detectedModelsDirs = [];
  for (const c of candidates) {
    const norm = path.resolve(c);
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (fs.existsSync(norm)) {
      detectedModelsDirs.push({ path: norm, hasModels: hasCheckpointFiles(norm) });
    }
  }
  const officialBinExists = homeExists && fs.existsSync(paths.officialTelaBin);
  const customBinExists = !!(paths.customTelaBin && fs.existsSync(paths.customTelaBin));
  return {
    telaHome: paths.telaHome,
    telaBin: paths.telaBin,
    officialTelaBin: paths.officialTelaBin,
    customTelaBin: paths.customTelaBin,
    activeCore: paths.activeCore,
    officialBinExists,
    customBinExists,
    officialIsCu134: isCu134OfficialHome(paths.telaHome),
    modelsDir: paths.modelsDir,
    outputDir: paths.outputDir,
    uploadDir: paths.uploadDir,
    sources: paths.sources,
    configFile: cfg.USER_CONFIG_FILE,
    homeExists,
    binExists,
    setupState: !homeExists ? 'missing_home' : !binExists ? 'missing_bin' : 'ready',
    gpu,
    ffmpeg: ffmpegRes.ok,
    ffprobe: ffprobeRes.ok,
    detectedModelsDirs,
    updateInfo,
    dirErrors: cfg.ensureRuntimeDirs(),
  };
}

function runDoctor() {
  if (!fs.existsSync(cfg.TELA_HOME)) {
    return Promise.resolve({
      ok: false,
      setupState: 'missing_home',
      error: `未找到 Tela 主目录：${cfg.TELA_HOME}`,
    });
  }
  if (!fs.existsSync(cfg.TELA_BIN)) {
    return Promise.resolve({
      ok: false,
      setupState: 'missing_bin',
      error: `未找到可执行文件：${cfg.TELA_BIN}`,
    });
  }
  return new Promise((resolve) => {
    const env = { ...process.env };
    if (cfg.TELA_MODELS_ENV) env.COMFYUI_MODELS = cfg.TELA_MODELS_ENV;
    const p = spawn(cfg.TELA_BIN, ['doctor', '--json'], { env, cwd: cfg.TELA_HOME, windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', (e) => resolve({ ok: false, setupState: 'exec_error', error: `无法运行 tela: ${e.message}` }));
    p.on('close', (code) => {
      if (code !== 0) return resolve({ ok: false, setupState: 'exec_error', error: (err || `doctor 退出码 ${code}`).trim() });
      try { resolve({ ok: true, setupState: 'ok', data: JSON.parse(out) }); }
      catch (e) { resolve({ ok: false, setupState: 'exec_error', error: 'doctor 输出解析失败', raw: out.slice(0, 2000) }); }
    });
  });
}

async function getStatus(force) {
  if (!force && statusCache.data && Date.now() - statusCache.at < STATUS_TTL) {
    return statusCache.data;
  }
  const [r, capabilities, smi] = await Promise.all([
    runDoctor(),
    detectCapabilities(force),
    execQuick('nvidia-smi', ['--query-gpu=memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'], 2000),
  ]);
  // Windows WDDM 下 tela doctor 的 CUDA 空闲显存偏高，优先用 nvidia-smi 物理已用显存覆盖
  if (r.ok && r.data && r.data.gpu && smi.ok && smi.out) {
    const lines = smi.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const idx = Number.isInteger(r.data.gpu.device) ? r.data.gpu.device : 0;
    const parts = (lines[idx] || lines[0] || '').split(',').map((s) => Number(s.trim()));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0) {
      r.data.gpu.vram_total_mb = parts[0];
      r.data.gpu.vram_free_mb = Math.max(0, parts[0] - parts[1]);
    }
  }
  const assets = scanLocalAssets(r.ok ? r.data : null);
  const curPaths = cfg.resolvePaths();
  const configInfo = {
    telaHome: curPaths.telaHome,
    telaBin: curPaths.telaBin,
    officialTelaBin: curPaths.officialTelaBin,
    customTelaBin: curPaths.customTelaBin,
    activeCore: curPaths.activeCore,
    modelsDir: curPaths.modelsDir,
    outputDir: curPaths.outputDir,
    uploadDir: curPaths.uploadDir,
  };
  const payload = r.ok
    ? { ...r, assets, capabilities, config: configInfo }
    : { ok: false, setupState: r.setupState, error: r.error, assets, capabilities, config: configInfo };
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
      ctime: st.birthtimeMs || st.ctimeMs || st.mtimeMs,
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

    // ── API: templates (用户与内置模板) ────────────
    if (pathname === '/api/templates' && method === 'GET') {
      return sendJson(res, 200, { ok: true, templates: allTemplates() });
    }
    if (pathname === '/api/templates' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : '';
      if (!name) return sendErr(res, 400, '模板名称不能为空');
      if (!body.snapshot || typeof body.snapshot !== 'object' || Array.isArray(body.snapshot)) {
        return sendErr(res, 400, '模板参数必须是 JSON 对象');
      }
      const reqId = typeof body.id === 'string' ? body.id.trim() : '';
      const list = readTemplates();
      const now = Date.now();
      const idx = reqId ? list.findIndex((t) => t.id === reqId) : -1;
      const isBuiltin = !!(reqId && BUILTIN_TEMPLATES.some((t) => t.id === reqId));
      const scenario = typeof body.scenario === 'string' ? body.scenario.trim() : (body.snapshot.scenario || 't2v');
      let saved;
      if (idx >= 0) {
        const { deleted: _deleted, ...rest } = list[idx];
        saved = { ...rest, name, scenario, snapshot: body.snapshot, ...(isBuiltin ? { builtin: true } : {}), updatedAt: now };
        list[idx] = saved;
      } else if (isBuiltin) {
        saved = { id: reqId, name, scenario, snapshot: body.snapshot, builtin: true, createdAt: now, updatedAt: now };
        list.unshift(saved);
      } else {
        const id = `tpl_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        saved = { id, name, scenario, snapshot: body.snapshot, createdAt: now, updatedAt: now };
        list.unshift(saved);
      }
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      cfg.atomicWriteFileSync(cfg.TEMPLATES_FILE, JSON.stringify(list, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, template: saved, templates: allTemplates() });
    }
    const tplUseMatch = pathname.match(/^\/api\/templates\/([\w-]+)\/use$/);
    if (tplUseMatch && method === 'POST') {
      const id = tplUseMatch[1];
      const list = readTemplates();
      const deletedBuiltin = list.some((t) => t.id === id && t.deleted);
      const exists = !deletedBuiltin && (BUILTIN_TEMPLATES.some((t) => t.id === id) || list.some((t) => t.id === id && !t.deleted));
      if (!exists) return sendErr(res, 404, '模板不存在');
      const usage = readUsageMap();
      const prev = usage[id] || { count: 0, lastUsedAt: 0 };
      usage[id] = { count: Number(prev.count || 0) + 1, lastUsedAt: Date.now() };
      cfg.atomicWriteFileSync(usageFilePath(), JSON.stringify(usage, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, templates: allTemplates() });
    }
    const tplMatch = pathname.match(/^\/api\/templates\/([\w-]+)$/);
    if (tplMatch && method === 'PATCH') {
      const id = tplMatch[1];
      const body = await readJson(req, 4 * 1024 * 1024);
      const hasName = body && Object.prototype.hasOwnProperty.call(body, 'name');
      const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : '';
      if (hasName && !name) return sendErr(res, 400, '模板名称不能为空');
      const hasSnapshot = body && Object.prototype.hasOwnProperty.call(body, 'snapshot');
      if (hasSnapshot && (!body.snapshot || typeof body.snapshot !== 'object' || Array.isArray(body.snapshot))) {
        return sendErr(res, 400, '模板参数必须是 JSON 对象');
      }
      const list = readTemplates();
      const now = Date.now();
      const idx = list.findIndex((t) => t.id === id);
      if (idx >= 0 && list[idx].deleted) return sendErr(res, 404, '模板不存在');
      const bt = BUILTIN_TEMPLATES.find((t) => t.id === id);
      if (idx < 0 && !bt) return sendErr(res, 404, '模板不存在');
      const base = idx >= 0 ? list[idx] : { ...bt, builtin: true, createdAt: now };
      const scenario = typeof body?.scenario === 'string' ? body.scenario.trim() : (hasSnapshot ? (body.snapshot.scenario || base.scenario) : base.scenario);
      const saved = {
        ...base,
        ...(hasName ? { name } : {}),
        ...(scenario ? { scenario } : {}),
        ...(hasSnapshot ? { snapshot: body.snapshot } : {}),
        ...(bt ? { builtin: true } : {}),
        updatedAt: now,
      };
      if (idx >= 0) list[idx] = saved;
      else list.unshift(saved);
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      cfg.atomicWriteFileSync(cfg.TEMPLATES_FILE, JSON.stringify(list, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, template: saved, templates: allTemplates() });
    }
    if (tplMatch && method === 'DELETE') {
      const id = tplMatch[1];
      const list = readTemplates();
      const isBuiltin = BUILTIN_TEMPLATES.some((t) => t.id === id);
      if (isBuiltin) {
        if (list.some((t) => t.id === id && t.deleted)) return sendErr(res, 404, '模板不存在');
        const next = list.filter((t) => t.id !== id);
        next.push({ id, deleted: true, updatedAt: Date.now() });
        cfg.atomicWriteFileSync(cfg.TEMPLATES_FILE, JSON.stringify(next, null, 2), 'utf8');
        return sendJson(res, 200, { ok: true, templates: allTemplates() });
      }
      const next = list.filter((t) => t.id !== id);
      if (next.length === list.length) return sendErr(res, 404, '模板不存在');
      cfg.atomicWriteFileSync(cfg.TEMPLATES_FILE, JSON.stringify(next, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, templates: allTemplates() });
    }

    // ── API: status & setup ────────────────────────
    if (pathname === '/api/status' && method === 'GET') {
      const st = await getStatus(u.searchParams.get('force') === '1');
      if (st && typeof st === 'object') st.resident = jobs.residentStatus();
      return sendJson(res, 200, st);
    }
    if (pathname === '/api/setup/check' && method === 'GET') {
      return sendJson(res, 200, { ok: true, check: await runSetupCheck() });
    }
    if (pathname === '/api/setup/install' && method === 'GET') {
      return sendJson(res, 200, { ok: true, install: installTask });
    }
    if (pathname === '/api/setup/install' && method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      if (!ct.includes('application/json')) {
        return sendErr(res, 415, 'Content-Type 必须为 application/json');
      }
      if (installTask.state === 'downloading' || installTask.state === 'extracting') {
        return sendErr(res, 409, '已有安装任务正在进行中');
      }
      const body = await readJson(req, 64 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendErr(res, 400, '请求体必须是 JSON 对象');
      }
      const rawHome = typeof body.telaHome === 'string' ? body.telaHome.trim() : '';
      if (rawHome.includes('\0')) return sendErr(res, 400, '无效的目录路径');
      const targetHome = rawHome || cfg.TELA_HOME;
      const cudaVariant = body.cudaVariant === 'cu128' ? 'cu128' : 'cu134';
      const mirror = normalizeMirror(body.mirror);
      if (mirror === null) return sendErr(res, 400, '无效的下载线路');
      runOneClickInstall(targetHome, cudaVariant, mirror);
      return sendJson(res, 200, { ok: true, install: installTask });
    }
    if (pathname === '/api/setup/install-custom' && method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      if (!ct.includes('application/json')) {
        return sendErr(res, 415, 'Content-Type 必须为 application/json');
      }
      if (installTask.state === 'downloading' || installTask.state === 'extracting') {
        return sendErr(res, 409, '已有安装任务正在进行中');
      }
      const body = await readJson(req, 64 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendErr(res, 400, '请求体必须是 JSON 对象');
      }
      const mirror = normalizeMirror(body.mirror);
      if (mirror === null) return sendErr(res, 400, '无效的下载线路');
      const curPaths = cfg.resolvePaths();
      if (!isCu134OfficialHome(curPaths.telaHome)) {
        return sendErr(res, 400, '当前自定义核心补丁仅支持 CUDA 13.4，请先安装官方 CUDA 13.4 版本。');
      }
      const customBin = curPaths.customTelaBin;
      const customTargetDir = customBin
        && path.basename(customBin).toLowerCase() === 'tela.exe'
        && path.basename(path.dirname(customBin)).toLowerCase() === 'bin'
        ? path.dirname(path.dirname(customBin))
        : `${curPaths.telaHome.replace(/[\\/]+$/, '')}-custom`;
      runCustomPatchInstall(curPaths.telaHome, customTargetDir, mirror);
      return sendJson(res, 200, { ok: true, install: installTask });
    }
    if (pathname === '/api/setup/config' && method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      if (!ct.includes('application/json')) {
        return sendErr(res, 415, 'Content-Type 必须为 application/json');
      }
      const body = await readJson(req, 64 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendErr(res, 400, '配置必须是 JSON 对象');
      }
      for (const k of ['telaHome', 'modelsDir', 'outputDir', 'uploadsDir', 'customTelaBin']) {
        if (body[k] !== undefined && (typeof body[k] !== 'string' || body[k].includes('\0'))) {
          return sendErr(res, 400, `无效的路径字段: ${k}`);
        }
      }
      if (body.activeCore !== undefined && body.activeCore !== 'official' && body.activeCore !== 'custom') {
        return sendErr(res, 400, 'activeCore 必须是 official 或 custom');
      }
      if (body.modelsDir && body.modelsDir.trim() && !fs.existsSync(body.modelsDir.trim())) {
        return sendErr(res, 400, `指定的模型目录不存在：${body.modelsDir.trim()}`);
      }
      const prevPaths = cfg.resolvePaths();
      const nextCustomBin = body.customTelaBin !== undefined ? cfg.cleanPath(body.customTelaBin) : prevPaths.customTelaBin;
      const nextCore = body.activeCore !== undefined ? body.activeCore : prevPaths.activeCore;
      if (nextCustomBin && !fs.existsSync(nextCustomBin)) {
        return sendErr(res, 400, `指定的自定义核心文件不存在：${nextCustomBin}`);
      }
      if (nextCore === 'custom' && !nextCustomBin) {
        return sendErr(res, 400, '切换到自定义核心前，请先填写自定义 tela.exe 路径');
      }
      cfg.saveUserConfig(body);
      const nextPaths = cfg.resolvePaths();
      if (nextPaths.telaBin !== prevPaths.telaBin) {
        try { await jobs.stopResident(); } catch (_) { /* 切换核心时停旧常驻失败忽略 */ }
      }
      capCache = null;
      statusCache = { at: 0, data: null };
      const st = await getStatus(true);
      if (st && typeof st === 'object') st.resident = jobs.residentStatus();
      return sendJson(res, 200, { ok: true, status: st, check: await runSetupCheck() });
    }

    // ── API: 常驻推理服务控制 ──────────────────────
    if (pathname === '/api/resident' && method === 'GET') {
      return sendJson(res, 200, { ok: true, resident: await jobs.refreshResidentHealth() });
    }
    if (pathname === '/api/resident/stop' && method === 'POST') {
      return sendJson(res, 200, { ok: true, resident: await jobs.stopResident() });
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

    // ── API: 单个成片媒体元数据 ─────────────────────
    let metaM = pathname.match(/^\/api\/outputs\/([^/]+)\/meta$/);
    if (metaM && method === 'GET') {
      const fp = safeJoin(cfg.OUTPUT_DIR, metaM[1]);
      if (!fp) return sendErr(res, 403, '禁止访问');
      let st;
      try {
        st = fs.statSync(fp);
        if (!st.isFile()) return sendErr(res, 404, '文件不存在');
      } catch (_) {
        return sendErr(res, 404, '文件不存在');
      }
      const meta = {
        size: st.size,
        mtime: st.mtimeMs,
        ctime: st.birthtimeMs || st.ctimeMs || st.mtimeMs,
      };
      const probe = await execQuick('ffprobe', [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,duration',
        '-show_entries', 'format=duration',
        '-of', 'json',
        fp,
      ], 3000);
      if (probe.ok && probe.out) {
        try {
          const parsed = JSON.parse(probe.out);
          const s = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
          if (s) {
            if (Number(s.width) > 0) meta.width = Number(s.width);
            if (Number(s.height) > 0) meta.height = Number(s.height);
            const rateStr = (s.avg_frame_rate && s.avg_frame_rate !== '0/0') ? s.avg_frame_rate : s.r_frame_rate;
            if (rateStr && rateStr !== '0/0') {
              const parts = String(rateStr).split('/');
              const fps = parts.length === 2 ? Number(parts[0]) / Number(parts[1]) : Number(rateStr);
              if (Number.isFinite(fps) && fps > 0) meta.fps = Math.round(fps * 100) / 100;
            }
          }
          const dur = Number((s && s.duration) || (parsed.format && parsed.format.duration));
          if (Number.isFinite(dur) && dur > 0) meta.duration = dur;
        } catch (_) {}
      }
      return sendJson(res, 200, { ok: true, meta });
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
        form.shotsPath = path.join(getStoryboardDir(), sbName).replace(/\\/g, '/');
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
      return sendJson(res, 200, { ok: true, storyboards: listStoryboards(), dir: getStoryboardDir().replace(/\\/g, '/') });
    }
    if (pathname === '/api/storyboards' && method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const shots = normalizeShotsPayload(body.shots || body);
      const rawName = String(body.name || `storyboard_${Date.now().toString(36)}`).replace(/\.json$/i, '');
      const safeName = sanitizeFilename(rawName) + '.json';
      const dest = safeJoin(getStoryboardDir(), safeName);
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
      const fp = safeJoin(getStoryboardDir(), sbM[1]);
      if (!fp) return sendErr(res, 403, '禁止访问');
      try {
        const shots = JSON.parse(fs.readFileSync(fp, 'utf8'));
        return sendJson(res, 200, { ok: true, name: path.basename(fp), path: fp.replace(/\\/g, '/'), shots });
      } catch (_) {
        return sendErr(res, 404, '故事板不存在');
      }
    }
    if (sbM && method === 'DELETE') {
      const fp = safeJoin(getStoryboardDir(), sbM[1]);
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
        const ext = path.extname(safe);
        const stem = safe.slice(0, safe.length - ext.length) || 'upload';
        let finalName = safe;
        let dest = null;
        for (let n = 1; ; n++) {
          const candidate = n === 1 ? safe : `${stem}_${n}${ext}`;
          const target = safeJoin(cfg.UPLOAD_DIR, candidate);
          if (!target) break;
          try {
            fs.writeFileSync(target, f.data, { flag: 'wx' });
            finalName = candidate;
            dest = target;
            break;
          } catch (e) {
            if (e.code !== 'EEXIST') throw e;
          }
        }
        if (!dest) continue;
        const extLower = ext.toLowerCase();
        let kind = 'file';
        if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extLower)) kind = 'image';
        else if (['.mp4', '.webm', '.mov', '.mkv'].includes(extLower)) kind = 'video';
        else if (['.wav', '.mp3', '.m4a', '.flac', '.ogg'].includes(extLower)) kind = 'audio';
        saved.push({
          name: finalName,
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
        const dest = safeJoin(getStoryboardDir(), sbName);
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

    // ── API: 工作流（节点画布）────────────────────────
    // 节点类型定义是前后端共用的单一事实源，前端只渲染与交互
    if (pathname === '/api/workflow/nodes' && method === 'GET') {
      return sendJson(res, 200, { ok: true, ...workflowModel.serializeDefs() });
    }

    if (pathname === '/api/workflow/compile' && method === 'POST') {
      const body = await readJson(req, 8 * 1024 * 1024);
      const graph = body.graph || body;
      const compiled = workflowModel.compile(graph, { engineMode: body.engineMode, presets: presetMap() });
      return sendJson(res, 200, {
        ok: true,
        stages: compiled.stages.map((s) => ({
          nodeId: s.nodeId, type: s.type, label: s.label, args: s.args, cmd: s.cmd,
        })),
        errors: compiled.errors,
        warnings: compiled.warnings,
      });
    }

    if (pathname === '/api/workflow/run' && method === 'POST') {
      const body = await readJson(req, 8 * 1024 * 1024);
      const graph = body.graph || body;
      const capabilities = await detectCapabilities(false);
      try {
        const job = jobs.createWorkflow(graph, {
          engineMode: body.engineMode || 'resident',
          capabilities,
          presets: presetMap(),
        });
        return sendJson(res, 200, { ok: true, job: jobs.summary(job) });
      } catch (e) {
        if (e.compiled) {
          return sendJson(res, 400, {
            ok: false,
            error: e.message,
            errors: e.compiled.errors,
            warnings: e.compiled.warnings,
          });
        }
        return sendErr(res, 400, e.message);
      }
    }

    if (pathname === '/api/workflow/list' && method === 'GET') {
      return sendJson(res, 200, { ok: true, workflows: listWorkflows() });
    }

    if (pathname === '/api/workflow/save' && method === 'POST') {
      const body = await readJson(req, 8 * 1024 * 1024);
      const name = String(body.name || '').trim();
      if (!name) return sendErr(res, 400, '工作流名称不能为空');
      const safe = name.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
      const dest = safeJoin(cfg.WORKFLOWS_DIR, `${safe}.json`);
      if (!dest) return sendErr(res, 403, '非法工作流文件名');
      const payload = {
        version: 1,
        name,
        savedAt: Date.now(),
        engineMode: body.engineMode || 'resident',
        graph: body.graph || { nodes: [], edges: [] },
      };
      try {
        cfg.atomicWriteFileSync(dest, JSON.stringify(payload, null, 2), 'utf8');
      } catch (e) {
        return sendErr(res, 500, `保存失败: ${e.message}`);
      }
      return sendJson(res, 200, { ok: true, name, path: dest });
    }

    if (pathname === '/api/workflow/load' && method === 'POST') {
      const body = await readJson(req, 1024 * 1024);
      const name = String(body.name || '').trim();
      const safe = name.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
      const src = safeJoin(cfg.WORKFLOWS_DIR, `${safe}.json`);
      if (!src) return sendErr(res, 403, '非法工作流文件名');
      let raw;
      try { raw = fs.readFileSync(src, 'utf8'); } catch (e) { return sendErr(res, 404, '工作流不存在'); }
      try {
        const data = JSON.parse(raw);
        return sendJson(res, 200, {
          ok: true, name: data.name || name, engineMode: data.engineMode || 'resident', graph: data.graph || { nodes: [], edges: [] },
        });
      } catch (e) {
        return sendErr(res, 500, '工作流文件解析失败');
      }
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

    // ── API: 全局任务事件流（SSE）───────────────────
    if (pathname === '/api/events' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const send = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const onCreated = (job) => send('job:created', jobs.summary(job));
      const onUpdate = (job) => send('job:update', jobs.summary(job));
      const onRemoved = (id) => send('job:removed', { id });
      jobs.on('job:created', onCreated);
      jobs.on('job:update', onUpdate);
      jobs.on('job:removed', onRemoved);
      const ka = setInterval(() => res.write(': keepalive\n\n'), 15000);
      req.on('close', () => {
        clearInterval(ka);
        jobs.off('job:created', onCreated);
        jobs.off('job:update', onUpdate);
        jobs.off('job:removed', onRemoved);
      });
      return;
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

server.once('listening', () => {
  server.removeAllListeners('error');
  const actualPort = server.address().port;
  const url = `http://${cfg.HOST}:${actualPort}`;
  console.log('┌──────────────────────────────────────────────┐');
  console.log('│  tela Web 控制台                              │');
  console.log('└──────────────────────────────────────────────┘');
  console.log(`  地址:   ${url}`);
  console.log(`  tela:   ${cfg.TELA_BIN}`);
  console.log(`  模型:   ${cfg.TELA_MODELS_ENV || '(未设置 COMFYUI_MODELS)'}`);
  console.log(`  成片:   ${cfg.OUTPUT_DIR}`);
  console.log(`  上传:   ${cfg.UPLOAD_DIR}`);
  console.log('');
  console.log('  按 Ctrl+C 停止');
  if (process.env.TELA_OPEN_BROWSER === '1' && !process.env.TELA_NO_BROWSER) {
    try {
      spawn('explorer', [`${url}/`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch (_) {}
  }
});

function listenWithFallback(port, host, attemptsLeft = 20) {
  server.once('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && attemptsLeft > 0 && port < 65535) {
      console.log(`[server] 端口 ${port} 已被占用，尝试端口 ${port + 1}...`);
      return listenWithFallback(port + 1, host, attemptsLeft - 1);
    }
    console.error(`[server] 启动失败: ${err ? err.message : err}`);
    process.exit(1);
  });
  server.listen(port, host);
}

// shortcut: 端口被占用时最多顺延 20 次，通常足够本地多开或避开冲突
listenWithFallback(cfg.PORT, cfg.HOST);

process.on('SIGINT', () => {
  console.log('\n正在停止 tela Web 控制台（node server.js）；若出现 Terminate batch job (Y/N)? 请按 Y 回车结束 start.bat');
  process.exit(0);
});
