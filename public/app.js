'use strict';
/* tela 控制台前端 · Studio 双栏工作台 */

const S = {
  schema: null,
  form: {},
  refs: [],
  refLibFilter: 'all',
  refLibQuery: '',
  refmods: [],
  extends: [],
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
  globalEs: null,
  outputs: [],
  uploads: [],
  uploadsFilter: 'all',
  uploadsQuery: '',
  previewFile: null,
  previewSource: 'output',
  touched: false,
  heroUrl: null,
  compareIds: [],
  inlineLogJobId: null,
  targetDur: undefined,
  openGroups: {},
  accelMode: 'tela',
  accelProfiles: { tela: null },
  seedMode: 'random',
  templates: [],
  activeTemplateId: null,
  activeTemplateName: '',
  activeRail: null,
};

const TELA_ACCEL_KEYS = [
  'spark', 'sparkTopk', 'sparkWarmup', 'sparkReblockReuse',
  'stepCache', 'stepCacheThresh', 'cudaGraph', 'swigluQuant',
];
const TELA_ACCEL_DEFAULTS = {
  spark: true, sparkTopk: '', sparkWarmup: '', sparkReblockReuse: '',
  stepCache: 'off', stepCacheThresh: '', cudaGraph: 'auto', swigluQuant: true,
};
const NORMAL_ACCEL_OFF = {
  spark: false, sparkTopk: '', sparkWarmup: '', sparkReblockReuse: '',
  stepCache: 'off', stepCacheThresh: '', cudaGraph: 'off', swigluQuant: false,
};

function pickTelaAccel(f) {
  const out = {};
  for (const k of TELA_ACCEL_KEYS) {
    if (f && f[k] !== undefined) out[k] = f[k];
  }
  return out;
}

function pickSamplingState() {
  return {
    scheduleMode: S.scheduleMode || '',
    steps: S.form.steps ?? '',
    knots: S.form.knots ?? '',
    sampler: S.form.sampler ?? '',
    dwdAdapter: S.form.dwdAdapter ?? '',
    cfg: S.form.cfg ?? '',
    shift: S.form.shift ?? '',
  };
}

function applySamplingState(st) {
  if (!st) return;
  S.scheduleMode = st.scheduleMode || '';
  for (const k of ['steps', 'knots', 'sampler', 'dwdAdapter', 'cfg', 'shift']) {
    if (st[k] !== undefined) S.form[k] = st[k];
  }
}

function inferAccelMode(f) {
  if (!f) return 'tela';
  if (f.spark || (f.stepCache && f.stepCache !== 'off') || (f.cudaGraph && f.cudaGraph !== 'off') || f.swigluQuant) {
    return 'tela';
  }
  return 'normal';
}

function switchAccelMode(mode) {
  if ((mode !== 'tela' && mode !== 'normal') || S.accelMode === mode) return;
  if (S.accelMode === 'tela') {
    S.accelProfiles.tela = pickTelaAccel(S.form);
    S.accelProfiles.telaSampling = pickSamplingState();
    Object.assign(S.form, NORMAL_ACCEL_OFF);
    if (S.accelProfiles.normalSampling) {
      applySamplingState(S.accelProfiles.normalSampling);
    } else if (S.scheduleMode === 'builtin' || S.scheduleMode === 'fl2va25') {
      S.scheduleMode = '';
      S.form.steps = '';
      S.form.knots = '';
    }
  } else {
    S.accelProfiles.normalSampling = pickSamplingState();
    Object.assign(S.form, S.accelProfiles.tela ? { ...TELA_ACCEL_DEFAULTS, ...S.accelProfiles.tela } : TELA_ACCEL_DEFAULTS);
    if (S.accelProfiles.telaSampling) {
      applySamplingState(S.accelProfiles.telaSampling);
    }
  }
  S.accelMode = mode;
  renderForm();
  schedulePreview();
}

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
  if (opts && opts.body && Object.prototype.toString.call(opts.body) === '[object Object]') {
    const headers = new Headers(opts.headers || {});
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    opts = { ...opts, headers, body: JSON.stringify(opts.body) };
  }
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
  initRightRail();
  refreshStatus();
  loadOutputs();
  loadUploads();
  loadJobs();
  connectGlobalEvents();
  loadTemplates();

  setInterval(refreshStatus, 8000);
  setInterval(() => { if (!document.hidden) loadOutputs(true); }, 15000);
  setInterval(() => {
    if (document.hidden) return;
    const hasActive = Array.from(S.jobs.values()).some((j) => j.status === 'running' || j.status === 'queued');
    if (hasActive || !$('#queueModal').classList.contains('hidden')) loadJobs();
  }, 2500);
}

let draftSyncTimer = null;
function buildDraftPayload() {
  const form = { ...S.form };
  delete form._errors;
  delete form.outputPath;
  return {
    savedAt: Date.now(),
    scenario: S.scenario,
    engineMode: S.engineMode,
    scheduleMode: S.scheduleMode,
    manualWindow: !!S.manualWindow,
    targetDur: S.targetDur,
    openGroups: S.openGroups,
    accelMode: S.accelMode,
    accelProfiles: S.accelProfiles,
    seedMode: S.seedMode,
    form,
    refs: S.refs,
    refmods: S.refmods,
    extends: S.extends,
    loras: S.loras,
    shots: S.shots,
    quant: S.quant,
    resCalc: S.resCalc,
    activeTemplateId: S.activeTemplateId || null,
    activeTemplateName: S.activeTemplateName || '',
  };
}

function saveDraft(skipRemote) {
  try {
    const payload = buildDraftPayload();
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

const HW_STICKY_KEYS = ['spillDir', 'ramBudget', 'preloadCodecs', 'gpuLimit', 'refinerResidency', 'device'];

function applySnapshot(d, skipRemoteDraft, opts) {
  if (!d || !d.form) return false;
  const isBuiltin = !!(opts && opts.builtin);
  const keepHw = {};
  for (const k of HW_STICKY_KEYS) {
    if (S.form[k] !== undefined && S.form[k] !== '') keepHw[k] = S.form[k];
  }
  const keepPrompt = d.form.prompt === undefined ? S.form.prompt : undefined;
  const keepNeg = d.form.promptNeg === undefined ? S.form.promptNeg : undefined;
  const isVideoScn = d.scenario !== 'still' && d.scenario !== 'upscale';
  const keepSize = d.form.size === undefined && d.scenario !== 'upscale' ? S.form.size : undefined;
  const keepFrames = d.form.frames === undefined && isVideoScn ? S.form.frames : undefined;
  const keepTargetDur = d.targetDur === undefined && isVideoScn ? S.targetDur : undefined;
  const keepResCalc = d.resCalc === undefined && d.scenario !== 'upscale' ? { ...S.resCalc } : undefined;
  if (d.scenario && S.schema.scenarios.some((s) => s.id === d.scenario) && (isBuiltin || d.scenario !== S.scenario)) {
    applyScenario(d.scenario, true, true);
  }
  if (isBuiltin) {
    S.refs = [];
    S.refmods = [];
    S.extends = [];
    S.quant = {};
    S.manualWindow = false;
  }
  if (d.engineMode) S.engineMode = d.engineMode;
  if (d.scheduleMode != null) S.scheduleMode = d.scheduleMode;
  if (d.manualWindow != null) S.manualWindow = !!d.manualWindow;
  if (d.targetDur !== undefined) S.targetDur = d.targetDur;
  if (d.seedMode === 'random' || d.seedMode === 'fixed' || d.seedMode === 'inc') S.seedMode = d.seedMode;
  if (d.openGroups && typeof d.openGroups === 'object') S.openGroups = d.openGroups;
  if (d.accelProfiles && typeof d.accelProfiles === 'object') {
    S.accelProfiles = {
      tela: d.accelProfiles.tela || null,
      telaSampling: d.accelProfiles.telaSampling || null,
      normalSampling: d.accelProfiles.normalSampling || null,
    };
  }
  syncEngineUI();
  const scnSel = $('#scenarioSelect');
  if (scnSel) scnSel.value = S.scenario;
  S.form = { ...S.form, ...d.form };
  for (const k of HW_STICKY_KEYS) {
    if ((d.form[k] === undefined || d.form[k] === '') && keepHw[k] !== undefined) S.form[k] = keepHw[k];
  }
  if (keepPrompt !== undefined && S.scenario !== 'storyboard') S.form.prompt = keepPrompt;
  if (keepNeg !== undefined) S.form.promptNeg = keepNeg;
  if (keepSize) S.form.size = keepSize;
  if (keepFrames !== undefined) S.form.frames = keepFrames;
  if (keepTargetDur !== undefined) S.targetDur = keepTargetDur;
  if (keepResCalc) S.resCalc = keepResCalc;
  S.accelMode = (d.accelMode === 'normal' || d.accelMode === 'tela') ? d.accelMode : inferAccelMode(S.form);
  if (S.accelMode === 'normal') {
    Object.assign(S.form, NORMAL_ACCEL_OFF);
    if (S.scheduleMode === 'builtin' || S.scheduleMode === 'fl2va25') S.scheduleMode = '';
  }
  if (Array.isArray(d.refs)) {
    S.refs = d.refs.map((r) => ({
      ...r,
      size: typeof r.size === 'number' || /^\d{5,}$/.test(String(r.size || '')) ? '' : (r.size || ''),
    }));
  }
  S.refmods = Array.isArray(d.refmods) ? d.refmods : [];
  S.extends = Array.isArray(d.extends) ? d.extends : [];
  if (Array.isArray(d.loras)) S.loras = d.loras;
  if (Array.isArray(d.shots) && d.shots.length) S.shots = d.shots;
  if (d.quant && typeof d.quant === 'object') S.quant = d.quant;
  if (d.resCalc && typeof d.resCalc === 'object') S.resCalc = { ...S.resCalc, ...d.resCalc };
  if (opts && Object.prototype.hasOwnProperty.call(opts, 'templateId')) {
    S.activeTemplateId = opts.templateId || null;
    S.activeTemplateName = opts.templateName || '';
  } else if (Object.prototype.hasOwnProperty.call(d, 'activeTemplateId')) {
    S.activeTemplateId = d.activeTemplateId || null;
    S.activeTemplateName = d.activeTemplateName || '';
  }
  S.touched = true;
  renderForm();
  syncActiveTplUI();
  saveDraft(!!skipRemoteDraft);
  updatePreview();
  return true;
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
    return applySnapshot(d, true);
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
  { id: 't2v', label: '文生视频' },
  { id: 'keyframe', label: '首尾帧' },
  { id: 'i2v', label: '参考生成' },
];

function renderScenarios() {
  const sel = $('#scenarioSelect');
  if (!sel) return;
  const primaryIds = new Set(SCN_PRIMARY.map((x) => x.id));
  const ordered = [
    ...SCN_PRIMARY.map((p) => {
      const s = S.schema.scenarios.find((x) => x.id === p.id);
      return { id: p.id, label: p.label, desc: s ? s.desc : '' };
    }),
    ...S.schema.scenarios
      .filter((s) => !primaryIds.has(s.id))
      .map((s) => ({ id: s.id, label: s.label, desc: s.desc || '' })),
  ];
  sel.innerHTML = ordered.map((s) =>
    `<option value="${esc(s.id)}" title="${esc(s.desc)}">${esc(s.label)}</option>`
  ).join('');
  sel.value = S.scenario;
  sel.onchange = () => applyScenario(sel.value, false);
}

function autoSelectTextEncoder() {
  const te = (S.status && S.status.data && S.status.data.models && S.status.data.models.text_encoders) || [];
  if (!te.length) return false;
  if (S.form.textEncoder && te.includes(S.form.textEncoder)) return false;
  const std = te.find((n) => /qwen3vl_32b_minimax_h3_int8_convrot/i.test(n));
  if (std) {
    S.form.textEncoder = std;
    return true;
  }
  const alt = te.find((n) => /qwen3vl_32b.*int8/i.test(n)) || te.find((n) => /qwen3vl.*h3/i.test(n));
  if (alt) {
    S.form.textEncoder = alt;
    return true;
  }
  return false;
}

function applyScenario(id, first, skipSave) {
  const scn = S.schema.scenarios.find((s) => s.id === id) || S.schema.scenarios[0];
  const prevScn = S.scenario;
  const keepVideoLayout = !first && prevScn !== 'still' && prevScn !== 'upscale' && scn.id !== 'still' && scn.id !== 'upscale';
  const prev = !first ? {
    prompt: S.form.prompt,
    promptNeg: S.form.promptNeg,
    seed: S.form.seed,
    size: keepVideoLayout ? S.form.size : undefined,
    frames: keepVideoLayout ? S.form.frames : undefined,
    resCalc: keepVideoLayout ? { ...S.resCalc } : undefined,
    targetDur: keepVideoLayout ? S.targetDur : undefined,
    hw: Object.fromEntries(HW_STICKY_KEYS.filter((k) => S.form[k] !== undefined && S.form[k] !== '').map((k) => [k, S.form[k]])),
  } : null;
  S.scenario = scn.id;
  S.scheduleMode = '';
  if (!first) {
    S.activeTemplateId = null;
    S.activeTemplateName = '';
    syncActiveTplUI();
  }
  if (!first && scn.id === 'upscale') S.openGroups.upscale = true;

  const scnSel = $('#scenarioSelect');
  if (scnSel) scnSel.value = scn.id;

  S.form = {};
  for (const [k, def] of Object.entries(S.schema.params)) {
    if (def.default !== undefined) S.form[k] = def.default;
  }
  Object.assign(S.form, scn.defaults || {});
  if (prev) {
    if (prev.prompt && scn.id !== 'storyboard') S.form.prompt = prev.prompt;
    if (prev.promptNeg) S.form.promptNeg = prev.promptNeg;
    if (prev.seed !== undefined && prev.seed !== '') S.form.seed = prev.seed;
    if (prev.size) S.form.size = prev.size;
    if (prev.frames !== undefined) S.form.frames = prev.frames;
    if (prev.hw) Object.assign(S.form, prev.hw);
  }
  if (scn.id === 'storyboard') {
    S.form.prompt = '';
    if (!Array.isArray(S.shots) || !S.shots.length) {
      S.shots = [
        { prompt: '', seconds: '3', frames: '', seed: '', chain: false },
        { prompt: '', seconds: '3', frames: '', seed: '', chain: true },
      ];
    }
    const serveShotsSupported = !!(S.status && S.status.capabilities && S.status.capabilities.serveShots);
    if (!first && S.engineMode === 'resident' && !serveShotsSupported) {
      S.engineMode = 'hud';
      syncEngineUI();
      toast('当前 tela 版本常驻模式不支持多镜头，已自动切换为 HUD 进程', 'info');
    }
  }

  S.loras = (scn.defaults && scn.defaults.loras) ? scn.defaults.loras.map((l) => ({ ...l })) : [];
  if (scn.hide.includes('refs')) { S.refs = []; S.refmods = []; S.extends = []; }

  if (S.status && S.form.checkpoint) {
    const have = (S.status.data.models.checkpoints || []).some((c) => c.name === S.form.checkpoint);
    if (!have) S.form.checkpoint = '';
  }
  autoSelectTextEncoder();

  S.form.outputExt = scn.id === 'still' ? '.png' : '.mp4';
  if (prev && prev.resCalc) {
    S.resCalc = prev.resCalc;
  } else if (first && S.scenario !== 'upscale' && S.scenario !== 'still') {
    S.form.size = computeSize(S.resCalc.ratio, S.resCalc.mp, S.resCalc.align);
  } else if (S.form.size && S.form.size.includes('x')) {
    const [w, h] = S.form.size.split('x').map(Number);
    if (w && h) {
      S.resCalc.ratio = w > h ? '16:9' : w < h ? '9:16' : '1:1';
      S.resCalc.mp = String(Number(((w * h) / 1e6).toFixed(2)));
    }
  }

  if (!first && !keepVideoLayout) S.targetDur = undefined;
  else if (prev && prev.targetDur !== undefined) S.targetDur = prev.targetDur;
  if (S.accelMode === 'normal') Object.assign(S.form, NORMAL_ACCEL_OFF);
  renderForm();
  if (!skipSave) schedulePreview();
}

// ─────────────────────────────────────────────────────────
// 左侧表单渲染（核心参数直达 + 高级参数折叠）
// ─────────────────────────────────────────────────────────
const CORE_KEYS = new Set(['input', 'checkpoint', 'prompt', 'size', 'frames', 'seed', 'audio', 'audioPath']);

function renderForm() {
  const form = $('#paramForm');
  const createForm = $('#createForm');
  const scn = S.schema.scenarios.find((s) => s.id === S.scenario);
  const hidden = new Set(scn ? scn.hide : []);
  const parts = [];
  const createParts = [];

  // 1. 超分输入
  if (S.scenario === 'upscale') {
    createParts.push(renderField('input', S.schema.params.input));
  }

  // 2. 主模型 & 文本编码器
  if (!hidden.has('model')) {
    parts.push(renderField('checkpoint', S.schema.params.checkpoint));
    parts.push(renderField('textEncoder', S.schema.params.textEncoder));
  }

  // 3. 左侧创作面板：参考素材（高频）
  const caps = (S.schema && S.schema.capabilities) || {};
  if (!hidden.has('refs')) {
    createParts.push(renderRefsSection());
  }

  // 4. 右侧创作面板：提示词 或 多镜头分镜编排
  if (S.scenario === 'storyboard') {
    createParts.push(renderShotsInline());
  } else if (!hidden.has('prompt')) {
    if (S.form.shotsPath) {
      createParts.push(`
        <div class="shots-banner">
          <div>
            <b>已挂载多镜头故事板</b>
            <span>${esc(S.form.shotsPath)}</span>
          </div>
          <button type="button" class="btn ghost sm" id="btnClearShotsPath">解除挂载</button>
        </div>`);
    } else {
      createParts.push(renderField('prompt', S.schema.params.prompt));
    }
  }

  // 4.5 右侧创作面板：反向提示词折叠区
  if (!hidden.has('prompt')) {
    const negField = renderField('promptNeg', S.schema.params.promptNeg);
    const hasNeg = !!(S.form.promptNeg && String(S.form.promptNeg).trim());
    createParts.push(`
      <details class="group" ${hasNeg ? 'open' : ''} data-group="prompt_neg">
        <summary>反向提示词 <span>Negative</span></summary>
        <div class="group-body">${negField}</div>
      </details>`);
  }

  // 4.6 左侧创作面板：音频设置（超分模式 relayvsr 不支持 --audio）
  // 音频条件附加项放在主区之外，避免展开时挤压上方正向提示词框高度
  const createExtraParts = [];
  if (S.scenario !== 'upscale') {
    createParts.push(renderField('audio', S.schema.params.audio));
    createExtraParts.push(renderField('audioPath', S.schema.params.audioPath));
    createExtraParts.push(renderField('audioWindow', S.schema.params.audioWindow));
  }

  if (!createParts.length) {
    createParts.push('<div class="create-empty-hint">当前模式无需提示词与参考素材，请在右侧设置参数后点击下方开始生成。</div>');
  }

  // 5. 分辨率与（时长 + 种子）并排
  if (S.scenario !== 'upscale') {
    parts.push(renderResAndDurSection());
  } else {
    parts.push(renderField('seed', S.schema.params.seed));
  }

  // 7. 模型与采样（2 列精度/显存 + 3 列采样器/CFG/Shift）
  let advModelHtml = '';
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
    const advModelKeys = ['preset', 'imageVae', 'dwdAdapter', 'platoKey', 'dial'];
    if (caps.controlnet) advModelKeys.push('controlnet', 'controlVideo');
    const extraModel = !hidden.has('model')
      ? advModelKeys.map((k) => renderField(k, S.schema.params[k])).join('')
      : '';
    const guidanceFields = !hidden.has('sampling')
      ? `${renderField('guidance', S.schema.params.guidance)}${renderField('slg', S.schema.params.slg)}`
      : '';

    const isTela = S.accelMode !== 'normal';
    parts.push(`
      <details class="group accel-group ${isTela ? 'is-tela' : 'is-normal'}" open data-group="adv_sampling">
        <summary>模型与采样 <span class="accel-mode-tag ${isTela ? 'is-tela' : 'is-normal'}">${isTela ? 'Tela 模式' : '常规模式'}</span></summary>
        <div class="group-body">${topRow}${sampRow}${loraInline}</div>
      </details>`);

    if (extraModel || guidanceFields) {
      advModelHtml = `
        <details class="group" data-group="adv_model">
          <summary>高级模型与引导 <span>Advanced</span></summary>
          <div class="group-body">${guidanceFields}${extraModel}</div>
        </details>`;
    }
  }

  // 7.5 独立「二次采样」折叠组（SelfLift 分段 / RefVSR 重绘 / 停步导出 Latent）
  if (!hidden.has('secondpass') && S.scenario !== 'upscale' && (caps.latentUpscaler || caps.stopAfterStep)) {
    parts.push(renderSecondPassSection(caps));
  }

  // 8. 推理加速（Tela 模式 vs 常规模式互斥切换 + 共用显存/硬件资源）
  if (!hidden.has('perf') && S.scenario !== 'upscale') {
    const isTela = S.accelMode !== 'normal';
    const sparkOn = !!S.form.spark;
    const teaOn = S.form.stepCache === 'tea' || S.form.stepCache === 'reuse+tea';
    parts.push(`
      <details class="group accel-group ${isTela ? 'is-tela' : 'is-normal'}" open data-group="accel">
        <summary>推理加速与内存 <span class="accel-mode-tag ${isTela ? 'is-tela' : 'is-normal'}">${isTela ? 'Tela 模式' : '常规模式'}</span></summary>
        <div class="group-body">
          <div class="accel-mode-bar" role="group" aria-label="加速模式切换">
            <button type="button" class="accel-mode-btn is-tela ${isTela ? 'on' : ''}" data-accel-mode="tela">Tela 模式</button>
            <button type="button" class="accel-mode-btn is-normal ${!isTela ? 'on' : ''}" data-accel-mode="normal">常规模式</button>
          </div>
          ${isTela ? `
            <div class="accel-section is-tela">
              <div class="accel-pills">
                <label class="accel-pill is-spark ${sparkOn ? 'on' : ''}"><input type="checkbox" data-key="spark" ${sparkOn ? 'checked' : ''}> Spark</label>
                <label class="accel-pill is-tea ${teaOn ? 'on' : ''}"><input type="checkbox" id="toggleTeaCache" ${teaOn ? 'checked' : ''}> TeaCache</label>
              </div>
              <div class="help">Spark 按注意力规模启用，短片可能继续走稠密注意力。TeaCache 已有的项目方对照是 FL2VA INT4 25 步，其他配方需比较成片与实际跳步。</div>
              <div class="row-2">
                ${renderField('sparkTopk', { ...S.schema.params.sparkTopk, label: 'Spark Top-K', placeholder: '0.15' }, true)}
                ${renderField('sparkWarmup', { ...S.schema.params.sparkWarmup, label: 'Spark Warmup', placeholder: '0.12' }, true)}
              </div>
              ${renderField('sparkReblockReuse', S.schema.params.sparkReblockReuse, true)}
              ${renderField('stepCacheThresh', { ...S.schema.params.stepCacheThresh, label: '步缓存阈值 Threshold', placeholder: '0.30' }, true)}
              <div class="row-2">
                ${renderField('stepCache', S.schema.params.stepCache, true)}
                ${renderField('cudaGraph', S.schema.params.cudaGraph, true)}
              </div>
              <div class="row-2">
                ${renderField('spectral', S.schema.params.spectral, true)}
                ${renderField('spectralSpec', S.schema.params.spectralSpec, true)}
              </div>
              ${renderField('swigluQuant', S.schema.params.swigluQuant, true)}
            </div>
          ` : `
            <div class="accel-section is-normal">
              <div class="help">常规模式已关闭并隐藏所有 Tela 专属加速（Spark、TeaCache、CUDA Graph、SwiGLU 融合量化），切回 Tela 模式可恢复上次调好的设置。</div>
            </div>
          `}
          <div class="accel-section is-shared">
            <div class="accel-shared-title">显存与硬件资源（两模式共用）</div>
            <div class="row-2">
              ${renderField('preloadCodecs', S.schema.params.preloadCodecs, true)}
              ${renderField('device', S.schema.params.device, true)}
            </div>
            <div class="row-2">
              ${renderField('ramBudget', S.schema.params.ramBudget, true)}
              ${renderField('gpuLimit', S.schema.params.gpuLimit, true)}
            </div>
            ${renderField('qkvChunk', S.schema.params.qkvChunk, true)}
            ${renderField('refinerResidency', S.schema.params.refinerResidency, true)}
            ${renderField('spillDir', S.schema.params.spillDir)}
            ${renderField('captureHessians', S.schema.params.captureHessians)}
          </div>
        </div>
      </details>`);
  }

  // 8.2 低频进阶折叠组（高级模型与引导 / 进阶参考与续写）
  if (advModelHtml) parts.push(advModelHtml);
  const refmodExtParts = [];
  if (!hidden.has('refs') || S.refmods.length > 0) refmodExtParts.push(renderRefmodsSection());
  if (caps.extend && (!hidden.has('refs') || S.extends.length > 0)) refmodExtParts.push(renderExtendsSection());
  if (refmodExtParts.length) {
    const hasAdvRef = S.refmods.length > 0 || S.extends.length > 0;
    parts.push(`
      <details class="group" ${hasAdvRef ? 'open' : ''} data-group="adv_refmod">
        <summary>进阶参考与续写 <span>RefMod / Extend</span></summary>
        <div class="group-body">${refmodExtParts.join('')}</div>
      </details>`);
  }

  if (!hidden.has('window')) {
    const winOn = !!(S.manualWindow || Number(S.form.windowFrames) > 0);
    const hasPna = !!(caps.prefixNoiseAug && Number(S.form.prefixNoiseAug) > 0);
    parts.push(`
      <details class="group" ${(winOn || hasPna) ? 'open' : ''} data-group="window">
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
          ${caps.prefixNoiseAug ? renderField('prefixNoiseAug', S.schema.params.prefixNoiseAug) : ''}
        </div>
      </details>`);
  }

  for (const g of S.schema.groups) {
    if (hidden.has(g.id) || ['prompt', 'basic', 'model', 'refs', 'sampling', 'secondpass', 'perf', 'lora', 'window'].includes(g.id)) continue;
    const fields = Object.entries(S.schema.params).filter(([, d]) => d.group === g.id);
    if (!fields.length) continue;
    const defOpen = g.id === 'upscale' && S.scenario === 'upscale';
    parts.push(`
      <details class="group" ${defOpen ? 'open' : ''} data-group="${esc(g.id)}">
        <summary>${esc(g.label)}</summary>
        <div class="group-body">${fields.map(([k, d]) => renderField(k, d)).join('')}</div>
      </details>`);
  }

  if (S.scenario !== 'upscale') parts.push(renderQuantSection());

  form.innerHTML = parts.join('');
  if (createForm) {
    createForm.innerHTML = `<div class="create-primary">${createParts.join('')}</div>${createExtraParts.join('')}`;
  }
  $$('#paramForm details[data-group], #createForm details[data-group]').forEach((det) => {
    const g = det.dataset.group;
    if (Object.prototype.hasOwnProperty.call(S.openGroups, g)) {
      det.open = !!S.openGroups[g];
    }
  });
  bindFormEvents();
  applyShowIf();
}

function getLatentUpscaleModels() {
  const assets = (S.status && S.status.assets) || {};
  if (Array.isArray(assets.latentUpscaleModels)) return assets.latentUpscaleModels;
  return (assets.upscaleModels || []).filter((m) => !/seedvr2/i.test(String(m.path || m.file || '')));
}

function getCurrentTotalSteps() {
  if (S.form.knots) {
    const pts = String(S.form.knots).split(',').map((x) => x.trim()).filter(Boolean);
    if (pts.length >= 2) return pts.length - 1;
  }
  const st = Number(S.form.steps);
  if (Number.isFinite(st) && st >= 1) return Math.round(st);
  return 0;
}

function defaultSelfLiftSplit(total) {
  const n = Math.round(Number(total));
  if (!Number.isFinite(n) || n < 2) return [4, 2];
  if (n === 2) return [1, 1];
  return [n - 2, 2];
}

function syncSelfLiftSplitToTotal() {
  if (inferSecondPassMode() !== 'selflift') return;
  const total = getCurrentTotalSteps();
  if (total < 2) return;
  const [s1, s2] = defaultSelfLiftSplit(total);
  const spec = String(S.form.latentUpscalerSpec || '');
  if (/(?:^|:)\d+\+\d+(?=$|:)/.test(spec)) {
    S.form.latentUpscalerSpec = spec.replace(/(^|:)\d+\+\d+(?=$|:)/, `$1${s1}+${s2}`);
  } else {
    S.form.latentUpscalerSpec = `:${s1}+${s2}${spec ? (spec.startsWith(':') ? spec : ':' + spec) : ''}`;
  }
  if ($('#sp_s1')) $('#sp_s1').value = String(s1);
  if ($('#sp_s2')) $('#sp_s2').value = String(s2);
}

function parseLatentSpec(spec) {
  const s = String(spec || '').trim();
  const [defS1, defS2] = defaultSelfLiftSplit(getCurrentTotalSteps());
  const res = { s1: String(defS1), s2: String(defS2), denoise: '0.5', steps: '2', split: '', sampler: '', sparkWarmup: '', size: '', scale: '' };
  const splitM = s.match(/(?:^|:)(\d+)\+(\d+)(?=$|:)/);
  if (splitM) { res.s1 = splitM[1]; res.s2 = splitM[2]; }
  const dm = s.match(/(?:^|:)denoise=([^:]+)/i);
  if (dm) res.denoise = dm[1];
  const st = s.match(/(?:^|:)steps=([^:]+)/i);
  if (st) res.steps = st[1];
  const sp = s.match(/(?:^|:)split=([^:]+)/i);
  if (sp) res.split = sp[1];
  const sm = s.match(/(?:^|:)sampler=([^:]+)/i);
  if (sm) res.sampler = sm[1];
  const sw = s.match(/(?:^|:)spark-warmup=([^:]+)/i);
  if (sw) res.sparkWarmup = sw[1];
  const sz = s.match(/(?:^|:)size=([^:]+)/i);
  if (sz) res.size = sz[1];
  const sc = s.match(/(?:^|:)x(\d+(?:\.\d+)?)(?=$|:)/i);
  if (sc) res.scale = sc[1];
  return res;
}

function inferSecondPassMode() {
  if (S.form.stopAfterStep !== undefined && S.form.stopAfterStep !== '' && S.form.stopAfterStep !== null) {
    return 'stop_step';
  }
  if (S.form.latentUpscaler) {
    const spec = String(S.form.latentUpscalerSpec || '');
    const head = String(S.form.latentUpscaler || '').trim().toLowerCase();
    if (/(?:^|:)\d+\+\d+(?=$|:)/.test(spec)) return 'selflift';
    if (head === 'none' || head === 'off' || /(?:^|:)denoise=[^:]+/i.test(spec)) return 'latent_refine';
    return 'upscale_only';
  }
  return 'off';
}

function isSelectedRefvsrModel(curModel) {
  if (!curModel || /^(none|off)$/i.test(curModel)) return false;
  return getLatentUpscaleModels().some(
    (m) => m.isRefvsr && (curModel === (m.file || m.name || m.path) || curModel === m.path || curModel.endsWith(m.file || ''))
  );
}

function switchSecondPassMode(mode) {
  const models = getLatentUpscaleModels();
  const defModel = (models.find((m) => /3d_conv|selflift/i.test(m.file || m.name || '')) || models[0] || {}).file || '';
  if (mode === 'off') {
    S.form.latentUpscaler = '';
    S.form.latentUpscalerSpec = '';
    S.form.stopAfterStep = '';
    S.form.stopPreview = false;
  } else if (mode === 'selflift') {
    S.form.stopAfterStep = '';
    S.form.stopPreview = false;
    S.form.resumeStep = '';
    if (!S.form.latentUpscaler || /^(none|off)$/i.test(S.form.latentUpscaler)) S.form.latentUpscaler = defModel;
    if (!/(?:^|:)\d+\+\d+(?=$|:)/.test(String(S.form.latentUpscalerSpec || ''))) {
      const [s1, s2] = defaultSelfLiftSplit(getCurrentTotalSteps());
      S.form.latentUpscalerSpec = `:${s1}+${s2}`;
    }
    const sm = String(S.form.latentUpscalerSpec || '').match(/(?:^|:)(\d+)\+(\d+)(?=$|:)/);
    if (sm) {
      if (S.form.knots) S.form.steps = '';
      else S.form.steps = Number(sm[1]) + Number(sm[2]);
    }
  } else if (mode === 'latent_refine') {
    S.form.stopAfterStep = '';
    S.form.stopPreview = false;
    S.form.resumeStep = '';
    if (!S.form.latentUpscaler) S.form.latentUpscaler = defModel;
    if (/(?:^|:)\d+\+\d+(?=$|:)/.test(String(S.form.latentUpscalerSpec || '')) || !/(?:^|:)denoise=/i.test(String(S.form.latentUpscalerSpec || ''))) {
      S.form.latentUpscalerSpec = ':denoise=0.5:steps=2';
    }
  } else if (mode === 'upscale_only') {
    S.form.stopAfterStep = '';
    S.form.stopPreview = false;
    S.form.resumeStep = '';
    if (!S.form.latentUpscaler || /^(none|off)$/i.test(S.form.latentUpscaler)) S.form.latentUpscaler = defModel;
    S.form.latentUpscalerSpec = ':x2';
  } else if (mode === 'stop_step') {
    S.form.latentUpscaler = '';
    S.form.latentUpscalerSpec = '';
    if (!S.form.stopAfterStep) S.form.stopAfterStep = 4;
    if (S.form.stopPreview === undefined || S.form.stopPreview === null) S.form.stopPreview = true;
  }
  if (mode !== 'off') S.openGroups.secondpass = true;
  renderForm();
  schedulePreview();
}

function buildLatentSpecFromUI(mode) {
  const val = (id) => ($(id) ? String($(id).value || '').trim() : '');
  const parts = [];
  if (mode === 'selflift') {
    const [defS1, defS2] = defaultSelfLiftSplit(getCurrentTotalSteps());
    const s1 = val('#sp_s1') || String(defS1);
    const s2 = val('#sp_s2') || String(defS2);
    const split = val('#sp_split');
    parts.push(`${s1}+${s2}`);
    if (split) parts.push(`split=${split}`);
  } else if (mode === 'latent_refine') {
    const denoise = val('#sp_denoise');
    const steps = val('#sp_steps');
    if (denoise) parts.push(`denoise=${denoise}`);
    if (steps) parts.push(`steps=${steps}`);
  }
  const sameSize = /^(none|off)$/i.test(String(S.form.latentUpscaler || '').trim());
  if (!sameSize) {
    const size = val('#sp_size');
    const scale = val('#sp_scale');
    if (size) parts.push(`size=${size}`);
    else if (scale) parts.push(`x${scale}`);
    else if (mode === 'upscale_only') parts.push('x2');
  }
  if (mode === 'selflift' || mode === 'latent_refine') {
    const sampler = val('#sp_sampler');
    if (sampler) parts.push(`sampler=${sampler}`);
    const sparkWarmup = val('#sp_spark_warmup');
    if (sparkWarmup !== '') parts.push(`spark-warmup=${sparkWarmup}`);
  }
  return parts.length ? ':' + parts.join(':') : '';
}

function formatSpResInfo(mode, curModel, parsed) {
  if (mode !== 'selflift' && mode !== 'latent_refine' && mode !== 'upscale_only') return '';
  const szM = String(S.form.size || '736x1280').match(/^(\d+)x(\d+)$/i);
  if (!szM) return '';
  const w = Number(szM[1]);
  const h = Number(szM[2]);
  if (/^(none|off)$/i.test(String(curModel || '').trim())) {
    return `实际执行：同尺寸原地重绘 ${w}x${h}（不加载放大权重）`;
  }
  const round32 = (v) => Math.max(32, Math.round(v / 32) * 32);
  const stage2Label = mode === 'upscale_only' ? '仅放大输出' : '二采输出';
  if (parsed.size) return `实际执行：一采 ${w}x${h} → ${stage2Label} ${parsed.size}`;
  const sc = parsed.scale ? Number(parsed.scale) : 2;
  const w2 = round32(w * sc);
  const h2 = round32(h * sc);
  return `实际执行：一采 ${w}x${h} → ${parsed.scale ? `约` : `默认 ×2`} ${stage2Label} ${w2}x${h2}`;
}

function updateSpResInfoEl() {
  const el = $('#spResInfo');
  if (!el) return;
  el.textContent = formatSpResInfo(inferSecondPassMode(), String(S.form.latentUpscaler || ''), parseLatentSpec(S.form.latentUpscalerSpec));
}

function renderSecondPassSection(caps) {
  const mode = inferSecondPassMode();
  const isOpen = mode !== 'off' || !!S.openGroups.secondpass;
  const models = getLatentUpscaleModels();
  const curModel = String(S.form.latentUpscaler || '');
  const sameSize = mode === 'latent_refine' && /^(none|off)$/i.test(curModel.trim());
  const isRefvsr = isSelectedRefvsrModel(curModel);
  const parsed = parseLatentSpec(S.form.latentUpscalerSpec);
  const samplerOpts = ((S.schema && S.schema.params && S.schema.params.sampler && S.schema.params.sampler.options) || []);
  const modelOptions = [
    `<option value="">请选择 Latent 放大权重…</option>`,
    ...(mode === 'latent_refine' ? [`<option value="none" ${sameSize ? 'selected' : ''}>none（同尺寸原地重绘，不加载权重）</option>`] : []),
    ...models.map((m) => {
      const v = m.file || m.name || m.path;
      const sel = curModel && (curModel === v || curModel === m.path || curModel.endsWith(v)) ? 'selected' : '';
      const badge = m.isRefvsr ? '（RefVSR 专用）' : '';
      return `<option value="${esc(v)}" ${sel}>${esc(v.replace(/\.safetensors$/i, ''))}${badge}</option>`;
    }),
    curModel && !sameSize && !models.some((m) => curModel === (m.file || m.name || m.path) || curModel === m.path)
      ? `<option value="${esc(curModel)}" selected>${esc(curModel)}（自定义）</option>`
      : '',
  ].join('');
  const tagMap = { off: '关闭', selflift: '分段', latent_refine: isRefvsr ? 'RefVSR' : '重绘', upscale_only: '仅放大', stop_step: '停步导出' };
  const spResInfo = formatSpResInfo(mode, curModel, parsed);
  const previewCmd = mode === 'stop_step'
    ? `--stop-after-step ${esc(S.form.stopAfterStep || '')}${S.form.stopPreview ? ' --stop-preview <auto>_preview.mp4' : ''}`
    : (mode !== 'off' && curModel ? `--latent-upscaler ${esc(curModel + (S.form.latentUpscalerSpec || ''))}` : '');

  return `
    <details class="group" ${isOpen ? 'open' : ''} data-group="secondpass">
      <summary>二次采样 <span class="accel-mode-tag ${mode !== 'off' ? 'is-tela' : 'is-normal'}">${tagMap[mode] || '关闭'}</span></summary>
      <div class="group-body">
        <div class="accel-mode-bar" role="group" aria-label="二次采样模式">
          <button type="button" class="accel-mode-btn ${mode === 'off' ? 'on' : ''}" data-sp-mode="off">关闭</button>
          ${caps.latentUpscaler ? `<button type="button" class="accel-mode-btn is-tela ${mode === 'selflift' ? 'on' : ''}" data-sp-mode="selflift">分段 S1+S2</button>` : ''}
          ${caps.latentUpscaler ? `<button type="button" class="accel-mode-btn is-tela ${mode === 'latent_refine' ? 'on' : ''}" data-sp-mode="latent_refine">重绘 / RefVSR</button>` : ''}
          ${caps.latentUpscaler ? `<button type="button" class="accel-mode-btn is-tela ${mode === 'upscale_only' ? 'on' : ''}" data-sp-mode="upscale_only">仅放大</button>` : ''}
          ${caps.stopAfterStep ? `<button type="button" class="accel-mode-btn is-tela ${mode === 'stop_step' ? 'on' : ''}" data-sp-mode="stop_step">停步导出</button>` : ''}
        </div>
        ${mode === 'off' ? `<div class="help">单次完整采样。主「分辨率」为一采尺寸，未指定目标尺寸时默认按官方 <b>×2</b> 放大。支持分段二采（<code>:S1+S2</code>）、重绘/RefVSR（<code>:denoise=</code>）、仅放大与停步导出。</div>` : ''}
        ${(mode === 'selflift' || mode === 'latent_refine' || mode === 'upscale_only') ? `
          <div class="field" data-field="latentUpscaler">
            <label for="f_latentUpscaler">Latent 放大权重</label>
            <select id="f_latentUpscaler" data-key="latentUpscaler">${modelOptions}</select>
          </div>
          ${mode === 'selflift' ? `
            <div class="row-3-eq">
              <div class="field"><label for="sp_s1">一采步数 S1</label><input type="number" id="sp_s1" data-sp-spec="selflift" min="1" max="50" value="${esc(parsed.s1)}"></div>
              <div class="field"><label for="sp_s2">二采步数 S2</label><input type="number" id="sp_s2" data-sp-spec="selflift" min="1" max="50" value="${esc(parsed.s2)}"></div>
              <div class="field"><label for="sp_split">split sigma（可选）</label><input type="number" id="sp_split" data-sp-spec="selflift" step="0.01" min="0" max="1" placeholder="留空自动切" value="${esc(parsed.split)}"></div>
            </div>
            <div class="help">总步数必须等于 S1+S2（如 6 步拆为 4+2）；留空 <code>split sigma</code> 默认在节点 S1 处切换（Pika 6 步为 <code>0.571429</code>），手填时须小于一采末步前节点 sigma。不可与 <code>--window-frames</code> 同用。</div>
          ` : ''}
          ${mode === 'latent_refine' ? `
            <div class="row-2">
              <div class="field"><label for="sp_denoise">重绘 denoise</label><input type="number" id="sp_denoise" data-sp-spec="latent_refine" step="0.05" min="0.05" max="1" value="${esc(parsed.denoise)}"></div>
              <div class="field"><label for="sp_steps">二采步数</label><input type="number" id="sp_steps" data-sp-spec="latent_refine" min="1" max="${isRefvsr ? 2 : (caps.latentUpscalerSampler ? 50 : 2)}" value="${esc(parsed.steps)}"></div>
            </div>
            <div class="help">${isRefvsr
              ? '已自动识别为 <b>TaoMate-RefVSR</b> 专用权重（含 <code>spatial_residual</code>）：请配对挂载其 adapter LoRA，步数限 1 或 2，默认锁音频与 <code>--spark-warmup 0</code>；传入 <code>--canvas</code> 可跳过一采直超 2K。'
              : '重绘模式会<b>先跑满一采全部步数</b>，放大后再额外重绘指定步数（如 6+2=8 步，支持长视频分窗）。若想 4+2 共 6 步请切至「分段 S1+S2」。'}</div>
          ` : ''}
          ${mode === 'upscale_only' ? `
            <div class="help">一采结束后仅做 Latent 放大，不跑二采 DiT（速度较快，支持长视频分窗）。</div>
          ` : ''}
          ${spResInfo ? `<div class="help" id="spResInfo" style="color:var(--accent,#7aa2f7);font-weight:500;">${esc(spResInfo)}</div>` : ''}
          ${!sameSize ? `
            <div class="row-2">
              <div class="field"><label for="sp_size">目标尺寸（可选）</label><input type="text" id="sp_size" data-sp-spec="${mode}" placeholder="留空默认 ×2" value="${esc(parsed.size)}"></div>
              <div class="field"><label for="sp_scale">或倍数 :x（可选）</label><input type="number" id="sp_scale" data-sp-spec="${mode}" step="0.25" min="1" max="4" placeholder="默认 2" value="${esc(parsed.scale)}"></div>
            </div>
          ` : ''}
          ${(mode === 'selflift' || mode === 'latent_refine') && (caps.latentUpscalerSampler || caps.latentUpscalerSparkWarmup) ? `
            <div class="row-2">
              ${caps.latentUpscalerSampler ? `
                <div class="field">
                  <label for="sp_sampler">二采采样器</label>
                  <select id="sp_sampler" data-sp-spec="${mode}">
                    <option value="">沿用一采采样器</option>
                    ${samplerOpts.map((o) => `<option value="${esc(o.value)}" ${parsed.sampler === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
                  </select>
                </div>
              ` : ''}
              ${caps.latentUpscalerSparkWarmup ? `
                <div class="field">
                  <label for="sp_spark_warmup">二采 Spark 预热 (:spark-warmup=)</label>
                  <input type="number" id="sp_spark_warmup" data-sp-spec="${mode}" step="0.05" min="0" max="1" placeholder="留空默认（RefVSR 为 0）" value="${esc(parsed.sparkWarmup)}">
                </div>
              ` : ''}
            </div>
          ` : ''}
          ${previewCmd ? `<div class="help" style="font-family:var(--mono);word-break:break-all;">${previewCmd}</div>` : ''}
        ` : ''}
        ${mode === 'stop_step' ? `
          <div class="row-2">
            ${renderField('stopAfterStep', S.schema.params.stopAfterStep, true)}
            ${renderField('stopPreview', S.schema.params.stopPreview, true)}
          </div>
          <div class="help">输出自动保存为 .safetensors；完成后点击「送入二采」会自动填入 <code>--canvas</code> 与 <code>--resume-step</code> 无损续跑。</div>
          ${previewCmd ? `<div class="help" style="font-family:var(--mono);word-break:break-all;">${previewCmd}</div>` : ''}
        ` : ''}
      </div>
    </details>`;
}

function renderResAndDurSection() {
  const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'custom'];
  const frames = Number(S.form.frames) || 73;
  const durSec = (frames / 24).toFixed(1);
  const targetSec = Number((frames / 24).toFixed(1));
  const isCustom = S.resCalc.ratio === 'custom';

  const resHtml = `
    <div class="field">
      <label>分辨率 <span>Resolution</span><span class="field-readout" id="resReadout">${esc(S.form.size || '736x1280')} px</span></label>
      <div class="row-3">
        <select id="calcRatio" title="宽高比">
          ${ratios.map((r) => `<option value="${r}" ${S.resCalc.ratio === r ? 'selected' : ''}>${r === 'custom' ? '自定义' : r}</option>`).join('')}
        </select>
        <div class="input-unit" title="像素预算 (Megapixels)">
          <input type="number" id="calcMp" step="0.05" min="0.1" max="16" value="${esc(S.resCalc.mp || '0.4')}" ${isCustom ? 'disabled' : ''}>
          <span>MP</span>
        </div>
        <select id="calcAlign" title="对齐倍数" ${isCustom ? 'disabled' : ''}>
          <option value="32" ${Number(S.resCalc.align) === 32 ? 'selected' : ''}>×32</option>
          <option value="64" ${Number(S.resCalc.align) === 64 ? 'selected' : ''}>×64</option>
        </select>
      </div>
      ${isCustom ? `<input type="text" id="f_size" data-key="size" value="${esc(S.form.size || '')}" placeholder="736x1280">` : ''}
    </div>`;

  const seedHtml = renderField('seed', S.schema.params.seed);
  const durSeedHtml = (S.scenario === 'still' || S.scenario === 'storyboard')
    ? seedHtml
    : `
      <div class="dur-seed-row">
        <div class="field dur-field">
          <label for="calcDur">时长 <span>24fps</span></label>
          <div class="dur-row">
            <div class="input-unit dur-in" title="输入目标秒数，自动对齐到 17k+5 帧">
              <input type="number" id="calcDur" step="0.1" min="0.2" max="59" value="${S.targetDur ?? Math.round(frames / 24)}">
              <span>秒</span>
            </div>
            <div class="dur-info" id="durReadout" title="${frames} 帧 · ${(frames / 24).toFixed(2)} 秒 @ 24 fps">${frames} 帧 · ${durSec}秒</div>
          </div>
        </div>
        ${seedHtml}
      </div>`;

  return resHtml + durSeedHtml;
}

const SCHED_LORAS = {
  pika6: { re: /pika/i, label: 'Pika 6 步 LoRA（如 pika_h3_flex_ref2va_v1_bf16）' },
  fl2va8: { re: /fl2v.*8step|fl2v.*turbo|lightx2v/i, label: 'FL2VA 8 步 Turbo LoRA（如 minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16）' },
  pih3_4: { re: /pi[-_]?h3.*4step|4step.*pi[-_]?h3/i, label: 'pi-H3 4 步 LoRA / DWD 适配器（如 pi_h3_4step_dwd_adapter_int8_convrot）' },
  pih3_2: { re: /pi[-_]?h3.*2step|2step.*pi[-_]?h3/i, label: 'pi-H3 2 步 LoRA / DWD 适配器（如 pi_h3_2step_dwd_adapter_int8_convrot）' },
};
const ACCEL_LORA_RES = Object.values(SCHED_LORAS).map((s) => s.re);

function hasSchedLora(mode) {
  const spec = SCHED_LORAS[mode];
  if (!spec) return true;
  if (S.form.dwdAdapter && spec.re.test(String(S.form.dwdAdapter))) return true;
  return Array.isArray(S.loras) && S.loras.some((l) => l && l.file && spec.re.test(String(l.file)));
}

function renderScheduleSection() {
  const isPiflow = S.form.sampler === 'piflow';
  const isTela = S.accelMode !== 'normal';
  const PIKA_KNOTS = '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0';
  let m = S.scheduleMode || (S.form.knots === PIKA_KNOTS ? 'pika6' : S.form.knots ? 'knots' : (!isPiflow && S.form.steps) ? 'steps' : '');
  if (!isTela && (m === 'builtin' || m === 'fl2va25')) m = '';
  const hasPikaLora = Array.isArray(S.loras) && S.loras.some((l) => l && l.file && /pika/i.test(String(l.file)));
  const teaOn = S.form.stepCache === 'tea' || S.form.stepCache === 'reuse+tea';
  const missingSpec = SCHED_LORAS[m] && !hasSchedLora(m) ? SCHED_LORAS[m] : null;
  const preQuantCk = /int4|nvfp4/i.test(String(S.form.checkpoint || ''));
  let schedHint = '';
  if (missingSpec) {
    schedHint = `<div class="sched-hint warn">未检测到本地 ${esc(missingSpec.label)}，请先下载对应 LoRA 后再生成。</div>`;
  } else if ((m === 'pih3_4' || m === 'pih3_2') && preQuantCk) {
    schedHint = '<div class="sched-hint warn">pi-H3 / DWD 适配器仅支持 INT8 / BF16 基座，不支持当前 INT4 / NVFP4 预量化权重；请切换基座，或改用 Pika 6 步 / 25 步方案。</div>';
  } else if (isTela && m === 'builtin' && hasPikaLora) {
    schedHint = '<div class="sched-hint warn">已选 Pika LoRA，但当前为「Tela 内置调度」，不会自动应用 Pika 6 步 sigma；如需 Pika sigma 请改选「自动」或「Pika 6 步」。</div>';
  } else if (isTela && teaOn && (hasPikaLora || ['pika6', 'fl2va8', 'pih3_4', 'pih3_2'].includes(m))) {
    schedHint = '<div class="sched-hint warn">当前开启了 TeaCache，与低步数蒸馏方案同用收益有限；建议关闭 TeaCache 或改用 25 步纯底模/基线。</div>';
  } else if (!isTela && hasPikaLora && m === '') {
    schedHint = '<div class="sched-hint ok">已选 Pika LoRA：常规模式下「自动」将自动应用 Pika 6 步官方 sigma 表。</div>';
  }
  let piflowHtml = '';
  if (isPiflow) {
    const dwd = S.form.dwdAdapter || '';
    const loras = (S.status && S.status.data && S.status.data.models && S.status.data.models.loras) || [];
    const dwds = loras.filter((n) => /dwd_adapter/i.test(n));
    const opts = dwds.length ? dwds : ['pi_h3_2step_dwd_adapter_int8_convrot.safetensors', 'pi_h3_4step_dwd_adapter_int8_convrot.safetensors'];
    piflowHtml = `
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
  return `
    <div class="field">
      <label for="f_schedMode">采样方案 <span>Sampling Schedule</span></label>
      <select id="f_schedMode">
        <option value="" ${m === '' ? 'selected' : ''}>自动（按 LoRA 自适应）</option>
        <option value="pika6" ${m === 'pika6' ? 'selected' : ''}>Pika 6 步 · 官方 sigma 表</option>
        <option value="fl2va8" ${m === 'fl2va8' ? 'selected' : ''}>FL2VA · Turbo 8 步（Shift 6/3）</option>
        ${isTela ? `<option value="builtin" ${m === 'builtin' ? 'selected' : ''}>Tela 内置调度</option>` : ''}
        <option value="pih3_4" ${m === 'pih3_4' ? 'selected' : ''}>pi-H3 · 4 步（Shift 12/3）</option>
        <option value="pih3_2" ${m === 'pih3_2' ? 'selected' : ''}>pi-H3 · 2 步（Shift 12/3）</option>
        <option value="ref2va25" ${m === 'ref2va25' ? 'selected' : ''}>Ref2VA · 25 步纯底模（无 LoRA / Shift 12/3）</option>
        ${isTela ? `<option value="fl2va25" ${m === 'fl2va25' ? 'selected' : ''}>FL2VA · 25 步基线（对齐上游 4b）</option>` : ''}
        <option value="steps" ${m === 'steps' ? 'selected' : ''}>自定义步数</option>
        <option value="knots" ${m === 'knots' ? 'selected' : ''}>自定义采样表</option>
      </select>
      ${schedHint}
    </div>
    ${piflowHtml}
    ${!isPiflow && m === 'steps' ? renderField('steps', S.schema.params.steps, true) : ''}
    ${!isPiflow && m === 'knots' ? renderField('knots', S.schema.params.knots, true) : ''}`;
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
    ? `<span class="seed-acts" role="group" aria-label="种子模式">
        <button type="button" class="seed-mode-btn${S.seedMode === 'random' ? ' on' : ''}" data-seed-mode="random" title="每次生成随机新种子">随机</button>
        <button type="button" class="seed-mode-btn${S.seedMode === 'fixed' ? ' on' : ''}" data-seed-mode="fixed" title="固定使用当前种子">固定</button>
        <button type="button" class="seed-mode-btn${S.seedMode === 'inc' ? ' on' : ''}" data-seed-mode="inc" title="每次生成后自动 +1">递增</button>
      </span>`
    : key === 'prompt'
      ? '<span class="create-hint-tag">支持 @ 引用</span>'
      : '';
  const rawLabel = d.label || key;
  const displayLabel = compact ? rawLabel.replace(/\s*\(--[^)]+\)\s*$/, '') : rawLabel;
  const labelTitle = [rawLabel, d.help].filter(Boolean).join(' — ');
  const label = `<label for="${id}" title="${esc(labelTitle)}"><span class="label-text">${esc(displayLabel)}</span>${d.required ? ' <span class="req">*</span>' : ''}${labelExtra}</label>`;
  const help = d.help && !CORE_KEYS.has(key) && !compact ? `<div class="help">${esc(d.help)}</div>` : '';
  const sugg = d.suggestions && !CORE_KEYS.has(key) && !compact
    ? `<div class="sugg">${d.suggestions.map((s) => `<button type="button" data-set="${esc(key)}" data-val="${esc(s)}">${esc(s)}</button>`).join('')}</div>`
    : '';

  let input = '';
  switch (d.type) {
    case 'textarea':
      if (key === 'prompt') {
        input = `<div class="prompt-wrap"><div class="prompt-backdrop" id="promptBackdrop" aria-hidden="true"></div><textarea id="${id}" data-key="${esc(key)}" placeholder="${esc(d.placeholder || '')}">${esc(val || '')}</textarea><div class="at-menu hidden" id="atMenu" role="listbox"></div></div><div class="ta-resizer" data-resize-for="${id}" title="拖拽调整高度"></div>`;
      } else {
        input = `<textarea id="${id}" data-key="${esc(key)}" placeholder="${esc(d.placeholder || '')}">${esc(val || '')}</textarea><div class="ta-resizer" data-resize-for="${id}" title="拖拽调整高度"></div>`;
      }
      break;
    case 'number':
      if (key === 'seed') {
        input = `<div class="input-unit seed-in">
          <input type="number" id="${id}" data-key="seed" value="${val ?? ''}"
            ${d.min != null ? `min="${d.min}"` : ''} ${d.max != null ? `max="${d.max}"` : ''}
            ${d.step != null ? `step="${d.step}"` : ''} placeholder="${S.seedMode === 'random' ? '每次随机' : '0'}">
          <button type="button" class="seed-roll" data-seed="rand" title="立即随机一个新种子">🎲</button>
        </div>`;
      } else {
        input = `<input type="number" id="${id}" data-key="${esc(key)}" value="${val ?? ''}"
          ${d.min != null ? `min="${d.min}"` : ''} ${d.max != null ? `max="${d.max}"` : ''}
          ${d.step != null ? `step="${d.step}"` : ''} placeholder="${esc(d.placeholder || '默认')}">`;
      }
      break;
    case 'select': {
      const opts = d.options || [];
      const curStr = String(val ?? '');
      const hasVal = !curStr || opts.some((o) => String(o.value) === curStr);
      input = `<select id="${id}" data-key="${esc(key)}">${
        opts.map((o) =>
          `<option value="${esc(o.value)}" ${curStr === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')
      }${!hasVal ? `<option value="${esc(curStr)}" selected>${esc(curStr)}（自定义）</option>` : ''}</select>`;
      break;
    }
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
    case 'latentupscalerselect': {
      const models = getLatentUpscaleModels();
      const hasVal = val && models.some((m) => val === (m.file || m.name || m.path) || val === m.path);
      input = `<select id="${id}" data-key="${esc(key)}">
        <option value="">（不使用）</option>
        ${models.map((m) => {
          const v = m.file || m.name || m.path;
          return `<option value="${esc(v)}" ${String(val ?? '') === String(v) ? 'selected' : ''}>${esc(v.replace(/\.safetensors$/i, ''))}</option>`;
        }).join('')}
        ${val && !hasVal ? `<option value="${esc(val)}" selected>${esc(val)}（自定义）</option>` : ''}
      </select>`;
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
    case 'file': {
      const accept = d.accept || 'image,video';
      const isAudio = accept === 'audio';
      const acceptLabel = isAudio ? '音频文件' : accept === 'image' ? '图片' : accept === 'video' ? '视频' : '图片 / 视频';
      const info = val ? resolveMediaPreview(val) : null;
      const kindCls = info && info.kind === 'video' ? 'video' : info && info.kind === 'audio' ? 'audio' : '';
      const kindLabel = info && info.kind === 'video' ? '视频' : info && info.kind === 'audio' ? '音频' : info && info.kind === 'image' ? '图片' : '文件';
      const previewHtml = !info ? '' : isAudio ? `
        <div class="audio-card" title="${esc(val)}">
          <div class="audio-card-head">
            <span class="ref-badge audio">音频</span>
            <span class="ref-name">${esc(info.name)}</span>
            <button type="button" class="btn ghost icon sm danger" data-fileclear="${esc(key)}" title="清除">×</button>
          </div>
          ${info.url
            ? `<audio class="audio-player" src="${esc(info.url)}" controls preload="metadata"></audio>`
            : '<div class="audio-unplayable">本地路径（无法直接试听）</div>'}
        </div>` : `
        <div class="ref-row">
          <div class="ref-thumb">${info.url && info.kind === 'image'
            ? `<img src="${esc(info.url)}" alt="">`
            : info.url && info.kind === 'video'
              ? `<video src="${esc(info.url)}" muted preload="metadata"></video>`
              : `<div class="ref-thumb-ph">${kindLabel}</div>`}</div>
          <div class="ref-head">
            <span class="ref-badge ${kindCls}">${kindLabel}</span>
            <span class="ref-name" title="${esc(val)}">${esc(info.name)}</span>
          </div>
          <div class="ref-act">
            <button type="button" class="btn ghost icon sm danger" data-fileclear="${esc(key)}" title="清除">×</button>
          </div>
        </div>`;
      const libItems = getFileLibraryItems(accept);
      const libBtn = libItems.length ? `<button type="button" class="btn ghost sm file-lib-btn" data-filelib="${esc(key)}">素材库</button>` : '';
      const libHtml = libItems.length ? `
        <div class="file-lib hidden" data-filelib-panel="${esc(key)}">
          ${libItems.map((it) => `
            <button type="button" class="file-lib-item" data-filepick-item="${esc(key)}" data-path="${esc(it.path)}" title="${esc(it.name)}">
              ${fileLibThumbHtml(it)}
              <span>${esc(it.name)}</span>
            </button>`).join('')}
        </div>` : '';
      const pickHtml = info ? '' : `
          <div class="ref-pick" data-filepick="${esc(key)}" data-accept="${esc(accept)}"${isAudio ? ' title="支持 .wav / .mp3 / .flac / .ogg"' : ''}>
            <span class="btn-tag">选择文件</span>
            <span>点击或拖入${acceptLabel}</span>
            ${libBtn}
          </div>
          ${libHtml}`;
      input = `
        <div class="file-box">
          ${previewHtml}
          ${pickHtml}
        </div>`;
      break;
    }
    case 'dir': {
      const home = (S.schema && S.schema.config && S.schema.config.telaHome) || '';
      const defSpill = key === 'spillDir' && home ? `${home.replace(/\\/g, '/').replace(/\/+$/, '')}/spill` : '';
      const quickBtn = defSpill && val !== defSpill
        ? `<div class="sugg"><button type="button" data-set="${esc(key)}" data-val="${esc(defSpill)}">填入默认目录：${esc(defSpill)}</button></div>`
        : '';
      input = `<div class="seed-wrap">
        <input type="text" id="${id}" data-key="${esc(key)}" value="${esc(val ?? '')}" placeholder="${esc(d.placeholder || '')}">
        <button type="button" class="btn ghost sm" data-dirpick="${esc(key)}" title="打开系统文件夹选择器">浏览…</button>
        ${val ? `<button type="button" class="btn ghost sm" data-dirclear="${esc(key)}" title="清空">×</button>` : ''}
      </div>${quickBtn}`;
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

function refTag(r, idx) {
  return r.kind === 'video' ? `<Video ${countKind('video', idx)}>`
    : r.kind === 'audio' ? `<Audio ${countKind('audio', idx)}>`
    : `<Picture ${countKind('image', idx)}>`;
}

function refThumbUrl(r) {
  if (!r) return '';
  if (r.url) return r.url;
  if (r.stored) return '/uploads/' + encodeURIComponent(r.stored);
  const up = Array.isArray(S.uploads) ? S.uploads.find((u) => u && u.path === r.path) : null;
  if (up) return '/uploads/' + encodeURIComponent(up.stored || up.name);
  const base = String(r.path || '').split(/[\\/]/).pop();
  return base ? '/uploads/' + encodeURIComponent(base) : '';
}

function formatRefDim(w, h) {
  if (!w || !h) return '';
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(w, h);
  let rw = w / g;
  let rh = h / g;
  if (rw > 32 || rh > 32) {
    const r = w / h;
    const known = [[16, 9], [9, 16], [4, 3], [3, 4], [21, 9], [3, 2], [2, 3], [1, 1]];
    const best = known.find(([a, b]) => Math.abs(r - a / b) < 0.02);
    if (best) [rw, rh] = best;
    else if (r >= 1) { rw = Number(r.toFixed(2)); rh = 1; }
    else { rw = 1; rh = Number((1 / r).toFixed(2)); }
  }
  return `${w}×${h} · ${rw}:${rh}`;
}

window.__refDimLoad = function (el, w, h) {
  const row = el && el.closest('.ref-row');
  if (!row || !w || !h) return;
  const idx = Number(row.dataset.i);
  if (S.refs[idx]) { S.refs[idx].w = w; S.refs[idx].h = h; }
  const dimEl = row.querySelector('.ref-dim');
  if (dimEl) dimEl.textContent = formatRefDim(w, h);
};

const MEDIA_PH_SVG = {
  audio: '<svg class="media-ph-ico is-wide" viewBox="0 0 64 36" fill="none"><rect x="2" y="14" width="4" height="8" rx="2" fill="currentColor" opacity=".42"/><rect x="9" y="9" width="4" height="18" rx="2" fill="currentColor" opacity=".68"/><rect x="16" y="5" width="4" height="26" rx="2" fill="currentColor" opacity=".92"/><rect x="23" y="11" width="4" height="14" rx="2" fill="currentColor" opacity=".72"/><rect x="30" y="3" width="4" height="30" rx="2" fill="currentColor"/><rect x="37" y="8" width="4" height="20" rx="2" fill="currentColor" opacity=".82"/><rect x="44" y="12" width="4" height="12" rx="2" fill="currentColor" opacity=".62"/><rect x="51" y="6" width="4" height="24" rx="2" fill="currentColor" opacity=".84"/><rect x="58" y="14" width="4" height="8" rx="2" fill="currentColor" opacity=".42"/></svg>',
  video: '<svg class="media-ph-ico" viewBox="0 0 48 36" fill="none"><rect x="3" y="4" width="42" height="28" rx="5" stroke="currentColor" stroke-width="2.4" opacity=".82"/><path d="M20 12.5L31 18L20 23.5V12.5Z" fill="currentColor"/></svg>',
  image: '<svg class="media-ph-ico" viewBox="0 0 48 36" fill="none"><rect x="3" y="4" width="42" height="28" rx="5" stroke="currentColor" stroke-width="2.4" opacity=".82"/><circle cx="15" cy="13" r="3" fill="currentColor" opacity=".85"/><path d="M9 27L19 18L27 25L33 20L39 27H9Z" fill="currentColor" opacity=".72"/></svg>',
  file: '<svg class="media-ph-ico is-doc" viewBox="0 0 36 40" fill="none"><path d="M7 4H22L29 11V34C29 35.6569 27.6569 37 26 37H7C5.34315 37 4 35.6569 4 34V7C4 5.34315 5.34315 4 7 4Z" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" opacity=".82"/><path d="M21 4V11H29" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" opacity=".82"/><rect x="10" y="18" width="13" height="2.4" rx="1.2" fill="currentColor" opacity=".72"/><rect x="10" y="24" width="9" height="2.4" rx="1.2" fill="currentColor" opacity=".52"/></svg>',
};

function mediaPlaceholderHtml(kind, name, compact = false) {
  const k = MEDIA_PH_SVG[kind] ? kind : 'file';
  const m = !compact && String(name || '').match(/\.([a-z0-9]{2,6})$/i);
  const ext = m ? `<div class="media-ph-ext">${esc(m[1].toUpperCase())}</div>` : '';
  return `<div class="media-ph is-${k}${compact ? ' is-compact' : ''}" aria-hidden="true">${MEDIA_PH_SVG[k]}${ext}</div>`;
}

window.__thumbErr = function (el, kind) {
  if (!el || !el.parentNode) return;
  el.outerHTML = mediaPlaceholderHtml(kind, el.dataset.name, el.dataset.compact === '1');
};

function refThumbHtml(r) {
  const url = refThumbUrl(r);
  if (r.kind === 'image' && url) return `<img src="${esc(url)}" alt="" data-name="${esc(r.name)}" data-compact="1" onload="window.__refDimLoad(this,this.naturalWidth,this.naturalHeight)" onerror="window.__thumbErr(this,'image')">`;
  if (r.kind === 'video' && url) return `<video src="${esc(url)}" muted preload="metadata" data-name="${esc(r.name)}" data-compact="1" onloadedmetadata="window.__refDimLoad(this,this.videoWidth,this.videoHeight)" onerror="window.__thumbErr(this,'video')"></video>`;
  return mediaPlaceholderHtml(r.kind || 'file', r.name, true);
}

function fileLibThumbHtml(it) {
  if (it.kind === 'video') return `<video src="${esc(it.url)}" muted preload="metadata" data-name="${esc(it.name)}" data-compact="1" onerror="window.__thumbErr(this,'video')"></video>`;
  if (it.kind === 'image') return `<img src="${esc(it.url)}" alt="" loading="lazy" data-name="${esc(it.name)}" data-compact="1" onerror="window.__thumbErr(this,'image')">`;
  return mediaPlaceholderHtml(it.kind || 'file', it.name, true);
}

function renderRefsSection() {
  const rows = S.refs.map((r, i) => {
    const badge = refTag(r, i);
    const cls = r.kind === 'video' ? 'video' : r.kind === 'audio' ? 'audio' : '';
    const dim = formatRefDim(r.w, r.h);
    return `
      <div class="ref-row" data-i="${i}">
        <div class="ref-thumb">${refThumbHtml(r, 'ref-thumb-ph')}</div>
        <div class="ref-head">
          <span class="ref-badge ${cls}">${esc(badge)}</span>
          <span class="ref-dim">${esc(dim)}</span>
          <span class="ref-name" title="${esc(r.path)}">${esc(r.name)}</span>
        </div>
        <div class="ref-act">
          <button type="button" class="btn ghost sm" data-refinsert="${i}">引用</button>
          <button type="button" class="btn ghost icon sm" data-refup="${i}" title="上移">↑</button>
          <button type="button" class="btn ghost icon sm" data-refdown="${i}" title="下移">↓</button>
          <button type="button" class="btn ghost icon sm danger" data-refdel="${i}" title="移除">×</button>
        </div>
      </div>`;
  }).join('');

  const libItems = getFileLibraryItems('image,video,audio', 1);
  const libBtn = libItems.length
    ? `<button type="button" class="btn ghost sm file-lib-btn" data-reflib="1">素材库</button>`
    : '';

  return `
    <div class="field">
      <label>参考图片、视频或音频 <span>Reference Media</span></label>
      <div class="ref-box">
        ${rows}
        <div class="ref-pick" id="refDrop">
          <span class="btn-tag">选择文件</span>
          <span>${S.refs.length ? `已添加 ${S.refs.length} 个（可继续拖入）` : '点击或拖入图片 / 视频 / 音频'}</span>
          ${libBtn}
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

function renderExtendsSection() {
  const libItems = [...getFileLibraryItems('video'), ...(Array.isArray(S.latents) ? S.latents : [])];
  const rows = S.extends.map((e, i) => `
    <div class="extend-row" data-i="${i}">
      <input type="text" list="dl_extend_files" data-extpath="${i}" placeholder="视频或 .safetensors 隐空间路径" value="${esc(e.path || '')}">
      <input type="number" step="1" min="1" data-extframes="${i}" placeholder="帧数" title="续写帧数（可选）" value="${e.frames ?? ''}">
      <input type="number" step="1" data-extat="${i}" placeholder="at=" title="起始帧索引 at=<idx>（可选，支持负数）" value="${e.at ?? ''}">
      <select data-extanchor="${i}" title="锚点方向 :head / :tail">
        <option value="" ${!e.anchor ? 'selected' : ''}>自动</option>
        <option value="head" ${e.anchor === 'head' ? 'selected' : ''}>:head</option>
        <option value="tail" ${e.anchor === 'tail' ? 'selected' : ''}>:tail</option>
      </select>
      <label class="inline-check" title=":no-audio 忽略原音轨"><input type="checkbox" data-extnoaudio="${i}" ${e.noAudio ? 'checked' : ''}> 无音</label>
      <label class="inline-check" title=":soft 柔和衔接"><input type="checkbox" data-extsoft="${i}" ${e.soft ? 'checked' : ''}> 柔和</label>
      <button type="button" class="btn ghost icon sm danger" data-extdel="${i}" title="移除">×</button>
    </div>`).join('');
  return `
    <div class="field">
      <div class="lora-head">
        <span>视频/隐空间续写 (--extend)</span>
        <button type="button" class="link-btn" id="btnAddExtend">+ 添加</button>
      </div>
      <datalist id="dl_extend_files">${libItems.map((x) => `<option value="${esc(x.path)}">${esc(x.name)}</option>`).join('')}</datalist>
      ${rows || '<div class="help">可选：接续已有视频或无损 .safetensors 隐空间生成后续片段（支持 :head/:tail）</div>'}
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
      <div>
        <textarea id="inlineShotPrompt_${i}" rows="2" data-shot-idx="${i}" data-shot-key="prompt" placeholder="描述镜头 ${i + 1} 的画面内容…">${esc(sh.prompt || '')}</textarea>
        <div class="ta-resizer" data-resize-for="inlineShotPrompt_${i}" title="拖拽调整高度"></div>
      </div>
      <div class="row-3-eq">
        <div class="field"><label>时长 (秒)</label><input type="number" step="0.1" min="0.2" max="30" data-shot-idx="${i}" data-shot-key="seconds" placeholder="3" value="${esc(sh.seconds ?? '')}"></div>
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
  const createForm = $('#createForm');
  const roots = [form, createForm].filter(Boolean);

  const onInputOrChange = (e) => {
    const host = e.currentTarget || form;
    const t = e.target;
    S.touched = true;

    if (t.dataset && t.dataset.spSpec) {
      S.form.latentUpscalerSpec = buildLatentSpecFromUI(t.dataset.spSpec);
      if (t.dataset.spSpec === 'selflift') {
        const sm = String(S.form.latentUpscalerSpec || '').match(/(?:^|:)(\d+)\+(\d+)(?=$|:)/);
        if (sm) {
          if (S.form.knots) {
            S.form.steps = '';
          } else {
            S.form.steps = Number(sm[1]) + Number(sm[2]);
            if ($('#f_steps')) $('#f_steps').value = S.form.steps;
          }
        }
      }
      updateSpResInfoEl();
      schedulePreview();
      return;
    }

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
        updateSpResInfoEl();
        if ($('#f_size')) renderForm();
      }
      schedulePreview();
      return;
    }

    if (t.id === 'calcDur') {
      S.targetDur = t.value;
      const f = snapFrames(t.value);
      S.form.frames = f;
      const secStr = (f / 24).toFixed(1);
      const ro = $('#durReadout');
      if (ro) { ro.textContent = `${f} 帧 · ${secStr}秒`; ro.title = `${f} 帧 · ${(f / 24).toFixed(2)} 秒 @ 24 fps`; }
      schedulePreview();
      return;
    }

    if (t.id === 'f_schedMode') {
      const m = t.value;
      const SCHED_PRESETS = {
        pika6: { knots: '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0', steps: '', sampler: 'lcm', cfg: 1 },
        fl2va8: { knots: '', steps: 8, sampler: 'euler', cfg: 1, shift: '6/3' },
        pih3_4: { knots: '', steps: 4, sampler: 'piflow', cfg: 1, shift: '12/3' },
        pih3_2: { knots: '', steps: 2, sampler: 'piflow', cfg: 1, shift: '12/3' },
        ref2va25: { knots: '', steps: 25, sampler: 'euler', cfg: 1, shift: '12/3', clearLoras: true },
        fl2va25: { knots: '', steps: 25, sampler: 'euler', cfg: 1, shift: '6/3', clearLoras: true },
      };
      S.scheduleMode = m;
      const preset = SCHED_PRESETS[m];
      S.form.lorasExplicitNone = Boolean(preset && preset.clearLoras);
      S.form.loraNone = S.form.lorasExplicitNone;
      if (preset) {
        const { clearLoras, ...fields } = preset;
        Object.assign(S.form, fields);
        if (clearLoras) {
          S.loras = [];
          S.form.dwdAdapter = '';
        } else if (SCHED_LORAS[m]) {
          const loras = (S.status && S.status.data && S.status.data.models && S.status.data.models.loras) || [];
          const match = loras.find((n) => SCHED_LORAS[m].re.test(n));
          const nonAccel = S.loras.filter((l) => l && l.file && !ACCEL_LORA_RES.some((re) => re.test(l.file)));
          const isPiH3 = m === 'pih3_4' || m === 'pih3_2';
          S.form.dwdAdapter = isPiH3 ? (match || '') : '';
          S.loras = match ? [{ file: match, strength: 1, mode: isPiH3 ? 'fold' : 'none' }, ...nonAccel] : nonAccel;
        }
      } else if (m === 'builtin' || m === '') {
        S.form.steps = '';
        S.form.knots = '';
      } else if (m === 'steps') {
        S.form.knots = '';
        if (!S.form.steps) S.form.steps = 8;
      } else if (m === 'knots') {
        S.form.steps = '';
      }
      syncSelfLiftSplitToTotal();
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
          syncSelfLiftSplitToTotal();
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
      renderForm();
      schedulePreview();
      return;
    }

    if (t.dataset.key) {
      const k = t.dataset.key;
      const d = S.schema.params[k];
      if (d.type === 'toggle') S.form[k] = t.checked;
      else if (d.type === 'number') S.form[k] = t.value === '' ? '' : Number(t.value);
      else S.form[k] = t.value;

      if (d.type === 'file') {
        renderForm();
        schedulePreview();
        return;
      }
      if (k === 'spark') {
        const pill = t.closest('.accel-pill');
        if (pill) pill.classList.toggle('on', t.checked);
      } else if (k === 'stepCache' || k === 'checkpoint') {
        renderForm();
        schedulePreview();
        return;
      }

      if (k === 'sampler') {
        if (S.form.sampler === 'piflow' && !S.form.steps) S.form.steps = 4;
        if (S.form.sampler !== 'piflow') S.form.dwdAdapter = '';
        syncSelfLiftSplitToTotal();
        renderForm();
        schedulePreview();
        return;
      }
      if (k === 'steps' || k === 'knots') {
        syncSelfLiftSplitToTotal();
      }
      if (k === 'frames') {
        const f = Number(S.form.frames) || 1;
        const secStr = (f / 24).toFixed(1);
        const cd = $('#calcDur');
        if (cd) cd.value = secStr;
        const ro = $('#durReadout');
        if (ro) { ro.textContent = `${f} 帧 · ${secStr}秒`; ro.title = `${f} 帧 · ${(f / 24).toFixed(2)} 秒 @ 24 fps`; }
      } else if (k === 'size') {
        const ro = $('#resReadout');
        if (ro) ro.textContent = (S.form.size || '') + ' px';
      } else if (k === 'seed') {
        if (S.form.seed === -1) S.seedMode = 'random';
        else if (S.seedMode === 'random' && S.form.seed !== '' && Number(S.form.seed) >= 0) S.seedMode = 'fixed';
        $$('[data-seed-mode]').forEach((b) => b.classList.toggle('on', b.dataset.seedMode === S.seedMode));
      }
      applyShowIf();
      if (k === 'audio' && (S.form.audio === 'custom' || S.form.audio === 'forced')) {
        const extra = $('#createForm > [data-field="audioWindow"]:not(.hidden)') || $('#createForm > [data-field="audioPath"]:not(.hidden)');
        if (extra) extra.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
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
        syncSelfLiftSplitToTotal();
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
    } else if (t.dataset.extpath != null) {
      S.extends[t.dataset.extpath].path = t.value.trim();
      schedulePreview();
    } else if (t.dataset.extframes != null) {
      S.extends[t.dataset.extframes].frames = t.value === '' ? '' : Number(t.value);
      schedulePreview();
    } else if (t.dataset.extat != null) {
      S.extends[t.dataset.extat].at = t.value === '' ? '' : Number(t.value);
      schedulePreview();
    } else if (t.dataset.extanchor != null) {
      S.extends[t.dataset.extanchor].anchor = t.value;
      schedulePreview();
    } else if (t.dataset.extnoaudio != null) {
      S.extends[t.dataset.extnoaudio].noAudio = t.checked;
      schedulePreview();
    } else if (t.dataset.extsoft != null) {
      S.extends[t.dataset.extsoft].soft = t.checked;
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
          const fEl = host.querySelector(`[data-shot-idx="${idx}"][data-shot-key="frames"]`);
          if (fEl) fEl.value = '';
        } else if (key === 'frames' && t.value !== '') {
          S.shots[idx].seconds = '';
          const sEl = host.querySelector(`[data-shot-idx="${idx}"][data-shot-key="seconds"]`);
          if (sEl) sEl.value = '';
        }
      }
      schedulePreview();
    }
  };

  const onClick = (e) => {
    const host = e.currentTarget || form;
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;

    if (d.accelMode) {
      switchAccelMode(d.accelMode);
    } else if (d.spMode) {
      switchSecondPassMode(d.spMode);
    } else if (d.seedMode) {
      S.seedMode = d.seedMode;
      if ((S.seedMode === 'fixed' || S.seedMode === 'inc') && (S.form.seed === '' || S.form.seed == null || Number(S.form.seed) < 0)) {
        const nv = S.seedMode === 'fixed' ? Math.floor(Math.random() * 2147483647) : 0;
        S.form.seed = nv;
        const el = $('#f_seed');
        if (el) el.value = nv;
      }
      $$('[data-seed-mode]').forEach((btn) => btn.classList.toggle('on', btn.dataset.seedMode === S.seedMode));
      schedulePreview();
    } else if (d.seed) {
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
      if (def.type === 'dir') renderForm();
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
      insertAtCursor($('#f_prompt'), refTag(r, idx));
      S.form.prompt = $('#f_prompt').value;
      syncPromptHighlight();
      schedulePreview();
    } else if (d.loradel != null) {
      S.loras.splice(Number(d.loradel), 1);
      renderForm(); schedulePreview();
    } else if (b.id === 'btnAddLora') {
      S.loras.push({ file: '', strength: 1, mode: 'none' });
      renderForm(); schedulePreview();
    } else if (d.fileclear) {
      S.form[d.fileclear] = '';
      renderForm(); schedulePreview();
    } else if (d.dirclear) {
      S.form[d.dirclear] = '';
      renderForm(); schedulePreview();
    } else if (d.dirpick) {
      const k = d.dirpick;
      const def = S.schema.params[k] || {};
      const origText = b.textContent;
      b.disabled = true;
      b.textContent = '选择中…';
      api('/api/pick-dir', {
        method: 'POST',
        body: JSON.stringify({ initial: S.form[k] || '', title: def.label || '选择目录' }),
      }).then((r) => {
        if (r && r.path) {
          S.form[k] = r.path;
          renderForm();
          schedulePreview();
        }
      }).catch((err) => {
        toast('选择目录失败：' + (err.message || err), 'err');
      }).finally(() => {
        b.disabled = false;
        b.textContent = origText;
      });
    } else if (d.filelib) {
      const panel = host.querySelector(`[data-filelib-panel="${CSS.escape(d.filelib)}"]`);
      if (panel) panel.classList.toggle('hidden');
    } else if (d.filepickItem) {
      S.form[d.filepickItem] = d.path || '';
      renderForm(); schedulePreview();
    } else if (d.reflib) {
      openRefLibModal();
    } else if (d.refmoddel != null) {
      S.refmods.splice(Number(d.refmoddel), 1);
      renderForm(); schedulePreview();
    } else if (b.id === 'btnAddRefmod') {
      S.refmods.push({ name: '', strength: 1, copies: '' });
      renderForm(); schedulePreview();
    } else if (d.extdel != null) {
      S.extends.splice(Number(d.extdel), 1);
      renderForm(); schedulePreview();
    } else if (b.id === 'btnAddExtend') {
      S.extends.push({ path: '', frames: '', at: '', noAudio: false, soft: false });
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

  roots.forEach((el) => {
    el.oninput = onInputOrChange;
    el.onchange = onInputOrChange;
    el.onclick = onClick;
  });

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
    drop.onclick = (e) => {
      if (e.target.closest('[data-reflib]')) return;
      pickFiles(true);
    };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = async (e) => {
      e.preventDefault(); drop.classList.remove('over');
      if (e.dataTransfer.files.length) await uploadFiles(e.dataTransfer.files, true);
    };
  }

  $$('#paramForm [data-filepick], #createForm [data-filepick]').forEach((fp) => {
    const key = fp.dataset.filepick;
    const accept = fp.dataset.accept || 'image,video';
    fp.onclick = (e) => {
      if (e.target.closest('[data-filelib]')) return;
      pickFileForField(key, accept);
    };
    fp.ondragover = (e) => { e.preventDefault(); fp.classList.add('over'); };
    fp.ondragleave = () => fp.classList.remove('over');
    fp.ondrop = async (e) => {
      e.preventDefault(); e.stopPropagation(); fp.classList.remove('over');
      if (e.dataTransfer.files.length) await uploadFileForField(e.dataTransfer.files[0], key);
    };
  });

  $$('#paramForm details[data-group], #createForm details[data-group]').forEach((det) => {
    det.addEventListener('toggle', () => {
      S.openGroups[det.dataset.group] = det.open;
      saveDraft();
    });
  });

  bindPromptEnhancements();
}

function syncPromptHighlight() {
  const ta = $('#f_prompt');
  const bd = $('#promptBackdrop');
  if (!ta || !bd) return;
  bd.style.width = ta.clientWidth + 'px';
  bd.style.height = ta.clientHeight + 'px';
  const counts = { image: 0, video: 0, audio: 0 };
  for (const r of S.refs) counts[r.kind === 'video' ? 'video' : r.kind === 'audio' ? 'audio' : 'image']++;
  const text = ta.value || '';
  const re = /<(Picture|Video|Audio)\s+(\d+)>/gi;
  let html = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    html += esc(text.slice(last, m.index));
    const kindWord = m[1].toLowerCase();
    const num = Number(m[2]);
    const kindKey = kindWord === 'video' ? 'video' : kindWord === 'audio' ? 'audio' : 'image';
    const valid = num >= 1 && num <= counts[kindKey];
    const cls = valid ? (kindKey === 'video' ? 'vid' : kindKey === 'audio' ? 'aud' : 'img') : 'invalid';
    html += `<mark class="ref-hl ${cls}">${esc(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  html += esc(text.slice(last));
  if (text.endsWith('\n')) html += ' ';
  bd.innerHTML = html;
  bd.scrollTop = ta.scrollTop;
  bd.scrollLeft = ta.scrollLeft;
}

function bindPromptEnhancements() {
  const ta = $('#f_prompt');
  const menu = $('#atMenu');
  if (!ta) return;
  syncPromptHighlight();
  ta.addEventListener('scroll', () => {
    const bd = $('#promptBackdrop');
    if (bd) { bd.scrollTop = ta.scrollTop; bd.scrollLeft = ta.scrollLeft; }
  });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => syncPromptHighlight()).observe(ta);
  }
  if (!menu) return;

  let atStart = -1;
  let activeIdx = 0;
  let items = [];

  const closeMenu = () => {
    atStart = -1;
    items = [];
    menu.classList.add('hidden');
    menu.innerHTML = '';
  };

  const applyItem = (idx) => {
    const it = items[idx];
    if (!it || atStart < 0) return;
    const pos = ta.selectionStart ?? ta.value.length;
    ta.value = ta.value.slice(0, atStart) + it.tag + ta.value.slice(pos);
    const nextPos = atStart + it.tag.length;
    ta.focus();
    ta.selectionStart = ta.selectionEnd = nextPos;
    S.form.prompt = ta.value;
    closeMenu();
    syncPromptHighlight();
    schedulePreview();
  };

  const renderMenu = () => {
    const pos = ta.selectionStart ?? 0;
    const before = ta.value.slice(0, pos);
    const m = before.match(/(?:^|[\s,.;:!?()[\]{}"'，。！？、；：（【])@([^\s@<>]*)$/);
    if (!m) { closeMenu(); return; }
    const q = m[1].toLowerCase();
    atStart = pos - m[1].length - 1;
    const all = S.refs.map((r, i) => ({
      r, tag: refTag(r, i),
      cls: r.kind === 'video' ? 'video' : r.kind === 'audio' ? 'audio' : '',
    }));
    items = all.filter((it) => !q || it.tag.toLowerCase().includes(q) || String(it.r.name || '').toLowerCase().includes(q));
    activeIdx = 0;
    if (!all.length) {
      menu.innerHTML = '<div class="at-empty">暂无参考素材，请先在上方添加</div>';
      menu.classList.remove('hidden');
      return;
    }
    if (!items.length) { closeMenu(); return; }
    menu.innerHTML = items.map((it, i) => `
      <div class="at-item ${i === 0 ? 'active' : ''}" data-atidx="${i}" role="option">
        <div class="at-item-thumb">${refThumbHtml(it.r, '')}</div>
        <span class="ref-badge ${it.cls}">${esc(it.tag)}</span>
        <span class="at-item-name">${esc(it.r.name || '')}</span>
      </div>`).join('');
    menu.classList.remove('hidden');
  };

  ta.addEventListener('input', () => {
    syncPromptHighlight();
    renderMenu();
  });
  ta.addEventListener('click', renderMenu);
  ta.addEventListener('blur', () => setTimeout(closeMenu, 120));
  ta.addEventListener('keydown', (e) => {
    if (menu.classList.contains('hidden') || !items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % items.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + items.length) % items.length;
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      applyItem(activeIdx);
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
      return;
    } else {
      return;
    }
    $$('.at-item', menu).forEach((el, i) => el.classList.toggle('active', i === activeIdx));
    const act = $('.at-item.active', menu);
    if (act) act.scrollIntoView({ block: 'nearest' });
  });
  menu.addEventListener('mousedown', (e) => {
    const el = e.target.closest('[data-atidx]');
    if (!el) return;
    e.preventDefault();
    applyItem(Number(el.dataset.atidx));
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
    if (key === 'promptNeg') {
      const negGroup = $('[data-group="prompt_neg"]');
      if (negGroup) negGroup.classList.toggle('hidden', !show);
    }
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
  f.extends = S.extends.filter((e) => e && e.path).map((e) => ({
    path: e.path,
    frames: e.frames,
    at: e.at,
    noAudio: !!e.noAudio,
    soft: !!e.soft,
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
    extends: '续写', dubVideo: '配音', fromFile: '复用参数', guidance: '引导策略',
    slg: 'SLG', prefixNoiseAug: '前缀噪声', metadata: '元数据', offline: '离线模式', refinerResidency: 'Refiner',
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
      ? ($('#createForm [data-shot-key="prompt"]') || $('#f_prompt') || $('#f_engineMode'))
      : (firstKey && $(`#f_${firstKey}`));
    if (el) el.focus();
    return;
  }
  if (S.seedMode === 'random') {
    const nv = Math.floor(Math.random() * 2147483647);
    S.form.seed = nv;
    const seedEl = $('#f_seed');
    if (seedEl) seedEl.value = nv;
  }
  const form = buildFormPayload();
  if (S.seedMode === 'inc') {
    const nextSeed = Math.max(0, Math.round(Number(S.form.seed) || 0)) + 1;
    S.form.seed = nextSeed;
    const seedEl = $('#f_seed');
    if (seedEl) seedEl.value = nextSeed;
    schedulePreview();
  }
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
    if (S.outputs.length) renderGallery();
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
    $('#monBar').style.width = '0%';
    $('#monHw').textContent = '等待任务启动…';
    ['#mWall', '#mEncode', '#mSample', '#mDecode', '#mEngine'].forEach((id) => { $(id).textContent = '—'; });
    $('#monReuse').disabled = true;
    $('#monRerun').disabled = true;
    $('#monLogs').disabled = true;
    $('#monCli').disabled = true;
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
  const isLatentOut = /\.safetensors$/i.test(String(j.outputPath || j.outputUrl || ''));
  const displayUrl = (isLatentOut && j.previewUrl) ? j.previewUrl : j.outputUrl;
  if (displayUrl && !isBusy) {
    const curVid = stage.querySelector('video');
    const brokenVid = curVid && curVid.error;
    if (S.heroUrl !== displayUrl || brokenVid) {
      S.heroUrl = displayUrl;
      S.livePreview = null;
      const isVid = /\.(mp4|webm)$/i.test(displayUrl);
      const src = brokenVid ? `${displayUrl}${displayUrl.includes('?') ? '&' : '?'}t=${Date.now()}` : displayUrl;
      const pill = isLatentOut && j.previewUrl
        ? `<span class="live-pill">第 ${esc((j.form && j.form.stopAfterStep) || '?')} 步停步预览 · 已保存 Latent</span>`
        : '';
      stage.innerHTML = isVid
        ? `${pill}<video src="${esc(src)}" controls preload="metadata" playsinline></video>`
        : `${pill}<img src="${esc(src)}" alt="成片预览">`;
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

  const bar = $('#monBar');
  bar.style.width = pct + '%';
  bar.parentElement.classList.toggle('done', j.status === 'done');
  bar.parentElement.classList.toggle('failed', j.status === 'failed');

  // 当前进行状态
  let curActivity = '';
  if (j.status === 'failed') {
    curActivity = st.error ? `错误: ${st.error}` : '任务失败';
  } else if (j.status === 'cancelled') {
    curActivity = '已取消';
  } else if (j.status === 'done') {
    curActivity = '已完成';
  } else if (j.status === 'queued' || j.phase === 'queued') {
    curActivity = '排队等待中…';
  } else if (j.status === 'running') {
    const detail = [];
    if (st.shot && st.shot.total) detail.push(`分镜 ${st.shot.cur}/${st.shot.total}`);
    if (j.phase === 'sampling' && st.step && st.totalSteps) detail.push(`第 ${st.step}/${st.totalSteps} 步`);
    const label = j.phase === 'ready' ? '模型已就绪'
      : j.phase === 'done' ? '正在保存收尾'
      : `正在${phaseName[j.phase] || '执行'}`;
    curActivity = detail.length ? `${label}（${detail.join(' · ')}）` : `${label}…`;
  } else {
    curActivity = phaseName[j.phase] || statusMap[j.status] || '等待任务启动…';
  }
  $('#monHw').textContent = curActivity;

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

  const extraParts = [];
  if (st.vram) extraParts.push(`显存 ${st.vram.usedGb} / ${st.vram.totalGb} GB`);
  else if (st.peakMib) extraParts.push(`显存峰值 ${(st.peakMib / 1024).toFixed(1)} GiB`);
  if (st.resident) extraParts.push(`显存驻留 ${st.resident.cur}/${st.resident.total} 层`);
  if (st.attention) extraParts.push(st.sparkFallback ? `注意力 ${st.attention} (回退 ${st.sparkFallback})` : `注意力 ${st.attention}`);
  if (st.ditStream) extraParts.push(`流送层 ${st.ditStream.streamed}/${st.ditStream.total}`);
  if (st.cacheState) extraParts.push(`缓存 ${st.cacheState}`);
  if (st.clip && st.clip.cacheHit !== undefined) extraParts.push(`clip命中:${st.clip.cacheHit ? '是' : '否'}`);
  $('#monExtra').textContent = extraParts.join(' · ');
  $('#monInlineCmd').textContent = j.cmd || 'tela render';
  if (S.inlineLogJobId !== j.id) {
    S.inlineLogJobId = j.id;
    loadInlineLogs(j.id);
  }
  $('#monReuse').disabled = !j.form;
  $('#monRerun').disabled = !j.form;
  $('#monLogs').disabled = false;
  $('#monCli').disabled = false;
  $('#monCancel').classList.toggle('hidden', !(j.status === 'running' || j.status === 'queued'));

  const spBtn = $('#monSecondPass');
  if (spBtn) {
    const canSend = j.status === 'done' && /\.safetensors$/i.test(String(j.outputPath || ''));
    spBtn.classList.toggle('hidden', !canSend);
    spBtn.disabled = !canSend;
  }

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
    if (j.id === cliModalJobId) {
      const ce = $('#cliElapsed');
      if (ce) ce.textContent = text;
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
  const scnSel = $('#scenarioSelect');
  if (scnSel) scnSel.value = S.scenario;

  S.refs = Array.isArray(f.refs)
    ? f.refs.map((r) => ({
        ...r,
        size: typeof r.size === 'number' || /^\d{5,}$/.test(String(r.size || '')) ? '' : (r.size || ''),
      }))
    : [];
  S.refmods = Array.isArray(f.refmods) ? f.refmods.map((m) => ({ ...m })) : [];
  S.extends = Array.isArray(f.extends) ? f.extends.map((e) => ({ ...e })) : [];
  S.loras = Array.isArray(f.loras) ? f.loras.map((l) => ({ ...l })) : [];
  S.quant = f.quant && typeof f.quant === 'object' ? { ...f.quant } : {};
  delete f.refs; delete f.refmods; delete f.extends; delete f.loras; delete f.quant; delete f.scenario;
  S.form = f;
  S.accelMode = inferAccelMode(S.form);
  if (S.accelMode === 'tela') S.accelProfiles.tela = pickTelaAccel(S.form);
  S.touched = true;
  if (randSeedAndRun) {
    S.form.seed = Math.floor(Math.random() * 2147483647);
  } else {
    S.seedMode = Number(S.form.seed) === -1 ? 'random' : 'fixed';
  }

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

function connectGlobalEvents() {
  if (S.globalEs) { try { S.globalEs.close(); } catch (e) {} }
  const es = new EventSource('/api/events');
  S.globalEs = es;
  let opened = false;

  es.addEventListener('open', () => {
    if (opened) loadJobs();
    opened = true;
  });
  es.addEventListener('job:created', (ev) => {
    const j = JSON.parse(ev.data);
    S.jobs.set(j.id, j);
    const cur = S.jobs.get(S.monitorJobId);
    const curBusy = cur && (cur.status === 'running' || cur.status === 'queued');
    if (!curBusy && (j.status === 'running' || !S.monitorJobId)) {
      S.monitorJobId = j.id;
      attachStream(j.id);
    }
    renderJobs();
    renderMonitor();
  });
  es.addEventListener('job:update', (ev) => {
    const j = JSON.parse(ev.data);
    S.jobs.set(j.id, j);
    if (j.status === 'running') {
      const cur = S.jobs.get(S.monitorJobId);
      if (!cur || cur.status !== 'running') {
        S.monitorJobId = j.id;
        attachStream(j.id);
      }
    }
    renderJobs();
    if (S.monitorJobId === j.id) renderMonitor();
  });
  es.addEventListener('job:removed', (ev) => {
    const { id } = JSON.parse(ev.data);
    if (!S.jobs.delete(id)) return;
    if (S.monitorJobId === id) {
      const next = Array.from(S.jobs.values()).sort((a, b) => b.createdAt - a.createdAt)[0];
      S.monitorJobId = next ? next.id : null;
    }
    renderJobs();
    renderMonitor();
  });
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
    if (cliModalJobId === id) fillCliModal(d.job, d.cli);
  });
  es.addEventListener('update', (ev) => {
    const j = JSON.parse(ev.data);
    S.jobs.set(id, j);
    renderJobs();
    if (S.monitorJobId === id) renderMonitor();
    if (modalJobId === id) fillModal(j, null);
    if (cliModalJobId === id) fillCliModal(j, null);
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
    if (cliModalJobId === id) renderCliMeta(j);
  });
  es.addEventListener('log', (ev) => {
    const d = JSON.parse(ev.data);
    if (modalJobId === id) appendLog(d.entry);
    if (S.monitorJobId === id) appendLogTo($('#monInlineLog'), d.entry, false);
  });
  es.addEventListener('cli', (ev) => {
    const d = JSON.parse(ev.data);
    if (cliModalJobId === id) appendCliLine(d.entry);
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
  if (st.cacheState || st.clip) {
    const cacheTxt = [st.cacheState, st.clip && st.clip.cacheHit !== undefined ? `clip命中:${st.clip.cacheHit ? '是' : '否'}` : ''].filter(Boolean).join(' · ');
    if (cacheTxt) rows.push(['缓存状态', cacheTxt]);
  }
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
  if (entry.replace && pre.lastElementChild) {
    pre.lastElementChild.className = 'l-' + (entry.level || 'info');
    pre.lastElementChild.textContent = entry.text;
  } else {
    const div = document.createElement('div');
    div.className = 'l-' + (entry.level || 'info');
    div.textContent = entry.text;
    pre.appendChild(div);
    while (pre.childElementCount > 1500) pre.removeChild(pre.firstChild);
  }
  if (!noScroll && nearBottom) pre.scrollTop = pre.scrollHeight;
}

function appendLog(entry, noScroll) {
  const pre = $('#modalLog');
  if (entry.replace && pre.lastElementChild) {
    pre.lastElementChild.className = 'l-' + (entry.level || 'info');
    pre.lastElementChild.textContent = entry.text;
  } else {
    const div = document.createElement('div');
    div.className = 'l-' + (entry.level || 'info');
    div.textContent = entry.text;
    pre.appendChild(div);
    while (pre.childElementCount > 3000) pre.removeChild(pre.firstChild);
  }
  if ($('#logAutoScroll').checked && !noScroll) pre.scrollTop = pre.scrollHeight;
}

function closeModal() {
  $('#jobModal').classList.add('hidden');
  modalJobId = null;
}

let cliModalJobId = null;

async function openCliModal(id) {
  cliModalJobId = id;
  $('#cliModal').classList.remove('hidden');
  try {
    const r = await api('/api/jobs/' + id);
    S.jobs.set(id, r.job);
    fillCliModal(r.job, r.cli || []);
    if (r.job.status === 'running') attachStream(id);
  } catch (e) {
    toast('无法加载 CLI 实况：' + e.message, 'err');
  }
}

function renderCliMeta(j) {
  const st = j.state || {};
  const statusMap = { queued: '排队中', running: '运行中', done: '完成', failed: '失败', cancelled: '已取消' };
  const phaseName = {
    queued: '排队中', starting: '加载模型', loading: '加载模型', ready: '就绪',
    prompt: '编码提示词', encode: '编码提示词', sampling: 'DiT 采样', decode: 'VAE 解码',
    done: '已完成', failed: '失败', cancelled: '已取消',
  };
  const stepTxt = st.step && st.totalSteps ? `${st.step}/${st.totalSteps}` : `${Math.round(j.status === 'done' ? 100 : (j.progress || 0))}%`;
  const parts = [
    `<span class="job-status ${esc(j.status || '')}">${esc(statusMap[j.status] || j.status)}</span>`,
    j.pid ? `<span>PID <b>${esc(j.pid)}</b></span>` : '<span>PID <b>—</b></span>',
    `<span>用时 <b id="cliElapsed">${esc(fmtSec(j.elapsedSec || 0))}</b></span>`,
    `<span>阶段 <b>${esc(phaseName[j.phase] || j.phase || '—')}</b></span>`,
    `<span>进度 <b>${esc(stepTxt)}</b></span>`,
  ];
  if (st.secPerStep) parts.push(`<span>单步 <b>${esc(st.secPerStep.toFixed(2))} s</b></span>`);
  if (st.vram) parts.push(`<span>显存 <b>${esc(st.vram.usedGb)}/${esc(st.vram.totalGb)} GB</b></span>`);
  if (j.exitCode !== null && j.exitCode !== undefined) parts.push(`<span>退出码 <b>${esc(j.exitCode)}</b></span>`);
  $('#cliMeta').innerHTML = parts.join('');
}

function fillCliModal(j, cliLines) {
  $('#cliModalTitle').textContent = 'CLI 实况 · ' + (j.id || '').slice(-8);
  renderCliMeta(j);
  if (cliLines) {
    const pre = $('#cliLog');
    pre.innerHTML = '';
    if (!cliLines.length) {
      appendCliLine({ text: '暂无实时 CLI 输出（旧任务或历史记录仅保留结构化日志，新任务启动后将实时流式显示）', stream: 'err', partial: false }, true);
    } else {
      for (const e of cliLines) appendCliLine(e, true);
    }
    pre.scrollTop = pre.scrollHeight;
  }
  $('#cliCancel').classList.toggle('hidden', !(j.status === 'running' || j.status === 'queued'));
}

function appendCliLine(entry, noScroll) {
  const pre = $('#cliLog');
  if (!pre || !entry) return;
  const stream = entry.stream || 'out';
  const cls = stream === 'cmd' ? 'l-cmd' : stream === 'err' ? 'l-stderr' : 'l-info';
  const last = pre.lastElementChild;
  const txt = entry.text === '' ? '\n' : entry.text;
  if (last && last.dataset.partial === '1' && last.dataset.stream === stream) {
    last.className = cls;
    last.dataset.partial = entry.partial ? '1' : '0';
    last.textContent = txt;
  } else {
    const div = document.createElement('div');
    div.className = cls;
    div.dataset.stream = stream;
    if (entry.partial) div.dataset.partial = '1';
    div.textContent = txt;
    pre.appendChild(div);
    while (pre.childElementCount > 20000) pre.removeChild(pre.firstChild);
  }
  if ($('#cliAutoScroll').checked && !noScroll) pre.scrollTop = pre.scrollHeight;
}

function closeCliModal() {
  $('#cliModal').classList.add('hidden');
  cliModalJobId = null;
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
          <div class="queue-item-meta" title="${esc(meta || fmtTime(j.createdAt))}">${esc(meta || fmtTime(j.createdAt))}</div>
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
function resolveMediaPreview(val) {
  const norm = String(val || '').replace(/\\/g, '/');
  const normLow = norm.toLowerCase();
  const up = Array.isArray(S.uploads) ? S.uploads.find((u) => u && String(u.path || '').replace(/\\/g, '/').toLowerCase() === normLow) : null;
  if (up) return { url: up.url || ('/uploads/' + encodeURIComponent(up.stored || up.name)), kind: up.kind || 'file', name: up.name };
  const outDir = S.schema && S.schema.config && S.schema.config.outputDir
    ? S.schema.config.outputDir.replace(/\\/g, '/').replace(/\/$/, '') : '';
  if (outDir && Array.isArray(S.outputs)) {
    const out = S.outputs.find((o) => o && (outDir + '/' + o.name).toLowerCase() === normLow);
    if (out) return { url: out.url, kind: out.kind || 'file', name: out.name };
  }
  const kind = /\.(png|jpe?g|webp|gif|bmp)$/i.test(norm) ? 'image'
    : /\.(mp4|mov|webm|mkv|avi)$/i.test(norm) ? 'video'
    : /\.(wav|mp3|flac|ogg|m4a|aac|opus)$/i.test(norm) ? 'audio' : 'file';
  const name = norm.split('/').pop() || val;
  const upDir = S.schema && S.schema.config && S.schema.config.uploadDir
    ? S.schema.config.uploadDir.replace(/\\/g, '/').replace(/\/$/, '') : '';
  if (upDir && normLow.startsWith(upDir.toLowerCase() + '/')) {
    const rel = norm.slice(upDir.length + 1);
    return { url: '/uploads/' + rel.split('/').map(encodeURIComponent).join('/'), kind, name };
  }
  if (outDir && normLow.startsWith(outDir.toLowerCase() + '/')) {
    const rel = norm.slice(outDir.length + 1);
    return { url: '/files/' + rel.split('/').map(encodeURIComponent).join('/'), kind, name };
  }
  return { url: '', kind, name };
}

function getFileLibraryItems(accept, limit = 24) {
  const kinds = new Set(String(accept || 'image,video').split(',').map((s) => s.trim()).filter(Boolean));
  const outDir = S.schema && S.schema.config && S.schema.config.outputDir
    ? S.schema.config.outputDir.replace(/\\/g, '/').replace(/\/$/, '') : '';
  const items = [];
  for (const u of (S.uploads || [])) {
    if (u && kinds.has(u.kind)) items.push({ path: u.path, stored: u.stored || '', url: u.url || ('/uploads/' + encodeURIComponent(u.stored || u.name)), kind: u.kind, name: u.name });
  }
  if (outDir) {
    for (const o of (S.outputs || [])) {
      if (o && kinds.has(o.kind)) items.push({ path: outDir + '/' + o.name, url: o.url, kind: o.kind, name: o.name });
    }
  }
  return Number.isFinite(limit) ? items.slice(0, limit) : items;
}

function getFilteredRefLibItems() {
  const q = (S.refLibQuery || '').trim().toLowerCase();
  const kind = S.refLibFilter || 'all';
  return getFileLibraryItems('image,video,audio', Infinity).filter((it) => {
    if (kind !== 'all' && it.kind !== kind) return false;
    if (q && !String(it.name || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderRefLibModal() {
  const filterWrap = $('#refLibFilter');
  if (filterWrap) {
    for (const btn of filterWrap.querySelectorAll('[data-rlf]')) {
      btn.classList.toggle('active', btn.dataset.rlf === (S.refLibFilter || 'all'));
    }
  }
  const items = getFilteredRefLibItems();
  const picked = new Set(S.refs.map((r) => r && r.path).filter(Boolean));
  const grid = $('#refLibGrid');
  if (grid) {
    grid.innerHTML = items.length
      ? items.map((it, i) => `
        <button type="button" class="reflib-card ${picked.has(it.path) ? 'is-picked' : ''}" data-rlpick="${i}" title="${esc(it.path)}">
          <div class="reflib-media">
            ${fileLibThumbHtml(it)}
            <span class="reflib-kind">${esc(UPLOAD_KIND_LABEL[it.kind] || '文件')}</span>
            ${picked.has(it.path) ? '<span class="reflib-badge">已选</span>' : ''}
          </div>
          <span class="reflib-name">${esc(it.name)}</span>
        </button>`).join('')
      : '<div class="reflib-empty">没有匹配的素材</div>';
  }
  const hint = $('#refLibHint');
  if (hint) hint.textContent = S.refs.length ? `已添加 ${S.refs.length} 个参考素材` : '点击卡片加入参考素材';
}

function openRefLibModal() {
  const inp = $('#refLibSearch');
  if (inp) inp.value = S.refLibQuery || '';
  renderRefLibModal();
  $('#refLibModal').classList.remove('hidden');
}

function pickFileForField(key, accept) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = String(accept || 'image,video').split(',').map((k) => `${k.trim()}/*`).join(',');
  inp.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none;';
  document.body.appendChild(inp);
  inp.onchange = async () => {
    try {
      if (inp.files && inp.files[0]) await uploadFileForField(inp.files[0], key);
    } finally { inp.remove(); }
  };
  inp.addEventListener('cancel', () => inp.remove(), { once: true });
  inp.click();
}

async function uploadFileForField(file, key) {
  const fd = new FormData();
  fd.append('file', file, file.name);
  try {
    const r = await api('/api/upload', { method: 'POST', body: fd });
    const f = r.files && r.files[0];
    if (!f) return;
    S.uploads.unshift(f);
    S.form[key] = f.path;
    renderUploads();
    renderForm();
    schedulePreview();
    toast(`已选择 ${f.name}`, 'ok');
  } catch (e) {
    toast('上传失败：' + e.message, 'err');
  }
}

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
      if (asRef) S.refs.push({ path: f.path, name: f.name, kind: f.kind, stored: f.stored || '', url: f.url || '', size: '', window: '' });
    }
    renderUploads();
    if (asRef) { renderForm(); schedulePreview(); }
    toast(`已上传 ${r.files.length} 个文件`, 'ok');
  } catch (e) {
    toast('上传失败：' + e.message, 'err');
  }
}

function fileListSig(files) {
  if (!Array.isArray(files) || !files.length) return '';
  return files.map((f) => `${f.name}|${f.size}|${f.mtime}`).join('\n');
}

async function loadUploads(silent) {
  try {
    const r = await api('/api/uploads');
    const changed = fileListSig(r.files) !== fileListSig(S.uploads);
    S.uploads = r.files;
    if (changed || !silent) renderUploads();
  } catch (e) { if (!silent) toast('读取素材失败：' + e.message, 'err'); }
}

const UPLOAD_KIND_LABEL = { image: '图片', video: '视频', audio: '音频', file: '文件' };

function getFilteredUploads() {
  const q = (S.uploadsQuery || '').trim().toLowerCase();
  const kind = S.uploadsFilter || 'all';
  return S.uploads.filter((f) => {
    if (kind !== 'all' && f.kind !== kind) return false;
    if (q && !String(f.name || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderUploads() {
  const counts = { all: S.uploads.length, image: 0, video: 0, audio: 0 };
  let totalBytes = 0;
  for (const f of S.uploads) {
    if (counts[f.kind] !== undefined) counts[f.kind]++;
    totalBytes += Number(f.size) || 0;
  }
  const filterWrap = $('#uploadsFilter');
  if (filterWrap) {
    for (const btn of filterWrap.querySelectorAll('[data-uf]')) {
      const k = btn.dataset.uf;
      btn.classList.toggle('active', k === (S.uploadsFilter || 'all'));
      const em = btn.querySelector('em');
      if (em && counts[k] !== undefined) em.textContent = counts[k];
    }
  }
  const list = getFilteredUploads();
  $('#cntUploads').textContent = S.uploads.length;
  $('#uploadsCount').textContent = list.length === S.uploads.length
    ? `${S.uploads.length} 个文件 · ${fmtBytes(totalBytes)}`
    : `${list.length} / ${S.uploads.length} 个文件`;

  const isEmpty = list.length === 0;
  $('#uploadsEmpty').classList.toggle('hidden', !isEmpty);
  if (isEmpty) {
    $('#uploadsEmptyTitle').textContent = S.uploads.length ? '没有匹配的素材' : '没有上传的素材';
    $('#uploadsEmptyHint').textContent = S.uploads.length
      ? '请调整筛选类型或搜索关键词'
      : '参考图、参考视频、音频会上传到这里，也可直接拖入窗口任意位置';
  }

  $('#uploadList').innerHTML = list.map((f) => {
    const idx = S.uploads.indexOf(f);
    const url = '/uploads/' + encodeURIComponent(f.stored || f.name);
    const thumb = f.kind === 'image' ? `<img src="${url}" alt="${esc(f.name)}" loading="lazy" data-name="${esc(f.name)}" onerror="window.__thumbErr(this,'image')">`
      : f.kind === 'video' ? `<video src="${url}" muted preload="metadata" playsinline data-name="${esc(f.name)}" onerror="window.__thumbErr(this,'video')"></video>`
      : mediaPlaceholderHtml(f.kind || 'file', f.name);
    const firstBtn = f.kind === 'image'
      ? `<button type="button" class="btn ghost sm" data-setfirst="${idx}" title="设为首帧关键帧">首帧</button>`
      : '';
    return `
      <div class="up-card" data-up="${idx}">
        <div class="up-card-media" data-uppreview="${idx}" title="点击预览">
          ${thumb}
          <span class="up-card-tag">${esc(UPLOAD_KIND_LABEL[f.kind] || '文件')}</span>
          <button type="button" class="up-card-del" data-delupload="${idx}" title="删除">×</button>
        </div>
        <div class="up-card-body">
          <div class="up-name" data-uppreview="${idx}" title="${esc(f.path)}">${esc(f.name)}</div>
          <div class="up-sub">${fmtBytes(f.size)} · ${fmtDateTime(f.mtime).slice(5, 16)}</div>
          <div class="up-acts">
            <button type="button" class="btn ghost sm" data-addref="${idx}">用作参考</button>
            ${firstBtn}
          </div>
        </div>
      </div>`;
  }).join('');
}

async function loadOutputs(silent, force = false) {
  try {
    const r = await api('/api/outputs');
    const changed = fileListSig(r.files) !== fileListSig(S.outputs);
    S.outputs = r.files;
    if (changed || !silent || force) renderGallery(Boolean(force));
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

function findJobForOutput(f) {
  if (!f) return null;
  let best = null;
  for (const j of S.jobs.values()) {
    if ((j.kind && j.kind !== 'render') || !j.form) continue;
    const base = j.outputPath ? String(j.outputPath).replace(/\\/g, '/').split('/').pop() : '';
    if (j.outputUrl === f.url || (base && base === f.name)) {
      if (!best || (j.createdAt || 0) > (best.createdAt || 0)) best = j;
    }
  }
  return best;
}

function renderGallery(force = false) {
  $('#galleryEmpty').classList.toggle('hidden', S.outputs.length > 0);
  $('#galleryCount').textContent = S.outputs.length + ' 个文件';
  $('#cntGallery').textContent = S.outputs.length;
  $('#galleryPath').textContent = S.schema ? S.schema.config.outputDir : '';

  const box = $('#gallery');
  const existing = new Map();
  if (force) {
    box.innerHTML = '';
  } else {
    for (const el of Array.from(box.children)) {
      if (el.dataset.outkey) existing.set(el.dataset.outkey, el);
    }
  }

  S.outputs.forEach((f, i) => {
    const key = `${f.name}|${f.size}|${f.mtime}|${f.kind}`;
    let card = existing.get(key);
    if (card) {
      existing.delete(key);
    } else {
      card = document.createElement('div');
      card.className = 'thumb';
      card.dataset.outkey = key;
      const media = f.kind === 'video'
        ? `<video src="${esc(f.url)}" muted preload="metadata" playsinline></video>`
        : `<img src="${esc(f.url)}" alt="${esc(f.name)}" loading="lazy">`;
      card.innerHTML = `${media}<span class="tag">${esc(f.kind === 'video' ? '视频' : '图片')}</span>`;
    }

    const idxStr = String(i);
    if (card.dataset.out !== idxStr) card.dataset.out = idxStr;

    const hasJob = Boolean(findJobForOutput(f));
    let reuseBtn = card.querySelector('.thumb-reuse');
    if (hasJob) {
      if (!reuseBtn) {
        reuseBtn = document.createElement('button');
        reuseBtn.type = 'button';
        reuseBtn.className = 'thumb-reuse';
        reuseBtn.title = '复用该成片的生成参数';
        reuseBtn.textContent = '复用';
        card.appendChild(reuseBtn);
      }
      if (reuseBtn.dataset.outreuse !== idxStr) reuseBtn.dataset.outreuse = idxStr;
    } else if (reuseBtn) {
      reuseBtn.remove();
    }

    if (box.children[i] !== card) box.insertBefore(card, box.children[i] || null);
  });

  for (const el of existing.values()) el.remove();
}

function fmtDateTime(t) {
  if (!t) return '—';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtAspect(w, h) {
  if (!w || !h) return '—';
  let a = Math.round(w), b = Math.round(h);
  while (b) { const t = a % b; a = b; b = t; }
  const rw = Math.round(w) / a, rh = Math.round(h) / a;
  if (rw <= 21 && rh <= 21) return `${rw}:${rh}`;
  return `${(w / h).toFixed(2)}:1`;
}

function renderPreviewMeta(info) {
  const el = $('#previewMeta');
  if (!el) return;
  const items = [];
  if (info.kind === 'image' || info.kind === 'video') {
    items.push(['比例', info.width && info.height ? fmtAspect(info.width, info.height) : '—']);
    items.push(['分辨率', info.width && info.height ? `${info.width} × ${info.height}` : '—']);
  }
  if (info.kind === 'video') {
    items.push(['帧率', info.fps ? `${info.fps} fps` : '—']);
  }
  if ((info.kind === 'video' || info.kind === 'audio') && Number.isFinite(info.duration) && info.duration > 0) {
    items.push(['时长', `${info.duration.toFixed(1)}s`]);
  }
  items.push(['文件大小', fmtBytes(info.size)]);
  items.push([info.ctime ? '创建时间' : '修改时间', fmtDateTime(info.ctime || info.mtime)]);
  el.innerHTML = items.map(([k, v]) => `<span class="pm-item"><span class="pm-k">${esc(k)}</span><span class="pm-v">${esc(v)}</span></span>`).join('');
}

function closePreviewModal() {
  S.previewFile = null;
  S.previewSource = 'output';
  $('#previewModal').classList.add('hidden');
  $('#previewBody').innerHTML = '';
  const metaEl = $('#previewMeta');
  if (metaEl) metaEl.innerHTML = '';
}

function openPreview(idx) {
  const f = S.outputs[idx];
  if (!f) return;
  S.previewFile = f;
  S.previewSource = 'output';
  const job = findJobForOutput(f);
  const info = {
    kind: f.kind,
    size: f.size,
    ctime: f.ctime || f.mtime,
    mtime: f.mtime,
    width: 0,
    height: 0,
    fps: job && job.form && Number(job.form.fps) > 0 ? Number(job.form.fps) : 0,
  };
  $('#previewTitle').textContent = f.name;
  $('#previewBody').innerHTML = f.kind === 'video'
    ? `<video src="${esc(f.url)}" controls preload="metadata" playsinline></video>`
    : `<img src="${esc(f.url)}" alt="${esc(f.name)}">`;
  renderPreviewMeta(info);
  const mediaEl = $('#previewBody').firstElementChild;
  if (mediaEl) {
    const onReady = () => {
      if (S.previewFile !== f) return;
      const w = f.kind === 'video' ? mediaEl.videoWidth : mediaEl.naturalWidth;
      const h = f.kind === 'video' ? mediaEl.videoHeight : mediaEl.naturalHeight;
      if (w && h) {
        info.width = w;
        info.height = h;
      }
      if (f.kind === 'video' && Number.isFinite(mediaEl.duration)) info.duration = mediaEl.duration;
      renderPreviewMeta(info);
    };
    mediaEl.addEventListener(f.kind === 'video' ? 'loadedmetadata' : 'load', onReady, { once: true });
  }
  api('/api/outputs/' + encodeURIComponent(f.name) + '/meta').then((r) => {
    if (!r || !r.meta || S.previewFile !== f || $('#previewModal').classList.contains('hidden')) return;
    if (r.meta.width) info.width = r.meta.width;
    if (r.meta.height) info.height = r.meta.height;
    if (r.meta.fps) info.fps = r.meta.fps;
    if (r.meta.duration) info.duration = r.meta.duration;
    if (r.meta.size != null) info.size = r.meta.size;
    if (r.meta.ctime) info.ctime = r.meta.ctime;
    renderPreviewMeta(info);
  }).catch(() => {});
  $('#previewDownload').href = f.url + '?download=1';
  $('#previewCopyPath').classList.add('hidden');
  $('#previewAddRef').classList.add('hidden');
  $('#previewSetFirst').classList.add('hidden');
  $('#previewReuseParams').classList.toggle('hidden', !job);
  $('#previewReuse').classList.toggle('hidden', f.kind !== 'video' && f.kind !== 'image');
  $('#previewModal').classList.remove('hidden');
}

function openUploadPreview(idx) {
  const f = S.uploads[idx];
  if (!f) return;
  const url = '/uploads/' + encodeURIComponent(f.stored || f.name);
  S.previewFile = f;
  S.previewSource = 'upload';
  const info = { kind: f.kind, size: f.size, mtime: f.mtime, width: 0, height: 0, duration: 0 };
  $('#previewTitle').textContent = f.name;
  if (f.kind === 'video') {
    $('#previewBody').innerHTML = `<video src="${esc(url)}" controls preload="metadata" playsinline></video>`;
  } else if (f.kind === 'image') {
    $('#previewBody').innerHTML = `<img src="${esc(url)}" alt="${esc(f.name)}">`;
  } else if (f.kind === 'audio') {
    $('#previewBody').innerHTML = `<audio src="${esc(url)}" controls preload="metadata"></audio>`;
  } else {
    $('#previewBody').innerHTML = `<div class="empty"><p>${esc(f.name)}</p><span>${esc(f.path)}</span></div>`;
  }
  renderPreviewMeta(info);
  const mediaEl = $('#previewBody').firstElementChild;
  if (mediaEl && (f.kind === 'image' || f.kind === 'video' || f.kind === 'audio')) {
    const ev = f.kind === 'image' ? 'load' : 'loadedmetadata';
    mediaEl.addEventListener(ev, () => {
      if (S.previewFile !== f) return;
      if (f.kind === 'image') {
        info.width = mediaEl.naturalWidth || 0;
        info.height = mediaEl.naturalHeight || 0;
      } else {
        info.width = mediaEl.videoWidth || 0;
        info.height = mediaEl.videoHeight || 0;
        if (Number.isFinite(mediaEl.duration)) info.duration = mediaEl.duration;
      }
      renderPreviewMeta(info);
    }, { once: true });
  }
  $('#previewDownload').href = url + '?download=1';
  $('#previewCopyPath').classList.remove('hidden');
  $('#previewAddRef').classList.remove('hidden');
  $('#previewSetFirst').classList.toggle('hidden', f.kind !== 'image');
  $('#previewReuseParams').classList.add('hidden');
  $('#previewReuse').classList.toggle('hidden', f.kind !== 'video' && f.kind !== 'image');
  $('#previewModal').classList.remove('hidden');
}

function syncEngineUI(resident) {
  const sel = $('#f_engineMode');
  if (sel) sel.value = S.engineMode || 'hud';
  const r = resident || (S.status && S.status.resident) || { state: 'stopped' };
  const isResidentMode = S.engineMode === 'resident';
  const isAlive = r.state !== 'stopped' && r.state !== 'error';
  const telaReady = !S.status || S.status.ok !== false;

  const btnStart = $('#btnStartResident');
  if (btnStart) {
    btnStart.classList.toggle('hidden', !(isResidentMode && !isAlive));
    btnStart.disabled = !telaReady;
    btnStart.title = telaReady ? '预热启动 tela serve 常驻进程' : 'Tela 不可用，无法启动常驻进程';
  }
  const showResidentCtrls = isResidentMode || isAlive;
  const freeTitle = r.state === 'ready' ? '调用 /free 热卸载显存并保留常驻进程' : '常驻服务未就绪，无法释放显存';
  const stopTitle = isAlive ? '终止 tela serve 常驻进程' : '当前无运行中的常驻进程';
  const btnFree = $('#btnFreeResident');
  if (btnFree) {
    btnFree.classList.toggle('hidden', !showResidentCtrls);
    btnFree.disabled = r.state !== 'ready';
    btnFree.title = freeTitle;
  }
  const btnStop = $('#btnReleaseResident');
  if (btnStop) {
    btnStop.classList.toggle('hidden', !showResidentCtrls);
    btnStop.disabled = !isAlive;
    btnStop.title = stopTitle;
  }

  // 顶栏：常驻模式显示常驻胶囊；其他模式显示独立的「释放显存」按钮
  const resWrap = $('#residentWrap');
  if (resWrap) resWrap.classList.toggle('hidden', !isResidentMode);
  const resPop = $('#residentPopover');
  if (resPop && !isResidentMode) resPop.classList.add('hidden');
  const btnQuickRelease = $('#btnQuickReleaseVram');
  if (btnQuickRelease) {
    btnQuickRelease.classList.toggle('hidden', isResidentMode);
    btnQuickRelease.classList.toggle('has-queue', isAlive);
    btnQuickRelease.title = isAlive
      ? '后台仍有常驻进程，点击停止并释放显存/内存'
      : '停止后台常驻进程以释放显存与内存';
  }
  const chip = $('#chipResident');
  const vramUsedMb = r.vramFreeMb != null && r.vramTotalMb != null ? Math.max(0, r.vramTotalMb - r.vramFreeMb) : null;
  const vramText = vramUsedMb != null
    ? `${(vramUsedMb / 1024).toFixed(1)}/${(r.vramTotalMb / 1024).toFixed(0)}G`
    : '';
  const stateLabel = r.state === 'ready'
    ? (r.vramLoaded === false ? '待命(已休眠)' : (vramText ? `就绪 ${vramText}` : '就绪'))
    : r.state === 'starting' ? '加载中…'
    : r.state === 'error' ? '异常'
    : '未启动';
  if (chip) {
    chip.className = 'chip chip-btn' + (r.state === 'ready' ? ' ok' : r.state === 'starting' ? ' busy' : r.state === 'error' ? ' bad' : '');
    const vEl = chip.querySelector('.v');
    if (vEl) vEl.textContent = stateLabel;
  }
  const popBadge = $('#resPopState');
  if (popBadge) popBadge.textContent = stateLabel;
  const popMeta = $('#resPopMeta');
  if (popMeta) {
    const ckName = (r.checkpoint || '默认预设').replace(/\.safetensors$/, '');
    const lines = [
      `端口：127.0.0.1:${r.port || 8765} · PID：${r.pid || '—'}`,
      `模型：${ckName}`,
    ];
    if (r.state === 'ready') {
      lines.push(`显存驻留：${r.vramLoaded === false ? '已休眠（下次请求自动恢复）' : '已加载'}${r.idleUnloadSeconds > 0 ? ` · 空闲 ${r.idleUnloadSeconds}s 卸载` : ''}`);
    }
    if (r.vramFreeMb != null && r.vramTotalMb != null) {
      lines.push(`显存可用：${r.vramFreeMb} / ${r.vramTotalMb} MB`);
    }
    popMeta.innerHTML = lines.map((l) => `<div>${esc(l)}</div>`).join('');
  }
  const popErr = $('#resPopErr');
  if (popErr) {
    popErr.textContent = r.error || '';
    popErr.classList.toggle('hidden', !r.error);
  }
  const popStart = $('#btnPopStartResident');
  if (popStart) {
    popStart.disabled = isAlive || !telaReady;
    popStart.title = !telaReady ? 'Tela 不可用' : isAlive ? '常驻服务已启动' : '预热启动常驻服务';
  }
  const popFree = $('#btnPopFreeResident');
  if (popFree) { popFree.disabled = r.state !== 'ready'; popFree.title = freeTitle; }
  const popStop = $('#btnPopStopResident');
  if (popStop) { popStop.disabled = !isAlive; popStop.title = stopTitle; }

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
      $('#chipGpu').className = 'chip bad chip-btn';
      $('#chipGpu').title = '点击打开环境配置向导';
      $('#chipGpu .v').textContent = r.error || '不可用';
      $('#buildInfo').textContent = r.setupState === 'missing_home' ? '未配置 Tela 主目录'
        : r.setupState === 'missing_bin' ? '缺少 tela.exe'
        : 'Tela 不可用';
      syncEngineUI(r.resident);
      if (window.TelaSetup && window.TelaSetup.onStatus) window.TelaSetup.onStatus(r);
      return;
    }
    $('#chipGpu').title = '';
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
    const vramUsed = vramFree != null && vramTotal != null ? Math.max(0, vramTotal - vramFree) : null;
    const ramUsed = ramAvail != null && ramTotal != null ? Math.max(0, ramTotal - ramAvail) : null;
    $('#chipVram .v').textContent = vramUsed != null ? `${(vramUsed / 1024).toFixed(1)}/${(vramTotal / 1024).toFixed(0)}G` : '—';
    $('#chipVram').title = vramUsed != null ? `已用显存 ${(vramUsed / 1024).toFixed(1)}G / ${(vramTotal / 1024).toFixed(0)}G（可用 ${(vramFree / 1024).toFixed(1)}G）` : '显存状态';
    $('#chipRam .v').textContent = ramUsed != null ? `${(ramUsed / 1024).toFixed(0)}/${(ramTotal / 1024).toFixed(0)}G` : '—';
    $('#chipRam').title = ramUsed != null ? `已用内存 ${(ramUsed / 1024).toFixed(0)}G / ${(ramTotal / 1024).toFixed(0)}G（可用 ${(ramAvail / 1024).toFixed(0)}G）` : '内存状态';

    const teChanged = autoSelectTextEncoder();
    if (prevNull || teChanged || force) renderForm();
    if (teChanged) schedulePreview();
    syncEngineUI(r.resident);
    const rmCount = (r.assets && Array.isArray(r.assets.refmods)) ? r.assets.refmods.length : 0;
    const cntRm = $('#cntRefmods');
    if (cntRm) cntRm.textContent = rmCount;
    if (window.TelaTools && window.TelaTools.onStatus) window.TelaTools.onStatus(r);
    if (window.TelaSetup && window.TelaSetup.onStatus) window.TelaSetup.onStatus(r);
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
  const hashMap = { monitor: 'monitor', outputs: 'gallery', gallery: 'gallery', uploads: 'uploads', refmod: 'refmod', quantize: 'quantize', decode: 'decode', pull: 'pull' };
  const h = hashMap[location.hash.replace('#', '')];
  if (h) switchTab(h);

  $('#btnSubmit').addEventListener('click', submitJob);
  $('#f_engineMode').addEventListener('change', async (e) => {
    const prevMode = S.engineMode;
    const nextMode = e.target.value;
    S.engineMode = nextMode;
    syncEngineUI();
    schedulePreview();
    const r = S.status && S.status.resident;
    if (prevMode === 'resident' && nextMode !== 'resident' && r && (r.state === 'ready' || r.state === 'starting')) {
      const vramHint = (r.vramFreeMb != null && r.vramTotalMb != null)
        ? `（当前可用显存 ${r.vramFreeMb}/${r.vramTotalMb} MB）`
        : '';
      if (confirm(`常驻推理进程仍在后台运行${vramHint}，切换模式不会自动释放显存。\n\n是否立即停止常驻进程？`)) {
        try {
          const res = await api('/api/resident/stop', { method: 'POST' });
          if (S.status) S.status.resident = res.resident;
          syncEngineUI(res.resident);
          refreshStatus();
          toast('已停止常驻服务进程', 'ok');
        } catch (err) { toast('停止进程失败：' + err.message, 'err'); }
      }
    }
  });
  const resChip = $('#chipResident');
  const resPop = $('#residentPopover');
  if (resChip && resPop) {
    resChip.addEventListener('click', (e) => {
      e.stopPropagation();
      resPop.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!resPop.classList.contains('hidden') && !e.target.closest('#residentWrap')) {
        resPop.classList.add('hidden');
      }
    });
  }
  $('#btnPopStartResident')?.addEventListener('click', () => $('#btnStartResident')?.click());
  $('#btnPopFreeResident')?.addEventListener('click', () => $('#btnFreeResident')?.click());
  $('#btnPopStopResident')?.addEventListener('click', () => $('#btnReleaseResident')?.click());
  $('#btnQuickReleaseVram')?.addEventListener('click', async () => {
    const r = S.status && S.status.resident;
    if (!r || (r.state !== 'ready' && r.state !== 'starting')) {
      toast('当前无后台常驻进程（独立进程任务结束后已自动回收）');
      return;
    }
    try {
      const res = await api('/api/resident/stop', { method: 'POST' });
      if (S.status) S.status.resident = res.resident;
      syncEngineUI(res.resident);
      refreshStatus();
      toast('已停止后台常驻进程并释放显存/内存', 'ok');
    } catch (err) { toast('释放显存失败：' + err.message, 'err'); }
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
      const idleSec = Number($('#resIdleUnload')?.value || 0);
      const startFree = !!$('#resStartFree')?.checked;
      const r = await api('/api/resident/start', {
        method: 'POST',
        body: JSON.stringify({
          checkpoint: S.form.checkpoint || '',
          textEncoder: S.form.textEncoder || '',
          vramBudget: S.form.vramBudget || '',
          preloadCodecs: S.form.preloadCodecs || '',
          startFree,
          idleUnloadSeconds: idleSec,
        }),
      });
      if (S.status) S.status.resident = r.resident;
      syncEngineUI(r.resident);
      if (r.resident.state === 'error') {
        toast('常驻服务启动失败：' + (r.resident.error || '未知错误'), 'err');
      } else {
        toast('正在启动常驻服务…');
        if (r.resident.state === 'starting') pollResidentUntilSettled();
      }
    } catch (e) { toast('启动常驻失败：' + e.message, 'err'); }
  });
  $('#btnFreeResident').addEventListener('click', async () => {
    try {
      const r = await api('/api/resident/free', { method: 'POST' });
      if (S.status) S.status.resident = r.resident;
      syncEngineUI(r.resident);
      refreshStatus();
      const freeMb = r.free && r.free.vram_free_mb != null ? `，可用显存 ${r.free.vram_free_mb} MB` : '';
      toast('显存已热卸载' + freeMb, 'ok');
    } catch (e) { toast('释放显存失败：' + e.message, 'err'); }
  });
  $('#btnReleaseResident').addEventListener('click', async () => {
    try {
      const r = await api('/api/resident/stop', { method: 'POST' });
      if (S.status) S.status.resident = r.resident;
      syncEngineUI(r.resident);
      refreshStatus();
      toast('已停止常驻服务进程', 'ok');
    } catch (e) { toast('停止进程失败：' + e.message, 'err'); }
  });
  $('#chipQueue').addEventListener('click', openQueueModal);
  $('#chipGpu').addEventListener('click', () => {
    if (window.TelaSetup) window.TelaSetup.open(S.status);
  });
  $('#btnOpenSetup')?.addEventListener('click', () => {
    if (window.TelaSetup) window.TelaSetup.open(S.status);
  });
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
  $('#btnRefreshGallery').addEventListener('click', () => loadOutputs(false, true));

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
    S.activeTemplateId = null;
    S.activeTemplateName = '';
    syncActiveTplUI();
    localStorage.removeItem(DRAFT_KEY);
    fetch('/api/draft', { method: 'DELETE' }).catch(() => {});
    applyScenario(S.scenario, true);
    toast('参数已重置为场景默认值');
  });

  // 监控台底部按钮
  const spBtn = $('#monSecondPass');
  if (spBtn) {
    spBtn.addEventListener('click', () => {
      const j = S.jobs.get(S.monitorJobId);
      if (!j || !j.outputPath) return;
      const k = (j.form && j.form.stopAfterStep) || '';
      S.form.stopAfterStep = '';
      S.form.stopPreview = false;
      S.form.latentUpscaler = '';
      S.form.latentUpscalerSpec = '';
      S.form.canvas = j.outputPath;
      S.form.resumeStep = k || '';
      S.form.denoise = '';
      S.openGroups.inpaint = true;
      renderForm();
      schedulePreview();
      toast(k ? `已送入 --canvas + --resume-step ${k} 无损续跑` : '已送入 --canvas 续跑', 'ok');
    });
  }
  $('#monReuse').addEventListener('click', () => reuseJob(S.jobs.get(S.monitorJobId), false));
  $('#monRerun').addEventListener('click', () => reuseJob(S.jobs.get(S.monitorJobId), true));
  $('#monLogs').addEventListener('click', () => { if (S.monitorJobId) openJobModal(S.monitorJobId); });
  $('#monCli').addEventListener('click', () => { if (S.monitorJobId) openCliModal(S.monitorJobId); });
  $('#cliClear').addEventListener('click', () => { $('#cliLog').innerHTML = ''; });
  $('#cliCopyCmd').addEventListener('click', () => {
    const j = S.jobs.get(cliModalJobId);
    if (j && j.cmd) navigator.clipboard.writeText(j.cmd).then(() => toast('已复制命令', 'ok'));
  });
  $('#cliCancel').addEventListener('click', async () => {
    if (!cliModalJobId) return;
    try { await api(`/api/jobs/${cliModalJobId}/cancel`, { method: 'POST' }); toast('已请求取消'); }
    catch (e) { toast('取消失败：' + e.message, 'err'); }
  });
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
    const reuseBtn = e.target.closest('[data-outreuse]');
    if (reuseBtn) {
      e.stopPropagation();
      const f = S.outputs[Number(reuseBtn.dataset.outreuse)];
      const j = findJobForOutput(f);
      if (j) reuseJob(j, false);
      else toast('未找到该成片对应的任务参数', 'err');
      return;
    }
    const el = e.target.closest('.thumb');
    if (el) openPreview(Number(el.dataset.out));
  });

  $('#uploadsFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-uf]');
    if (!b) return;
    S.uploadsFilter = b.dataset.uf || 'all';
    renderUploads();
  });
  $('#uploadsSearch').addEventListener('input', (e) => {
    S.uploadsQuery = e.target.value || '';
    renderUploads();
  });
  $('#btnRefreshUploads').addEventListener('click', () => loadUploads());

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
    const addRef = e.target.closest('[data-addref]');
    if (addRef) {
      const f = S.uploads[Number(addRef.dataset.addref)];
      if (!f) return;
      S.refs.push({ path: f.path, name: f.name, kind: f.kind, stored: f.stored || '', url: f.url || '', size: '', window: '' });
      renderForm(); schedulePreview();
      toast('已加入参考素材', 'ok');
      return;
    }
    const setFirst = e.target.closest('[data-setfirst]');
    if (setFirst) {
      const f = S.uploads[Number(setFirst.dataset.setfirst)];
      if (!f) return;
      S.form.firstFrame = f.path;
      renderForm(); schedulePreview();
      toast('已设为首帧关键帧', 'ok');
      return;
    }
    const prev = e.target.closest('[data-uppreview]');
    if (prev) openUploadPreview(Number(prev.dataset.uppreview));
  });

  const hideRefHoverPop = () => {
    const pop = $('#refHoverPreview');
    if (!pop) return;
    pop.classList.add('hidden');
    const v = pop.querySelector('video');
    if (v) v.pause();
  };
  const onRefThumbOver = (e) => {
    const thumb = e.target.closest('.ref-thumb');
    const media = thumb && thumb.querySelector('img, video');
    const src = media && (media.currentSrc || media.getAttribute('src'));
    if (!media || !src) return;
    const isVideo = media.tagName === 'VIDEO';
    let pop = $('#refHoverPreview');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'refHoverPreview';
      pop.className = 'ref-hover-pop hidden';
      document.body.appendChild(pop);
    }
    const place = () => {
      const r = thumb.getBoundingClientRect();
      const pw = pop.offsetWidth || 334;
      const ph = pop.offsetHeight || 334;
      const left = r.right + 10 + pw <= window.innerWidth - 8 ? r.right + 10 : Math.max(8, r.left - pw - 10);
      const top = Math.max(8, Math.min(r.top, window.innerHeight - ph - 8));
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
    };
    if (isVideo) {
      let popVid = pop.querySelector('video');
      if (!popVid) {
        pop.innerHTML = '<video muted autoplay loop playsinline></video>';
        popVid = pop.querySelector('video');
      }
      popVid.onloadedmetadata = place;
      if (popVid.getAttribute('src') !== src) popVid.src = src;
      popVid.play().catch(() => {});
    } else {
      let popImg = pop.querySelector('img');
      if (!popImg) {
        pop.innerHTML = '<img>';
        popImg = pop.querySelector('img');
      }
      popImg.onload = place;
      if (popImg.getAttribute('src') !== src) popImg.src = src;
    }
    pop.classList.remove('hidden');
    place();
  };
  const onRefThumbOut = (e) => {
    const thumb = e.target.closest('.ref-thumb');
    if (!thumb || (e.relatedTarget && thumb.contains(e.relatedTarget))) return;
    hideRefHoverPop();
  };
  [$('#paramForm'), $('#createForm')].filter(Boolean).forEach((el) => {
    el.addEventListener('mouseover', onRefThumbOver);
    el.addEventListener('mouseout', onRefThumbOut);
  });
  window.addEventListener('scroll', hideRefHoverPop, true);

  // 右侧技术参数栏折叠/展开（持久化）
  const setLeftCollapsed = (collapsed) => {
    $('#app').classList.toggle('left-collapsed', !!collapsed);
    $('#btnRailParams')?.classList.toggle('on', !collapsed);
    try { localStorage.setItem('tela.leftCollapsed', collapsed ? '1' : '0'); } catch (_) {}
  };
  try {
    if (localStorage.getItem('tela.leftCollapsed') === '1') setLeftCollapsed(true);
  } catch (_) {}
  $('#btnCollapseLeft')?.addEventListener('click', () => setLeftCollapsed(true));
  $('#rightRail')?.addEventListener('click', (e) => {
    if (e.target.closest('#btnRailParams')) {
      setLeftCollapsed(!$('#app').classList.contains('left-collapsed'));
    }
  });

  // 文本框底部居中细拖拽条
  document.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.ta-resizer');
    if (!handle) return;
    const ta = document.getElementById(handle.dataset.resizeFor);
    if (!ta) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = ta.offsetHeight;
    const minH = parseFloat(getComputedStyle(ta).minHeight) || 76;
    handle.classList.add('dragging');
    const promptField = ta.closest('#createForm [data-field="prompt"]');
    const onMove = (ev) => {
      if (promptField) promptField.classList.add('manual-h');
      ta.style.height = `${Math.max(minH, Math.min(600, startH + (ev.clientY - startY)))}px`;
    };
    const onUp = () => {
      handle.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // 弹层与快捷键
  document.addEventListener('click', (e) => {
    if (e.target.dataset && e.target.dataset.closeDel !== undefined) {
      closeDeleteJobModal();
      return;
    }
    if (e.target.dataset && e.target.dataset.close !== undefined) {
      closeModal();
      closeCliModal();
      closePreviewModal();
      $('#queueModal').classList.add('hidden');
      $('#refLibModal').classList.add('hidden');
    }
  });
  $('#refLibFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rlf]');
    if (!b) return;
    S.refLibFilter = b.dataset.rlf || 'all';
    renderRefLibModal();
  });
  $('#refLibSearch').addEventListener('input', (e) => {
    S.refLibQuery = e.target.value || '';
    renderRefLibModal();
  });
  $('#refLibGrid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-rlpick]');
    if (!card) return;
    const it = getFilteredRefLibItems()[Number(card.dataset.rlpick)];
    if (!it) return;
    S.refs.push({ path: it.path, name: it.name, kind: it.kind, stored: it.stored || '', url: it.url || '', size: '', window: '' });
    renderForm(); schedulePreview();
    renderRefLibModal();
    toast('已加入参考素材', 'ok');
  });
  $('#refLibGoUploads').addEventListener('click', () => {
    $('#refLibModal').classList.add('hidden');
    switchTab('uploads');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#deleteJobModal').classList.contains('hidden')) {
        closeDeleteJobModal();
        return;
      }
      closeModal();
      closeCliModal();
      closePreviewModal();
      $('#queueModal').classList.add('hidden');
      $('#refLibModal').classList.add('hidden');
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (!$('#btnSubmit').disabled) { e.preventDefault(); submitJob(); }
    }
  });

  // 全局拖放上传
  let dragDepth = 0;
  const globalDropMsg = () => {
    if (S.scenario === 'upscale') return '松开鼠标上传并设为输入文件';
    const scn = S.schema && S.schema.scenarios && S.schema.scenarios.find((s) => s.id === S.scenario);
    if (scn && scn.hide && scn.hide.includes('refs')) return '松开鼠标上传到素材库';
    return '松开鼠标上传并加入参考素材';
  };
  document.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      dragDepth++;
      const box = $('#globalDrop .drop-overlay-box');
      if (box) box.textContent = globalDropMsg();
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
    if (e.target.closest && (e.target.closest('#refDrop') || e.target.closest('[data-filepick]'))) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      if (S.scenario === 'upscale') {
        await uploadFileForField(e.dataTransfer.files[0], 'input');
      } else {
        const scn = S.schema && S.schema.scenarios && S.schema.scenarios.find((s) => s.id === S.scenario);
        const asRef = !(scn && scn.hide && scn.hide.includes('refs'));
        await uploadFiles(e.dataTransfer.files, asRef);
      }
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
    const isUpload = S.previewSource === 'upload';
    const endpoint = isUpload
      ? '/api/uploads/' + encodeURIComponent(f.stored || f.name)
      : '/api/outputs/' + encodeURIComponent(f.name);
    try {
      await api(endpoint, { method: 'DELETE' });
      closePreviewModal();
      if (isUpload) loadUploads();
      else loadOutputs();
      toast('文件已删除');
    } catch (e) { toast('删除失败：' + e.message, 'err'); }
  });
  $('#previewCopyPath').addEventListener('click', async () => {
    const f = S.previewFile;
    if (!f || !f.path) return;
    try { await navigator.clipboard.writeText(f.path); toast('路径已复制', 'ok'); }
    catch (e) { toast('复制失败', 'err'); }
  });
  $('#previewAddRef').addEventListener('click', () => {
    const f = S.previewFile;
    if (!f) return;
    S.refs.push({ path: f.path, name: f.name, kind: f.kind, stored: f.stored || '', url: f.url || '', size: '', window: '' });
    renderForm(); schedulePreview();
    closePreviewModal();
    toast('已加入参考素材', 'ok');
  });
  $('#previewSetFirst').addEventListener('click', () => {
    const f = S.previewFile;
    if (!f || f.kind !== 'image') return;
    S.form.firstFrame = f.path;
    renderForm(); schedulePreview();
    closePreviewModal();
    toast('已设为首帧关键帧', 'ok');
  });
  $('#previewReuseParams').addEventListener('click', () => {
    const j = findJobForOutput(S.previewFile);
    if (!j) return toast('未找到该成片对应的任务参数', 'err');
    closePreviewModal();
    reuseJob(j, false);
  });
  $('#previewReuse').addEventListener('click', () => {
    const f = S.previewFile;
    if (!f) return;
    const full = S.previewSource === 'upload'
      ? f.path
      : (S.schema.config.outputDir.replace(/\\/g, '/').replace(/\/$/, '')) + '/' + f.name;
    applyScenario('upscale', false);
    S.form.input = full;
    renderForm();
    closePreviewModal();
    schedulePreview();
    toast('已设为超分输入');
  });

  $('#tab-uploads').querySelector('label.btn').addEventListener('click', (e) => {
    e.preventDefault();
    pickFiles(false);
  });
}

// ─────────────────────────────────────────────────────────
// 右侧竖排工具栏 & 用户模板抽屉
// ─────────────────────────────────────────────────────────
const RIGHT_RAIL_TABS = [
  {
    id: 'templates',
    label: '模板',
    title: '用户模板',
    icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    render: renderTemplatesDrawer,
  },
];

function syncTopbarOffset() {
  const topbar = $('.topbar');
  if (topbar) {
    document.documentElement.style.setProperty('--topbar-h', `${topbar.offsetHeight}px`);
  }
}

function initRightRail() {
  const rail = $('#rightRail');
  if (!rail) return;
  syncTopbarOffset();
  window.addEventListener('resize', syncTopbarOffset);

  const paramsOpen = !$('#app')?.classList.contains('left-collapsed');
  const paramsBtnHtml = `<button type="button" class="rail-btn rail-params-btn${paramsOpen ? ' on' : ''}" id="btnRailParams" title="展开/收起技术参数栏">`
    + `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`
    + `<span>参数</span></button>`;

  rail.innerHTML = paramsBtnHtml + RIGHT_RAIL_TABS.map((t) => (
    `<button type="button" class="rail-btn" data-rail="${esc(t.id)}" title="${esc(t.title)}">`
    + `${t.icon}<span>${esc(t.label)}</span></button>`
  )).join('');

  rail.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rail]');
    if (btn) toggleRightDrawer(btn.dataset.rail);
  });
  $('#btnCloseDrawer')?.addEventListener('click', () => toggleRightDrawer(null));
  $('#drawerBackdrop')?.addEventListener('click', () => toggleRightDrawer(null));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.activeRail) toggleRightDrawer(null);
  });
}

function toggleRightDrawer(tabId) {
  const next = !tabId || S.activeRail === tabId ? null : tabId;
  S.activeRail = next;
  const app = $('#app');
  const drawer = $('#rightDrawer');
  app.classList.toggle('drawer-open', !!next);
  drawer.classList.toggle('open', !!next);
  drawer.setAttribute('aria-hidden', next ? 'false' : 'true');
  $$('[data-rail]').forEach((b) => b.classList.toggle('on', b.dataset.rail === next));
  if (!next) return;

  const tab = RIGHT_RAIL_TABS.find((t) => t.id === next);
  if (tab) {
    $('#drawerTitle').textContent = tab.title;
    tab.render($('#drawerBody'));
  }
}

function syncActiveTplUI() {
  const bar = $('#activeTplBar');
  if (!bar) return;
  const tpl = S.activeTemplateId ? S.templates.find((t) => t.id === S.activeTemplateId) : null;
  const tplScn = tpl ? (tpl.scenario || tpl.snapshot?.scenario) : '';
  if (tplScn && tplScn !== S.scenario) {
    S.activeTemplateId = null;
    S.activeTemplateName = '';
  }
  const name = tpl ? tpl.name : S.activeTemplateName;
  if (!S.activeTemplateId || !name) {
    bar.classList.add('hidden');
    bar.textContent = '';
    return;
  }
  if (tpl && tpl.name !== S.activeTemplateName) S.activeTemplateName = tpl.name;
  bar.classList.remove('hidden');
  bar.innerHTML = `<span class="active-tpl-dot"></span><span class="active-tpl-label">当前模板</span><span class="active-tpl-name">${esc(name)}</span>`;
}

async function loadTemplates() {
  try {
    const r = await api('/api/templates');
    S.templates = Array.isArray(r.templates) ? r.templates : [];
    syncActiveTplUI();
    if (S.activeRail === 'templates') renderTemplatesDrawer($('#drawerBody'));
  } catch (_) {}
}

$('#activeTplBar')?.addEventListener('click', () => {
  if (S.activeRail !== 'templates') toggleRightDrawer('templates');
});

function tplSummary(tpl) {
  const s = tpl?.snapshot || {};
  const f = s.form || {};
  const bits = [];
  if (tpl?.useCount > 0) bits.push(`已用 ${tpl.useCount} 次`);
  if (f.size) bits.push(f.size);
  if (f.frames) bits.push(`${f.frames} 帧`);
  if (f.steps) bits.push(`${f.steps} 步`);
  else if (f.knots) {
    const k = String(f.knots).split(',').filter((x) => x.trim() !== '').length;
    if (k >= 2) bits.push(`${k - 1} 步`);
  }
  if (f.sampler) bits.push(f.sampler);
  if (f.vramBudget && f.vramBudget !== 'auto' && f.vramBudget !== '8gb') bits.push(f.vramBudget.toUpperCase());
  return bits.join(' · ') || '默认参数';
}

function hasTelaAccel(tpl) {
  const s = tpl?.snapshot || {};
  const f = s.form || {};
  if (s.scenario === 'upscale') return false;
  return s.accelMode === 'tela' || f.spark === true || f.cudaGraph === 'on' || f.cudaGraph === 'auto' || f.swigluQuant === true;
}

const TELA_ICON = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/></svg>';
const TPL_ICON_EDIT = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const TPL_ICON_SAVE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>';
const TPL_ICON_DEL = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

function renderTemplatesDrawer(body) {
  if (!body) return;
  const listHtml = S.templates.length
    ? S.templates.map((t) => {
        const isActive = t.id === S.activeTemplateId;
        const prompt = (t.snapshot?.form?.prompt || '').trim();
        const telaBadge = hasTelaAccel(t)
          ? `<span class="tpl-tag tela" title="已启用 Tela 加速（Spark / CUDA Graph / SwiGLU）">${TELA_ICON}Tela</span>`
          : '';
        const tags = (isActive ? '<span class="tpl-tag active">当前</span>' : '')
          + telaBadge
          + (t.builtin ? '<span class="tpl-tag builtin">内置</span>' : '')
          + `<span class="tpl-tag">${esc(t.scenario || t.snapshot?.scenario || 't2v')}</span>`;
        const acts = `<button type="button" class="btn sm ${isActive ? 'ghost' : 'primary'}" data-tpl-act="apply">${isActive ? '重应用' : '应用'}</button>`
          + `<button type="button" class="btn sm ghost tpl-act-icon" data-tpl-act="update" title="用当前设置修改此模板" aria-label="修改模板">${TPL_ICON_SAVE}</button>`
          + `<button type="button" class="btn sm danger tpl-act-icon" data-tpl-act="del" title="删除模板" aria-label="删除模板">${TPL_ICON_DEL}</button>`;
        return `<div class="tpl-card${isActive ? ' active' : ''}" data-tpl="${esc(t.id)}"${prompt ? ` title="${esc(prompt)}"` : ''}>`
          + `<div class="tpl-row"><div class="tpl-title-wrap"><span class="tpl-name" title="${esc(t.name)}（双击可重命名）">${esc(t.name)}</span><button type="button" class="tpl-icon-btn" data-tpl-act="rename" title="重命名模板" aria-label="重命名模板">${TPL_ICON_EDIT}</button></div><div class="tpl-acts">${acts}</div></div>`
          + `<div class="tpl-row"><span class="tpl-meta">${esc(tplSummary(t))}</span><span class="tpl-tags">${tags}</span></div>`
          + `</div>`;
      }).join('')
    : '<div class="empty"><p>暂无模板</p><span>可将左侧当前生成设置存为模板</span></div>';

  body.innerHTML = `<div class="tpl-save-bar">`
    + `<input type="text" id="tplNameInput" maxlength="80" placeholder="输入模板名称…">`
    + `<button type="button" class="btn sm primary" id="btnSaveTpl">存为模板</button>`
    + `</div>`
    + `<div class="tpl-list">${listHtml}</div>`;

  const saveNew = async () => {
    const input = $('#tplNameInput');
    const name = (input?.value || '').trim();
    if (!name) return toast('请输入模板名称', 'err');
    try {
      const r = await api('/api/templates', {
        method: 'POST',
        body: { name, scenario: S.scenario, snapshot: buildDraftPayload() },
      });
      S.templates = r.templates || [];
      if (r.template) {
        S.activeTemplateId = r.template.id;
        S.activeTemplateName = r.template.name;
        syncActiveTplUI();
        saveDraft();
      }
      renderTemplatesDrawer(body);
      toast(`已保存模板：${name}`, 'ok');
    } catch (e) { toast('保存失败：' + e.message, 'err'); }
  };

  $('#btnSaveTpl').addEventListener('click', saveNew);
  $('#tplNameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveNew(); }
  });

  const startRename = (card, tpl) => {
    const wrap = card.querySelector('.tpl-title-wrap');
    if (!wrap) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tpl-rename-input';
    input.maxLength = 80;
    input.value = tpl.name;
    wrap.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = async (save) => {
      if (done) return;
      done = true;
      const nextName = input.value.trim();
      if (!save || !nextName || nextName === tpl.name) {
        renderTemplatesDrawer(body);
        return;
      }
      try {
        const r = await api(`/api/templates/${encodeURIComponent(tpl.id)}`, {
          method: 'PATCH',
          body: { name: nextName },
        });
        S.templates = r.templates || [];
        if (S.activeTemplateId === tpl.id) {
          S.activeTemplateName = nextName;
          syncActiveTplUI();
          saveDraft();
        }
        renderTemplatesDrawer(body);
        toast(`已重命名为：${nextName}`, 'ok');
      } catch (err) {
        renderTemplatesDrawer(body);
        toast('重命名失败：' + err.message, 'err');
      }
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); commit(false); }
    });
    input.addEventListener('blur', () => commit(true));
  };

  const listEl = body.querySelector('.tpl-list');
  listEl.addEventListener('dblclick', (e) => {
    const nameEl = e.target.closest('.tpl-name');
    if (!nameEl) return;
    const card = nameEl.closest('[data-tpl]');
    const tpl = S.templates.find((t) => t.id === card?.dataset.tpl);
    if (tpl) startRename(card, tpl);
  });

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-tpl-act]');
    if (!btn) return;
    const card = btn.closest('[data-tpl]');
    const tpl = S.templates.find((t) => t.id === card?.dataset.tpl);
    if (!tpl) return;
    const act = btn.dataset.tplAct;
    if (act === 'apply') {
      applySnapshot(tpl.snapshot, false, { builtin: !!tpl.builtin, templateId: tpl.id, templateName: tpl.name });
      renderTemplatesDrawer(body);
      toast(`已应用模板：${tpl.name}`, 'ok');
      api(`/api/templates/${encodeURIComponent(tpl.id)}/use`, { method: 'POST' })
        .then((r) => {
          if (r && Array.isArray(r.templates)) {
            S.templates = r.templates;
            syncActiveTplUI();
            if (S.activeRail === 'templates') renderTemplatesDrawer(body);
          }
        })
        .catch(() => {});
    } else if (act === 'rename') {
      startRename(card, tpl);
    } else if (act === 'update') {
      try {
        const r = await api('/api/templates', {
          method: 'POST',
          body: { id: tpl.id, name: tpl.name, scenario: S.scenario, snapshot: buildDraftPayload() },
        });
        S.templates = r.templates || [];
        S.activeTemplateId = tpl.id;
        S.activeTemplateName = tpl.name;
        syncActiveTplUI();
        saveDraft();
        renderTemplatesDrawer(body);
        toast(`已修改模板：${tpl.name}`, 'ok');
      } catch (err) { toast('修改失败：' + err.message, 'err'); }
    } else if (act === 'del') {
      if (!confirm(`确定要删除模板“${tpl.name}”吗？`)) return;
      try {
        const r = await api(`/api/templates/${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
        S.templates = r.templates || [];
        if (S.activeTemplateId === tpl.id) {
          S.activeTemplateId = null;
          S.activeTemplateName = '';
          syncActiveTplUI();
          saveDraft();
        }
        renderTemplatesDrawer(body);
        toast(`已删除模板：${tpl.name}`);
      } catch (err) { toast('删除失败：' + err.message, 'err'); }
    }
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
