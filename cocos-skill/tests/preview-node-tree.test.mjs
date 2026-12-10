import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { installCodex } = require('../../scripts/install-codex.js');
const pluginPath = fileURLToPath(new URL('../extensions/cocos-preview-node-tree/', import.meta.url));
const { contributions } = require('../extensions/cocos-preview-node-tree/package.json');

test('安装技能时为支持的 Creator 版本全局登记插件，重复安装保留链接', (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-skill-install-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const creatorRoot = path.join(homeDir, '.CocosCreator', 'builtin-extensions');
  fs.mkdirSync(path.join(creatorRoot, '3.8.8'), { recursive: true });
  fs.mkdirSync(path.join(creatorRoot, '3.8.4'), { recursive: true });

  const dry = installCodex({ homeDir, dryRun: true });
  assert.deepEqual(dry.extensions.map(extension => extension.creatorVersion), ['3.8.8']);
  assert.equal(fs.existsSync(dry.skillPath), false);
  assert.equal(fs.existsSync(dry.extensions[0].targetPath), false);

  const result = installCodex({ homeDir });
  const [extension] = result.extensions;
  assert.equal(fs.realpathSync(extension.targetPath), extension.sourcePath);
  assert.equal(fs.realpathSync(result.skillPath), result.sourcePath);
  assert.equal(installCodex({ homeDir }).extensions[0].alreadyLinked, true);
  assert.throws(() => installCodex({ homeDir, creatorVersions: ['../3.8.8'] }), /Creator 3\.8\.5/);
});

test('升级时迁移指向旧仓库路径的全局链接，包括旧目录已经移走的情况', (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-skill-upgrade-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const { extensions: [extension] } = installCodex({ homeDir, creatorVersions: ['3.8.8'], dryRun: true });
  const oldSource = new URL('../../extensions/cocos-preview-node-tree', import.meta.url);
  fs.mkdirSync(path.dirname(extension.targetPath), { recursive: true });
  fs.symlinkSync(oldSource, extension.targetPath, process.platform === 'win32' ? 'junction' : 'dir');

  const { extensions: [updated] } = installCodex({ homeDir, creatorVersions: ['3.8.8'] });
  assert.equal(updated.migrating, true);
  assert.equal(fs.realpathSync(updated.targetPath), updated.sourcePath);
  assert.deepEqual(fs.readdirSync(path.dirname(updated.targetPath)), ['cocos-preview-node-tree']);
});

test('浏览器渲染钩子保留原有启动模板，并与预览服务使用同一脚本地址', () => {
  const { methods, hooks } = contributions.preview.browser;
  const inject = require(path.join(pluginPath, methods))[hooks.renderData];
  const { get: [scriptRoute] } = require(path.join(pluginPath, contributions.server));
  const originalTemplate = path.join('creator', 'script.ejs');
  const data = { cocosTemplate: originalTemplate, title: 'Cocos Creator' };

  inject(data);
  const wrapper = path.join(pluginPath, 'preview-script.ejs');
  assert.deepEqual(data, {
    cocosTemplate: wrapper,
    title: 'Cocos Creator',
    cocosPreviewNodeTree: { originalTemplate, scriptUrl: scriptRoute.url }
  });
  inject(data);
  assert.equal(data.cocosPreviewNodeTree.originalTemplate, originalTemplate);
  assert.equal(data.cocosTemplate, wrapper);
});
