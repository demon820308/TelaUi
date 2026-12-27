'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { spawn } = require('child_process');
const cfg = require('./config');

const RELEASE_TTL = 10 * 60 * 1000;

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
]);

const GITHUB_MIRRORS = new Set([
  '',
  'https://ghfast.top',
  'https://gh-proxy.com',
  'https://ghproxy.net',
]);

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

function parseSha256Sums(content, filename) {
  const target = String(filename || '').trim().toLowerCase();
  if (!target) return null;
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!m) continue;
    const name = path.basename(m[2].trim()).toLowerCase();
    if (name === target) return m[1].toLowerCase();
  }
  return null;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('error', reject);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
  });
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

function createInstaller({ jobs, execQuick, onConfigUpdated }) {
  let releaseCache = { at: 0, data: null };
  let installTask = {
    state: 'idle', // idle | downloading | extracting | done | error
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: '',
    targetDir: '',
    error: null,
  };

  function getInstallTask() {
    return installTask;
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

  async function downloadText(rawUrl, mirrorOverride) {
    const targetUrl = withGithubMirror(rawUrl, mirrorOverride);
    const viaMirror = targetUrl !== rawUrl;
    try {
      const resp = !viaMirror
        ? await fetchAllowlisted(targetUrl, 6, 15000)
        : await fetch(targetUrl, { headers: { 'User-Agent': 'TelaUi-Setup/1.0' }, signal: AbortSignal.timeout(15000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.text();
    } catch (fetchErr) {
      const curlRes = await execQuick('curl.exe', [
        '-sL', '--fail', '--connect-timeout', '15', '-A', 'TelaUi-Setup/1.0', targetUrl,
      ], 20000);
      if (curlRes.ok && curlRes.out) return curlRes.out;
      throw fetchErr;
    }
  }

  async function runOneClickInstall(targetHome, cudaVariant, mirrorOverride) {
    const variant = cudaVariant === 'cu128' ? 'cu128' : 'cu134';
    const zipName = `tela-windows-x86_64-${variant}.zip`;
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-install-'));
    const zipPath = path.join(tmpRoot, zipName);
    const extractDir = path.join(tmpRoot, 'extracted');

    installTask = {
      state: 'downloading',
      progress: 2,
      downloadedBytes: 0,
      totalBytes: 0,
      message: `正在查询最新版本 (${zipName})…`,
      targetDir: targetHome,
      error: null,
    };

    try {
      // 尽量锁定明确 release tag，防止 latest 并发发版导致 zip 与 SHA256SUMS.txt 错配
      const rel = await fetchLatestRelease(true).catch(() => null);
      const tag = rel && rel.ok && rel.latestVersion ? rel.latestVersion : '';
      const baseUrl = tag
        ? `https://github.com/sfumato-ai/tela/releases/download/${encodeURIComponent(tag)}`
        : 'https://github.com/sfumato-ai/tela/releases/latest/download';
      const downloadUrl = `${baseUrl}/${zipName}`;
      const sumsUrl = `${baseUrl}/SHA256SUMS.txt`;

      await downloadArchiveTo(downloadUrl, zipName, zipPath, mirrorOverride);

      installTask.progress = 86;
      installTask.message = '正在拉取 SHA256SUMS.txt 并校验安装包完整性…';
      let sumsText = '';
      try {
        sumsText = await downloadText(sumsUrl, mirrorOverride);
      } catch (e) {
        throw new Error(`无法获取上游校验文件 SHA256SUMS.txt（${e.message}），已中止解压以防文件损坏`);
      }
      const expectedSha = parseSha256Sums(sumsText, zipName);
      if (!expectedSha) {
        throw new Error(`SHA256SUMS.txt 中未找到 ${zipName} 的校验条目，已中止安装`);
      }
      const actualSha = await sha256File(zipPath);
      if (actualSha !== expectedSha) {
        throw new Error(`安装包 SHA-256 校验失败（期望 ${expectedSha.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…），请重试或切换线路`);
      }

      installTask.state = 'extracting';
      installTask.progress = 89;
      installTask.message = 'SHA-256 校验通过，正在解压 tela.exe…';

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
      // Windows 包随 tela.exe 附带共享 DLL（如 CUDA / codec_gazer），整目录合并复制
      const exeDir = path.dirname(exeFound);
      if (path.basename(exeDir).toLowerCase() === 'bin') {
        copyDirMerge(exeDir, binDir);
      } else {
        fs.copyFileSync(exeFound, path.join(binDir, 'tela.exe'));
      }
      const presetsSrc = findFileRecursive(extractDir, 'default.txt') || findFileRecursive(extractDir, 'recipes.json');
      if (presetsSrc && path.basename(path.dirname(presetsSrc)).toLowerCase() === 'presets') {
        copyDirMerge(path.dirname(presetsSrc), path.join(targetHome, 'presets'));
      }

      installTask.progress = 98;
      installTask.message = '正在更新配置…';
      cfg.saveUserConfig({ telaHome: targetHome });
      if (onConfigUpdated) onConfigUpdated();

      installTask.state = 'done';
      installTask.progress = 100;
      installTask.message = `安装完成${tag ? ` (${tag})` : ''}：${path.join(binDir, 'tela.exe')}`;
    } catch (e) {
      installTask.state = 'error';
      installTask.error = e.message || String(e);
      installTask.message = `安装失败：${installTask.error}`;
    } finally {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
  }

  return {
    getInstallTask,
    fetchLatestRelease,
    runOneClickInstall,
  };
}

module.exports = {
  createInstaller,
  assertAllowedDownloadUrl,
  normalizeMirror,
  withGithubMirror,
  compareSemver,
  parseSha256Sums,
  sha256File,
};
