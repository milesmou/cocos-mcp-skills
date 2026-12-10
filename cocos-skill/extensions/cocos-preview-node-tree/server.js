'use strict';

const { previewScriptUrl } = require('./preview-entry');
const { installPreviewNodeTree } = require('./runtime-node-tree');

/** 用 Creator 原有的网页预览服务提供浏览器脚本。 */
exports.get = [{
  url: previewScriptUrl,
  handle(_request, response) {
    response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(`(${installPreviewNodeTree.toString()})();`);
  }
}];
