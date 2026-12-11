'use strict';
/**
 * 解析 tela render 的 stdout/stderr。
 *
 * 实测两种输出形态：
 *   --preview off  → 约 33 行干净日志，含 model/dit_load/stages/perf 等结构化行
 *   --preview on   → 非 TTY 下也输出重绘式 HUD，可解析 done n/m、s/step、实时 vram，
 *                    但有 200+ 行重复重绘（需按行尾时间戳去重）
 *
 * 本模块两者都支持：先剥离 ANSI，再用正则提取指标。
 */

const ANSI_RE = /\x1b_[\s\S]*?\x1b\\|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?!>=<]*[A-Za-z@]/g;
const BLOCK_RE = /[█▓▒░▀▄▌▐]/g;

function stripAnsi(s) {
  return String(s).replace(ANSI_RE, '');
}

/** 从可能带左侧半块预览图的 HUD 行中提取右侧文本 */
function extractHudText(line) {
  const s = stripAnsi(line).replace(/\r/g, '').trim();
  if (!s) return '';
  const m = s.match(/^[▀▄]{4,}\s*(.*)$/);
  return m ? m[1].trim() : s;
}

/** 判断一行是否为纯 HUD 图像预览（半块字符画或纯进度条，无状态文本） */
function isHudNoise(line) {
  const s = extractHudText(line);
  if (!s) return /[▀▄]/.test(stripAnsi(line));
  if (/^(loading|encode|decode|done\s+\d+\/\d+|step\s+\d+\/\d+|sample)\b/i.test(s)) return false;
  const halfBlocks = (s.match(/[▀▄]/g) || []).length;
  if (halfBlocks >= 4) return true;
  const blocks = (s.match(BLOCK_RE) || []).length;
  return blocks > 8 && !/[a-zA-Z]{3,}/.test(s);
}

/**
 * 从单行提取指标。返回要合并到 state 的补丁，无新信息则返回 null。
 */
function parseLine(rawLine, state) {
  const line = extractHudText(rawLine);
  if (!line) return null;
  if (isHudNoise(line)) return null;

  const patch = {};

  // ── 模型解析 ────────────────────────────────────
  let m = line.match(/^model\s+(\w+)=(.+?)\s+\[(\w+)\]$/);
  if (m) {
    patch.model = { role: m[1], path: m[2], source: m[3] };
    return patch;
  }

  // ── 加载阶段 ────────────────────────────────────
  if (/^dit_load\s/.test(line)) {
    const b = line.match(/budget_mib=(\d+)/);
    const r = line.match(/resident=(\d+)\/(\d+)/);
    if (b) patch.budgetMib = parseInt(b[1], 10);
    if (r) patch.resident = { cur: parseInt(r[1], 10), total: parseInt(r[2], 10) };
    patch.phase = 'loading';
    return patch;
  }

  if (/ready in ([\d.]+) s/.test(line)) {
    patch.readySec = parseFloat(line.match(/ready in ([\d.]+) s/)[1]);
    patch.phase = 'ready';
    return patch;
  }

  // ── 硬件与权重信息 ──────────────────────────────
  if (/^\S*\s*gpu\s+/.test(line) || /gpu\s+\S+\s+\(sm_/.test(line)) {
    const g = line.match(/gpu\s+(.+?)\s+\((sm_\d+)/);
    if (g) patch.gpu = { name: g[1].trim(), arch: g[2] };
    return patch;
  }

  if (/weights\s+\S+.*streamed\s+\((\d+)\/(\d+)\)/.test(line)) {
    const w = line.match(/weights\s+(\S+).*?([\d.]+) GB streamed\s+\((\d+)\/(\d+)\)/);
    if (w) {
      patch.weights = {
        name: w[1], gb: parseFloat(w[2]),
        resident: parseInt(w[3], 10), total: parseInt(w[4], 10),
      };
    }
    return patch;
  }

  if (/attention\s+(\w+)/.test(line)) {
    patch.attention = line.match(/attention\s+(\w+)/)[1];
    return patch;
  }

  if (/LoRAs\s+(.+)$/.test(line)) {
    patch.loraInfo = line.match(/LoRAs\s+(.+)$/)[1].trim();
    return patch;
  }

  if (/memory\s+([\d.]+) GB of ([\d.]+) GB/.test(line)) {
    const mm = line.match(/memory\s+([\d.]+) GB of ([\d.]+) GB/);
    patch.mem = { usedGb: parseFloat(mm[1]), totalGb: parseFloat(mm[2]) };
    return patch;
  }

  // ── 调度 ────────────────────────────────────────
  m = line.match(/^schedule\s+source=(\S+)\s+steps=(\d+)\s+shift=(\S+)/);
  if (m) {
    patch.schedule = { source: m[1], steps: parseInt(m[2], 10), shift: m[3] };
    patch.totalSteps = parseInt(m[2], 10);
    return patch;
  }

  // ── 文本编码 ────────────────────────────────────
  if (/^text_encoder prefix=(\w+)/.test(line)) {
    patch.textPrefix = line.match(/prefix=(\w+)/)[1];
    patch.phase = 'encode';
    return patch;
  }
  if (/^text_weights host=mmap gb=([\d.]+)/.test(line)) {
    patch.textWeightsGb = parseFloat(line.match(/gb=([\d.]+)/)[1]);
    return patch;
  }
  if (/^cache prompt=(\w+)/.test(line)) {
    patch.cacheState = line.replace(/^cache\s+/, '');
    return patch;
  }

  // ── DiT 流式 ───────────────────────────────────
  m = line.match(/^dit_stream resident=(\d+)\/(\d+)\s+streamed=(\d+)/);
  if (m) {
    patch.ditStream = {
      resident: parseInt(m[1], 10), total: parseInt(m[2], 10), streamed: parseInt(m[3], 10),
    };
    patch.phase = 'sampling';
    return patch;
  }

  // ── VAE ─────────────────────────────────────────
  if (/^video_vae loaded/.test(line)) {
    patch.phase = 'decode';
    const f = line.match(/file=(\S+)/);
    if (f) patch.videoVae = f[1];
    return patch;
  }
  if (/^decode video_vae:/.test(line)) {
    patch.phase = 'decode';
    return patch;
  }

  // ── HUD: step / done 进度（--preview on 时可用）────────
  m = line.match(/\b(?:step|done)\s+(\d+)\/(\d+)/);
  if (m) {
    patch.step = parseInt(m[1], 10);
    patch.totalSteps = parseInt(m[2], 10);
    patch.phase = 'sampling';
    return patch;
  }

  // HUD: 阶段标签 + 耗时（如 "encode  ··░▒▓··  8.6 s" 或 "decode  ...  0.4 s"）
  m = line.match(/^\s*(encode|decode|dit|sample|denoise|vae)\b.*?([\d.]+)\s*s(?:\s|$)/);
  if (m) {
    const stage = m[1];
    if (stage === 'encode') patch.phase = 'encode';
    else if (stage === 'decode' || stage === 'vae') patch.phase = 'decode';
    else patch.phase = 'sampling';
    patch.hudStage = { stage, sec: parseFloat(m[2]) };
    return patch;
  }

  // HUD: 实时 vram（同一行可能还带有 39/50 res）
  m = line.match(/vram\s+([\d.]+)\s*\/\s*([\d.]+)\s*GB/);
  if (m) {
    patch.vram = { usedGb: parseFloat(m[1]), totalGb: parseFloat(m[2]) };
    const r = line.match(/(\d+)\/(\d+)\s+res\b/);
    if (r) patch.resident = { cur: parseInt(r[1], 10), total: parseInt(r[2], 10) };
    return patch;
  }

  // HUD: 每步耗时
  m = line.match(/([\d.]+)\s*s\/step/);
  if (m) {
    patch.secPerStep = parseFloat(m[1]);
    return patch;
  }

  // HUD: resident
  m = line.match(/(\d+)\/(\d+)\s+res\b/);
  if (m) {
    patch.resident = { cur: parseInt(m[1], 10), total: parseInt(m[2], 10) };
    return patch;
  }

  // 分镜进度：shot i=1/2
  m = line.match(/^shot\s+i=(\d+)\/(\d+)/);
  if (m) {
    patch.shot = { cur: parseInt(m[1], 10), total: parseInt(m[2], 10) };
    return patch;
  }

  // ── 阶段耗时汇总（--preview off 的关键行）───────
  m = line.match(/^stages\s+(.+)$/);
  if (m) {
    const stages = {};
    for (const kv of m[1].split(/\s+/)) {
      const p = kv.split('=');
      if (p.length === 2) {
        const v = parseFloat(p[1]);
        if (Number.isFinite(v)) stages[p[0].replace(/_ms$/, '')] = v;
      }
    }
    patch.stages = stages;
    return patch;
  }

  // ── perf 行 ─────────────────────────────────────
  m = line.match(/^\[tela:perf\]\s+(.+)$/);
  if (m) {
    const perf = {};
    for (const kv of m[1].split(/\s+/)) {
      const idx = kv.indexOf('=');
      if (idx > 0) {
        const k = kv.slice(0, idx);
        const v = kv.slice(idx + 1);
        const n = parseFloat(v);
        perf[k] = Number.isFinite(n) ? n : v;
      }
    }
    patch.perf = perf;
    if (perf.peak_mib) patch.peakMib = perf.peak_mib;
    if (perf.enc) patch.stages = { ...(state.stages || {}), encode: perf.enc * 1000, prompt: perf.enc * 1000 };
    if (perf.dit) patch.stages = { ...(patch.stages || {}), sample: perf.dit * 1000 };
    if (perf.vae) patch.stages = { ...(patch.stages || {}), decode: perf.vae * 1000 };
    if (perf.total) patch.totalSec = perf.total;
    return patch;
  }

  if (/^\[tela:perf:warn\]/.test(line)) {
    patch.perfWarn = line.replace(/^\[tela:perf:warn\]\s*/, '');
    return patch;
  }

  // ── 最终渲染结果行 ──────────────────────────────
  // render · render · 3.0 s at 0.90 MP · 87.7 s (DiT 66.4 · encode 12.7 · decode 8.0 · other 0.6) · 28.8 s per output second
  m = line.match(/([\d.]+)\s*s at\s*([\d.]+)\s*MP\s*·\s*([\d.]+)\s*s\s*\(DiT\s*([\d.]+)\s*·\s*encode\s*([\d.]+)\s*·\s*decode\s*([\d.]+)/);
  if (m) {
    patch.result = {
      outputSec: parseFloat(m[1]),
      megapixels: parseFloat(m[2]),
      totalSec: parseFloat(m[3]),
      ditSec: parseFloat(m[4]),
      encodeSec: parseFloat(m[5]),
      decodeSec: parseFloat(m[6]),
    };
    patch.totalSec = parseFloat(m[3]);
    patch.phase = 'done';
    return patch;
  }

  // ── clip 完成行 ─────────────────────────────────
  m = line.match(/^clip\s+i=(\d+)\/(\d+)\s+guide=(\S+)\s+out=(.+?)\s+hit=(\d+)\s+encode_ms=([\d.]+)\s+sample_ms=([\d.]+)\s+decode_ms=([\d.]+)\s+s=([\d.]+)/);
  if (m) {
    patch.clip = {
      index: parseInt(m[1], 10), total: parseInt(m[2], 10),
      guide: m[3], out: m[4].replace(/\\/g, '/'),
      cacheHit: m[5] === '1',
      encodeMs: parseFloat(m[6]), sampleMs: parseFloat(m[7]), decodeMs: parseFloat(m[8]),
      totalSec: parseFloat(m[9]),
    };
    if (m[4]) patch.outputPath = m[4].replace(/\\/g, '/');
    patch.phase = 'done';
    return patch;
  }

  if (/^saved\s+/.test(line)) {
    const sm = line.match(/^saved\s+(.+?)(?:\s+\(v\d+.*\))?$/);
    if (sm) patch.outputPath = sm[1].trim().replace(/\\/g, '/');
    patch.phase = 'done';
    return patch;
  }

  // ── 错误 ────────────────────────────────────────
  if (/^(tela(:|\s).*(not found|failed|error)|error:|fatal:)/i.test(line)) {
    patch.error = line;
    return patch;
  }
  if (/not found \(searched:/i.test(line)) {
    patch.error = line;
    return patch;
  }

  // ── 稀疏注意力回退提示 ──────────────────────────
  if (/spark_fallback=(\w+)/.test(line)) {
    patch.sparkFallback = line.match(/spark_fallback=(\w+)/)[1];
    return patch;
  }

  // ── codec 降级 ──────────────────────────────────
  if (/preload_codecs degraded/.test(line)) {
    const r = line.match(/reason=(\w+)/);
    patch.codecDegraded = r ? r[1] : 'unknown';
    return patch;
  }

  return null;
}

/** 解析失败/错误关键词，用于快速判定任务失败 */
const FATAL_PATTERNS = [
  /not found \(searched:/i,
  /^error:/i,
  /fatal/i,
  /out of memory/i,
  /cuda error/i,
  /invalid (flag|argument|value)/i,
  /cannot be combined with/i,
  /requires .* but/i,
  /failed to /i,
  /unrecognized/i,
  /no such file or directory/i,
];

function looksFatal(line) {
  const s = stripAnsi(line);
  return FATAL_PATTERNS.some((re) => re.test(s));
}

module.exports = { parseLine, looksFatal, stripAnsi, isHudNoise, extractHudText };
