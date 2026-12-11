'use strict';
/* P2 工作流面板：RefMod 管理与烘焙 / 多镜头故事板 / 模型量化 */
(function () {
  const getBridge = () => window.TelaStudio;

  const T = {
    refmods: [],
    refmodWriteDir: '',
    refmodForm: {
      refs: [],
      output: '',
      name: '',
      concept: 'character',
      retention: 'fully_preserved',
      description: '',
      mask: '',
      size: '',
      frames: '',
      maxSeconds: '',
      dtype: 'bf16',
      device: 0,
    },
    refmodCmd: 'tela refmod',
    refmodIssues: [],

    storyboards: [],
    storyboardName: 'storyboard_01',
    shots: [
      { prompt: '', prompt_neg: '', frames: 73, seconds: '', seed: '', cfg: '', chain: true, refmod: '' },
    ],

    quantForm: {
      in: '',
      output: '',
      format: 'nvfp4',
      actScales: '',
      hessians: '',
      hadamard: '',
      loras: [],
      device: 0,
    },
    quantCmd: 'tela quantize',
    quantIssues: [],
  };

  function serializeShots(arr) {
    return (arr || []).map((s) => {
      const out = { prompt: String(s.prompt || '').trim() };
      if (s.prompt_neg && String(s.prompt_neg).trim()) out.prompt_neg = String(s.prompt_neg).trim();
      if (s.frames !== '' && s.frames != null) out.frames = Number(s.frames);
      else if (s.seconds !== '' && s.seconds != null) out.seconds = Number(s.seconds);
      if (s.seed !== '' && s.seed != null) out.seed = Number(s.seed);
      if (s.cfg !== '' && s.cfg != null) out.cfg = Number(s.cfg);
      if (s.chain === false) out.chain = false;
      if (s.refmod && String(s.refmod).trim()) out.refmod = String(s.refmod).trim();
      return out;
    });
  }

  // ─────────────────────────────────────────────────────────
  // 1. RefMod 管理与烘焙
  // ─────────────────────────────────────────────────────────
  async function refreshRefmods() {
    const B = getBridge();
    try {
      const r = await B.api('/api/refmods');
      T.refmods = r.refmods || [];
      T.refmodWriteDir = r.writeDir || '';
      const cnt = B.$('#cntRefmods');
      if (cnt) cnt.textContent = T.refmods.length;
      renderRefmodPanel();
    } catch (_) { /* 保持已有列表 */ }
  }

  let refmodPrevTimer = null;
  function scheduleRefmodPreview() {
    clearTimeout(refmodPrevTimer);
    refmodPrevTimer = setTimeout(updateRefmodPreview, 120);
  }

  async function updateRefmodPreview() {
    const B = getBridge();
    try {
      const r = await B.api('/api/refmod/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ form: T.refmodForm }),
      });
      T.refmodCmd = r.cmd;
      T.refmodIssues = [...(r.errors || []).map((x) => ({ k: 'err', m: x.msg })), ...(r.warnings || []).map((x) => ({ k: 'warn', m: x.msg }))];
      const cmdEl = B.$('#rmCmdPreview');
      if (cmdEl) cmdEl.textContent = T.refmodCmd;
      const issEl = B.$('#rmIssues');
      if (issEl) {
        issEl.innerHTML = T.refmodIssues.map((i) => `<div class="issue ${i.k}"><span>${B.esc(i.m)}</span></div>`).join('');
      }
    } catch (_) {}
  }

  function renderRefmodPanel() {
    const B = getBridge();
    const root = B.$('#refmodPanel');
    if (!root) return;
    const esc = B.esc;
    const concepts = (B.S.schema && B.S.schema.refmodConcepts) || [];
    const retentions = (B.S.schema && B.S.schema.refmodRetentions) || [];
    const uploads = (B.S.uploads || []).filter((u) => ['image', 'video', 'audio'].includes(u.kind));
    const rf = T.refmodForm;

    const listHtml = T.refmods.length
      ? T.refmods.map((m, i) => {
          const meta = m.meta || {};
          const metaBits = [
            meta.conceptType ? `类型 ${meta.conceptType}` : '',
            meta.retention ? `保留 ${meta.retention}` : '',
            B.fmtBytes(m.bytes),
            m.writable ? '可写目录' : '只读目录',
          ].filter(Boolean).join(' · ');
          return `
            <div class="tool-item">
              <div class="tool-item-main">
                <div class="tool-item-title">${esc(m.name)}</div>
                <div class="tool-item-sub">${esc(metaBits)}${meta.description ? ' · ' + esc(meta.description) : ''}</div>
              </div>
              <div class="tool-acts">
                <button type="button" class="btn ghost sm" data-rm-use="${i}">加入渲染</button>
                ${m.writable ? `<button type="button" class="btn ghost sm danger" data-rm-del="${i}">删除</button>` : ''}
              </div>
            </div>`;
        }).join('')
      : `<div class="tool-empty">暂未扫描到 RefMod 模块。写入目录：${esc(T.refmodWriteDir || '$TELA_MODELS/refmods/')}</div>`;

    const refRows = rf.refs.map((r, i) => `
      <div class="refmod-row">
        <input type="text" data-rmref-path="${i}" value="${esc(r.path || '')}" placeholder="输入素材绝对路径">
        <input type="text" data-rmref-size="${i}" value="${esc(r.size || '')}" placeholder="1mp / WxH">
        <span class="tool-item-sub" style="text-align:center">Ref ${i + 1}</span>
        <button type="button" class="btn ghost icon sm danger" data-rmref-del="${i}">×</button>
      </div>`).join('');

    root.innerHTML = `
      <section class="tool-sec">
        <div class="tool-head">
          <h3>已安装的 RefMod <span>${T.refmods.length} 个</span></h3>
          <button type="button" class="btn ghost sm" id="btnRmRefresh">刷新列表</button>
        </div>
        <div class="tool-list">${listHtml}</div>
      </section>

      <section class="tool-sec">
        <div class="tool-head">
          <h3>烘焙新 RefMod <span>tela refmod</span></h3>
        </div>
        <div class="field">
          <label>从素材库添加参考 (--ref)</label>
          <div class="row-2">
            <select id="rmPickUpload">
              <option value="">选择已上传素材添加到列表</option>
              ${uploads.map((u) => `<option value="${esc(u.path)}">${esc(u.name)} (${esc(u.kind)})</option>`).join('')}
            </select>
            <button type="button" class="btn sm" id="btnRmAddEmptyRef">+ 手动输入路径</button>
          </div>
          <div class="tool-list" style="margin-top:4px">${refRows || '<div class="tool-empty">请至少添加 1 个图片、视频或音频参考</div>'}</div>
        </div>

        <div class="row-2">
          <div class="field">
            <label for="rm_output">输出名称或路径 (-o) <span class="req">*</span></label>
            <input type="text" id="rm_output" data-rm="output" value="${esc(rf.output)}" placeholder="例如 dama 或 K:/path/dama.safetensors">
          </div>
          <div class="field">
            <label for="rm_name">模块标签 (--name)</label>
            <input type="text" id="rm_name" data-rm="name" value="${esc(rf.name)}" placeholder="可选展示名称">
          </div>
        </div>

        <div class="row-3-eq">
          <div class="field">
            <label for="rm_concept">概念类型 (--concept)</label>
            <select id="rm_concept" data-rm="concept">
              <option value="">默认</option>
              ${concepts.map((c) => `<option value="${esc(c.value)}" ${rf.concept === c.value ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="rm_retention">保留强度 (--retention)</label>
            <input type="text" id="rm_retention" list="dl_rmRet" data-rm="retention" value="${esc(rf.retention)}" placeholder="0~1 或预设名">
            <datalist id="dl_rmRet">${retentions.map((r) => `<option value="${esc(r.value)}">${esc(r.label)}</option>`).join('')}</datalist>
          </div>
          <div class="field">
            <label for="rm_dtype">精度 (--dtype)</label>
            <select id="rm_dtype" data-rm="dtype">
              <option value="bf16" ${rf.dtype === 'bf16' ? 'selected' : ''}>bf16</option>
              <option value="f16" ${rf.dtype === 'f16' ? 'selected' : ''}>f16</option>
              <option value="f32" ${rf.dtype === 'f32' ? 'selected' : ''}>f32</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="rm_desc">描述 (--description)</label>
          <input type="text" id="rm_desc" data-rm="description" value="${esc(rf.description)}" placeholder="例如 Young woman with dark brown hair">
        </div>

        <div class="row-3-eq">
          <div class="field">
            <label for="rm_size">尺寸 (--size)</label>
            <input type="text" id="rm_size" data-rm="size" value="${esc(rf.size)}" placeholder="1mp 或 WxH">
          </div>
          <div class="field">
            <label for="rm_frames">帧数 (--frames)</label>
            <input type="number" id="rm_frames" min="0" data-rm="frames" value="${esc(rf.frames)}" placeholder="可选">
          </div>
          <div class="field">
            <label for="rm_maxsec">最大秒数 (--max-seconds)</label>
            <input type="number" step="0.1" min="0" id="rm_maxsec" data-rm="maxSeconds" value="${esc(rf.maxSeconds)}" placeholder="可选">
          </div>
        </div>

        <div class="row-2">
          <div class="field">
            <label for="rm_mask">空间蒙版 (--mask)</label>
            <input type="text" id="rm_mask" data-rm="mask" value="${esc(rf.mask)}" placeholder="可选遮罩图路径">
          </div>
          <div class="field">
            <label for="rm_device">GPU 序号 (--device)</label>
            <input type="number" id="rm_device" min="0" data-rm="device" value="${esc(rf.device)}">
          </div>
        </div>

        <div class="issues" id="rmIssues">${T.refmodIssues.map((i) => `<div class="issue ${i.k}"><span>${esc(i.m)}</span></div>`).join('')}</div>
        <pre class="cmd" id="rmCmdPreview">${esc(T.refmodCmd)}</pre>
        <div class="tool-acts">
          <button type="button" class="btn primary" id="btnRmSubmit">开始烘焙 RefMod</button>
        </div>
      </section>`;

    bindRefmodEvents(root);
    scheduleRefmodPreview();
  }

  function bindRefmodEvents(root) {
    const B = getBridge();
    root.oninput = root.onchange = (e) => {
      const t = e.target;
      if (t.id === 'rmPickUpload' && t.value) {
        T.refmodForm.refs.push({ path: t.value, size: '' });
        renderRefmodPanel();
        return;
      }
      if (t.dataset.rm) {
        T.refmodForm[t.dataset.rm] = t.value;
        scheduleRefmodPreview();
      } else if (t.dataset.rmrefPath != null) {
        T.refmodForm.refs[t.dataset.rmrefPath].path = t.value.trim();
        scheduleRefmodPreview();
      } else if (t.dataset.rmrefSize != null) {
        T.refmodForm.refs[t.dataset.rmrefSize].size = t.value.trim();
        scheduleRefmodPreview();
      }
    };

    root.onclick = async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'btnRmRefresh') return refreshRefmods();
      if (b.id === 'btnRmAddEmptyRef') {
        T.refmodForm.refs.push({ path: '', size: '' });
        return renderRefmodPanel();
      }
      if (b.dataset.rmrefDel != null) {
        T.refmodForm.refs.splice(Number(b.dataset.rmrefDel), 1);
        return renderRefmodPanel();
      }
      if (b.dataset.rmUse != null) {
        const m = T.refmods[Number(b.dataset.rmUse)];
        if (!m) return;
        B.S.refmods.push({ name: m.name, strength: 1, copies: '' });
        B.renderForm();
        B.schedulePreview();
        B.toast(`已加入渲染参数：${m.name}`, 'ok');
        return;
      }
      if (b.dataset.rmDel != null) {
        const m = T.refmods[Number(b.dataset.rmDel)];
        if (!m) return;
        try {
          await B.api('/api/refmods/' + encodeURIComponent(m.rel || m.file), { method: 'DELETE' });
          B.S.refmods = B.S.refmods.filter((x) => x.name !== m.name && x.name !== m.path);
          B.renderForm();
          B.schedulePreview();
          await refreshRefmods();
          B.toast(`已删除 RefMod：${m.name}`, 'ok');
        } catch (err) {
          B.toast('删除失败：' + err.message, 'err');
        }
        return;
      }
      if (b.id === 'btnRmSubmit') {
        b.disabled = true;
        try {
          const r = await B.api('/api/refmod', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ form: T.refmodForm }),
          });
          B.S.jobs.set(r.job.id, r.job);
          B.S.monitorJobId = r.job.id;
          B.attachStream(r.job.id);
          B.renderJobs();
          B.renderMonitor();
          B.switchTab('monitor');
          B.toast('RefMod 烘焙任务已入队', 'ok');
        } catch (err) {
          B.toast('提交失败：' + err.message, 'err');
        } finally {
          b.disabled = false;
        }
      }
    };
  }

  // ─────────────────────────────────────────────────────────
  // 2. 多镜头故事板编辑器 (--shots @storyboard.json)
  // ─────────────────────────────────────────────────────────
  async function refreshStoryboards() {
    const B = getBridge();
    try {
      const r = await B.api('/api/storyboards');
      T.storyboards = r.storyboards || [];
      renderShotsPanel();
    } catch (_) {}
  }

  function renderShotsPanel() {
    const B = getBridge();
    const root = B.$('#shotsPanel');
    if (!root) return;
    const esc = B.esc;

    const savedOpts = T.storyboards.map((sb) =>
      `<option value="${esc(sb.name)}">${esc(sb.name)} (${sb.shotsCount} 镜头)</option>`
    ).join('');

    const cards = T.shots.map((sh, i) => `
      <div class="shot-card" data-shot="${i}">
        <div class="shot-head">
          <span class="shot-idx">SHOT #${i + 1}</span>
          <div class="tool-acts">
            <label class="check"><input type="checkbox" data-sh-chain="${i}" ${sh.chain !== false ? 'checked' : ''}> 衔接上镜头 (chain)</label>
            <button type="button" class="btn ghost icon sm" data-sh-up="${i}" title="上移">↑</button>
            <button type="button" class="btn ghost icon sm" data-sh-down="${i}" title="下移">↓</button>
            <button type="button" class="btn ghost icon sm" data-sh-dup="${i}" title="复制">+</button>
            <button type="button" class="btn ghost icon sm danger" data-sh-del="${i}" title="删除">×</button>
          </div>
        </div>
        <div class="field">
          <label>镜头提示词 (prompt) <span class="req">*</span></label>
          <textarea data-sh-key="prompt" data-sh-i="${i}" placeholder="描述该镜头的画面、运动与声音">${esc(sh.prompt || '')}</textarea>
        </div>
        <div class="row-2">
          <div class="field">
            <label>反向提示词 (prompt_neg)</label>
            <input type="text" data-sh-key="prompt_neg" data-sh-i="${i}" value="${esc(sh.prompt_neg || '')}" placeholder="可选">
          </div>
          <div class="field">
            <label>镜头 RefMod (refmod)</label>
            <input type="text" data-sh-key="refmod" data-sh-i="${i}" value="${esc(sh.refmod || '')}" placeholder="可选 name[:strength]">
          </div>
        </div>
        <div class="row-3-eq">
          <div class="field">
            <label>帧数 (frames)</label>
            <input type="number" min="1" data-sh-key="frames" data-sh-i="${i}" value="${esc(sh.frames ?? '')}" placeholder="如 73（与秒数互斥）">
          </div>
          <div class="field">
            <label>秒数 (seconds)</label>
            <input type="number" step="0.1" min="0.2" data-sh-key="seconds" data-sh-i="${i}" value="${esc(sh.seconds ?? '')}" placeholder="与 frames 互斥">
          </div>
          <div class="field">
            <label>种子 / CFG</label>
            <div class="row-2">
              <input type="number" data-sh-key="seed" data-sh-i="${i}" value="${esc(sh.seed ?? '')}" placeholder="seed">
              <input type="number" step="0.1" data-sh-key="cfg" data-sh-i="${i}" value="${esc(sh.cfg ?? '')}" placeholder="cfg">
            </div>
          </div>
        </div>
      </div>`).join('');

    root.innerHTML = `
      <section class="tool-sec">
        <div class="tool-head">
          <h3>多镜头故事板编辑器 <span>--shots @storyboard.json</span></h3>
          <div class="tool-acts">
            <button type="button" class="btn sm" id="btnShAdd">+ 添加镜头</button>
            <label class="btn ghost sm">导入 JSON<input type="file" id="shImportFile" accept=".json,application/json" hidden></label>
            <button type="button" class="btn ghost sm" id="btnShExport">导出 JSON</button>
          </div>
        </div>

        <div class="row-2">
          <div class="field">
            <label for="sb_name">故事板名称</label>
            <input type="text" id="sb_name" value="${esc(T.storyboardName)}" placeholder="storyboard_01">
          </div>
          <div class="field">
            <label for="sb_saved">加载已保存故事板</label>
            <select id="sb_saved">
              <option value="">选择已保存的故事板</option>
              ${savedOpts}
            </select>
          </div>
        </div>

        <div class="tool-list">${cards}</div>

        <div class="tool-acts">
          <button type="button" class="btn sm" id="btnShSave">保存到服务端</button>
          <button type="button" class="btn sm" id="btnShMount">挂载到渲染参数 (--shots)</button>
          <button type="button" class="btn primary" id="btnShRun">保存并直接提交多镜头渲染</button>
        </div>
      </section>`;

    bindShotsEvents(root);
  }

  function bindShotsEvents(root) {
    const B = getBridge();
    root.oninput = root.onchange = async (e) => {
      const t = e.target;
      if (t.id === 'sb_name') { T.storyboardName = t.value.trim(); return; }
      if (t.id === 'sb_saved' && t.value) {
        try {
          const r = await B.api('/api/storyboards/' + encodeURIComponent(t.value));
          T.storyboardName = r.name.replace(/\.json$/i, '');
          T.shots = (r.shots || []).map((s) => ({
            prompt: s.prompt || '',
            prompt_neg: s.prompt_neg || '',
            frames: s.frames ?? '',
            seconds: s.seconds ?? '',
            seed: s.seed ?? '',
            cfg: s.cfg ?? '',
            chain: s.chain !== false,
            refmod: s.refmod || '',
          }));
          renderShotsPanel();
          B.toast(`已加载故事板：${r.name}`, 'ok');
        } catch (err) {
          B.toast('加载故事板失败：' + err.message, 'err');
        }
        return;
      }
      if (t.id === 'shImportFile' && t.files && t.files[0]) {
        try {
          const text = await t.files[0].text();
          const parsed = JSON.parse(text);
          const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.shots) ? parsed.shots : null);
          if (!arr || !arr.length) throw new Error('JSON 必须是非空镜头数组或包含 shots 数组');
          T.shots = arr.map((s) => ({
            prompt: s.prompt || '',
            prompt_neg: s.prompt_neg || '',
            frames: s.frames ?? '',
            seconds: s.seconds ?? '',
            seed: s.seed ?? '',
            cfg: s.cfg ?? '',
            chain: s.chain !== false,
            refmod: s.refmod || '',
          }));
          renderShotsPanel();
          B.toast(`已导入 ${T.shots.length} 个镜头`, 'ok');
        } catch (err) {
          B.toast('导入 JSON 失败：' + err.message, 'err');
        }
        return;
      }
      if (t.dataset.shChain != null) {
        T.shots[Number(t.dataset.shChain)].chain = t.checked;
        return;
      }
      if (t.dataset.shKey) {
        const idx = Number(t.dataset.shI);
        const key = t.dataset.shKey;
        T.shots[idx][key] = t.value;
        // 互斥清理 frames 与 seconds
        if (key === 'frames' && t.value !== '') T.shots[idx].seconds = '';
        if (key === 'seconds' && t.value !== '') T.shots[idx].frames = '';
      }
    };

    root.onclick = async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'btnShAdd') {
        T.shots.push({ prompt: '', prompt_neg: '', frames: 73, seconds: '', seed: '', cfg: '', chain: true, refmod: '' });
        return renderShotsPanel();
      }
      if (b.dataset.shDel != null) {
        if (T.shots.length <= 1) return B.toast('至少保留 1 个镜头', 'err');
        T.shots.splice(Number(b.dataset.shDel), 1);
        return renderShotsPanel();
      }
      if (b.dataset.shUp != null) {
        const i = Number(b.dataset.shUp);
        if (i > 0) { [T.shots[i - 1], T.shots[i]] = [T.shots[i], T.shots[i - 1]]; renderShotsPanel(); }
        return;
      }
      if (b.dataset.shDown != null) {
        const i = Number(b.dataset.shDown);
        if (i < T.shots.length - 1) { [T.shots[i + 1], T.shots[i]] = [T.shots[i], T.shots[i + 1]]; renderShotsPanel(); }
        return;
      }
      if (b.dataset.shDup != null) {
        const i = Number(b.dataset.shDup);
        T.shots.splice(i + 1, 0, { ...T.shots[i] });
        return renderShotsPanel();
      }
      if (b.id === 'btnShExport') {
        const json = JSON.stringify(serializeShots(T.shots), null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = (T.storyboardName || 'storyboard') + '.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
      if (b.id === 'btnShSave' || b.id === 'btnShMount' || b.id === 'btnShRun') {
        try {
          const payloadShots = serializeShots(T.shots);
          const saved = await B.api('/api/storyboards', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: T.storyboardName || 'storyboard', shots: payloadShots }),
          });
          await refreshStoryboards();
          if (b.id === 'btnShSave') {
            return B.toast(`故事板已保存：${saved.name}`, 'ok');
          }
          B.S.form.shotsPath = saved.path;
          B.S.form.shots = saved.shots;
          B.S.form.prompt = '';
          B.renderForm();
          await B.updatePreview();
          if (b.id === 'btnShMount') {
            return B.toast(`已挂载 ${saved.name} 到渲染命令`, 'ok');
          }
          await B.submitJob();
        } catch (err) {
          B.toast('故事板操作失败：' + err.message, 'err');
        }
      }
    };
  }

  // ─────────────────────────────────────────────────────────
  // 3. 模型量化 (tela quantize)
  // ─────────────────────────────────────────────────────────
  let qPrevTimer = null;
  function scheduleQuantPreview() {
    clearTimeout(qPrevTimer);
    qPrevTimer = setTimeout(updateQuantPreview, 120);
  }

  async function updateQuantPreview() {
    const B = getBridge();
    try {
      const r = await B.api('/api/quantize/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ form: T.quantForm }),
      });
      T.quantCmd = r.cmd;
      T.quantIssues = [...(r.errors || []).map((x) => ({ k: 'err', m: x.msg })), ...(r.warnings || []).map((x) => ({ k: 'warn', m: x.msg }))];
      const cmdEl = B.$('#qCmdPreview');
      if (cmdEl) cmdEl.textContent = T.quantCmd;
      const issEl = B.$('#qIssues');
      if (issEl) {
        issEl.innerHTML = T.quantIssues.map((i) => `<div class="issue ${i.k}"><span>${B.esc(i.m)}</span></div>`).join('');
      }
    } catch (_) {}
  }

  function guessActScaleForModel(modelName, actScales) {
    if (!actScales || !actScales.length) return '';
    const m = String(modelName || '').toLowerCase();
    const pick = (re) => actScales.find((a) => re.test(a.name.toLowerCase()));
    if (/qwen/.test(m)) return (pick(/qwen3vl/) || actScales[0]).path;
    if (/image/.test(m)) return (pick(/h3-image/) || actScales[0]).path;
    return (pick(/^h3-act-scales/) || actScales[0]).path;
  }

  function renderQuantizePanel() {
    const B = getBridge();
    const root = B.$('#quantizePanel');
    if (!root) return;
    const esc = B.esc;
    const qf = T.quantForm;

    const modelsData = (B.S.status && B.S.status.data && B.S.status.data.models) || {};
    const checkpoints = (modelsData.checkpoints || []).map((c) => c.name);
    const encoders = modelsData.text_encoders || [];
    const loras = modelsData.loras || [];
    const actScales = (B.S.status && B.S.status.assets && B.S.status.assets.actScales) || [];
    const formats = (B.S.schema && B.S.schema.quantizeFormats) || [
      { value: 'nvfp4', label: 'nvfp4 · Blackwell NVFP4' },
      { value: 'int4', label: 'int4 · W4A4 / INT4' },
    ];

    if (!qf.actScales && actScales.length) {
      qf.actScales = guessActScaleForModel(qf.in, actScales);
    }

    const loraRows = qf.loras.map((l, i) => `
      <div class="lora-row" style="grid-template-columns:1fr 72px auto">
        <select data-qlora-file="${i}">
          <option value="">选择融合 LoRA</option>
          ${loras.map((n) => `<option value="${esc(n)}" ${l.file === n ? 'selected' : ''}>${esc(n.replace(/\.safetensors$/, ''))}</option>`).join('')}
        </select>
        <input type="number" step="0.05" min="0" max="2" data-qlora-str="${i}" value="${l.strength ?? 1}">
        <button type="button" class="btn ghost icon sm danger" data-qlora-del="${i}">×</button>
      </div>`).join('');

    root.innerHTML = `
      <section class="tool-sec">
        <div class="tool-head">
          <h3>模型量化工具 <span>tela quantize</span></h3>
        </div>
        <div class="field">
          <label for="q_in">源模型 (--in) <span class="req">*</span></label>
          <input type="text" id="q_in" list="dl_qIn" data-q="in" value="${esc(qf.in)}" placeholder="选择 Checkpoint / Text Encoder 或输入路径">
          <datalist id="dl_qIn">
            ${checkpoints.map((n) => `<option value="${esc(n)}">DiT · ${esc(n)}</option>`).join('')}
            ${encoders.map((n) => `<option value="${esc(n)}">Text Encoder · ${esc(n)}</option>`).join('')}
          </datalist>
        </div>

        <div class="row-2">
          <div class="field">
            <label for="q_out">输出文件 (-o) <span class="req">*</span></label>
            <input type="text" id="q_out" data-q="output" value="${esc(qf.output)}" placeholder="例如 my_model_nvfp4.safetensors">
          </div>
          <div class="field">
            <label for="q_format">目标格式 (--format)</label>
            <select id="q_format" data-q="format">
              ${formats.map((f) => `<option value="${esc(f.value)}" ${qf.format === f.value ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="field">
          <label for="q_act">激活缩放文件 (--act-scales) <span>自动扫描 K:/tela/assets/</span></label>
          <input type="text" id="q_act" list="dl_qAct" data-q="actScales" value="${esc(qf.actScales)}" placeholder="选择 *-act-scales.safetensors 或留空">
          <datalist id="dl_qAct">
            ${actScales.map((a) => `<option value="${esc(a.path)}">${esc(a.name)} (${B.fmtBytes(a.bytes)})</option>`).join('')}
          </datalist>
        </div>

        <div class="row-3-eq">
          <div class="field">
            <label for="q_hess">Hessian 目录 (--hessians)</label>
            <input type="text" id="q_hess" data-q="hessians" value="${esc(qf.hessians)}" placeholder="可选">
          </div>
          <div class="field">
            <label for="q_had">Hadamard (--hadamard)</label>
            <select id="q_had" data-q="hadamard">
              <option value="" ${qf.hadamard === '' ? 'selected' : ''}>默认</option>
              <option value="none" ${qf.hadamard === 'none' ? 'selected' : ''}>none</option>
              <option value="16" ${qf.hadamard === '16' ? 'selected' : ''}>16</option>
            </select>
          </div>
          <div class="field">
            <label for="q_dev">GPU 序号 (--device)</label>
            <input type="number" id="q_dev" min="0" data-q="device" value="${esc(qf.device)}">
          </div>
        </div>

        <div class="field">
          <div class="lora-head">
            <span>融合 LoRA（可选，仅支持 DiT；Qwen-VL 不支持）</span>
            <button type="button" class="link-btn" id="btnQAddLora">+ 添加 LoRA</button>
          </div>
          ${loraRows || '<div class="help">如需将 LoRA 永久折叠进量化权重，可在此添加（自动忽略 :branch）</div>'}
        </div>

        <div class="issues" id="qIssues">${T.quantIssues.map((i) => `<div class="issue ${i.k}"><span>${esc(i.m)}</span></div>`).join('')}</div>
        <pre class="cmd" id="qCmdPreview">${esc(T.quantCmd)}</pre>
        <div class="tool-acts">
          <button type="button" class="btn primary" id="btnQSubmit">开始模型量化</button>
        </div>
      </section>`;

    bindQuantEvents(root, actScales);
    scheduleQuantPreview();
  }

  function bindQuantEvents(root, actScales) {
    const B = getBridge();
    root.oninput = root.onchange = (e) => {
      const t = e.target;
      if (t.dataset.q) {
        const k = t.dataset.q;
        T.quantForm[k] = t.value;
        if (k === 'in') {
          if (actScales.length) {
            T.quantForm.actScales = guessActScaleForModel(t.value, actScales);
            const actEl = B.$('#q_act');
            if (actEl) actEl.value = T.quantForm.actScales;
          }
          if (!T.quantForm.output && t.value) {
            const base = t.value.split(/[\\/]/).pop().replace(/\.safetensors$/i, '');
            T.quantForm.output = `${base}_${T.quantForm.format || 'nvfp4'}.safetensors`;
            const outEl = B.$('#q_out');
            if (outEl) outEl.value = T.quantForm.output;
          }
        }
        scheduleQuantPreview();
      } else if (t.dataset.qloraFile != null) {
        T.quantForm.loras[t.dataset.qloraFile].file = t.value;
        scheduleQuantPreview();
      } else if (t.dataset.qloraStr != null) {
        T.quantForm.loras[t.dataset.qloraStr].strength = t.value === '' ? 1 : Number(t.value);
        scheduleQuantPreview();
      }
    };

    root.onclick = async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'btnQAddLora') {
        T.quantForm.loras.push({ file: '', strength: 1 });
        return renderQuantizePanel();
      }
      if (b.dataset.qloraDel != null) {
        T.quantForm.loras.splice(Number(b.dataset.qloraDel), 1);
        return renderQuantizePanel();
      }
      if (b.id === 'btnQSubmit') {
        b.disabled = true;
        try {
          const r = await B.api('/api/quantize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ form: T.quantForm }),
          });
          B.S.jobs.set(r.job.id, r.job);
          B.S.monitorJobId = r.job.id;
          B.attachStream(r.job.id);
          B.renderJobs();
          B.renderMonitor();
          B.switchTab('monitor');
          B.toast('模型量化任务已入队', 'ok');
        } catch (err) {
          B.toast('提交失败：' + err.message, 'err');
        } finally {
          b.disabled = false;
        }
      }
    };
  }

  window.TelaTools = {
    refreshRefmods,
    onTab(name) {
      if (name === 'refmod') refreshRefmods();
      else if (name === 'quantize') renderQuantizePanel();
    },
    onStatus() {
      const curTab = document.querySelector('.vtab.active')?.dataset?.tab;
      if (curTab === 'quantize') renderQuantizePanel();
      if (curTab === 'refmod') refreshRefmods();
    },
    onAssetChanged(kind) {
      if (kind === 'refmod') refreshRefmods();
    },
  };

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      renderRefmodPanel();
      renderShotsPanel();
      renderQuantizePanel();
      refreshRefmods();
    }, 200);
  });
})();
