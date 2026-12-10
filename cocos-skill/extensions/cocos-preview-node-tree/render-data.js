'use strict';

const path = require('node:path');

/** Creator 原有预览服务提供的节点树脚本地址。 */
const previewScriptUrl = '/cocos-preview-node-tree/preview.js';
/** 在渲染时包含 Creator 原有启动脚本的插件片段。 */
const previewScriptTemplate = path.join(__dirname, 'preview-script.ejs');

/** 保留原有启动模板，并让 Creator 在同一次页面渲染中加载节点树。 */
function injectPreviewScript(data) {
  if (!data.cocosTemplate || data.cocosTemplate === previewScriptTemplate) return;

  data.cocosPreviewNodeTree = {
    originalTemplate: data.cocosTemplate,
    scriptUrl: previewScriptUrl
  };
  data.cocosTemplate = previewScriptTemplate;
}

module.exports = { injectPreviewScript, previewScriptUrl };
