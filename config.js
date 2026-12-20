'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = __dirname;
const USER_CONFIG_FILE = process.env.TELA_WEB_CONFIG_FILE || path.join(ROOT, '.tela-web.json');
// 保存的工作流：属于用户数据，放在项目档案目录下（.yoyo/ 已在 .gitignore 内）
const WORKFLOWS_DIR = process.env.TELA_WEB_WORKFLOWS_DIR || path.join(ROOT, '.yoyo', 'workflows');

const PORT = parseInt(process.env.PORT || '8189', 10);
const HOST = process.env.HOST || '127.0.0.1';

/** 原子写入用户状态/配置数据，防止中途崩溃造成文件截断 */
function atomicWriteFileSync(filePath, data, encoding) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}`);
  try {
    fs.writeFileSync(tmp, data, encoding);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 清理失败忽略 */ }
    throw err;
  }
}

function readUserConfig() {
  try {
    if (!fs.existsSync(USER_CONFIG_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(USER_CONFIG_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function defaultTelaHome() {
  const candidates = [
    path.join(ROOT, 'tela'),
    path.join(os.homedir(), '.tela'),
    'K:\\tela',
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'bin', 'tela.exe'))) return dir;
  }
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(ROOT, 'tela');
}

function resolvePaths() {
  const userCfg = readUserConfig();
  const telaHome = userCfg.telaHome || process.env.TELA_HOME || defaultTelaHome();
  const officialTelaBin = path.join(telaHome, 'bin', 'tela.exe');
  const customTelaBin = userCfg.customTelaBin || process.env.TELA_CUSTOM_BIN || '';
  const activeCore = userCfg.activeCore === 'custom' ? 'custom' : 'official';
  const telaBin = (activeCore === 'custom' && customTelaBin) ? customTelaBin : officialTelaBin;
  const uploadDir = userCfg.uploadsDir || process.env.TELA_WEB_UPLOADS || path.join(telaHome, 'uploads');
  const outputDir = userCfg.outputDir || process.env.TELA_OUTPUT_DIR || path.join(telaHome, 'output');
  const modelsDir = userCfg.modelsDir || process.env.COMFYUI_MODELS || '';
  const sources = {
    telaHome: userCfg.telaHome ? 'config' : process.env.TELA_HOME ? 'env' : 'default',
    uploadDir: userCfg.uploadsDir ? 'config' : process.env.TELA_WEB_UPLOADS ? 'env' : 'default',
    outputDir: userCfg.outputDir ? 'config' : process.env.TELA_OUTPUT_DIR ? 'env' : 'default',
    modelsDir: userCfg.modelsDir ? 'config' : process.env.COMFYUI_MODELS ? 'env' : 'default',
    customTelaBin: userCfg.customTelaBin ? 'config' : process.env.TELA_CUSTOM_BIN ? 'env' : 'default',
  };
  return { telaHome, telaBin, officialTelaBin, customTelaBin, activeCore, uploadDir, outputDir, modelsDir, userCfg, sources };
}

function ensureRuntimeDirs() {
  const { uploadDir, outputDir } = resolvePaths();
  const errors = [];
  for (const dir of [uploadDir, outputDir]) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
      errors.push({ dir, message: e.message });
    }
  }
  return errors;
}

function cleanPath(s) {
  return typeof s === 'string' ? s.replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '').trim().replace(/^["']|["']$/g, '').trim() : '';
}

function saveUserConfig(patch) {
  const cur = readUserConfig();
  const next = { ...cur };
  for (const key of ['telaHome', 'modelsDir', 'outputDir', 'uploadsDir', 'customTelaBin']) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, key)) {
      const val = cleanPath(patch[key]);
      if (val) next[key] = val;
      else delete next[key];
    }
  }
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'activeCore')) {
    if (patch.activeCore === 'custom') next.activeCore = 'custom';
    else delete next.activeCore;
  }
  atomicWriteFileSync(USER_CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  const dirErrors = ensureRuntimeDirs();
  return { config: resolvePaths(), dirErrors };
}

ensureRuntimeDirs();

module.exports = {
  get TELA_HOME() { return resolvePaths().telaHome; },
  get TELA_BIN() { return resolvePaths().telaBin; },
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  get UPLOAD_DIR() { return resolvePaths().uploadDir; },
  get OUTPUT_DIR() { return resolvePaths().outputDir; },
  WORKFLOWS_DIR,
  PORT,
  HOST,
  get TELA_MODELS_ENV() { return resolvePaths().modelsDir; },
  JOBS_FILE: process.env.TELA_WEB_JOBS_FILE || path.join(ROOT, '.jobs.json'),
  DRAFT_FILE: process.env.TELA_WEB_DRAFT_FILE || path.join(ROOT, '.draft.json'),
  TEMPLATES_FILE: process.env.TELA_WEB_TEMPLATES_FILE || path.join(ROOT, '.templates.json'),
  USER_CONFIG_FILE,
  readUserConfig,
  resolvePaths,
  ensureRuntimeDirs,
  cleanPath,
  saveUserConfig,
  atomicWriteFileSync,
};
