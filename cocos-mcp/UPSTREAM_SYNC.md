# Funplay MCP 上游基线与合并记录

本文件记录 `cocos-mcp/funplay-cocos-mcp/` 对应的上游基线版本以及本地自定义改动清单，供后续拉取并合并上游必要更新时对照使用。

## 当前基线

- **上游仓库**：`https://github.com/FunplayAI/funplay-cocos-mcp`
- **基线版本**：`v0.7.9`（发布于 `2026-12-07`）
- **发行包**：`Funplay.CocosMcp.v0.7.9.zip`
- **SHA256**：`8c00344a0e5b2a7c66712b0827dd2c2f7e396e1aa887e0857bd9f0bf1d12445a`
- **许可证**：MIT（保留于 `funplay-cocos-mcp/LICENSE`）

## 本地自定义改动清单（相对上游 v0.7.9）

后续合并上游新版本时，需要保留以下 4 项定制：

1. **移除全部面板源码**：删除 `funplay-cocos-mcp/panel/` 目录。
2. **`funplay-cocos-mcp/package.json`**：
   - 移除 `panels`；
   - 移除 `contributions.menu`；
   - 移除 `contributions.messages` 中的面板专用消息（`open-panel`、`open-tool-exposure`、`open-settings`、`open-project-skills`、`open-contact`、`get-panel-state`、`list-tools`、`call-tool`、`preview-project-skill-update`、`restore-project-skill-backup`、`create-project-skill`、`reveal-project-skill`、`check-updates`、`auto-check-updates`、`install-update`、`install-globally`、`open-update-release`、`read-resource`）；
   - 从 `files` 和 `scripts.check` 中移除 `panel/` 相关项。
3. **`funplay-cocos-mcp/browser.js`**：
   - 在 `load()` 启动完成后始终输出一行 Funplay 当前版本（不受 `enableConsoleLogging: false` 影响），并静默检查上游 Release，有新版本时用 `console.warn` 打印更新提示；
   - 移除 `methods` 中对应的面板与更新器导出。
4. **`funplay-cocos-mcp/lib/config.js`**：
   - 将 `DEFAULTS.toolProfile` 改为 `'full'`；
   - 将 `DEFAULTS.enableConsoleLogging` 改为 `false`；
   - 将 `DEFAULTS.lastClientTargetId` 改为 `'codex'`。
5. **`funplay-cocos-mcp/lib/update-checker.js`**：
   - 当 GitHub API 请求失败（如匿名 403 限流）时，回退至 `releases/latest` 302 重定向解析最新版本号。

## 后续合并上游新版本步骤

1. 下载目标版本 Release 包并校验 `SHA256SUMS.txt`；
2. 对比 `v0.7.9` 与目标版本的差异（忽略 `panel/` 改动），合入 `lib/`、`scene.js`、`browser.js`、`package.json` 等核心修复与新工具；
3. 核对并保留上方 4 项本地定制；
4. 更新本文件的基线版本、SHA256 及 [UPSTREAM.md](../UPSTREAM.md)；
5. 运行 `npm --prefix cocos-mcp run check` 与 `npm --prefix cocos-mcp test` 验证通过。
