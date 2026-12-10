'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const previewScriptUrl = '/cocos-preview-node-tree/preview.js';
const scriptTag = `<script src="${previewScriptUrl}"></script>`;

/** 读取可选预览文件，同时阻止目录链接和文件链接把写入重定向到工程以外。 */
function optionalStat(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`预览路径是链接：${file}`);
    return stat;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Creator 优先使用 index.html，其次使用 index.ejs，缺省时采用当前版本内置模板。 */
function installPreviewEntry(projectPath, resourcesPath) {
  const directory = path.join(fs.realpathSync(projectPath), 'preview-template');
  optionalStat(directory);
  const htmlFile = path.join(directory, 'index.html');
  const entry = optionalStat(htmlFile) ? htmlFile : path.join(directory, 'index.ejs');
  const current = optionalStat(entry);
  const builtin = path.join(resourcesPath, 'app.asar.unpacked', 'builtin', 'preview', 'static', 'views', 'index.ejs');
  const original = fs.readFileSync(current ? entry : builtin, 'utf8');
  if (original.includes(scriptTag)) return;
  const endBody = /([ \t]*)(<\/body\s*>)/i;
  if (!endBody.test(original)) throw new Error('预览模板缺少 body 结束标签');
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const updated = original.replace(endBody, (_, indent, end) => `${indent}    ${scriptTag}${newline}${indent}${end}`);

  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.cocos-preview-node-tree-${randomUUID()}.tmp`);
  fs.writeFileSync(temporary, updated, { flag: 'wx', mode: current?.mode });
  try {
    const latest = optionalStat(entry);
    if (Boolean(latest) !== Boolean(current) || (latest && fs.readFileSync(entry, 'utf8') !== original)) {
      throw new Error('预览模板在更新期间发生变化');
    }
    fs.renameSync(temporary, entry);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

module.exports = { installPreviewEntry, previewScriptUrl };
