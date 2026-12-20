(() => {
  'use strict';

  const INSTALL_CMD = 'irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex';
  const RELEASES_URL = 'https://github.com/sfumato-ai/tela/releases/latest';

  let dismissedOnce = false;
  let lastStatus = null;
  let lastCheck = null;
  let customBinDraft = '';
  let modalEl = null;
  let installTimer = null;

  function syncCorePathUI(el) {
    const isCustom = el.querySelector('#setupActiveCore').value === 'custom';
    const label = el.querySelector('#lblCoreBinPath');
    const inp = el.querySelector('#setupCustomTelaBin');
    const badge = el.querySelector('#srcCustomTelaBin');
    const coreBadge = el.querySelector('#badgeActiveCore');
    const c = lastCheck || {};
    if (coreBadge) coreBadge.innerHTML = `<span class="setup-src cfg">${isCustom ? '自定义' : '默认'}</span>`;
    if (isCustom) {
      if (label) label.textContent = '自定义核心路径 (tela.exe)';
      inp.readOnly = false;
      inp.value = customBinDraft;
      badge.innerHTML = c.customTelaBin
        ? `<span class="setup-src ${c.customBinExists ? 'cfg' : ''}">${c.customBinExists ? '已找到' : '不存在'}</span>`
        : srcBadge((c.sources || {}).customTelaBin);
    } else {
      if (label) label.textContent = '官方核心路径 (tela.exe)';
      inp.readOnly = true;
      inp.value = c.officialTelaBin || '';
      badge.innerHTML = c.officialTelaBin
        ? `<span class="setup-src ${c.officialBinExists ? 'cfg' : ''}">${c.officialBinExists ? '已找到' : '不存在'}</span>`
        : '';
    }
    const patchRow = el.querySelector('#setupCustomPatchRow');
    const patchBtn = el.querySelector('#btnSetupInstallCustom');
    const patchHint = el.querySelector('#setupCustomPatchHint');
    if (patchRow) {
      patchRow.classList.toggle('hidden', !isCustom);
      const supported = !!c.officialIsCu134;
      const installed = !!c.customBinExists;
      if (patchBtn) {
        patchBtn.textContent = installed
          ? '✓ 已安装（支持第三方模型补丁）'
          : '一键安装支持第三方模型补丁 (CUDA 13.4)';
        patchBtn.disabled = installed || !supported;
      }
      if (patchHint) {
        patchHint.textContent = installed
          ? '已检测到当前自定义核心补丁（CUDA 13.4），无需重复安装。'
          : supported
            ? '下载约 41 MB 补丁包并自动复用官方 CUDA 13.4 依赖。'
            : '当前自定义核心补丁仅支持 CUDA 13.4，请先安装官方 CUDA 13.4 版本。';
      }
    }
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function stateHeading(setupState, ok) {
    if (ok) return '环境状态与系统设置';
    if (setupState === 'missing_home') return '未找到 Tela 主目录';
    if (setupState === 'missing_bin') return '未找到 tela.exe 可执行文件';
    if (setupState === 'exec_error') return 'Tela 执行异常';
    return 'Tela 环境配置向导';
  }

  function srcBadge(src) {
    if (src === 'env') return '<span class="setup-src env">环境变量</span>';
    if (src === 'config') return '<span class="setup-src config">已保存配置</span>';
    return '<span class="setup-src">自动默认</span>';
  }

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.id = 'setupModal';
    modalEl.className = 'modal hidden';
    modalEl.innerHTML = `
      <div class="modal-backdrop" data-setup-close></div>
      <div class="modal-box setup-box" role="dialog" aria-modal="true" aria-labelledby="setupTitle">
        <div class="modal-h">
          <div>
            <h3 id="setupTitle">环境状态与系统设置</h3>
            <p class="setup-sub" id="setupDiagMsg"></p>
          </div>
          <button type="button" class="btn ghost sm" id="btnSetupClose" data-setup-close>关闭</button>
        </div>
        <div class="modal-body setup-body">
          <div class="setup-checks" id="setupChecks"></div>
          <div class="setup-caps" id="setupCaps"></div>
          <div class="setup-section">
            <div class="setup-label-row">
              <span class="setup-label">当前生效路径配置</span>
              <span class="setup-hint" id="setupConfigFileHint"></span>
            </div>
            <div class="setup-grid2">
              <div class="setup-field">
                <div class="setup-label-row">
                  <label class="setup-label" for="setupActiveCore">推理核心切换</label>
                  <span id="badgeActiveCore"></span>
                </div>
                <select id="setupActiveCore" class="setup-select" style="width:100%">
                  <option value="official">默认核心（官方预编译）</option>
                  <option value="custom">自定义核心（源码编译）</option>
                </select>
              </div>
              <div class="setup-field">
                <div class="setup-label-row">
                  <label class="setup-label" id="lblCoreBinPath" for="setupCustomTelaBin">自定义核心路径 (tela.exe)</label>
                  <span id="srcCustomTelaBin"></span>
                </div>
                <input type="text" id="setupCustomTelaBin" class="setup-input" placeholder="例如 K:\\tela-custom\\bin\\tela.exe">
              </div>
            </div>
            <div class="setup-install-row hidden" id="setupCustomPatchRow" style="margin-top:6px">
              <button type="button" class="btn sm" id="btnSetupInstallCustom">一键安装支持第三方模型补丁 (CUDA 13.4)</button>
              <span class="setup-hint" id="setupCustomPatchHint"></span>
            </div>
            <div class="setup-grid2" style="margin-top:8px">
              <div class="setup-field">
                <div class="setup-label-row">
                  <label class="setup-label" for="setupTelaHome">Tela 主目录 (TELA_HOME)</label>
                  <span id="srcTelaHome"></span>
                </div>
                <input type="text" id="setupTelaHome" class="setup-input" placeholder="例如 K:\\tela">
              </div>
              <div class="setup-field">
                <div class="setup-label-row">
                  <label class="setup-label" for="setupModelsDir">模型根目录 (COMFYUI_MODELS)</label>
                  <span id="srcModelsDir"></span>
                </div>
                <input type="text" id="setupModelsDir" class="setup-input" placeholder="例如 K:\\ComfyUi\\ComfyUI\\ComfyUI\\models">
              </div>
              <div class="setup-field">
                <div class="setup-label-row">
                  <label class="setup-label" for="setupOutputDir">成片输出目录 (TELA_OUTPUT_DIR)</label>
                  <span id="srcOutputDir"></span>
                </div>
                <input type="text" id="setupOutputDir" class="setup-input" placeholder="留空则默认 <TELA_HOME>\\output">
              </div>
              <div class="setup-field">
                <div class="setup-label-row">
                  <label class="setup-label" for="setupUploadsDir">素材上传目录 (TELA_WEB_UPLOADS)</label>
                  <span id="srcUploadsDir"></span>
                </div>
                <input type="text" id="setupUploadsDir" class="setup-input" placeholder="留空则默认 <TELA_HOME>\\uploads">
              </div>
            </div>
            <div class="setup-detected" id="setupDetectedModels"></div>
          </div>
          <div class="setup-section setup-install-guide" id="setupInstallSection">
            <div class="setup-label" id="setupInstallLabel">还没有安装或需要修复 Tela？可一键下载安装到上方主目录：</div>
            <div class="setup-install-row" id="setupInstallRow">
              <select id="setupCudaVariant" class="setup-select">
                <option value="cu134">CUDA 13.4 (RTX 30/40/50 推荐)</option>
                <option value="cu128">CUDA 12.8 (旧驱动兼容)</option>
              </select>
              <button type="button" class="btn primary sm" id="btnSetupOneClick">一键下载并安装 Tela</button>
            </div>
            <div class="setup-install-row" style="margin-top:6px">
              <label class="setup-hint" for="setupDownloadMirror">下载线路：</label>
              <select id="setupDownloadMirror" class="setup-select">
                <option value="">GitHub 直连</option>
                <option value="https://ghfast.top">国内镜像 (ghfast.top)</option>
                <option value="https://gh-proxy.com">国内镜像 (gh-proxy.com)</option>
                <option value="https://ghproxy.net">国内镜像 (ghproxy.net)</option>
              </select>
            </div>
            <div class="setup-prog-wrap hidden" id="setupProgWrap">
              <div class="setup-prog-bar"><div class="setup-prog-fill" id="setupProgFill"></div></div>
              <div class="setup-hint" id="setupProgText">准备中…</div>
            </div>
            <div id="setupManualGuide">
              <div class="setup-cmd-row">
                <code id="setupInstallCmd">${esc(INSTALL_CMD)}</code>
                <button type="button" class="btn sm" id="btnSetupCopyCmd">复制命令</button>
              </div>
              <div class="setup-hint">
                或从 <a href="${RELEASES_URL}" target="_blank" rel="noopener">GitHub Releases</a> 手动下载压缩包，将 <code>tela.exe</code> 放到 <code>&lt;TELA_HOME&gt;\\bin\\tela.exe</code>。
              </div>
            </div>
          </div>
          <div class="setup-err hidden" id="setupSaveErr"></div>
        </div>
        <div class="modal-f">
          <button type="button" class="btn ghost" id="btnSetupRecheck">仅重新检测</button>
          <button type="button" class="btn primary" id="btnSetupSave">保存路径并检测</button>
        </div>
      </div>
    `;
    document.body.appendChild(modalEl);

    modalEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-setup-close]')) close();
      const pick = e.target.closest('[data-pick-models]');
      if (pick) {
        const inp = modalEl.querySelector('#setupModelsDir');
        if (inp) inp.value = pick.dataset.pickModels || '';
      }
    });

    modalEl.querySelector('#btnSetupCopyCmd').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(INSTALL_CMD);
        if (typeof window.toast === 'function') window.toast('已复制安装命令', 'ok');
      } catch (_) {
        if (typeof window.toast === 'function') window.toast('复制失败，请手动选中命令复制', 'err');
      }
    });

    modalEl.querySelector('#setupActiveCore').addEventListener('change', () => syncCorePathUI(modalEl));
    modalEl.querySelector('#setupCustomTelaBin').addEventListener('input', (e) => {
      if (modalEl.querySelector('#setupActiveCore').value === 'custom') customBinDraft = e.target.value;
    });
    modalEl.querySelector('#btnSetupRecheck').addEventListener('click', () => runCheckAndRefresh());
    modalEl.querySelector('#btnSetupSave').addEventListener('click', () => saveConfig());
    const mirrorSel = modalEl.querySelector('#setupDownloadMirror');
    if (mirrorSel) {
      try {
        const saved = localStorage.getItem('tela_dl_mirror');
        if (saved !== null) mirrorSel.value = saved;
      } catch (_) {}
      mirrorSel.addEventListener('change', () => {
        try { localStorage.setItem('tela_dl_mirror', mirrorSel.value); } catch (_) {}
      });
    }
    modalEl.querySelector('#btnSetupOneClick').addEventListener('click', () => startOneClickInstall());
    modalEl.querySelector('#btnSetupInstallCustom').addEventListener('click', () => startCustomPatchInstall());
    return modalEl;
  }

  function renderCheck(check, status) {
    const el = ensureModal();
    const s = status || lastStatus || {};
    const ok = !!s.ok;
    const d = s.data || {};
    const gpuData = d.gpu || {};
    const hostData = d.host || {};
    const vramData = d.vram || {};
    const ramData = d.ram || {};
    const modelsData = d.models || {};
    const ckCount = Array.isArray(modelsData.checkpoints) ? modelsData.checkpoints.length : 0;
    const hasMediaTools = check.ffmpeg !== false && check.ffprobe !== false;
    const allReady = ok && ckCount > 0 && hasMediaTools;

    el.querySelector('#setupTitle').textContent = stateHeading(s.setupState || check.setupState, ok);
    const diagEl = el.querySelector('#setupDiagMsg');
    diagEl.className = 'setup-sub' + (allReady ? ' ok' : '');
    const ver = d.version || (d.build && d.build.version) || '';
    const abi = d.abi_version != null ? ` · abi v${d.abi_version}` : '';
    if (!ok) {
      diagEl.textContent = s.error || '请检查 Tela 主目录与模型目录配置。';
    } else if (ckCount === 0) {
      diagEl.textContent = `Tela 已就绪${ver ? ` (${ver}${abi})` : ''}，但未检测到主模型文件，请在下方选择或配置模型目录。`;
    } else if (!hasMediaTools) {
      diagEl.textContent = `Tela 已就绪${ver ? ` (${ver}${abi})` : ''}，但缺少 ffmpeg/ffprobe，音视频处理将受限。`;
    } else {
      diagEl.textContent = `Tela 运行正常${ver ? ` (${ver}${abi})` : ''}，所有核心路径与依赖均已就绪。`;
    }
    el.querySelector('#btnSetupClose').textContent = allReady ? '关闭' : '稍后处理';

    // 回填当前已设置的所有路径
    const cfgInfo = s.config || {};
    el.querySelector('#setupTelaHome').value = check.telaHome || cfgInfo.telaHome || '';
    el.querySelector('#setupModelsDir').value = check.modelsDir ?? cfgInfo.modelsDir ?? '';
    el.querySelector('#setupOutputDir').value = check.outputDir || cfgInfo.outputDir || '';
    el.querySelector('#setupUploadsDir').value = check.uploadDir || cfgInfo.uploadDir || '';

    lastCheck = check;
    customBinDraft = check.customTelaBin ?? cfgInfo.customTelaBin ?? '';
    el.querySelector('#setupActiveCore').value = (check.activeCore || cfgInfo.activeCore) === 'custom' ? 'custom' : 'official';
    syncCorePathUI(el);

    const srcs = check.sources || {};
    el.querySelector('#srcTelaHome').innerHTML = srcBadge(srcs.telaHome);
    el.querySelector('#srcModelsDir').innerHTML = srcBadge(srcs.modelsDir);
    el.querySelector('#srcOutputDir').innerHTML = srcBadge(srcs.outputDir);
    el.querySelector('#srcUploadsDir').innerHTML = srcBadge(srcs.uploadDir);
    el.querySelector('#setupConfigFileHint').textContent = check.configFile ? `配置落盘：${check.configFile}` : '';

    // 整体状态总览
    const vramFree = gpuData.vram_free_mb ?? vramData.free_mib;
    const vramTotal = gpuData.vram_total_mb ?? vramData.total_mib;
    const ramAvail = hostData.ram_avail_mb ?? ramData.avail_mib;
    const ramTotal = hostData.ram_total_mb ?? ramData.total_mib;
    const assets = s.assets || {};
    const res = s.resident || {};
    const loraCount = Array.isArray(modelsData.loras) ? modelsData.loras.length : 0;
    const rmCount = Array.isArray(assets.refmods) ? assets.refmods.length : 0;

    const gpuText = (check.gpu && check.gpu.ok)
      ? `${check.gpu.name} (cc ${check.gpu.cc})`
      : (gpuData.name ? `${gpuData.name} (cc ${gpuData.cc || '?'})` : '未检测到 nvidia-smi');
    const vramUsed = (vramFree != null && vramTotal != null) ? Math.max(0, vramTotal - vramFree) : null;
    const ramUsed = (ramAvail != null && ramTotal != null) ? Math.max(0, ramTotal - ramAvail) : null;
    const memText = vramUsed != null
      ? `已用显存 ${(vramUsed / 1024).toFixed(1)}/${(vramTotal / 1024).toFixed(0)}G · 已用内存 ${ramUsed != null ? (ramUsed / 1024).toFixed(0) : '?'}/${ramTotal != null ? (ramTotal / 1024).toFixed(0) : '?'}G`
      : ((check.gpu && check.gpu.memory) ? `显存总量 ${check.gpu.memory}` : '启动 Tela 后可见');
    const resText = res.state === 'ready'
      ? `就绪 (PID ${res.pid || '?'})`
      : res.state === 'starting' ? '加载中…'
      : res.state === 'error' ? `异常 (${res.error || '?'})`
      : '未启动';

    const coreTag = (check.activeCore || cfgInfo.activeCore) === 'custom' ? ' · 自定义核心' : ' · 默认核心';
    const items = [
      { ok: check.binExists, label: 'Tela 程序', val: check.binExists ? ((ver ? `已就绪 ${ver}` : 'tela.exe 已就绪') + coreTag) : `缺失 (${check.telaBin || '?'})` },
      { ok: (check.gpu && check.gpu.ok) || !!gpuData.ok, label: 'GPU 算力', val: gpuText },
      { ok: vramFree != null || (check.gpu && check.gpu.ok), label: '显存 / 内存', val: memText },
      { ok: check.ffmpeg && check.ffprobe, label: '媒体工具', val: (check.ffmpeg && check.ffprobe) ? 'ffmpeg ✓ · ffprobe ✓' : 'PATH 中缺失' },
      { ok: ckCount > 0, label: '模型资产', val: `${ckCount} 主模型 · ${loraCount} LoRA · ${rmCount} RefMod` },
      { ok: res.state !== 'error', label: '常驻服务', val: resText },
    ];
    el.querySelector('#setupChecks').innerHTML = items.map((it) => `
      <div class="setup-check-item ${it.ok ? 'ok' : 'bad'}">
        <span class="setup-mark">${it.ok ? '✓' : '✗'}</span>
        <span class="setup-ck-k">${esc(it.label)}</span>
        <span class="setup-ck-v" title="${esc(it.val)}">${esc(it.val)}</span>
      </div>
    `).join('');

    const caps = s.capabilities || {};
    const capItems = [
      ['ControlNet', !!caps.controlnet],
      ['RefMod', !!caps.refmod],
      ['多镜头 Shots', !!caps.shots],
      ['量化 Quantize', !!caps.quantize],
    ];
    el.querySelector('#setupCaps').innerHTML = `<span class="setup-hint">当前支持能力：</span>` + capItems.map(
      ([name, on]) => `<span class="setup-cap ${on ? 'on' : ''}">${on ? '✓' : '—'} ${esc(name)}</span>`
    ).join('');

    const installed = ok && check.binExists;
    const upd = check.updateInfo || null;
    const instLabel = el.querySelector('#setupInstallLabel');
    const instRow = el.querySelector('#setupInstallRow');
    const instBtn = el.querySelector('#btnSetupOneClick');
    const manualGuide = el.querySelector('#setupManualGuide');
    if (!installed) {
      if (instLabel) instLabel.textContent = '还没有安装或需要修复 Tela？可一键下载安装到上方主目录：';
      if (instRow) instRow.classList.remove('hidden');
      if (instBtn) instBtn.textContent = '一键下载并安装 Tela';
      if (manualGuide) manualGuide.classList.remove('hidden');
    } else {
      if (manualGuide) manualGuide.classList.add('hidden');
      const curV = (upd && upd.localVersion) || ver || '已就绪';
      if (upd && upd.updateAvailable) {
        if (instLabel) instLabel.textContent = `发现新版本 ${upd.latestVersion}（当前 ${curV}），可一键更新：`;
        if (instRow) instRow.classList.remove('hidden');
        if (instBtn) instBtn.textContent = `更新到 ${upd.latestVersion}`;
      } else if (upd && upd.isLatest) {
        if (instLabel) instLabel.textContent = `Tela 已是最新版（当前 ${curV}，最新 ${upd.latestVersion}），无需更新。`;
        if (instRow) instRow.classList.add('hidden');
      } else {
        const reason = upd && upd.error ? `（检查最新版本失败：${upd.error}）` : '（正在检查最新版本…）';
        if (instLabel) instLabel.textContent = `Tela 已安装（当前 ${curV}）${reason}`;
        if (instRow) instRow.classList.add('hidden');
      }
    }

    const detEl = el.querySelector('#setupDetectedModels');
    const dirs = Array.isArray(check.detectedModelsDirs) ? check.detectedModelsDirs : [];
    if (dirs.length) {
      detEl.innerHTML = `<span class="setup-hint">探测到的模型目录（点击填入）：</span>` + dirs.map((d) => (
        `<button type="button" class="btn ghost sm" data-pick-models="${esc(d.path)}">${esc(d.path)}${d.hasModels ? ' ★' : ''}</button>`
      )).join(' ');
    } else {
      detEl.innerHTML = '<span class="setup-hint">未自动探测到已有模型目录，可手动填写或留空使用默认目录。</span>';
    }
  }

  async function loadCheck(status) {
    const el = ensureModal();
    const errEl = el.querySelector('#setupSaveErr');
    try {
      const resp = await fetch('/api/setup/check');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (data && data.ok && data.check) {
        renderCheck(data.check, status);
        return;
      }
      throw new Error('体检接口返回异常');
    } catch (e) {
      errEl.textContent = `无法读取环境体检接口（${e.message}）。如果你刚更新过代码，请先重启 node server.js。`;
      errEl.classList.remove('hidden');
    }
  }

  async function saveConfig() {
    const el = ensureModal();
    const errEl = el.querySelector('#setupSaveErr');
    const btn = el.querySelector('#btnSetupSave');
    errEl.classList.add('hidden');
    btn.disabled = true;
    try {
      const telaHome = el.querySelector('#setupTelaHome').value.trim();
      const modelsDir = el.querySelector('#setupModelsDir').value.trim();
      const outputDir = el.querySelector('#setupOutputDir').value.trim();
      const uploadsDir = el.querySelector('#setupUploadsDir').value.trim();
      const activeCore = el.querySelector('#setupActiveCore').value;
      const customTelaBin = (activeCore === 'custom' ? el.querySelector('#setupCustomTelaBin').value : customBinDraft).trim();
      const resp = await fetch('/api/setup/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telaHome, modelsDir, outputDir, uploadsDir, activeCore, customTelaBin }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      if (data.status) lastStatus = data.status;
      if (data.check) renderCheck(data.check, data.status);
      if (typeof window.refreshStatus === 'function') await window.refreshStatus(true);
      if (typeof window.toast === 'function') window.toast('配置已保存并生效', 'ok');
    } catch (e) {
      errEl.textContent = e.message || '保存失败';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  }

  async function startOneClickInstall() {
    const el = ensureModal();
    const errEl = el.querySelector('#setupSaveErr');
    const btn = el.querySelector('#btnSetupOneClick');
    const progWrap = el.querySelector('#setupProgWrap');
    errEl.classList.add('hidden');
    btn.disabled = true;
    progWrap.classList.remove('hidden');
    el.querySelector('#setupProgFill').style.width = '2%';
    el.querySelector('#setupProgText').textContent = '[2%] 正在准备安装…';
    try {
      const telaHome = el.querySelector('#setupTelaHome').value.trim();
      const cudaVariant = el.querySelector('#setupCudaVariant').value;
      const mirror = el.querySelector('#setupDownloadMirror').value;
      const resp = await fetch('/api/setup/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telaHome, cudaVariant, mirror }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      pollInstallProgress();
    } catch (e) {
      btn.disabled = false;
      errEl.textContent = e.message || '启动安装失败';
      errEl.classList.remove('hidden');
    }
  }

  async function startCustomPatchInstall() {
    const el = ensureModal();
    const errEl = el.querySelector('#setupSaveErr');
    const btn = el.querySelector('#btnSetupInstallCustom');
    const progWrap = el.querySelector('#setupProgWrap');
    errEl.classList.add('hidden');
    btn.disabled = true;
    progWrap.classList.remove('hidden');
    el.querySelector('#setupProgFill').style.width = '2%';
    el.querySelector('#setupProgText').textContent = '[2%] 正在准备安装自定义补丁…';
    try {
      const mirror = el.querySelector('#setupDownloadMirror').value;
      const resp = await fetch('/api/setup/install-custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mirror }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      pollInstallProgress();
    } catch (e) {
      btn.disabled = !(lastCheck && lastCheck.officialIsCu134 && !lastCheck.customBinExists);
      errEl.textContent = e.message || '启动自定义补丁安装失败';
      errEl.classList.remove('hidden');
    }
  }

  function pollInstallProgress() {
    if (installTimer) clearInterval(installTimer);
    installTimer = setInterval(async () => {
      try {
        const resp = await fetch('/api/setup/install');
        const data = await resp.json();
        const t = data && data.install;
        if (!t) return;
        const el = ensureModal();
        const fill = el.querySelector('#setupProgFill');
        const txt = el.querySelector('#setupProgText');
        const btn = el.querySelector('#btnSetupOneClick');
        const patchBtn = el.querySelector('#btnSetupInstallCustom');
        const progWrap = el.querySelector('#setupProgWrap');
        progWrap.classList.remove('hidden');
        const pct = Math.max(0, Math.min(100, Number(t.progress) || 0));
        fill.style.width = `${pct}%`;
        const mb = t.totalBytes > 0
          ? ` (${(t.downloadedBytes / 1048576).toFixed(1)}/${(t.totalBytes / 1048576).toFixed(1)} MB)`
          : (t.downloadedBytes > 0 ? ` (${(t.downloadedBytes / 1048576).toFixed(1)} MB)` : '');
        txt.textContent = `[${pct}%] ${t.message || ''}${mb}`;
        if (t.state === 'done' || t.state === 'error' || t.state === 'idle') {
          clearInterval(installTimer);
          installTimer = null;
          btn.disabled = false;
          if (patchBtn) patchBtn.disabled = !(lastCheck && lastCheck.officialIsCu134 && !lastCheck.customBinExists);
          if (t.state === 'done') {
            if (typeof window.toast === 'function') window.toast(t.message || 'Tela 安装完成', 'ok');
            await runCheckAndRefresh();
          } else if (t.state === 'error') {
            const errEl = el.querySelector('#setupSaveErr');
            errEl.textContent = t.error || '安装失败';
            errEl.classList.remove('hidden');
          }
        }
      } catch (_) {}
    }, 600);
  }

  async function runCheckAndRefresh() {
    if (typeof window.refreshStatus === 'function') await window.refreshStatus(true);
    await loadCheck(lastStatus);
  }

  function open(status) {
    if (status) lastStatus = status;
    const el = ensureModal();
    el.querySelector('#setupSaveErr').classList.add('hidden');
    el.classList.remove('hidden');
    // 先用已有 status 立即渲染，避免接口未返回前空白
    const cfgInfo = (lastStatus && lastStatus.config) || {};
    renderCheck({
      telaHome: cfgInfo.telaHome || '',
      telaBin: cfgInfo.telaBin || '',
      modelsDir: cfgInfo.modelsDir || '',
      outputDir: cfgInfo.outputDir || '',
      uploadDir: cfgInfo.uploadDir || '',
      homeExists: !!(lastStatus && lastStatus.ok),
      binExists: !!(lastStatus && lastStatus.ok),
      detectedModelsDirs: [],
    }, lastStatus);
    loadCheck(lastStatus);
  }

  function close() {
    dismissedOnce = true;
    if (modalEl) modalEl.classList.add('hidden');
  }

  window.TelaSetup = {
    open,
    close,
    onStatus(r) {
      lastStatus = r;
      const missingModels = r && r.ok && r.data && r.data.models && Array.isArray(r.data.models.checkpoints) && r.data.models.checkpoints.length === 0;
      if (r && (!r.ok || missingModels) && !dismissedOnce) open(r);
      else if (r && r.ok && modalEl && !modalEl.classList.contains('hidden')) {
        loadCheck(r);
      }
    },
  };
})();
