#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { discoverCreatorVersions } = require('./install-cocos-mcp');

const extensionName = 'cocos-preview-node-tree';

/** Windows 下路径比较忽略大小写。 */
function pathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** 仅允许更新本仓库旧版创建的链接，保留其他安装。 */
function planLink(sourcePath, targetPath, previousSourcePath) {
  let existing;
  try {
    existing = fs.lstatSync(targetPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (existing) {
    let target;
    try {
      target = fs.realpathSync(targetPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (target && pathKey(target) === pathKey(sourcePath)) {
      return { sourcePath, targetPath, alreadyLinked: true };
    }
    if (previousSourcePath && existing.isSymbolicLink()) {
      const previousTarget = path.resolve(path.dirname(targetPath), fs.readlinkSync(targetPath));
      if (pathKey(previousTarget) === pathKey(previousSourcePath)) {
        return { sourcePath, targetPath, alreadyLinked: false, migrating: true };
      }
    }
    throw new Error('安装路径已被其他目录或链接占用：' + targetPath);
  }
  return { sourcePath, targetPath, alreadyLinked: false };
}

/** 切换旧链接失败时恢复原链接。 */
function applyLink({ sourcePath, targetPath, alreadyLinked, migrating }) {
  if (alreadyLinked) return;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const backup = migrating ? path.join(path.dirname(targetPath), `.${extensionName}-${randomUUID()}.link`) : null;
  if (backup) fs.renameSync(targetPath, backup);
  try {
    fs.symlinkSync(sourcePath, targetPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (backup) fs.renameSync(backup, targetPath);
    throw error;
  }
  if (backup) fs.unlinkSync(backup);
}

/** 链接用户级技能，并向每个支持的 Creator 版本登记全局节点树插件。 */
function installCodex({
  repository = path.resolve(__dirname, '..'),
  homeDir = os.homedir(),
  skillRoot = path.join(homeDir, '.agents', 'skills'),
  creatorVersions = [],
  dryRun = false,
} = {}) {
  const supported = /^3\.8\.(?:[5-9]|[1-9]\d+)$/;
  const versions = discoverCreatorVersions({ homeDir, creatorVersions });
  if (creatorVersions.some(version => !supported.test(String(version).trim().replace(/^v/i, '')))) {
    throw new Error('运行时节点树支持 Creator 3.8.5 及以上的 3.8.x 正式版本');
  }
  const skillPath = path.resolve(skillRoot, 'cocos-skill');
  const sourcePath = fs.realpathSync(path.join(repository, 'cocos-skill'));
  const extensionSource = fs.realpathSync(path.join(sourcePath, 'extensions', extensionName));
  const previousExtensionSource = path.resolve(repository, 'extensions', extensionName);
  fs.accessSync(path.join(sourcePath, 'SKILL.md'), fs.constants.R_OK);
  fs.accessSync(path.join(extensionSource, 'package.json'), fs.constants.R_OK);
  const skill = planLink(sourcePath, skillPath);
  const extensions = versions.filter(version => supported.test(version)).map(version => ({
    creatorVersion: version,
    ...planLink(extensionSource, path.resolve(homeDir, '.CocosCreator', 'builtin-extensions', version, extensionName), previousExtensionSource),
  }));

  if (!dryRun) {
    for (const link of [skill, ...extensions]) applyLink(link);
  }

  return {
    skillPath, sourcePath, dryRun, alreadyLinked: skill.alreadyLinked, extensions,
    ...(!extensions.length && { warning: '未发现支持的 Creator 版本。可用 --creator-version 指定全局安装版本。' }),
  };
}

if (require.main === module) {
  try {
    const options = { creatorVersions: [] };
    const args = process.argv.slice(2);
    const usage = 'Usage: node scripts/install-codex.js [--dry-run] [--creator-version <version>]';
    for (let index = 0; index < args.length; index += 1) {
      const option = args[index];
      if (option === '--dry-run') options.dryRun = true;
      else if (option === '--creator-version' && args[index + 1] && !args[index + 1].startsWith('--')) {
        options.creatorVersions.push(args[++index]);
      } else throw new Error(usage);
    }
    console.log(JSON.stringify(installCodex(options), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { installCodex };
