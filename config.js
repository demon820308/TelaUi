'use strict';
const path = require('path');
const fs = require('fs');

const TELA_HOME = process.env.TELA_HOME || 'K:\\tela';
const TELA_BIN = path.join(TELA_HOME, 'bin', 'tela.exe');

const ROOT = __dirname;
const UPLOAD_DIR = process.env.TELA_WEB_UPLOADS || path.join(TELA_HOME, 'uploads');
const OUTPUT_DIR = process.env.TELA_OUTPUT_DIR || path.join(TELA_HOME, 'output');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';

for (const dir of [UPLOAD_DIR, OUTPUT_DIR]) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* 已在首次启动时报错 */ }
}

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

module.exports = {
  TELA_HOME,
  TELA_BIN,
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  UPLOAD_DIR,
  OUTPUT_DIR,
  PORT,
  HOST,
  TELA_MODELS_ENV: process.env.COMFYUI_MODELS || '',
  JOBS_FILE: process.env.TELA_WEB_JOBS_FILE || path.join(ROOT, '.jobs.json'),
  DRAFT_FILE: process.env.TELA_WEB_DRAFT_FILE || path.join(ROOT, '.draft.json'),
  atomicWriteFileSync,
};
