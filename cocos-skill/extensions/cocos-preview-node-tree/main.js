'use strict';

const { installPreviewEntry } = require('./preview-entry');

/** 给当前 Creator 工程接入浏览器节点树。 */
exports.load = function load() {
  try {
    installPreviewEntry(Editor.Project.path, process.resourcesPath);
  } catch (error) {
    console.warn('[运行时节点树] 无法接入 Creator 网页预览', error);
  }
};

/** 插件没有需要回收的后台服务或监听器。 */
exports.unload = function unload() {};
