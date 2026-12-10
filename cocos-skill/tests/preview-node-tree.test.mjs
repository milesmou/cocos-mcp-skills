import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { installCodex } = require('../../scripts/install-codex.js');
const { installPreviewEntry, previewScriptUrl } = require('../extensions/cocos-preview-node-tree/preview-entry.js');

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

test('节点树入口基于内置模板生成，保留自定义页面与已有脚本', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-preview-entry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const resources = path.join(root, 'resources');
  const builtin = path.join(resources, 'app.asar.unpacked', 'builtin', 'preview', 'static', 'views', 'index.ejs');
  fs.mkdirSync(project);
  fs.mkdirSync(path.dirname(builtin), { recursive: true });
  fs.writeFileSync(builtin, '<body>\n  <canvas id="GameCanvas"></canvas>\n</body>\n');

  installPreviewEntry(project, resources);
  const directory = path.join(project, 'preview-template');
  const ejs = path.join(directory, 'index.ejs');
  const first = fs.readFileSync(ejs, 'utf8');
  installPreviewEntry(project, resources);
  assert.equal(fs.readFileSync(ejs, 'utf8'), first);
  assert.ok(first.includes(previewScriptUrl));
  assert.ok(first.includes('id="GameCanvas"'));

  const html = path.join(directory, 'index.html');
  fs.writeFileSync(html, '<body><script src="project-preview.js"></script></body>');
  installPreviewEntry(project, resources);
  const custom = fs.readFileSync(html, 'utf8');
  assert.ok(custom.includes('src="project-preview.js"'));
  assert.ok(custom.includes(previewScriptUrl));
  assert.equal(fs.readFileSync(ejs, 'utf8'), first);
});
