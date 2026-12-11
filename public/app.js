'use strict';
/* tela 控制台前端 · Studio 双栏工作台 */

const S = {
  schema: null,
  form: {},
  refs: [],
  refmods: [],
  loras: [],
  shots: [
    { prompt: '', seconds: '3', frames: '', seed: '', chain: false },
    { prompt: '', seconds: '3', frames: '', seed: '', chain: true },
  ],
  quant: {},
  scenario: 't2v',
  engineMode: 'hud',
  resCalc: { ratio: '16:9', mp: '0.4', align: 32 },
  scheduleMode: '',
  status: null,
  jobs: new Map(),
  monitorJobId: null,
  activeJobId: null,
  es: null,
  outputs: [],
  uploads: [],
  previewFile: null,
  touched: false,
  heroUrl: null,
  compareIds: [],
  inlineLogJobId: null,
  targetDur: undefined,
  openGroups: {},
};

const DRAFT_KEY = 'tela_web_draft_v2';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtBytes = (b) => {
  if (!b && b !== 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (i === 0 ? v : v.toFixed(1)) + ' ' + u[i];
};
const fmtSec = (s) => {
  if (s == null || !isFinite(s)) return '—';
  if (s < 60) return s.toFixed(2) + ' s';
  const m = Math.floor(s / 60);
  return m + ' 分 ' + (s % 60).toFixed(0) + ' 秒';
};
const fmtTime = (t) => {
  if (!t) return '—';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function toast(msg, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 3400);
  setTimeout(() => el.remove(), 3800);
}

async function api(url, opts) {
  const r = await fetch(url, opts);
  const ct = r.headers.get('content-type') || '';
  let data = null;
  if (ct.includes('application/json')) { try { data = await r.json(); } catch (e) { data = null; } }
  if (!r.ok) {
    const msg = (data && (data.error || (data.errors && data.errors.map((x) => x.msg).join('；')))) || `HTTP ${r.status}`;
    throw new Error(msg);
  }
  return data;
}

// ─────────────────────────────────────────────────────────
// 启动与草稿
// ─────────────────────────────────────────────────────────
async function init() {
  try {
    S.schema = await api('/api/schema');
  } catch (e) {
    document.body.innerHTML = `<div style="padding:40px;color:#e5646d;font:14px sans-serif">无法连接后端：${esc(e.message)}</div>`;
    return;
  }

  renderScenarios();
  applyScenario(S.scenario, true, true);
  if (!(await restoreDraft())) updatePreview();
  bindGlobal();
  refreshStatus();
  loadOutputs();
  loadUploads();
  loadJobs();

  setInterval(refreshStatus, 8000);
  setInterval(() => { if (!document.hidden) loadOutputs(true); }, 15000);
  setInterval(() => {
    if (document.hidden) return;
    const hasActive = Array.from(S.jobs.values()).some((j) => j.status === 'running' || j.status === 'queued');
    if (hasActive || !$('#queueModal').classList.contains('hidden')) loadJobs();
  }, 2500);
}

let draftSyncTimer = null;
function saveDraft(skipRemote) {
  try {
    const form = { ...S.form };
    delete form._errors;
    const payload = {
      savedAt: Date.now(),
      scenario: S.scenario,
      engineMode: S.engineMode,
      scheduleMode: S.scheduleMode,
      manualWindow: !!S.manualWindow,
      targetDur: S.targetDur,
      openGroups: S.openGroups,
      form,
      refs: S.refs,
      refmods: S.refmods,
      loras: S.loras,
      shots: S.shots,
      quant: S.quant,
      resCalc: S.resCalc,
    };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    if (!skipRemote) {
      clearTimeout(draftSyncTimer);
      draftSyncTimer = setTimeout(() => {
        fetch('/api/draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).catch(() => {});
      }, 250);
    }
  } catch (e) { /* 忽略 */ }
}

async function restoreDraft() {
  try {
    let localD = null;
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) localD = JSON.parse(raw);
    } catch (e) {}

    let remoteD = null;
    try {
      const r = await api('/api/draft');
      if (r && r.draft) remoteD = r.draft;
    } catch (e) {}

    let d = localD;
    if (remoteD && (!localD || (remoteD.savedAt || 0) > (localD.savedAt || 0))) {
      d = remoteD;
    }
    if (!d || !d.form) return false;
    if (d.scenario && S.schema.scenarios.some((s) => s.id === d.scenario) && d.scenario !== S.scenario) {
      applyScenario(d.scenario, true, true);
    }
    if (d.engineMode) S.engineMode = d.engineMode;
    if (d.scheduleMode != null) S.scheduleMode = d.scheduleMode;
    if (d.manualWindow != null) S.manualWindow = !!d.manualWindow;
    if (d.targetDur !== undefined) S.targetDur = d.targetDur;
    if (d.openGroups && typeof d.openGroups === 'object') S.openGroups = d.openGroups;
    syncEngineUI();
    $$('[data-scn]').forEach((b) => b.classList.toggle('on', b.dataset.scn === S.scenario));
    const scn = S.schema.scenarios.find((s) => s.id === S.scenario);
    if (scn) $('#scenarioDesc').textContent = scn.hint || scn.desc;
    S.form = { ...S.form, ...d.form };
    if (Array.isArray(d.refs)) {
      S.refs = d.refs.map((r) => ({
        ...r,
        size: typeof r.size === 'number' || /^\d{5,}$/.test(String(r.size || '')) ? '' : (r.size || ''),
      }));
    }
    S.refmods = Array.isArray(d.refmods) ? d.refmods : [];
    if (Array.isArray(d.loras)) S.loras = d.loras;
    if (Array.isArray(d.shots) && d.shots.length) S.shots = d.shots;
    if (d.quant && typeof d.quant === 'object') S.quant = d.quant;
    if (d.resCalc && typeof d.resCalc === 'object') S.resCalc = { ...S.resCalc, ...d.resCalc };
    S.touched = true;
    renderForm();
    saveDraft(true);
    updatePreview();
    return true;
  } catch (e) { return false; }
}

// ─────────────────────────────────────────────────────────
// 分辨率 & 时长计算
// ─────────────────────────────────────────────────────────
function computeSize(ratio, mp, align) {
  if (!ratio || ratio === 'custom') return S.form.size || '736x1280';
  const [rw, rh] = ratio.split(':').map(Number);
  const area = (parseFloat(mp) || 1) * 1e6;
  const a = parseInt(align, 10) || 32;
  const w0 = Math.sqrt(area * (rw / rh));
  const h0 = Math.sqrt(area * (rh / rw));
  let w, h;
  if (rw >= rh) {
    h = Math.max(a, Math.round(h0 / a) * a);
    w = Math.max(a, Math.round((h * (rw / rh)) / a) * a);
  } else {
    w = Math.max(a, Math.round(w0 / a) * a);
    h = Math.max(a, Math.round((w * (rh / rw)) / a) * a);
  }
  return `${w}x${h}`;
}

function snapFrames(sec) {
  const s = Math.max(0.2, parseFloat(sec) || 3);
  const k = Math.max(0, Math.round((s * 24 - 5) / 17));
  return Math.min(1433, k * 17 + 5);
}

// ─────────────────────────────────────────────────────────
// 场景
// ─────────────────────────────────────────────────────────
const SCN_PRIMARY = [
  { id: 't2v', label: '文生视频', sub: 'Text to Video' },
  { id: 'keyframe', label: '首尾帧', sub: 'First / Last Frame' },
  { id: 'i2v', label: '参考生成', sub: 'Reference to Video' },
];

function renderScenarios() {
  const grid = $('#scenarioGrid');
  const primaryIds = new Set(SCN_PRIMARY.map((x) => x.id));
  const others = S.schema.scenarios.filter((s) => !primaryIds.has(s.id));

  grid.innerHTML = SCN_PRIMARY.map((p) => {
    const s = S.schema.scenarios.find((x) => x.id === p.id);
    return `<button type="button" class="scn" data-scn="${esc(p.id)}" title="${esc(s ? s.desc : '')}">
      <b>${esc(p.label)}</b><span>${esc(p.sub)}</span>
    </button>`;
  }).join('');

  let sub = $('#scenarioSub');
  if (!sub) {
    sub = document.createElement('div');
    sub.id = 'scenarioSub';
    sub.className = 'mode-sub';
    grid.after(sub);
  }
  sub.innerHTML = others.map((s) =>
    `<button type="button" class="scn-pill" data-scn="${esc(s.id)}" title="${esc(s.desc)}">${esc(s.label)}</button>`
  ).join('');

  const onClick = (e) => {
    const b = e.target.closest('[data-scn]');
    if (b) applyScenario(b.dataset.scn, false);
  };
  grid.addEventListener('click', onClick);
  sub.addEventListener('click', onClick);
}

function autoSelectTextEncoder() {
  const te = (S.status && S.status.data && S.status.data.models && S.status.data.models.text_encoders) || [];
  if (!te.length) return false;
  if (S.form.textEncoder && te.includes(S.form.textEncoder)) return false;
  const std = te.find((n) => /qwen3vl_32b_minimax_h3_int8_convrot/i.test(n));
  if (std) return false;
  const alt = te.find((n) => /qwen3vl_32b.*int8/i.test(n)) || te.find((n) => /qwen3vl.*h3/i.test(n));
  if (alt) {
    S.form.textEncoder = alt;
    return true;
  }
  return false;
}

function applyScenario(id, first, skipSave) {
  const scn = S.schema.scenarios.find((s) => s.id === id) || S.schema.scenarios[0];
  const prev = !first ? { prompt: S.form.prompt, promptNeg: S.form.promptNeg, seed: S.form.seed } : null;
  S.scenario = scn.id;

  $$('[data-scn]').forEach((b) => b.classList.toggle('on', b.dataset.scn === scn.id));
  $('#scenarioDesc').textContent = scn.hint || scn.desc;

  S.form = {};
  for (const [k, def] of Object.entries(S.schema.params)) {
    if (def.default !== undefined) S.form[k] = def.default;
  }
  Object.assign(S.form, scn.defaults || {});
  if (prev) {
    if (prev.prompt && scn.id !== 'storyboard') S.form.prompt = prev.prompt;
    if (prev.promptNeg) S.form.promptNeg = prev.promptNeg;
    if (prev.seed !== undefined && prev.seed !== '') S.form.seed = prev.seed;
  }
  if (scn.id === 'storyboard') {
    S.form.prompt = '';
    if (!Array.isArray(S.shots) || !S.shots.length) {
      S.shots = [
        { prompt: '', seconds: '3', frames: '', seed: '', chain: false },
        { prompt: '', seconds: '3', frames: '', seed: '', chain: true },
      ];
    }
    if (!first && S.engineMode === 'resident') {
      S.engineMode = 'hud';
      syncEngineUI();
      toast('多镜头故事板仅支持 CLI，已自动切换为 HUD 进程', 'info');
    }
  }

  S.loras = (scn.defaults && scn.defaults.loras) ? scn.defaults.loras.map((l) => ({ ...l })) : [];
  if (scn.hide.includes('refs')) { S.refs = []; S.refmods = []; }

  if (S.status && S.form.checkpoint) {
    const have = (S.status.data.models.checkpoints || []).some((c) => c.name === S.form.checkpoint);
    if (!have) S.form.checkpoint = '';
  }
  autoSelectTextEncoder();

  S.form.outputExt = scn.id === 'still' ? '.png' : '.mp4';
  if (first && S.scenario !== 'upscale' && S.scenario !== 'still') {
    S.form.size = computeSize(S.resCalc.ratio, S.resCalc.mp, S.resCalc.align);
  } else if (S.form.size && S.form.size.includes('x')) {
    const [w, h] = S.form.size.split('x').map(Number);
    if (w && h) {
      S.resCalc.ratio = w > h ? '16:9' : w < h ? '9:16' : '1:1';
      S.resCalc.mp = String(Number(((w * h) / 1e6).toFixed(2)));
    }
  }

  if (!first) S.targetDur = undefined;
  renderForm();
  if (!skipSave) schedulePreview();
}

// ─────────────────────────────────────────────────────────
// 左侧表单渲染（核心参数直达 + 高级参数折叠）
// ─────────────────────────────────────────────────────────
const CORE_KEYS = new Set(['input', 'checkpoint', 'prompt', 'size', 'frames', 'seed', 'audio']);

function renderForm() {
  const form = $('#paramForm');
  const scn = S.schema.scenarios.find((s) => s.id === S.scenario);
  const hidden = new Set(scn ? scn.hide : []);
  const parts = [];

  // 1. 超分输入
  if (S.scenario === 'upscale') {
    parts.push(renderField('input', S.schema.params.input));
  }

  // 2. 主模型 & 文本编码器
  if (!hidden.has('model')) {
    parts.push(renderField('checkpoint', S.schema.params.checkpoint));
    parts.push(renderField('textEncoder', S.schema.params.textEncoder));
  }

  // 3. 参考素材与 RefMod
  if (!hidden.has('refs')) {
    parts.push(renderRefsSection());
    parts.push(renderRefmodsSection());
  } else if (S.refmods.length > 0) {
    parts.push(renderRefmodsSection());
  }

  // 4. 提示词 或 多镜头分镜编排
  if (S.scenario === 'storyboard') {
    parts.push(renderShotsInline());
  } else if (!hidden.has('prompt')) {
    if (S.form.shotsPath) {
      parts.push(`
        <div class="shots-banner">
          <div>
            <b>已挂载多镜头故事板</b>
            <span>${esc(S.form.shotsPath)}</span>
          </div>
          <button type="button" class="btn ghost sm" id="btnClearShotsPath">解除挂载</button>
        </div>`);
    } else {
      parts.push(renderField('prompt', S.schema.params.prompt));
    }
  }

  // 5. 分辨率与时长（直观计算器）
  if (S.scenario !== 'upscale') {
    parts.push(renderResAndDurSection());
  }

  // 6. 种子 + 音频 并排（附音频路径与时间窗）
  parts.push(`<div class="row-2">${renderField('seed', S.schema.params.seed)}${renderField('audio', S.schema.params.audio)}</div>`);
  parts.push(renderField('audioPath', S.schema.params.audioPath));
  parts.push(renderField('audioWindow', S.schema.params.audioWindow));

  // 7. 模型与采样（2 列精度/显存 + 3 列采样器/CFG/Shift）
  if (!hidden.has('sampling') || !hidden.has('model')) {
    const ditOpts = (S.schema.quantParts && S.schema.quantParts.dit) || [];
    const precHtml = `
      <div class="field">
        <label for="f_prec_dit">精度 <span>Precision</span></label>
        <select id="f_prec_dit" data-quant="dit">
          <option value="">自动（按权重自适应）</option>
          ${ditOpts.map((t) => `<option value="${esc(t)}" ${S.quant.dit === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
      </div>`;
    const vramHtml = !hidden.has('perf') ? renderField('vramBudget', S.schema.params.vramBudget, true) : '';
    const topRow = S.scenario !== 'upscale' ? `<div class="row-2">${precHtml}${vramHtml}</div>` : vramHtml;
    const sampRow = !hidden.has('sampling')
      ? `<div class="row-3-eq">${renderField('sampler', S.schema.params.sampler, true)}${renderField('cfg', S.schema.params.cfg, true)}${renderField('shift', S.schema.params.shift, true)}</div>
         ${renderScheduleSection()}`
      : '';
    const loraInline = !hidden.has('lora') ? renderLoraInline() : '';
    const caps = (S.schema && S.schema.capabilities) || {};
    const advModelKeys = ['preset', 'imageVae', 'dwdAdapter', 'platoKey'];
    if (caps.controlnet) advModelKeys.push('controlnet', 'controlVideo', 'controlMask');
    const extraModel = !hidden.has('model')
      ? advModelKeys.map((k) => renderField(k, S.schema.params[k])).join('')
      : '';
    const negField = !hidden.has('prompt') ? renderField('promptNeg', S.schema.params.promptNeg) : '';

    parts.push(`
      <details class="group" open data-group="adv_sampling">
        <summary>模型与采样 <span>Model &amp; Sampling</span></summary>
        <div class="group-body">${topRow}${sampRow}${loraInline}</div>
      </details>`);

    if (negField || extraModel) {
      parts.push(`
        <details class="group" data-group="adv_model">
          <summary>高级模型与提示词 <span>Advanced</span></summary>
          <div class="group-body">${negField}${extraModel}</div>
        </details>`);
    }
  }

  // 8. 推理加速（Spark + TeaCache 快捷开关 + 内存/溢盘/Hessian参数）
  if (!hidden.has('perf') && S.scenario !== 'upscale') {
    const sparkOn = !!S.form.spark;
    const teaOn = S.form.stepCache === 'tea' || S.form.stepCache === 'reuse+tea';
    parts.push(`
      <details class="group" open data-group="accel">
        <summary>推理加速与内存 <span>Acceleration &amp; Memory</span></summary>
        <div class="group-body">
          <div class="accel-pills">
            <label class="accel-pill"><input type="checkbox" data-key="spark" ${sparkOn ? 'checked' : ''}> Spark</label>
            <label class="accel-pill"><input type="checkbox" id="toggleTeaCache" ${teaOn ? 'checked' : ''}> TeaCache</label>
          </div>
          <div class="help">Spark 按注意力规模启用，短片可能继续走稠密注意力。TeaCache 已有的项目方对照是 FL2VA INT4 25 步，其他配方需比较成片与实际跳步。</div>
          <div class="row-2">
            ${renderField('sparkTopk', { ...S.schema.params.sparkTopk, label: 'Spark Top-K', placeholder: '0.15' }, true)}
            ${renderField('sparkWarmup', { ...S.schema.params.sparkWarmup, label: 'Spark Warmup', placeholder: '0.12' }, true)}
          </div>
          ${renderField('stepCacheThresh', { ...S.schema.params.stepCacheThresh, label: 'TeaCache 阈值 Threshold', placeholder: '0.30' }, true)}
          <div class="row-2">
            ${renderField('stepCache', S.schema.params.stepCache, true)}
            ${renderField('cudaGraph', S.schema.params.cudaGraph, true)}
          </div>
          <div class="row-2">
            ${renderField('preloadCodecs', S.schema.params.preloadCodecs, true)}
            ${renderField('swigluQuant', S.schema.params.swigluQuant, true)}
          </div>
          <div class="row-2">
            ${renderField('ramBudget', S.schema.params.ramBudget, true)}
            ${renderField('gpuLimit', S.schema.params.gpuLimit, true)}
          </div>
          <div class="row-2">
            ${renderField('qkvChunk', S.schema.params.qkvChunk, true)}
            ${renderField('device', S.schema.params.device, true)}
          </div>
          ${renderField('spillDir', S.schema.params.spillDir)}
          ${renderField('captureHessians', S.schema.params.captureHessians)}
        </div>
      </details>`);
  }

  if (!hidden.has('window')) {
    const winOn = !!(S.manualWindow || Number(S.form.windowFrames) > 0);
    parts.push(`
      <details class="group" ${winOn ? 'open' : ''} data-group="window">
        <summary>长视频分窗 <span>Context Window</span></summary>
        <div class="group-body">
          <div class="accel-pills">
            <label class="accel-pill"><input type="checkbox" id="toggleManualWindow" ${winOn ? 'checked' : ''}> 手动设置窗口</label>
          </div>
          <div class="help">总帧数超过窗口帧数时分窗，重叠部分用于衔接相邻窗口。</div>
          ${winOn ? `
            <div class="row-2">${renderField('windowFrames', S.schema.params.windowFrames, true)}${renderField('windowOverlap', S.schema.params.windowOverlap, true)}</div>
            <div class="row-2">${renderField('windowBlend', S.schema.params.windowBlend, true)}${renderField('windowRope', S.schema.params.windowRope, true)}</div>
          ` : ''}
        </div>
      </details>`);
  }

  for (const g of S.schema.groups) {
    if (hidden.has(g.id) || ['prompt', 'basic', 'model', 'refs', 'sampling', 'perf', 'lora', 'window'].includes(g.id)) continue;
    const fields = Object.entries(S.schema.params).filter(([, d]) => d.group === g.id);
    if (!fields.length) continue;
    parts.push(`
      <details class="group" data-group="${esc(g.id)}">
        <summary>${esc(g.label)}</summary>
        <div class="group-body">${fields.map(([k, d]) => renderField(k, d)).join('')}</div>
      </details>`);
  }

  if (S.scenario !== 'upscale') parts.push(renderQuantSection());

  form.innerHTML = parts.join('');
  $$('#paramForm details[data-group]').forEach((det) => {
    const g = det.dataset.group;
    if (Object.prototype.hasOwnProperty.call(S.openGroups, g)) {
      det.open = !!S.openGroups[g];
    }
  });
  bindFormEvents();
  applyShowIf();
}

function renderResAndDurSection() {
  const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'custom'];
  const frames = Number(S.form.frames) || 73;
  const durSec = (frames / 24).toFixed(2);
  const targetSec = Number((frames / 24).toFixed(1));
  const isCustom = S.resCalc.ratio === 'custom';

  const resHtml = `
    <div class="field">
      <label>分辨率 <span>Resolution</span></label>
      <div class="row-3">
        <select id="calcRatio" title="宽高比">
          ${ratios.map((r) => `<option value="${r}" ${S.resCalc.ratio === r ? 'selected' : ''}>${r === 'custom' ? '自定义' : r}</option>`).join('')}
        </select>
        <input type="number" id="calcMp" step="0.05" min="0.1" max="16" value="${esc(S.resCalc.mp || '0.4')}" title="像素预算 (Megapixels)" ${isCustom ? 'disabled' : ''}>
        <select id="calcAlign" title="对齐倍数" ${isCustom ? 'disabled' : ''}>
          <option value="32" ${Number(S.resCalc.align) === 32 ? 'selected' : ''}>×32</option>
          <option value="64" ${Number(S.resCalc.align) === 64 ? 'selected' : ''}>×64</option>
        </select>
      </div>
      ${isCustom ? `<input type="text" id="f_size" data-key="size" value="${esc(S.form.size || '')}" placeholder="736x1280">` : ''}
      <div class="calc-readout"><span>输出尺寸</span><b id="resReadout">${esc(S.form.size || '736x1280')} px</b></div>
    </div>`;

  const durHtml = (S.scenario === 'still' || S.scenario === 'storyboard') ? '' : `
    <div class="field">
      <label for="calcDur">目标时长 <span>Duration (s)</span></label>
      <div class="dur-row">
        <input type="number" id="calcDur" step="any" min="0.2" max="59" value="${S.targetDur ?? Math.round(frames / 24)}" title="输入目标秒数，自动对齐到 17k+5 帧">
        <div class="dur-info" id="durReadout">${esc(S.form.size || '736x1280')} px · ${frames} 帧 · ${durSec} 秒 @ 24 fps</div>
      </div>
    </div>`;

  return resHtml + durHtml;
}

function renderScheduleSection() {
  if (S.form.sampler === 'piflow') {
    const dwd = S.form.dwdAdapter || '';
    const loras = (S.status && S.status.data && S.status.data.models && S.status.data.models.loras) || [];
    const dwds = loras.filter((n) => /dwd_adapter/i.test(n));
    const opts = dwds.length ? dwds : ['pi_h3_2step_dwd_adapter_int8_convrot.safetensors', 'pi_h3_4step_dwd_adapter_int8_convrot.safetensors'];
    return `
      <div class="row-2">
        ${renderField('steps', S.schema.params.steps, true)}
        <div class="field">
          <label for="f_dwdSelect">DWD 适配器 <span>Adapter</span></label>
          <select id="f_dwdSelect">
            <option value="" ${dwd === '' ? 'selected' : ''}>不使用 DWD</option>
            ${opts.map((n) => `<option value="${esc(n)}" ${dwd === n ? 'selected' : ''}>${esc(n.replace(/\.safetensors$/, ''))}</option>`).join('')}
          </select>
        </div>
      </div>`;
  }
  const PIKA_KNOTS = '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0';
  const m = S.scheduleMode || (S.form.knots === PIKA_KNOTS ? 'pika6' : S.form.knots ? 'knots' : S.form.steps ? 'steps' : '');
  return `
    <div class="field">
      <label for="f_schedMode">采样方案 <span>Sampling Schedule</span></label>
      <select id="f_schedMode">
        <option value="" ${m === '' ? 'selected' : ''}>自动（按 LoRA 自适应）</option>
        <option value="pika6" ${m === 'pika6' ? 'selected' : ''}>Pika 6 步 · 官方 sigma 表</option>
        <option value="builtin" ${m === 'builtin' ? 'selected' : ''}>Tela 内置调度</option>
        <option value="fl2va25" ${m === 'fl2va25' ? 'selected' : ''}>FL2VA INT4 · 文生视频 25 步基线</option>
        <option value="steps" ${m === 'steps' ? 'selected' : ''}>自定义步数</option>
        <option value="knots" ${m === 'knots' ? 'selected' : ''}>自定义采样表</option>
      </select>
    </div>
    ${m === 'steps' ? renderField('steps', S.schema.params.steps, true) : ''}
    ${m === 'knots' ? renderField('knots', S.schema.params.knots, true) : ''}`;
}

function renderLoraInline() {
  const list = (S.status && S.status.data && S.status.data.models && S.status.data.models.loras) || [];
  const rows = S.loras.map((l, i) => `
    <div class="lora-row" data-i="${i}">
      <select data-lorafile="${i}">
        <option value="">（选择 LoRA）</option>
        ${list.map((n) => `<option value="${esc(n)}" ${l.file === n ? 'selected' : ''}>${esc(n.replace(/\.safetensors$/, ''))}</option>`).join('')}
      </select>
      <input type="number" step="0.05" min="0" max="2" data-lorastr="${i}" value="${l.strength ?? 1}">
      <select data-loramode="${i}">
        <option value="none" ${!l.mode || l.mode === 'none' ? 'selected' : ''}>自动（默认）</option>
        <option value="fold" ${l.mode === 'fold' ? 'selected' : ''}>fold</option>
        <option value="branch" ${l.mode === 'branch' ? 'selected' : ''}>branch</option>
        <option value="ref" ${l.mode === 'ref' ? 'selected' : ''}>ref</option>
      </select>
      <button type="button" class="btn ghost icon sm danger" data-loradel="${i}">×</button>
    </div>`).join('');
  return `
    <div class="lora-head">
      <span>LoRA</span>
      <button type="button" class="link-btn" id="btnAddLora">+ 添加</button>
    </div>
    ${rows}`;
}

function renderField(key, d, compact) {
  if (!d) return '';
  const caps = (S.schema && S.schema.capabilities) || {};
  if (d.requiresCapability && !caps[d.requiresCapability]) return '';
  const val = S.form[key];
  const id = 'f_' + key;
  const labelExtra = key === 'seed'
    ? `<span class="seed-acts"><button type="button" class="link-btn muted" data-seed="-1" title="每次随机">-1</button><button type="button" class="link-btn muted" data-seed="rand" title="生成随机固定值">随机</button></span>`
    : '';
  const label = `<label for="${id}" ${d.help ? `title="${esc(d.help)}"` : ''}>${esc(d.label || key)}${d.required ? ' <span class="req">*</span>' : ''}${labelExtra}</label>`;
  const help = d.help && !CORE_KEYS.has(key) && !compact ? `<div class="help">${esc(d.help)}</div>` : '';
  const sugg = d.suggestions && !CORE_KEYS.has(key) && !compact
    ? `<div class="sugg">${d.suggestions.map((s) => `<button type="button" data-set="${esc(key)}" data-val="${esc(s)}">${esc(s)}</button>`).join('')}</div>`
    : '';

  let input = '';
  switch (d.type) {
    case 'textarea':
      input = `<textarea id="${id}" data-key="${esc(key)}" placeholder="${esc(d.placeholder || '')}">${esc(val || '')}</textarea>`;
      break;
    case 'number':
      input = `<input type="number" id="${id}" data-key="${esc(key)}" value="${val ?? ''}"
        ${d.min != null ? `min="${d.min}"` : ''} ${d.max != null ? `max="${d.max}"` : ''}
        ${d.step != null ? `step="${d.step}"` : ''} placeholder="${esc(d.placeholder || '默认')}">`;
      break;
    case 'select':
      input = `<select id="${id}" data-key="${esc(key)}">${
        (d.options || []).map((o) =>
          `<option value="${esc(o.value)}" ${String(val ?? '') === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')
      }</select>`;
      break;
    case 'presetselect': {
      const scanned = (S.status && S.status.assets && S.status.assets.presets) || (S.schema && S.schema.presets) || [];
      const opts = [{ value: '', label: '不使用预设（手动指定全部参数）' }, ...(scanned.length ? scanned : (d.options || []).filter((o) => o.value))];
      const hasVal = val && opts.some((o) => o.value === val);
      input = `<select id="${id}" data-key="${esc(key)}">
        ${opts.map((o) => `<option value="${esc(o.value)}" ${String(val ?? '') === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        ${val && !hasVal ? `<option value="${esc(val)}" selected>${esc(val)}（自定义）</option>` : ''}
      </select>`;
      break;
    }
    case 'vaeselect': {
      const vaes = (S.status && S.status.assets && S.status.assets.vaes)
        || (S.status && S.status.data && S.status.data.models && S.status.data.models.vaes)
        || [];
      const baseOpts = (d.options && d.options.length) ? d.options : [{ value: '', label: '（默认）' }];
      const allVals = new Set([...baseOpts.map((o) => o.value), ...vaes]);
      input = `<select id="${id}" data-key="${esc(key)}">
        ${baseOpts.map((o) => `<option value="${esc(o.value)}" ${String(val ?? '') === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        ${vaes.map((v) => `<option value="${esc(v)}" ${String(val ?? '') === String(v) ? 'selected' : ''}>${esc(v.replace(/\.safetensors$/, ''))}</option>`).join('')}
        ${val && !allVals.has(val) ? `<option value="${esc(val)}" selected>${esc(val)}（自定义）</option>` : ''}
      </select>`;
      break;
    }
    case 'platokeyselect': {
      const pks = [
        ...((S.status && S.status.assets && S.status.assets.platoKeys) || []),
        ...((S.status && S.status.assets && S.status.assets.modelPatches) || []),
      ];
      input = `<input type="text" id="${id}" data-key="${esc(key)}" list="dl_platoKeys" value="${esc(val ?? '')}" placeholder="${esc(d.placeholder || '')}">
        <datalist id="dl_platoKeys">${pks.map((p) => `<option value="${esc(p.path)}">${esc(p.rel || p.file)}</option>`).join('')}</datalist>`;
      break;
    }
    case 'toggle': {
      const on = val === true || val === 'true' || val === 'on' || val === 1;
      input = `<label class="check"><input type="checkbox" id="${id}" data-key="${esc(key)}" ${on ? 'checked' : ''}> 启用</label>`;
      break;
    }
    case 'modelselect': {
      const list = (S.status && S.status.data && S.status.data.models && S.status.data.models.checkpoints) || [];
      input = `<select id="${id}" data-key="${esc(key)}">
        <option value="">（使用预设默认模型）</option>
        ${list.map((c) => {
          const caps = [c.capabilities && c.capabilities.image ? '图' : '', c.capabilities && c.capabilities.video ? '视频' : '', c.capabilities && c.capabilities.audio ? '音频' : ''].filter(Boolean).join('/');
          return `<option value="${esc(c.name)}" ${val === c.name ? 'selected' : ''}>${esc(c.name.replace(/\.safetensors$/, ''))} · ${esc(c.format || '')} · ${fmtBytes(c.bytes)}${caps ? ' · ' + caps : ''}</option>`;
        }).join('')}
      </select>`;
      break;
    }
    case 'encoderselect': {
      const list = (S.status && S.status.data && S.status.data.models && S.status.data.models.text_encoders) || [];
      input = `<select id="${id}" data-key="${esc(key)}">
        <option value="">（自动选择）</option>
        ${list.map((n) => `<option value="${esc(n)}" ${val === n ? 'selected' : ''}>${esc(n.replace(/\.safetensors$/, ''))}</option>`).join('')}
      </select>`;
      break;
    }
    default:
      input = `<input type="text" id="${id}" data-key="${esc(key)}" value="${esc(val ?? '')}" placeholder="${esc(d.placeholder || '')}">`;
  }

  return `<div class="field" data-field="${esc(key)}">${label}${input}${sugg}${help}</div>`;
}

function countKind(kind, idx) {
  let n = 0;
  for (let i = 0; i <= idx && i < S.refs.length; i++) if (S.refs[i].kind === kind) n++;
  return n;
}

function renderRefsSection() {
  const rows = S.refs.map((r, i) => {
    const badge = r.kind === 'video' ? `<Video ${countKind('video', i)}>` : r.kind === 'audio' ? `<Audio ${countKind('audio', i)}>` : `<Picture ${countKind('image', i)}>`;
    const cls = r.kind === 'video' ? 'video' : r.kind === 'audio' ? 'audio' : '';
    return `
      <div class="ref-row" data-i="${i}">
        <div class="ref-badge ${cls}">${esc(badge)}</div>
        <div class="ref-info">
          <div class="ref-name" title="${esc(r.path)}">${esc(r.name)}</div>
          <div class="ref-sub">
            <input type="text" data-refsize="${i}" placeholder="尺寸 0.92mp/match/max" title="支持 0.92mp、WxH、match 或 max" value="${esc(r.size || '')}">
            <input type="text" data-refwin="${i}" placeholder="窗口 0-2" value="${esc(r.window || '')}">
            <button type="button" class="btn ghost sm" data-refinsert="${i}">引用</button>
          </div>
        </div>
        <div class="ref-act">
          <button type="button" class="btn ghost icon sm" data-refup="${i}" title="上移">↑</button>
          <button type="button" class="btn ghost icon sm" data-refdown="${i}" title="下移">↓</button>
          <button type="button" class="btn ghost icon sm danger" data-refdel="${i}" title="移除">×</button>
        </div>
      </div>`;
  }).join('');

  return `
    <div class="field">
      <label>参考图片、视频或音频 <span>Reference Media</span></label>
      <div class="ref-box">
        ${rows}
        <div class="ref-pick" id="refDrop">
          <span class="btn-tag">选择文件</span>
          <span>${S.refs.length ? `已添加 ${S.refs.length} 个（可继续拖入）` : '点击或拖入图片 / 视频 / 音频'}</span>
        </div>
      </div>
    </div>`;
}

function renderRefmodsSection() {
  const list = (S.status && S.status.assets && S.status.assets.refmods) || [];
  const rows = S.refmods.map((m, i) => `
    <div class="refmod-row" data-i="${i}">
      <input type="text" list="dl_refmods" data-refmodname="${i}" placeholder="RefMod 名称或路径" value="${esc(m.name || '')}">
      <input type="number" step="0.05" min="0" max="2" data-refmodstr="${i}" placeholder="强度" title="强度（默认 1.0）" value="${m.strength ?? ''}">
      <input type="number" step="1" min="1" max="10" data-refmodcopies="${i}" placeholder="副本" title="副本数 (1-10)" value="${m.copies ?? ''}">
      <button type="button" class="btn ghost icon sm danger" data-refmoddel="${i}" title="移除">×</button>
    </div>`).join('');
  return `
    <div class="field">
      <div class="lora-head">
        <span>RefMod 预编码模块 (--refmod)</span>
        <button type="button" class="link-btn" id="btnAddRefmod">+ 添加</button>
      </div>
      <datalist id="dl_refmods">${list.map((x) => `<option value="${esc(x.name)}">${esc(x.rel || x.file)} (${fmtBytes(x.bytes)})</option>`).join('')}</datalist>
      ${rows || '<div class="help">可选：使用预烘焙 RefMod 模块实现 0 ms 参考特征注入</div>'}
    </div>`;
}

function renderShotsInline() {
  const shots = Array.isArray(S.shots) && S.shots.length
    ? S.shots
    : [{ prompt: '', seconds: '3', frames: '', seed: '', chain: false }];
  const cards = shots.map((sh, i) => `
    <div class="shot-card" data-shot-card="${i}">
      <div class="shot-head">
        <span class="shot-idx">镜头 ${i + 1}</span>
        <div class="row-actions">
          ${i > 0 ? `<label class="inline-check" title="把上一镜头的尾帧接到这个镜头"><input type="checkbox" data-shot-chain="${i}" ${sh.chain !== false ? 'checked' : ''}> 承接上镜</label>` : ''}
          <button type="button" class="btn ghost icon sm" data-shot-up="${i}" ${i === 0 ? 'disabled' : ''} title="上移">↑</button>
          <button type="button" class="btn ghost icon sm" data-shot-down="${i}" ${i === shots.length - 1 ? 'disabled' : ''} title="下移">↓</button>
          <button type="button" class="btn ghost icon sm danger" data-shot-del="${i}" ${shots.length <= 1 ? 'disabled' : ''} title="删除">×</button>
        </div>
      </div>
      <textarea rows="2" data-shot-idx="${i}" data-shot-key="prompt" placeholder="描述镜头 ${i + 1} 的画面内容…">${esc(sh.prompt || '')}</textarea>
      <div class="row-3-eq">
        <div class="field"><label>时长 (秒)</label><input type="number" step="0.5" min="0.5" max="30" data-shot-idx="${i}" data-shot-key="seconds" placeholder="3" value="${esc(sh.seconds ?? '')}"></div>
        <div class="field"><label>或帧数</label><input type="number" step="1" min="5" max="1433" data-shot-idx="${i}" data-shot-key="frames" placeholder="自动" value="${esc(sh.frames ?? '')}"></div>
        <div class="field"><label>独立种子</label><input type="number" data-shot-idx="${i}" data-shot-key="seed" placeholder="跟随全局" value="${esc(sh.seed ?? '')}"></div>
      </div>
    </div>`).join('');

  return `
    <div class="field shots-inline">
      <div class="lora-head">
        <span>分镜列表 <em>(${shots.length} 镜头)</em></span>
        <div class="row-actions">
          <button type="button" class="link-btn" id="btnInlineShotsImport">导入</button>
          <button type="button" class="link-btn" id="btnInlineShotsExport">导出</button>
          <button type="button" class="link-btn" id="btnAddInlineShot">+ 添加镜头</button>
          <input type="file" id="inlineShotsImportInput" accept=".json,application/json" hidden>
        </div>
      </div>
      <div class="shots-inline-list">${cards}</div>
    </div>`;
}

function renderQuantSection() {
  const rows = Object.entries(S.schema.quantParts).map(([part, types]) => `
    <div class="quant-row">
      <span>${esc(part)}</span>
      <select data-quant="${esc(part)}">
        <option value="">自动（默认）</option>
        ${types.map((t) => `<option value="${esc(t)}" ${S.quant[part] === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
      </select>
    </div>`).join('');
  return `
    <details class="group" data-group="quant">
      <summary>量化 <span>Quantization</span></summary>
      <div class="group-body"><div class="quant-grid">${rows}</div></div>
    </details>`;
}

function renderLoraSection() {
  const list = (S.status && S.status.data && S.status.data.models && S.status.data.models.loras) || [];
  const rows = S.loras.map((l, i) => `
    <div class="lora-row" data-i="${i}">
      <select data-lorafile="${i}">
        <option value="">（选择 LoRA）</option>
        ${list.map((n) => `<option value="${esc(n)}" ${l.file === n ? 'selected' : ''}>${esc(n.replace(/\.safetensors$/, ''))}</option>`).join('')}
      </select>
      <input type="number" step="0.05" min="0" max="2" data-lorastr="${i}" value="${l.strength ?? 1}">
      <select data-loramode="${i}">
        <option value="none" ${!l.mode || l.mode === 'none' ? 'selected' : ''}>自动（默认）</option>
        <option value="fold" ${l.mode === 'fold' ? 'selected' : ''}>fold</option>
        <option value="branch" ${l.mode === 'branch' ? 'selected' : ''}>branch</option>
        <option value="ref" ${l.mode === 'ref' ? 'selected' : ''}>ref</option>
      </select>
      <button type="button" class="btn ghost icon sm danger" data-loradel="${i}">×</button>
    </div>`).join('');
  return `
    <details class="group" data-group="lora">
      <summary>LoRA</summary>
      <div class="group-body">
        ${rows}
        <button type="button" class="btn ghost sm" id="btnAddLora">添加 LoRA</button>
      </div>
    </details>`;
}

// ─────────────────────────────────────────────────────────
// 表单事件
// ─────────────────────────────────────────────────────────
function bindFormEvents() {
  const form = $('#paramForm');

  form.oninput = form.onchange = (e) => {
    const t = e.target;
    S.touched = true;

    if (t.id === 'calcRatio' || t.id === 'calcMp' || t.id === 'calcAlign') {
      S.resCalc.ratio = $('#calcRatio').value;
      S.resCalc.mp = $('#calcMp').value;
      S.resCalc.align = Number($('#calcAlign').value) || 32;
      if (S.resCalc.ratio === 'custom') {
        renderForm();
      } else {
        S.form.size = computeSize(S.resCalc.ratio, S.resCalc.mp, S.resCalc.align);
        const ro = $('#resReadout');
        if (ro) ro.textContent = S.form.size + ' px';
        const dro = $('#durReadout');
        const f = Number(S.form.frames) || 73;
        if (dro) dro.textContent = `${S.form.size} px · ${f} 帧 · ${(f / 24).toFixed(2)} 秒 @ 24 fps`;
        if ($('#f_size')) renderForm();
      }
      schedulePreview();
      return;
    }

    if (t.id === 'calcDur') {
      S.targetDur = t.value;
      const f = snapFrames(t.value);
      S.form.frames = f;
      const ro = $('#durReadout');
      if (ro) ro.textContent = `${S.form.size || '736x1280'} px · ${f} 帧 · ${(f / 24).toFixed(2)} 秒 @ 24 fps`;
      schedulePreview();
      return;
    }

    if (t.id === 'f_schedMode') {
      const m = t.value;
      S.scheduleMode = m;
      if (m === 'builtin' || m === '') {
        S.form.steps = '';
        S.form.knots = '';
      } else if (m === 'pika6') {
        S.form.knots = '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0';
        S.form.steps = '';
        S.form.sampler = 'lcm';
        S.form.cfg = 1;
      } else if (m === 'fl2va25') {
        S.form.steps = 25;
        S.form.knots = '';
        S.form.shift = '12/3';
      } else if (m === 'steps') {
        S.form.knots = '';
        if (!S.form.steps) S.form.steps = 8;
      } else if (m === 'knots') {
        S.form.steps = '';
      }
      renderForm();
      schedulePreview();
      return;
    }

    if (t.id === 'f_dwdSelect') {
      S.form.dwdAdapter = t.value;
      if (t.value) {
        S.form.cfg = 1;
        const cfgEl = $('#f_cfg');
        if (cfgEl) cfgEl.value = 1;
        const sm = /(\d+)step/i.exec(t.value);
        if (sm) {
          S.form.steps = parseInt(sm[1], 10);
          const stEl = $('#f_steps');
          if (stEl) stEl.value = S.form.steps;
        }
      }
      schedulePreview();
      return;
    }

    if (t.id === 'toggleManualWindow') {
      S.manualWindow = t.checked;
      S.openGroups.window = !!t.checked;
      if (t.checked) {
        if (!S.form.windowFrames) S.form.windowFrames = 141;
        if (!S.form.windowOverlap) S.form.windowOverlap = 39;
      } else {
        S.form.windowFrames = '';
        S.form.windowOverlap = '';
      }
      renderForm();
      schedulePreview();
      return;
    }

    if (t.id === 'toggleTeaCache') {
      S.form.stepCache = t.checked ? 'tea' : 'off';
      const sc = $('#f_stepCache');
      if (sc) sc.value = S.form.stepCache;
      applyShowIf();
      schedulePreview();
      return;
    }

    if (t.dataset.key) {
      const k = t.dataset.key;
      const d = S.schema.params[k];
      if (d.type === 'toggle') S.form[k] = t.checked;
      else if (d.type === 'number') S.form[k] = t.value === '' ? '' : Number(t.value);
      else S.form[k] = t.value;

      if (k === 'sampler') {
        if (S.form.sampler === 'piflow' && !S.form.steps) S.form.steps = 4;
        if (S.form.sampler !== 'piflow') S.form.dwdAdapter = '';
        renderForm();
        schedulePreview();
        return;
      }
      if (k === 'frames') {
        const f = Number(S.form.frames) || 1;
        const cd = $('#calcDur');
        if (cd) cd.value = (f / 24).toFixed(1);
        const ro = $('#durReadout');
        if (ro) ro.textContent = `${f} 帧 · ${(f / 24).toFixed(2)} 秒`;
      } else if (k === 'size') {
        const ro = $('#resReadout');
        if (ro) ro.textContent = (S.form.size || '') + ' px';
      }
      applyShowIf();
      schedulePreview();
    } else if (t.dataset.quant) {
      S.quant[t.dataset.quant] = t.value;
      $$(`[data-quant="${t.dataset.quant}"]`).forEach((el) => {
        if (el !== t) el.value = t.value;
      });
      schedulePreview();
    } else if (t.dataset.refsize != null) {
      S.refs[t.dataset.refsize].size = t.value.trim();
      schedulePreview();
    } else if (t.dataset.refwin != null) {
      S.refs[t.dataset.refwin].window = t.value.trim();
      schedulePreview();
    } else if (t.dataset.lorafile != null) {
      S.loras[t.dataset.lorafile].file = t.value;
      const hasPika = S.loras.some((l) => l && l.file && /pika/i.test(l.file));
      const pikaKnots = '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0';
      if (hasPika && !S.scheduleMode && !S.form.steps && !S.form.knots) {
        S.scheduleMode = 'pika6';
        S.form.knots = pikaKnots;
        S.form.sampler = 'lcm';
        S.form.cfg = 1;
        renderForm();
      } else if (!hasPika && S.scheduleMode === 'pika6' && S.form.knots === pikaKnots) {
        S.scheduleMode = '';
        S.form.knots = '';
        renderForm();
      }
      schedulePreview();
    } else if (t.dataset.lorastr != null) {
      S.loras[t.dataset.lorastr].strength = t.value === '' ? 1 : Number(t.value);
      schedulePreview();
    } else if (t.dataset.loramode != null) {
      S.loras[t.dataset.loramode].mode = t.value;
      schedulePreview();
    } else if (t.dataset.refmodname != null) {
      S.refmods[t.dataset.refmodname].name = t.value.trim();
      schedulePreview();
    } else if (t.dataset.refmodstr != null) {
      S.refmods[t.dataset.refmodstr].strength = t.value === '' ? '' : Number(t.value);
      schedulePreview();
    } else if (t.dataset.refmodcopies != null) {
      S.refmods[t.dataset.refmodcopies].copies = t.value === '' ? '' : Number(t.value);
      schedulePreview();
    } else if (t.dataset.shotChain != null) {
      const idx = Number(t.dataset.shotChain);
      if (S.shots[idx]) S.shots[idx].chain = t.checked;
      schedulePreview();
    } else if (t.dataset.shotIdx != null) {
      const idx = Number(t.dataset.shotIdx);
      const key = t.dataset.shotKey;
      if (S.shots[idx]) {
        S.shots[idx][key] = t.value;
        if (key === 'seconds' && t.value !== '') {
          S.shots[idx].frames = '';
          const fEl = form.querySelector(`[data-shot-idx="${idx}"][data-shot-key="frames"]`);
          if (fEl) fEl.value = '';
        } else if (key === 'frames' && t.value !== '') {
          S.shots[idx].seconds = '';
          const sEl = form.querySelector(`[data-shot-idx="${idx}"][data-shot-key="seconds"]`);
          if (sEl) sEl.value = '';
        }
      }
      schedulePreview();
    }
  };

  form.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;

    if (d.seed) {
      const nv = d.seed === 'rand' ? Math.floor(Math.random() * 2147483647) : Number(d.seed);
      S.form.seed = nv;
      const el = $('#f_seed');
      if (el) el.value = nv;
      schedulePreview();
    } else if (d.set) {
      const k = d.set;
      const def = S.schema.params[k];
      S.form[k] = def.type === 'number' ? Number(d.val) : d.val;
      const el = $(`[data-key="${k}"]`);
      if (el) el.value = d.val;
      applyShowIf();
      schedulePreview();
    } else if (d.refdel != null) {
      S.refs.splice(Number(d.refdel), 1);
      renderForm(); schedulePreview();
    } else if (d.refup != null) {
      const i = Number(d.refup);
      if (i > 0) { [S.refs[i - 1], S.refs[i]] = [S.refs[i], S.refs[i - 1]]; renderForm(); schedulePreview(); }
    } else if (d.refdown != null) {
      const i = Number(d.refdown);
      if (i < S.refs.length - 1) { [S.refs[i + 1], S.refs[i]] = [S.refs[i], S.refs[i + 1]]; renderForm(); schedulePreview(); }
    } else if (d.refinsert != null) {
      const idx = Number(d.refinsert);
      const r = S.refs[idx];
      const tag = r.kind === 'video' ? `<Video ${countKind('video', idx)}>`
        : r.kind === 'audio' ? `<Audio ${countKind('audio', idx)}>`
        : `<Picture ${countKind('image', idx)}>`;
      insertAtCursor($('#f_prompt'), tag);
      S.form.prompt = $('#f_prompt').value;
      schedulePreview();
    } else if (d.loradel != null) {
      S.loras.splice(Number(d.loradel), 1);
      renderForm(); schedulePreview();
    } else if (b.id === 'btnAddLora') {
      S.loras.push({ file: '', strength: 1, mode: 'none' });
      renderForm(); schedulePreview();
    } else if (d.refmoddel != null) {
      S.refmods.splice(Number(d.refmoddel), 1);
      renderForm(); schedulePreview();
    } else if (b.id === 'btnAddRefmod') {
      S.refmods.push({ name: '', strength: 1, copies: '' });
      renderForm(); schedulePreview();
    } else if (b.id === 'btnClearShotsPath') {
      delete S.form.shotsPath;
      delete S.form.shots;
      renderForm(); schedulePreview();
    } else if (b.id === 'btnAddInlineShot') {
      S.shots.push({ prompt: '', seconds: '3', frames: '', seed: '', chain: true });
      renderForm(); schedulePreview();
    } else if (d.shotDel != null) {
      if (S.shots.length > 1) {
        S.shots.splice(Number(d.shotDel), 1);
        if (S.shots[0]) S.shots[0].chain = false;
        renderForm(); schedulePreview();
      }
    } else if (d.shotUp != null) {
      const i = Number(d.shotUp);
      if (i > 0) { [S.shots[i - 1], S.shots[i]] = [S.shots[i], S.shots[i - 1]]; renderForm(); schedulePreview(); }
    } else if (d.shotDown != null) {
      const i = Number(d.shotDown);
      if (i < S.shots.length - 1) { [S.shots[i + 1], S.shots[i]] = [S.shots[i], S.shots[i + 1]]; renderForm(); schedulePreview(); }
    } else if (b.id === 'btnInlineShotsImport') {
      const inp = $('#inlineShotsImportInput');
      if (inp) inp.click();
    } else if (b.id === 'btnInlineShotsExport') {
      const payload = buildShotsPayload();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'storyboard.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  };

  const shotsImp = $('#inlineShotsImportInput');
  if (shotsImp) {
    shotsImp.onchange = async () => {
      const f = shotsImp.files && shotsImp.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.shots) ? parsed.shots : null);
        if (!arr || !arr.length) throw new Error('JSON 必须是非空镜头数组');
        S.shots = arr.map((s, idx) => ({
          prompt: String(s.prompt || ''),
          seconds: s.seconds != null && s.seconds !== '' ? String(s.seconds) : '',
          frames: s.frames != null && s.frames !== '' ? String(s.frames) : '',
          seed: s.seed != null && s.seed !== '' ? String(s.seed) : '',
          chain: idx === 0 ? false : (s.chain !== false),
        }));
        renderForm();
        schedulePreview();
        toast(`已导入 ${S.shots.length} 个镜头`, 'ok');
      } catch (e) {
        toast('导入失败：' + e.message, 'err');
      }
      shotsImp.value = '';
    };
  }

  const drop = $('#refDrop');
  if (drop) {
    drop.onclick = () => pickFiles(true);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = async (e) => {
      e.preventDefault(); drop.classList.remove('over');
      if (e.dataTransfer.files.length) await uploadFiles(e.dataTransfer.files, true);
    };
  }

  $$('#paramForm details[data-group]').forEach((det) => {
    det.addEventListener('toggle', () => {
      S.openGroups[det.dataset.group] = det.open;
      saveDraft();
    });
  });
}

function insertAtCursor(el, text) {
  if (!el) return;
  const s = el.selectionStart ?? el.value.length;
  const e = el.selectionEnd ?? el.value.length;
  el.value = el.value.slice(0, s) + text + el.value.slice(e);
  el.focus();
  el.selectionStart = el.selectionEnd = s + text.length;
}

function applyShowIf() {
  for (const [key, d] of Object.entries(S.schema.params)) {
    if (!d.showIf) continue;
    const wrap = $(`[data-field="${key}"]`);
    if (!wrap) continue;
    const v = d.showIf.key === 'scenario' ? S.scenario : S.form[d.showIf.key];
    let show = true;
    if (d.showIf.notEmpty) show = v !== undefined && v !== null && v !== '';
    else if (d.showIf.is !== undefined) {
      show = typeof d.showIf.is === 'boolean' ? (!!v === d.showIf.is) : String(v) === String(d.showIf.is);
    } else if (d.showIf.in) show = d.showIf.in.includes(String(v));
    else if (d.showIf.notIn) show = !d.showIf.notIn.includes(String(v));
    wrap.classList.toggle('hidden', !show);
  }
}

// ─────────────────────────────────────────────────────────
// 命令预览
// ─────────────────────────────────────────────────────────
let previewTimer = null;
function schedulePreview() {
  saveDraft();
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 150);
}

function buildShotsPayload() {
  return (S.shots || []).map((s, i) => {
    const out = { prompt: String(s.prompt || '').trim() };
    if (s.frames !== '' && s.frames != null) out.frames = Number(s.frames);
    else if (s.seconds !== '' && s.seconds != null) out.seconds = Number(s.seconds);
    if (s.seed !== '' && s.seed != null) out.seed = Number(s.seed);
    if (i > 0 && s.chain !== false) out.chain = true;
    return out;
  });
}

function buildFormPayload() {
  const f = { ...S.form };
  f.scenario = S.scenario;
  f.scheduleMode = S.scheduleMode || '';
  f.engineMode = S.engineMode || 'hud';
  f.refs = S.refs.map((r) => ({ path: r.path, kind: r.kind, size: r.size, window: r.window }));
  f.refmods = S.refmods.filter((m) => m && m.name).map((m) => ({
    name: m.name,
    strength: m.strength,
    copies: m.copies,
  }));
  f.loras = S.loras.filter((l) => l.file);
  f.quant = S.quant;
  if (S.scenario === 'storyboard' && !f.shotsPath) {
    f.shots = buildShotsPayload();
    delete f.prompt;
  } else if (S.scenario !== 'storyboard' && !f.shotsPath) {
    delete f.shots;
  }
  return f;
}

async function updatePreview() {
  try {
    const r = await api('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ form: buildFormPayload() }),
    });
    $('#cmdPreview').textContent = r.cmd;
    renderIssues(S.touched ? (r.errors || []) : [], r.warnings || []);
    const scn = S.schema.scenarios.find((s) => s.id === S.scenario);
    const need = scn && scn.requiresRefs;
    let hint = '';
    if (need && S.refs.length < need.min) hint = `此模式至少需要 ${need.min} 个参考素材`;
    if (scn && scn.needsInput && !S.form.input) hint = '请在「输入文件」中指定待放大的视频';
    $('#submitHint').textContent = hint;
    S.form._errors = r.errors || [];
  } catch (e) { /* 忽略 */ }
}

function renderIssues(errors, warnings) {
  const box = $('#issues');
  const label = {
    prompt: '提示词', frames: '帧数', refs: '参考', audio: '音频', audioPath: '音频文件', audioWindow: '音频窗',
    cfg: 'CFG', facefix: 'FaceFix', denoise: '重绘', mask: '蒙版', canvas: '画布', loras: 'LoRA',
    refTokens: '裁剪', refTokensDrop: '裁剪比例', refTokensSigma: '裁剪阈值', refMask: '参考蒙版',
    windowBlend: '混合', keyframeUntil: '关键帧保留', pins: 'Pins', remake: 'Remake',
    dwdAdapter: 'DWD', upscaler: '超分', upscalerPath: '超分路径', upscalerBatch: '超分批帧',
    previewScale: '预览缩放', vramBudget: '显存', checkpoint: '模型', knots: '采样表',
    shots: '多镜头', controlnet: 'ControlNet', controlVideo: '控制视频',
  };
  const items = [
    ...errors.map((e) => ({ k: 'err', f: e.field, m: e.msg })),
    ...warnings.map((w) => ({ k: 'warn', f: w.field, m: w.msg })),
  ];
  box.innerHTML = items.map((i) =>
    `<div class="issue ${i.k}"><b>${esc(label[i.f] || i.f || '')}</b><span>${esc(i.m)}</span></div>`).join('');
}

// ─────────────────────────────────────────────────────────
// 提交与实时监控（Live Monitor）
// ─────────────────────────────────────────────────────────
async function submitJob() {
  if (S.form._errors && S.form._errors.length) {
    S.touched = true;
    await updatePreview();
    toast(S.form._errors[0].msg, 'err');
    const firstKey = S.form._errors[0].field;
    const el = firstKey === 'shots'
      ? ($('#paramForm [data-shot-key="prompt"]') || $('#f_engineMode'))
      : (firstKey && $(`#f_${firstKey}`));
    if (el) el.focus();
    return;
  }
  const form = buildFormPayload();
  const ext = S.form.outputExt || '.mp4';
  const ts = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${ts.getFullYear()}${p(ts.getMonth() + 1)}${p(ts.getDate())}_${p(ts.getHours())}${p(ts.getMinutes())}${p(ts.getSeconds())}`;
  const customOut = String(S.form.outputPath || '').trim();
  if (customOut) {
    form.outputPath = /\.[a-z0-9]+$/i.test(customOut) ? customOut : (customOut + ext);
  } else if (!String(S.form.nameTemplate || '').trim()) {
    let candidate = `${stamp}_${S.scenario}${ext}`;
    let seq = 2;
    while (Array.from(S.jobs.values()).some((j) => j.form && j.form.outputPath === candidate)) {
      candidate = `${stamp}_${S.scenario}_${seq++}${ext}`;
    }
    form.outputPath = candidate;
  } else {
    delete form.outputPath;
  }
  form.outputExt = ext;

  const btn = $('#btnSubmit');
  btn.disabled = true;
  try {
    const r = await api('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ form }),
    });
    S.jobs.set(r.job.id, r.job);
    const runningJob = Array.from(S.jobs.values()).find((j) => j.status === 'running');
    if (r.job.status === 'running' || !runningJob) {
      S.monitorJobId = r.job.id;
      attachStream(r.job.id);
    } else if (S.monitorJobId !== runningJob.id) {
      S.monitorJobId = runningJob.id;
      attachStream(runningJob.id);
    }
    renderJobs();
    renderMonitor();
    switchTab('monitor');
    toast(r.job.status === 'queued' ? '已加入队列，等待当前任务完成' : '任务已开始', 'ok');
  } catch (e) {
    toast('提交失败：' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

async function loadJobs(followRunning) {
  try {
    const r = await api('/api/jobs');
    const seen = new Set();
    for (const j of r.jobs) {
      seen.add(j.id);
      S.jobs.set(j.id, j);
    }
    for (const id of Array.from(S.jobs.keys())) {
      if (!seen.has(id)) S.jobs.delete(id);
    }
    const running = r.jobs.find((j) => j.status === 'running');
    if ((!S.monitorJobId && r.jobs.length) || (followRunning && running)) {
      S.monitorJobId = (running || r.jobs[0]).id;
    }
    renderJobs();
    renderMonitor();
    if (running && S.monitorJobId === running.id && S.activeJobId !== running.id) {
      attachStream(running.id);
    }
  } catch (e) { /* 忽略 */ }
}

function renderMonitor() {
  const j = S.jobs.get(S.monitorJobId);
  const badge = $('#monStatusBadge');
  const statusMap = { queued: '排队中', running: '生成中', done: '已完成', failed: '失败', cancelled: '已取消' };
  const phaseName = {
    queued: '排队中', starting: '加载模型', loading: '加载模型', ready: '就绪',
    prompt: '编码提示词', encode: '编码提示词', sampling: 'DiT 采样', decode: 'VAE 解码',
    done: '已完成', failed: '失败', cancelled: '已取消',
  };

  if (!j) {
    badge.className = 'mon-badge idle';
    badge.textContent = '待机';
    $('#monPhase').textContent = '待机';
    $('#monStepInfo').textContent = '—';
    $('#monBar').style.width = '0%';
    $('#monHw').textContent = '等待任务启动…';
    ['#mWall', '#mEncode', '#mSample', '#mDecode', '#mEngine'].forEach((id) => { $(id).textContent = '—'; });
    $('#monReuse').disabled = true;
    $('#monRerun').disabled = true;
    $('#monLogs').disabled = true;
    $('#monDownload').classList.add('disabled');
    $('#monCancel').classList.add('hidden');
    syncWallTimer(null);
    return;
  }

  const st = j.state || {};
  badge.className = 'mon-badge ' + (j.status || 'idle');
  badge.textContent = statusMap[j.status] || j.status;

  // 视口：优先展示当前任务成片；生成中若有实时预览帧则展示实时预览
  const stage = $('#heroStage');
  const isBusy = j.status === 'running' || j.status === 'queued';
  if (j.outputUrl && !isBusy) {
    const curVid = stage.querySelector('video');
    const brokenVid = curVid && curVid.error;
    if (S.heroUrl !== j.outputUrl || brokenVid) {
      S.heroUrl = j.outputUrl;
      S.livePreview = null;
      const isVid = /\.(mp4|webm)$/i.test(j.outputUrl);
      const src = brokenVid ? `${j.outputUrl}${j.outputUrl.includes('?') ? '&' : '?'}t=${Date.now()}` : j.outputUrl;
      stage.innerHTML = isVid
        ? `<video src="${esc(src)}" controls preload="metadata" playsinline></video>`
        : `<img src="${esc(src)}" alt="成片预览">`;
    }
  } else {
    if (j.status === 'running') S.heroUrl = null;
    if (S.livePreview && S.livePreviewJobId === j.id) {
      // 保持实时预览画面
    } else if (!S.heroUrl) {
      stage.innerHTML = `<div class="hero-empty"><p>${j.status === 'running' ? '正在生成中…' : '暂无成片输出'}</p><span>${esc(j.prompt || '')}</span></div>`;
    }
  }

  // 5 阶段步进条
  const order = ['loading', 'encode', 'sampling', 'decode', 'done'];
  const phaseToIdx = { queued: -1, starting: 0, loading: 0, ready: 0, prompt: 1, encode: 1, sampling: 2, decode: 3, done: 4 };
  const curIdx = j.status === 'done' ? 4 : (phaseToIdx[j.phase] ?? 0);
  $$('#monStepper .step').forEach((el, idx) => {
    el.classList.toggle('done', idx < curIdx || j.status === 'done');
    el.classList.toggle('active', j.status === 'running' && idx === curIdx);
  });

  const pct = j.status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(j.progress || 0)));
  $('#monPhase').textContent = phaseName[j.phase] || statusMap[j.status] || '准备中';
  const stepParts = [];
  if (st.step && st.totalSteps) stepParts.push(`步数 ${st.step}/${st.totalSteps}`);
  if (st.secPerStep) stepParts.push(`最近一步 ${st.secPerStep.toFixed(2)} s`);
  $('#monStepInfo').textContent = stepParts.length ? stepParts.join(' · ') : `${pct}%`;

  const bar = $('#monBar');
  bar.style.width = pct + '%';
  bar.parentElement.classList.toggle('done', j.status === 'done');
  bar.parentElement.classList.toggle('failed', j.status === 'failed');

  // 硬件遥测行
  const hw = [];
  if (st.vram) hw.push(`显存 ${st.vram.usedGb} / ${st.vram.totalGb} GB`);
  else if (st.peakMib) hw.push(`显存峰值 ${(st.peakMib / 1024).toFixed(1)} GiB`);
  if (st.resident) hw.push(`常驻 ${st.resident.cur}/${st.resident.total} 层`);
  if (st.attention) hw.push(st.sparkFallback ? `注意力 ${st.attention} (回退 ${st.sparkFallback})` : `注意力 ${st.attention}`);
  if (st.error) hw.push(`错误: ${st.error}`);
  $('#monHw').textContent = hw.length ? hw.join(' · ') : (j.status === 'running' ? '正在执行…' : '—');

  // 5 个性能卡
  const stages = st.stages || {};
  const encSec = st.result?.encodeSec ?? ((stages.encode ?? stages.prompt) != null ? (stages.encode ?? stages.prompt) / 1000 : null);
  const ditSec = st.result?.ditSec ?? (stages.sample != null ? stages.sample / 1000 : null);
  const decSec = st.result?.decodeSec ?? (stages.decode != null ? stages.decode / 1000 : null);
  const engSec = st.totalSec ?? st.result?.totalSec ?? ((encSec != null && ditSec != null && decSec != null) ? encSec + ditSec + decSec : null);

  const wallSec = (j.status === 'running' && j.startedAt)
    ? Math.max(j.elapsedSec || 0, (Date.now() - j.startedAt) / 1000)
    : j.elapsedSec;
  $('#mWall').textContent = wallSec ? fmtSec(wallSec) : '—';
  syncWallTimer(j);
  $('#mEncode').textContent = encSec != null ? fmtSec(encSec) : '—';
  $('#mSample').textContent = ditSec != null ? fmtSec(ditSec) : '—';
  $('#mDecode').textContent = decSec != null ? fmtSec(decSec) : '—';
  $('#mEngine').textContent = engSec != null ? fmtSec(engSec) : '—';

  $('#monExtra').textContent = st.ditStream ? `流送层 ${st.ditStream.streamed}/${st.ditStream.total}` : '';
  $('#monInlineCmd').textContent = j.cmd || 'tela render';
  if (S.inlineLogJobId !== j.id) {
    S.inlineLogJobId = j.id;
    loadInlineLogs(j.id);
  }
  $('#monReuse').disabled = !j.form;
  $('#monRerun').disabled = !j.form;
  $('#monLogs').disabled = false;
  $('#monCancel').classList.toggle('hidden', !(j.status === 'running' || j.status === 'queued'));

  const dl = $('#monDownload');
  if (j.outputUrl) {
    dl.href = j.outputUrl + '?download=1';
    dl.classList.remove('disabled');
  } else {
    dl.removeAttribute('href');
    dl.classList.add('disabled');
  }
}

let wallTimer = null;
function tickWallTimers() {
  const now = Date.now();
  let anyRunning = false;
  for (const j of S.jobs.values()) {
    if (j.status !== 'running' || !j.startedAt) continue;
    anyRunning = true;
    const sec = Math.max(j.elapsedSec || 0, (now - j.startedAt) / 1000);
    const text = fmtSec(sec);
    if (j.id === S.monitorJobId) {
      const m = $('#mWall');
      if (m) m.textContent = text;
    }
    const cell = document.querySelector(`#jobList [data-jobwall="${CSS.escape(j.id)}"]`);
    if (cell) cell.textContent = text;
  }
  if (!anyRunning && wallTimer) {
    clearInterval(wallTimer);
    wallTimer = null;
  }
}
function syncWallTimer() {
  const anyRunning = Array.from(S.jobs.values()).some((j) => j.status === 'running' && j.startedAt);
  if (!anyRunning) {
    clearInterval(wallTimer);
    wallTimer = null;
    return;
  }
  if (!wallTimer) wallTimer = setInterval(tickWallTimers, 200);
}

function renderJobs() {
  const list = Array.from(S.jobs.values()).sort((a, b) => b.createdAt - a.createdAt);
  $('#jobsEmpty').classList.toggle('hidden', list.length > 0);
  $('#histTable').classList.toggle('hidden', list.length === 0);
  $('#cntJobs').textContent = list.length;

  const statusText = { queued: '排队中', running: '生成中', done: '已完成', failed: '失败', cancelled: '已取消' };
  const scnName = (id) => {
    const s = S.schema.scenarios.find((x) => x.id === id);
    return s ? s.label : id;
  };

  const now = Date.now();
  const tbody = $('#jobList');
  const existing = new Map();
  for (const tr of Array.from(tbody.children)) {
    if (tr.dataset.job) existing.set(tr.dataset.job, tr);
  }

  list.forEach((j, idx) => {
    const st = j.state || {};
    const f = j.form || {};
    const stages = st.stages || {};
    const encSec = st.result?.encodeSec ?? ((stages.encode ?? stages.prompt) != null ? (stages.encode ?? stages.prompt) / 1000 : null);
    const ditSec = st.result?.ditSec ?? (stages.sample != null ? stages.sample / 1000 : null);
    const decSec = st.result?.decodeSec ?? (stages.decode != null ? stages.decode / 1000 : null);
    const wallSec = (j.status === 'running' && j.startedAt)
      ? Math.max(j.elapsedSec || 0, (now - j.startedAt) / 1000)
      : j.elapsedSec;

    const cfgParts = [];
    if (f.size) cfgParts.push(f.size);
    if (f.frames) cfgParts.push(`${f.frames} 帧`);
    if (st.totalSteps || f.steps) cfgParts.push(`${st.totalSteps || f.steps} 步`);
    if (f.spark) cfgParts.push('Spark');
    const ck = (f.checkpoint || '').replace(/\.safetensors$/, '');
    const checked = S.compareIds.includes(j.id);
    const active = S.monitorJobId === j.id;
    const kind = j.kind || 'render';
    const titleLabel = kind === 'refmod' ? 'RefMod 烘焙' : kind === 'quantize' ? '模型量化' : scnName(j.scenario);

    let tr = existing.get(j.id);
    if (tr) {
      existing.delete(j.id);
    } else {
      tr = document.createElement('tr');
      tr.dataset.job = j.id;
    }
    const nextClass = active ? 'selected' : '';
    if (tr.className !== nextClass) tr.className = nextClass;

    // 复用 tr 与未变单元格，避免生成中高频刷新重置 :hover 状态导致闪烁
    const cellsHtml = `
        <td class="col-cmp"><input type="checkbox" data-cmp="${esc(j.id)}" ${checked ? 'checked' : ''} title="勾选比较"></td>
        <td>
          <div class="hist-job-title ${esc(j.status)}">${esc(titleLabel)} · ${esc(j.id.slice(-6))}</div>
          <div class="hist-job-sub">${esc(statusText[j.status] || j.status)} · ${esc(fmtTime(j.createdAt))}</div>
        </td>
        <td>
          <div class="hist-set-main">${esc(cfgParts.join(' · ') || (kind === 'render' ? '默认设置' : j.prompt || '—'))}</div>
          <div class="hist-set-sub">${esc(ck || j.prompt || '—')}</div>
        </td>
        <td class="num" data-jobwall="${esc(j.id)}"></td>
        <td class="num">${encSec != null ? esc(fmtSec(encSec)) : '—'}</td>
        <td class="num">${ditSec != null ? esc(fmtSec(ditSec)) : '—'}</td>
        <td class="num">${decSec != null ? esc(fmtSec(decSec)) : '—'}</td>
        <td class="col-act">
          ${kind === 'render' && j.form ? `<button type="button" class="btn ghost sm" data-jobreuse="${esc(j.id)}">复用</button> <button type="button" class="btn ghost sm" data-jobrerun="${esc(j.id)}">重跑</button>` : ''}
          <button type="button" class="btn ghost sm" data-joblog="${esc(j.id)}">日志</button>
          ${j.status !== 'running' && j.status !== 'queued' ? `<button type="button" class="btn ghost danger sm" data-jobdel="${esc(j.id)}">删除</button>` : ''}
        </td>`;
    if (tr._cellsHtml !== cellsHtml) {
      tr.innerHTML = cellsHtml;
      tr._cellsHtml = cellsHtml;
    }
    const wallCell = tr.querySelector('[data-jobwall]');
    const wallText = wallSec ? fmtSec(wallSec) : '—';
    if (wallCell && wallCell.textContent !== wallText) wallCell.textContent = wallText;

    if (tbody.children[idx] !== tr) tbody.insertBefore(tr, tbody.children[idx] || null);
  });

  for (const tr of existing.values()) tr.remove();

  renderCompare();
  const activeCount = list.filter((j) => j.status === 'running' || j.status === 'queued').length;
  $('#chipQueue .v').textContent = activeCount;
  $('#chipQueue').classList.toggle('has-queue', activeCount > 0);
  if (!$('#queueModal').classList.contains('hidden')) renderQueueModal();
  syncWallTimer();
}

function renderCompare() {
  const box = $('#compareBox');
  const clearBtn = $('#btnClearCompare');
  const valid = S.compareIds.map((id) => S.jobs.get(id)).filter(Boolean);
  if (valid.length < 2) {
    box.classList.add('hidden');
    clearBtn.classList.toggle('hidden', valid.length === 0);
    $('#compareHint').textContent = valid.length === 1 ? '再勾选 1 个任务即可比较' : '勾选两个任务比较';
    return;
  }
  clearBtn.classList.remove('hidden');
  $('#compareHint').textContent = '已选择 2 个任务对比';
  box.classList.remove('hidden');
  box.innerHTML = valid.map((j) => {
    const st = j.state || {};
    const stages = st.stages || {};
    const enc = st.result?.encodeSec ?? ((stages.encode ?? stages.prompt) != null ? (stages.encode ?? stages.prompt) / 1000 : null);
    const dit = st.result?.ditSec ?? (stages.sample != null ? stages.sample / 1000 : null);
    const dec = st.result?.decodeSec ?? (stages.decode != null ? stages.decode / 1000 : null);
    const f = j.form || {};
    return `
      <div class="cmp-card">
        <b>${esc(j.id.slice(-6))} · ${esc(f.size || '—')} · ${esc(f.frames || '—')} 帧</b>
        <div>总耗时：${j.elapsedSec ? esc(fmtSec(j.elapsedSec)) : '—'} | 编码：${enc != null ? esc(fmtSec(enc)) : '—'}</div>
        <div>采样：${dit != null ? esc(fmtSec(dit)) : '—'} | 解码：${dec != null ? esc(fmtSec(dec)) : '—'}</div>
        <div>模型：${esc((f.checkpoint || '预设默认').replace(/\.safetensors$/, ''))}</div>
      </div>`;
  }).join('');
}

async function loadInlineLogs(id) {
  const pre = $('#monInlineLog');
  if (!pre) return;
  pre.innerHTML = '';
  try {
    const r = await api('/api/jobs/' + id);
    if (S.monitorJobId !== id) return;
    for (const e of (r.logs || [])) appendLogTo(pre, e, true);
    pre.scrollTop = pre.scrollHeight;
  } catch (e) { /* 忽略 */ }
}

function reuseJob(j, randSeedAndRun) {
  if (!j || !j.form) return toast('该历史记录没有完整参数', 'err');
  const f = { ...j.form };
  delete f.outputPath;
  delete f._errors;
  S.scenario = f.scenario || j.scenario || 't2v';
  $$('[data-scn]').forEach((b) => b.classList.toggle('on', b.dataset.scn === S.scenario));
  const scn = S.schema.scenarios.find((s) => s.id === S.scenario);
  if (scn) $('#scenarioDesc').textContent = scn.hint || scn.desc;

  S.refs = Array.isArray(f.refs)
    ? f.refs.map((r) => ({
        ...r,
        size: typeof r.size === 'number' || /^\d{5,}$/.test(String(r.size || '')) ? '' : (r.size || ''),
      }))
    : [];
  S.refmods = Array.isArray(f.refmods) ? f.refmods.map((m) => ({ ...m })) : [];
  S.loras = Array.isArray(f.loras) ? f.loras.map((l) => ({ ...l })) : [];
  S.quant = f.quant && typeof f.quant === 'object' ? { ...f.quant } : {};
  delete f.refs; delete f.refmods; delete f.loras; delete f.quant; delete f.scenario;
  S.form = f;
  S.touched = true;
  if (randSeedAndRun) S.form.seed = Math.floor(Math.random() * 2147483647);

  if (S.form.size && S.form.size.includes('x')) {
    const [w, h] = S.form.size.split('x').map(Number);
    if (w && h) {
      S.resCalc.ratio = w > h ? '16:9' : w < h ? '9:16' : '1:1';
      S.resCalc.mp = String(Number(((w * h) / 1e6).toFixed(2)));
    }
  }

  S.targetDur = S.form.frames ? Number((Number(S.form.frames) / 24).toFixed(1)) : undefined;

  renderForm();
  schedulePreview();
  if (randSeedAndRun) submitJob();
  else toast('已复用任务参数', 'ok');
}

function attachStream(id) {
  if (S.es && S.activeJobId === id) return;
  if (S.es) { try { S.es.close(); } catch (e) {} }
  S.activeJobId = id;
  const es = new EventSource(`/api/jobs/${id}/events`);
  S.es = es;

  es.addEventListener('snapshot', (ev) => {
    const d = JSON.parse(ev.data);
    S.jobs.set(id, d.job);
    renderJobs();
    if (S.monitorJobId === id) {
      renderMonitor();
      if (d.preview && !d.job.outputUrl) renderLivePreview(id, d.preview);
    }
    if (modalJobId === id) fillModal(d.job, d.logs);
  });
  es.addEventListener('update', (ev) => {
    const j = JSON.parse(ev.data);
    S.jobs.set(id, j);
    renderJobs();
    if (S.monitorJobId === id) renderMonitor();
    if (modalJobId === id) fillModal(j, null);
    if (j.status === 'done') {
      toast('任务已完成', 'ok');
      if ((j.kind || 'render') === 'render') loadOutputs();
      else {
        refreshStatus(true);
        if (window.TelaTools && window.TelaTools.onAssetChanged) window.TelaTools.onAssetChanged(j.kind);
      }
    } else if (j.status === 'failed') toast('任务失败', 'err');
    if (j.form && j.form.engineMode === 'resident' && ['done', 'failed', 'cancelled'].includes(j.status)) {
      api('/api/resident').then((r) => {
        if (S.status) S.status.resident = r.resident;
        syncEngineUI(r.resident);
      }).catch(() => {});
    }
    if (['done', 'failed', 'cancelled'].includes(j.status)) {
      setTimeout(() => loadJobs(true), 150);
    }
  });
  es.addEventListener('state', (ev) => {
    const d = JSON.parse(ev.data);
    const j = S.jobs.get(id);
    if (!j) return;
    j.state = d.state; j.progress = d.progress; j.phase = d.phase;
    renderJobs();
    if (S.monitorJobId === id) renderMonitor();
    if (modalJobId === id) setLiveProgress(j);
  });
  es.addEventListener('log', (ev) => {
    const d = JSON.parse(ev.data);
    if (modalJobId === id) appendLog(d.entry);
    if (S.monitorJobId === id) appendLogTo($('#monInlineLog'), d.entry, false);
  });
  es.addEventListener('preview', (ev) => {
    const p = JSON.parse(ev.data);
    if (S.monitorJobId === id) renderLivePreview(id, p);
  });
  es.addEventListener('resident', (ev) => {
    const r = JSON.parse(ev.data);
    if (S.status) S.status.resident = r;
    syncEngineUI(r);
  });
  es.onerror = () => {};
}

function renderLivePreview(jobId, p) {
  const j = S.jobs.get(jobId);
  if (!p || (j && j.outputUrl)) return;
  S.livePreview = p;
  S.livePreviewJobId = jobId;
  const stage = $('#heroStage');
  if (!stage) return;

  const stepPart = (j && j.state && j.state.step && j.state.totalSteps)
    ? `Step ${j.state.step}/${j.state.totalSteps}`
    : 'Sampling';
  const pillText = `实时预览 · ${stepPart}${p.seq ? ` · 帧 #${p.seq}` : ''}`;
  const syncPill = () => {
    const pill = stage.querySelector('.live-pill');
    if (pill) pill.textContent = pillText;
  };

  if (p.dataUrl) {
    let img = stage.querySelector('img.live-img');
    if (!img) {
      stage.innerHTML = `<span class="live-pill">${esc(pillText)}</span><img class="live-img" alt="实时生成预览">`;
      img = stage.querySelector('img.live-img');
    } else syncPill();
    img.src = p.dataUrl;
    return;
  }

  if (p.kittyRgb && p.kittyRgb.base64 && p.kittyRgb.width && p.kittyRgb.height) {
    const { format, width: w, height: h, base64 } = p.kittyRgb;
    const bin = atob(base64);
    const bpp = format === 32 ? 4 : 3;
    if (bin.length >= w * h * bpp) {
      let cvs = stage.querySelector('canvas.live-cvs');
      if (!cvs) {
        stage.innerHTML = `<span class="live-pill">${esc(pillText)}</span><canvas class="live-cvs"></canvas>`;
        cvs = stage.querySelector('canvas.live-cvs');
      } else syncPill();
      if (cvs.width !== w || cvs.height !== h) { cvs.width = w; cvs.height = h; }
      const ctx = cvs.getContext('2d');
      const imgData = ctx.createImageData(w, h);
      const d = imgData.data;
      for (let i = 0, j = 0; i < d.length; i += 4, j += bpp) {
        d[i] = bin.charCodeAt(j);
        d[i + 1] = bin.charCodeAt(j + 1);
        d[i + 2] = bin.charCodeAt(j + 2);
        d[i + 3] = bpp === 4 ? bin.charCodeAt(j + 3) : 255;
      }
      ctx.putImageData(imgData, 0, 0);
    }
    return;
  }

  if (Array.isArray(p.ansiLines) && p.ansiLines.length) {
    const rows = p.ansiLines;
    const parsed = rows.map(parseAnsiHalfBlocks).filter((r) => r.length > 0);
    if (!parsed.length) return;
    const cols = Math.max(...parsed.map((r) => r.length), 1);
    const h = parsed.length * 2;
    let cvs = stage.querySelector('canvas.live-cvs');
    if (!cvs) {
      stage.innerHTML = `<span class="live-pill">${esc(pillText)}</span><canvas class="live-cvs"></canvas>`;
      cvs = stage.querySelector('canvas.live-cvs');
    } else syncPill();
    if (cvs.width !== cols || cvs.height !== h) { cvs.width = cols; cvs.height = h; }
    const ctx = cvs.getContext('2d');
    const imgData = ctx.createImageData(cols, h);
    const d = imgData.data;
    for (let y = 0; y < parsed.length; y++) {
      const row = parsed[y];
      for (let x = 0; x < row.length; x++) {
        const c = row[x];
        const iTop = ((y * 2) * cols + x) * 4;
        const iBot = ((y * 2 + 1) * cols + x) * 4;
        d[iTop] = c.top[0]; d[iTop + 1] = c.top[1]; d[iTop + 2] = c.top[2]; d[iTop + 3] = 255;
        d[iBot] = c.bot[0]; d[iBot + 1] = c.bot[1]; d[iBot + 2] = c.bot[2]; d[iBot + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }
}

function parseAnsiHalfBlocks(line) {
  const cells = [];
  let fg = [220, 220, 220];
  let bg = [8, 10, 14];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\x1b' && line[i + 1] === '[') {
      let end = i + 2;
      while (end < line.length && !/[A-Za-z@]/.test(line[end])) end++;
      if (line[end] === 'm') {
        const codes = line.slice(i + 2, end).split(';').map(Number);
        for (let k = 0; k < codes.length; k++) {
          if (codes[k] === 0) { fg = [220, 220, 220]; bg = [8, 10, 14]; }
          else if (codes[k] === 38 && codes[k + 1] === 2) { fg = [codes[k + 2] || 0, codes[k + 3] || 0, codes[k + 4] || 0]; k += 4; }
          else if (codes[k] === 48 && codes[k + 1] === 2) { bg = [codes[k + 2] || 0, codes[k + 3] || 0, codes[k + 4] || 0]; k += 4; }
        }
      }
      i = end + 1;
      continue;
    }
    const ch = line[i++];
    if (ch === '\r' || ch === '\n') continue;
    if (ch === '▀') cells.push({ top: fg, bot: bg });
    else if (ch === '▄') cells.push({ top: bg, bot: fg });
    else if (cells.length) break;
  }
  return cells;
}

// ─────────────────────────────────────────────────────────
// 任务详情弹层
// ─────────────────────────────────────────────────────────
let modalJobId = null;

async function openJobModal(id) {
  modalJobId = id;
  $('#jobModal').classList.remove('hidden');
  try {
    const r = await api('/api/jobs/' + id);
    S.jobs.set(id, r.job);
    fillModal(r.job, r.logs);
    if (r.job.status === 'running') attachStream(id);
  } catch (e) {
    toast('无法加载任务：' + e.message, 'err');
  }
}

function fillModal(j, logs) {
  $('#modalTitle').textContent = '任务详情 · ' + (j.id || '').slice(-8);
  const st = j.state || {};
  const rows = [
    ['状态', { queued: '排队中', running: '生成中', done: '完成', failed: '失败', cancelled: '已取消' }[j.status] || j.status],
    ['创建', fmtTime(j.createdAt)],
    ['用时', fmtSec(j.elapsedSec)],
    ['命令', j.cmd],
  ];
  if (st.outputPath) rows.push(['输出', st.outputPath]);
  if (st.gpu && st.gpu.name) rows.push(['GPU', `${st.gpu.name} (${st.gpu.arch})`]);
  if (st.weights && st.weights.name) rows.push(['权重', `${st.weights.name} · ${st.weights.gb} GB`]);
  if (st.attention) rows.push(['注意力', st.attention + (st.sparkFallback ? `（回退：${st.sparkFallback}）` : '')]);
  if (st.peakMib) rows.push(['显存峰值', (st.peakMib / 1024).toFixed(2) + ' GB']);
  if (st.schedule) rows.push(['调度', `${st.schedule.source} · ${st.schedule.steps} 步 · shift ${st.schedule.shift}`]);
  if (st.error) rows.push(['错误', st.error]);

  $('#modalKv').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  setLiveProgress(j);

  const stages = st.stages || {};
  const names = { prompt: '提示词编码', encode: '编码', sample: 'DiT 采样', decode: 'VAE 解码', keyframe: '关键帧', guide: '参考视频', sound: '音频' };
  const entries = Object.entries(stages).filter(([, v]) => v > 0);
  const total = entries.reduce((a, [, v]) => a + v, 0) || 1;
  $('#modalStages').innerHTML = entries.length ? entries.map(([k, v]) => `
    <div class="stage-bar">
      <span class="n">${esc(names[k] || k)}</span>
      <div class="bar"><i style="width:${Math.max(2, (v / total) * 100)}%"></i></div>
      <span class="t">${(v / 1000).toFixed(1)} s</span>
    </div>`).join('') : '';

  if (logs) {
    const pre = $('#modalLog');
    pre.innerHTML = '';
    for (const e of logs) appendLog(e, true);
    pre.scrollTop = pre.scrollHeight;
  }

  $('#modalCancel').classList.toggle('hidden', !(j.status === 'running' || j.status === 'queued'));
  $('#modalDelete').classList.toggle('hidden', j.status === 'running' || j.status === 'queued');
}

function setLiveProgress(j) {
  const phaseName = {
    queued: '排队中', starting: '加载模型', prompt: '编码提示词', encode: '编码提示词',
    sampling: 'DiT 采样', decode: 'VAE 解码', done: '已完成', failed: '失败', cancelled: '已取消',
  };
  const pct = j.status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(j.progress || 0)));
  $('#modalPhase').textContent = phaseName[j.phase] || j.phase || '准备中';
  $('#modalPct').textContent = pct + '%';
  const bar = $('#modalBar');
  bar.style.width = pct + '%';
  bar.parentElement.classList.toggle('done', j.status === 'done');
  bar.parentElement.classList.toggle('failed', j.status === 'failed');
}

function appendLogTo(pre, entry, noScroll) {
  if (!pre) return;
  const nearBottom = (pre.scrollHeight - pre.scrollTop - pre.clientHeight) < 48;
  const div = document.createElement('div');
  div.className = 'l-' + (entry.level || 'info');
  div.textContent = entry.text;
  pre.appendChild(div);
  if (!noScroll && nearBottom) pre.scrollTop = pre.scrollHeight;
  while (pre.childElementCount > 1500) pre.removeChild(pre.firstChild);
}

function appendLog(entry, noScroll) {
  const pre = $('#modalLog');
  const div = document.createElement('div');
  div.className = 'l-' + (entry.level || 'info');
  div.textContent = entry.text;
  pre.appendChild(div);
  if ($('#logAutoScroll').checked && !noScroll) pre.scrollTop = pre.scrollHeight;
  while (pre.childElementCount > 3000) pre.removeChild(pre.firstChild);
}

function closeModal() {
  $('#jobModal').classList.add('hidden');
  modalJobId = null;
}

let deleteJobId = null;
function openDeleteJobModal(id) {
  const j = S.jobs.get(id);
  if (!j) return;
  if (j.status === 'running' || j.status === 'queued') {
    toast('运行中或排队中的任务无法删除', 'err');
    return;
  }
  deleteJobId = id;
  const label = `${(j.id || '').slice(-6)}${j.prompt ? ' · ' + j.prompt.slice(0, 32) : ''}`;
  const hasOutput = Boolean(j.outputPath);
  $('#delJobDesc').textContent = hasOutput
    ? `确定删除任务「${label}」吗？请选择仅删除历史记录，或将输出文件一并删除。`
    : `确定删除任务「${label}」的历史记录吗？（该任务暂无关联的输出文件）`;
  const fileEl = $('#delJobFile');
  fileEl.textContent = hasOutput ? `输出文件：${j.outputPath}` : '';
  fileEl.classList.toggle('hidden', !hasOutput);
  $('#btnDelWithFile').classList.toggle('hidden', !hasOutput);
  $('#btnDelRecordOnly').disabled = false;
  $('#btnDelWithFile').disabled = false;
  $('#deleteJobModal').classList.remove('hidden');
}

function closeDeleteJobModal() {
  $('#deleteJobModal').classList.add('hidden');
  deleteJobId = null;
}

async function confirmDeleteJob(deleteFiles) {
  const id = deleteJobId;
  if (!id) return;
  $('#btnDelRecordOnly').disabled = true;
  $('#btnDelWithFile').disabled = true;
  try {
    const res = await api('/api/jobs/' + encodeURIComponent(id) + (deleteFiles ? '?deleteFiles=1' : ''), { method: 'DELETE' });
    S.jobs.delete(id);
    S.compareIds = S.compareIds.filter((x) => x !== id);
    if (S.monitorJobId === id) { S.monitorJobId = null; S.heroUrl = null; }
    if (modalJobId === id) closeModal();
    closeDeleteJobModal();
    renderJobs();
    renderMonitor();
    if (deleteFiles) loadOutputs();
    if (deleteFiles) {
      if (res.fileErrors && res.fileErrors.length) {
        toast('记录已删除，但输出文件未删除：' + res.fileErrors[0], 'err');
      } else if (res.deletedFiles && res.deletedFiles.length) {
        toast('记录及输出文件已删除', 'ok');
      } else {
        toast('记录已删除（输出文件已不存在）');
      }
    } else {
      toast('历史记录已删除');
    }
  } catch (e) {
    $('#btnDelRecordOnly').disabled = false;
    $('#btnDelWithFile').disabled = false;
    toast('删除失败：' + e.message, 'err');
  }
}

function renderQueueModal() {
  const body = $('#queueModalBody');
  const clearBtn = $('#btnClearQueue');
  if (!body) return;
  const all = Array.from(S.jobs.values());
  const running = all.filter((j) => j.status === 'running').sort((a, b) => a.createdAt - b.createdAt);
  const queued = all.filter((j) => j.status === 'queued').sort((a, b) => a.createdAt - b.createdAt);
  const items = [...running, ...queued];
  if (clearBtn) clearBtn.disabled = queued.length === 0;
  $('#queueModalTitle').textContent = `任务队列管理 (${running.length} 执行中 · ${queued.length} 排队)`;
  if (!items.length) {
    body.innerHTML = '<div class="empty"><p>当前没有执行中或排队的任务</p><span>提交新任务后可在此查看或取消排队</span></div>';
    return;
  }
  const scnName = (id) => (S.schema?.scenarios?.find((x) => x.id === id)?.label) || id;
  let qIdx = 0;
  body.innerHTML = '<div class="queue-list">' + items.map((j) => {
    const isRun = j.status === 'running';
    const tag = isRun ? '执行中' : `排队 #${++qIdx}`;
    const kind = j.kind || 'render';
    const title = kind === 'refmod' ? 'RefMod 烘焙' : kind === 'quantize' ? '模型量化' : scnName(j.scenario);
    const f = j.form || {};
    const meta = [f.size, f.frames ? `${f.frames} 帧` : '', (f.checkpoint || '').replace(/\.safetensors$/, ''), j.prompt || ''].filter(Boolean).join(' · ');
    return `
      <div class="queue-item ${isRun ? 'running' : 'queued'}">
        <div class="queue-item-main">
          <div class="queue-item-head">
            <span class="queue-tag ${isRun ? 'running' : 'queued'}">${tag}</span>
            <span>${esc(title)} · ${esc(j.id.slice(-6))}</span>
          </div>
          <div class="queue-item-meta">${esc(meta || fmtTime(j.createdAt))}</div>
        </div>
        <div class="queue-item-actions">
          <button type="button" class="btn ghost sm" data-qwatch="${esc(j.id)}">监控</button>
          <button type="button" class="btn ghost sm" data-qdetail="${esc(j.id)}">详情</button>
          <button type="button" class="btn danger sm" data-qcancel="${esc(j.id)}">取消</button>
        </div>
      </div>`;
  }).join('') + '</div>';
}

async function openQueueModal() {
  renderQueueModal();
  $('#queueModal').classList.remove('hidden');
  await loadJobs();
}

async function clearQueuedJobs() {
  const queued = Array.from(S.jobs.values()).filter((j) => j.status === 'queued');
  if (!queued.length) return;
  const results = await Promise.all(queued.map((j) => api(`/api/jobs/${j.id}/cancel`, { method: 'POST' }).catch(() => null)));
  const okCount = results.filter((r) => r && r.ok).length;
  await loadJobs();
  toast(okCount ? `已取消 ${okCount} 个排队任务` : '没有可取消的排队任务', okCount ? 'ok' : 'err');
}

// ─────────────────────────────────────────────────────────
// 上传 / 成片 / 状态
// ─────────────────────────────────────────────────────────
function pickFiles(asRef) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept = 'image/*,video/*,audio/*';
  inp.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none;';
  document.body.appendChild(inp);
  inp.onchange = async () => {
    try {
      if (inp.files && inp.files.length) await uploadFiles(inp.files, asRef);
    } finally {
      inp.remove();
    }
  };
  inp.addEventListener('cancel', () => inp.remove(), { once: true });
  inp.click();
}

async function uploadFiles(fileList, asRef) {
  const fd = new FormData();
  for (const f of fileList) fd.append('file', f, f.name);
  try {
    const r = await api('/api/upload', { method: 'POST', body: fd });
    for (const f of r.files) {
      S.uploads.unshift(f);
      if (asRef) S.refs.push({ path: f.path, name: f.name, kind: f.kind, size: '', window: '' });
    }
    renderUploads();
    if (asRef) { renderForm(); schedulePreview(); }
    toast(`已上传 ${r.files.length} 个文件`, 'ok');
  } catch (e) {
    toast('上传失败：' + e.message, 'err');
  }
}

async function loadUploads() {
  try {
    const r = await api('/api/uploads');
    S.uploads = r.files;
    renderUploads();
  } catch (e) { /* 忽略 */ }
}

function renderUploads() {
  $('#uploadsEmpty').classList.toggle('hidden', S.uploads.length > 0);
  $('#uploadsCount').textContent = S.uploads.length + ' 个文件';
  $('#cntUploads').textContent = S.uploads.length;
  $('#uploadList').innerHTML = S.uploads.map((f, i) => {
    const thumb = f.kind === 'image' ? `<img src="/uploads/${encodeURIComponent(f.stored || f.name)}" alt="">`
      : f.kind === 'video' ? `<video src="/uploads/${encodeURIComponent(f.stored || f.name)}" muted preload="metadata"></video>`
      : `<div class="ph">${esc(f.kind === 'audio' ? '音频' : '文件')}</div>`;
    return `
      <div class="up-row">
        <div class="up-thumb">${thumb}</div>
        <div>
          <div class="up-name" title="${esc(f.path)}">${esc(f.name)}</div>
          <div class="up-sub">${esc(f.kind)} · ${fmtBytes(f.size)}</div>
        </div>
        <div class="up-acts">
          <button class="btn ghost sm" data-addref="${i}">用作参考</button>
          <button class="btn ghost icon sm danger" data-delupload="${i}" title="删除">×</button>
        </div>
      </div>`;
  }).join('');
}

async function loadOutputs(silent) {
  try {
    const r = await api('/api/outputs');
    S.outputs = r.files;
    renderGallery();
    // 监控台空闲且尚未展示媒体时，默认展示最新一条成片（生成/排队中不覆盖实时预览）
    const curJob = S.monitorJobId ? S.jobs.get(S.monitorJobId) : null;
    const isBusy = curJob && (curJob.status === 'running' || curJob.status === 'queued');
    if (!S.heroUrl && !S.livePreview && !isBusy && S.outputs.length && (!curJob || !curJob.outputUrl)) {
      const f = S.outputs[0];
      S.heroUrl = f.url;
      $('#heroStage').innerHTML = f.kind === 'video'
        ? `<video src="${esc(f.url)}" controls preload="metadata" playsinline></video>`
        : `<img src="${esc(f.url)}" alt="${esc(f.name)}">`;
    }
  } catch (e) { if (!silent) toast('读取成片失败：' + e.message, 'err'); }
}

function renderGallery() {
  $('#galleryEmpty').classList.toggle('hidden', S.outputs.length > 0);
  $('#galleryCount').textContent = S.outputs.length + ' 个文件';
  $('#cntGallery').textContent = S.outputs.length;
  $('#galleryPath').textContent = S.schema ? S.schema.config.outputDir : '';
  $('#gallery').innerHTML = S.outputs.map((f, i) => {
    const media = f.kind === 'video'
      ? `<video src="${esc(f.url)}" muted preload="metadata" playsinline></video>`
      : `<img src="${esc(f.url)}" alt="${esc(f.name)}" loading="lazy">`;
    return `<div class="thumb" data-out="${i}">${media}<span class="tag">${esc(f.kind === 'video' ? '视频' : '图片')}</span></div>`;
  }).join('');
}

function openPreview(idx) {
  const f = S.outputs[idx];
  if (!f) return;
  S.previewFile = f;
  $('#previewTitle').textContent = f.name;
  $('#previewBody').innerHTML = f.kind === 'video'
    ? `<video src="${esc(f.url)}" controls preload="metadata" playsinline></video>`
    : `<img src="${esc(f.url)}" alt="${esc(f.name)}">`;
  $('#previewDownload').href = f.url + '?download=1';
  $('#previewReuse').classList.toggle('hidden', f.kind !== 'video' && f.kind !== 'image');
  $('#previewModal').classList.remove('hidden');
}

function syncEngineUI(resident) {
  const sel = $('#f_engineMode');
  if (sel) sel.value = S.engineMode || 'hud';
  const r = resident || (S.status && S.status.resident) || { state: 'stopped' };
  const isResidentMode = S.engineMode === 'resident';
  const isAlive = r.state !== 'stopped' && r.state !== 'error';
  const btnStart = $('#btnStartResident');
  if (btnStart) btnStart.classList.toggle('hidden', !(isResidentMode && !isAlive));
  const btnFree = $('#btnFreeResident');
  if (btnFree) {
    btnFree.classList.toggle('hidden', !isAlive);
    btnFree.disabled = r.state !== 'ready';
  }
  const btnStop = $('#btnReleaseResident');
  if (btnStop) {
    btnStop.classList.toggle('hidden', !isAlive);
    btnStop.disabled = !isAlive;
  }
  const desc = $('#engineDesc');
  if (!desc) return;
  if (S.engineMode === 'resident') {
    const vramInfo = r.vramFreeMb != null && r.vramTotalMb != null
      ? ` · 空闲显存 ${r.vramFreeMb}/${r.vramTotalMb} MB`
      : '';
    const stText = r.state === 'ready' ? `已常驻 (${(r.checkpoint || '默认').replace(/\.safetensors$/, '')})${vramInfo}`
      : r.state === 'starting' ? '正在加载常驻模型…'
      : r.state === 'error' ? `启动异常：${r.error || '未知错误'}`
      : '未启动（生成时自动常驻）';
    desc.textContent = `使用 tela serve /v1/* 常驻推理，避免重复加载权重。当前状态：${stText}`;
  } else if (S.engineMode === 'cold') {
    desc.textContent = '关闭 HUD，输出纯结构化日志（--preview off）。每次生成启动独立进程。';
  } else {
    desc.textContent = '显示 Tela 采样进度、显存和预览图（--preview on）。每次生成启动独立进程。';
  }
}

async function refreshStatus(force) {
  try {
    const r = await api('/api/status' + (force ? '?force=1' : ''));
    const prevNull = !S.status;
    S.status = r;
    if (!r.ok) {
      $('#chipGpu').className = 'chip bad';
      $('#chipGpu .v').textContent = r.error || '不可用';
      return;
    }
    const d = r.data;
    const gpu = d.gpu || {};
    const host = d.host || {};
    const vram = d.vram || {};
    const ram = d.ram || {};
    const ver = d.version || (d.build && d.build.version) || '';
    const arch = gpu.arch || (gpu.cc ? `sm_${gpu.cc}` : '?');
    const vramFree = gpu.vram_free_mb ?? vram.free_mib;
    const vramTotal = gpu.vram_total_mb ?? vram.total_mib;
    const ramAvail = host.ram_avail_mb ?? ram.avail_mib;
    const ramTotal = host.ram_total_mb ?? ram.total_mib;

    $('#buildInfo').textContent = `tela ${ver} · ${d.models.checkpoints.length} 模型 · ${d.models.loras.length} LoRA`;
    $('#chipGpu').className = 'chip ok';
    $('#chipGpu .v').textContent = `${gpu.name || 'GPU'} (${arch})`;
    $('#chipVram .v').textContent = vramFree != null ? `${(vramFree / 1024).toFixed(1)}/${(vramTotal / 1024).toFixed(0)}G` : '—';
    $('#chipRam .v').textContent = ramAvail != null ? `${(ramAvail / 1024).toFixed(0)}/${(ramTotal / 1024).toFixed(0)}G` : '—';

    const teChanged = autoSelectTextEncoder();
    if (prevNull || teChanged || force) renderForm();
    if (teChanged) schedulePreview();
    syncEngineUI(r.resident);
    const rmCount = (r.assets && Array.isArray(r.assets.refmods)) ? r.assets.refmods.length : 0;
    const cntRm = $('#cntRefmods');
    if (cntRm) cntRm.textContent = rmCount;
    if (window.TelaTools && window.TelaTools.onStatus) window.TelaTools.onStatus(r);
    if (force) toast('模型与状态已刷新', 'ok');
  } catch (e) {
    $('#chipGpu').className = 'chip bad';
    $('#chipGpu .v').textContent = '连接失败';
  }
}

function switchTab(name) {
  $$('.vtab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.mon-body').forEach((b) => b.classList.toggle('hidden', b.id !== 'tab-' + name));
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  if (window.TelaTools && window.TelaTools.onTab) window.TelaTools.onTab(name);
}

function bindGlobal() {
  $$('.vtab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  const hashMap = { monitor: 'monitor', outputs: 'gallery', gallery: 'gallery', uploads: 'uploads', refmod: 'refmod', quantize: 'quantize' };
  const h = hashMap[location.hash.replace('#', '')];
  if (h) switchTab(h);

  $('#btnSubmit').addEventListener('click', submitJob);
  $('#f_engineMode').addEventListener('change', (e) => {
    S.engineMode = e.target.value;
    syncEngineUI();
    schedulePreview();
  });
  let residentPollTimer = null;
  const pollResidentUntilSettled = () => {
    if (residentPollTimer) clearInterval(residentPollTimer);
    residentPollTimer = setInterval(async () => {
      try {
        const res = await api('/api/resident');
        if (S.status) S.status.resident = res.resident;
        syncEngineUI(res.resident);
        if (res.resident.state !== 'starting') {
          clearInterval(residentPollTimer);
          residentPollTimer = null;
          if (res.resident.state === 'ready') toast('常驻服务已就绪', 'ok');
          else if (res.resident.state === 'error') toast('常驻服务启动失败：' + (res.resident.error || '未知错误'), 'err');
        }
      } catch (_) {
        clearInterval(residentPollTimer);
        residentPollTimer = null;
      }
    }, 1000);
  };
  $('#btnStartResident').addEventListener('click', async () => {
    try {
      const r = await api('/api/resident/start', {
        method: 'POST',
        body: JSON.stringify({
          checkpoint: S.form.checkpoint || '',
          textEncoder: S.form.textEncoder || '',
          vramBudget: S.form.vramBudget || '',
          preloadCodecs: S.form.preloadCodecs || '',
        }),
      });
      if (S.status) S.status.resident = r.resident;
      syncEngineUI(r.resident);
      toast('正在启动常驻服务…');
      if (r.resident.state === 'starting') pollResidentUntilSettled();
    } catch (e) { toast('启动常驻失败：' + e.message, 'err'); }
  });
  $('#btnFreeResident').addEventListener('click', async () => {
    try {
      const r = await api('/api/resident/free', { method: 'POST' });
      if (S.status) S.status.resident = r.resident;
      syncEngineUI(r.resident);
      const freeMb = r.free && r.free.vram_free_mb != null ? `，可用显存 ${r.free.vram_free_mb} MB` : '';
      toast('显存已热卸载' + freeMb, 'ok');
    } catch (e) { toast('释放显存失败：' + e.message, 'err'); }
  });
  $('#btnReleaseResident').addEventListener('click', async () => {
    try {
      const r = await api('/api/resident/stop', { method: 'POST' });
      if (S.status) S.status.resident = r.resident;
      syncEngineUI(r.resident);
      toast('已停止常驻服务进程', 'ok');
    } catch (e) { toast('停止进程失败：' + e.message, 'err'); }
  });
  $('#chipQueue').addEventListener('click', openQueueModal);
  $('#btnClearQueue').addEventListener('click', clearQueuedJobs);
  $('#queueModalBody').addEventListener('click', async (e) => {
    const watchBtn = e.target.closest('[data-qwatch]');
    if (watchBtn) {
      const id = watchBtn.dataset.qwatch;
      S.monitorJobId = id;
      attachStream(id);
      renderMonitor();
      renderJobs();
      switchTab('monitor');
      $('#queueModal').classList.add('hidden');
      return;
    }
    const detailBtn = e.target.closest('[data-qdetail]');
    if (detailBtn) {
      openModal(detailBtn.dataset.qdetail);
      return;
    }
    const cancelBtn = e.target.closest('[data-qcancel]');
    if (cancelBtn) {
      const id = cancelBtn.dataset.qcancel;
      try {
        await api(`/api/jobs/${id}/cancel`, { method: 'POST' });
        await loadJobs(true);
        toast('任务已取消', 'ok');
      } catch (err) { toast('取消失败：' + err.message, 'err'); }
    }
  });
  $('#btnRefresh').addEventListener('click', () => refreshStatus(true));
  $('#btnRefreshModels').addEventListener('click', () => refreshStatus(true));
  $('#btnRefreshGallery').addEventListener('click', () => loadOutputs());

  $('#btnToggleCmd').addEventListener('click', () => {
    const pre = $('#cmdPreview');
    const hidden = pre.classList.toggle('hidden');
    $('#btnToggleCmd').textContent = hidden ? '命令预览' : '收起命令';
  });

  $('#btnCopyCmd').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#cmdPreview').textContent); toast('命令已复制', 'ok'); }
    catch (e) { toast('复制失败', 'err'); }
  });

  $('#btnReset').addEventListener('click', () => {
    S.refs = [];
    S.refmods = [];
    S.form = {};
    S.targetDur = undefined;
    S.openGroups = {};
    S.manualWindow = false;
    S.scheduleMode = '';
    localStorage.removeItem(DRAFT_KEY);
    fetch('/api/draft', { method: 'DELETE' }).catch(() => {});
    applyScenario(S.scenario, true);
    toast('参数已重置为场景默认值');
  });

  // 监控台底部按钮
  $('#monReuse').addEventListener('click', () => reuseJob(S.jobs.get(S.monitorJobId), false));
  $('#monRerun').addEventListener('click', () => reuseJob(S.jobs.get(S.monitorJobId), true));
  $('#monLogs').addEventListener('click', () => { if (S.monitorJobId) openJobModal(S.monitorJobId); });
  $('#monCancel').addEventListener('click', async () => {
    if (!S.monitorJobId) return;
    try { await api(`/api/jobs/${S.monitorJobId}/cancel`, { method: 'POST' }); toast('已请求取消'); }
    catch (e) { toast('取消失败：' + e.message, 'err'); }
  });

  $('#btnClearCompare').addEventListener('click', () => {
    S.compareIds = [];
    renderJobs();
  });

  // 历史任务列表
  $('#jobList').addEventListener('click', (e) => {
    const cmp = e.target.closest('[data-cmp]');
    if (cmp) {
      e.stopPropagation();
      const id = cmp.dataset.cmp;
      if (cmp.checked) {
        if (S.compareIds.length >= 2) S.compareIds.shift();
        S.compareIds.push(id);
      } else {
        S.compareIds = S.compareIds.filter((x) => x !== id);
      }
      renderJobs();
      return;
    }
    const ru = e.target.closest('[data-jobreuse]');
    if (ru) return reuseJob(S.jobs.get(ru.dataset.jobreuse), false);
    const rr = e.target.closest('[data-jobrerun]');
    if (rr) return reuseJob(S.jobs.get(rr.dataset.jobrerun), true);
    const lg = e.target.closest('[data-joblog]');
    if (lg) return openJobModal(lg.dataset.joblog);
    const del = e.target.closest('[data-jobdel]');
    if (del) {
      e.stopPropagation();
      return openDeleteJobModal(del.dataset.jobdel);
    }

    const el = e.target.closest('tr[data-job]');
    if (el) {
      S.monitorJobId = el.dataset.job;
      S.heroUrl = null;
      S.inlineLogJobId = null;
      renderJobs();
      renderMonitor();
      switchTab('monitor');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  $('#gallery').addEventListener('click', (e) => {
    const el = e.target.closest('.thumb');
    if (el) openPreview(Number(el.dataset.out));
  });

  $('#uploadList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-delupload]');
    if (del) {
      const idx = Number(del.dataset.delupload);
      const f = S.uploads[idx];
      if (!f) return;
      try {
        await api('/api/uploads/' + encodeURIComponent(f.stored || f.name), { method: 'DELETE' });
        S.uploads.splice(idx, 1);
        renderUploads();
        toast('素材已删除');
      } catch (err) { toast('删除失败：' + err.message, 'err'); }
      return;
    }
    const b = e.target.closest('[data-addref]');
    if (!b) return;
    const f = S.uploads[Number(b.dataset.addref)];
    if (!f) return;
    S.refs.push({ path: f.path, name: f.name, kind: f.kind, size: '', window: '' });
    renderForm(); schedulePreview();
    toast('已加入参考素材', 'ok');
  });

  // 弹层与快捷键
  document.addEventListener('click', (e) => {
    if (e.target.dataset && e.target.dataset.closeDel !== undefined) {
      closeDeleteJobModal();
      return;
    }
    if (e.target.dataset && e.target.dataset.close !== undefined) {
      closeModal();
      $('#previewModal').classList.add('hidden');
      $('#previewBody').innerHTML = '';
      $('#queueModal').classList.add('hidden');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#deleteJobModal').classList.contains('hidden')) {
        closeDeleteJobModal();
        return;
      }
      closeModal();
      $('#previewModal').classList.add('hidden');
      $('#previewBody').innerHTML = '';
      $('#queueModal').classList.add('hidden');
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (!$('#btnSubmit').disabled) { e.preventDefault(); submitJob(); }
    }
  });

  // 全局拖放上传
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      dragDepth++;
      $('#globalDrop').classList.remove('hidden');
    }
  });
  document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('#globalDrop').classList.add('hidden');
  });
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', async (e) => {
    dragDepth = 0;
    $('#globalDrop').classList.add('hidden');
    if (e.target.closest && e.target.closest('#refDrop')) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      await uploadFiles(e.dataTransfer.files, true);
    }
  });

  // 弹层操作
  $('#modalReuse').addEventListener('click', () => { const j = S.jobs.get(modalJobId); closeModal(); reuseJob(j, false); });
  $('#modalRerun').addEventListener('click', () => { const j = S.jobs.get(modalJobId); closeModal(); reuseJob(j, true); });
  $('#modalCancel').addEventListener('click', async () => {
    if (!modalJobId) return;
    try { await api(`/api/jobs/${modalJobId}/cancel`, { method: 'POST' }); toast('已请求取消'); }
    catch (e) { toast('取消失败：' + e.message, 'err'); }
  });
  $('#modalDelete').addEventListener('click', () => {
    if (modalJobId) openDeleteJobModal(modalJobId);
  });
  $('#btnDelRecordOnly').addEventListener('click', () => confirmDeleteJob(false));
  $('#btnDelWithFile').addEventListener('click', () => confirmDeleteJob(true));
  $('#modalCopy').addEventListener('click', async () => {
    const j = S.jobs.get(modalJobId);
    if (!j) return;
    try { await navigator.clipboard.writeText(j.cmd); toast('命令已复制', 'ok'); }
    catch (e) { toast('复制失败', 'err'); }
  });

  $('#previewDelete').addEventListener('click', async () => {
    const f = S.previewFile;
    if (!f) return;
    try {
      await api('/api/outputs/' + encodeURIComponent(f.name), { method: 'DELETE' });
      $('#previewModal').classList.add('hidden');
      $('#previewBody').innerHTML = '';
      loadOutputs();
      toast('文件已删除');
    } catch (e) { toast('删除失败：' + e.message, 'err'); }
  });
  $('#previewReuse').addEventListener('click', () => {
    const f = S.previewFile;
    if (!f) return;
    const full = (S.schema.config.outputDir.replace(/\\/g, '/').replace(/\/$/, '')) + '/' + f.name;
    S.form.input = full;
    applyScenario('upscale', false);
    S.form.input = full;
    const el = $('#f_input');
    if (el) el.value = full;
    $('#previewModal').classList.add('hidden');
    $('#previewBody').innerHTML = '';
    schedulePreview();
    toast('已设为超分输入');
  });

  $('#tab-uploads').querySelector('label.btn').addEventListener('click', (e) => {
    e.preventDefault();
    pickFiles(false);
  });
}

window.TelaStudio = {
  S,
  $,
  $$,
  esc,
  fmtBytes,
  toast,
  api,
  renderForm,
  schedulePreview,
  updatePreview,
  submitJob,
  switchTab,
  attachStream,
  renderJobs,
  renderMonitor,
  refreshStatus,
};

document.addEventListener('DOMContentLoaded', init);
