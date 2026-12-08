# cocos-mcp

面向多项目的 Funplay Cocos Creator MCP 单入口 stdio 路由器。对外只向 AI 客户端暴露一条 `cocos-mcp` 服务，对内按当前工作目录或手动选择动态转发到目标项目编辑器进程的 `http://<host>:<port>/mcp/project/<project-id>/`。

## 能力

- **自动定位项目**：从当前工作目录向上查找 Cocos Creator 项目根目录，复用 Funplay 路径哈希与 `funplay-cocos-mcp.config.json` 计算端口，支持自动扫描回退端口并通过 `GET /health` 校验 `projectIdentity`。
- **完整保留 Funplay 安全边界**：始终转发到带 `/mcp/project/<project-id>/` 的正式地址，并在切换项目或检测到编辑器重载（`instance_id` 变更）时重置上游会话。
- **冷启动工具缓存**：在线时缓存上游 `tools/list` 到 `~/.agents/mcp/cocos-mcp/tool-cache.json`，即使先启动 AI 客户端再打开 Cocos Creator，也无需重启客户端即可看到并调用工具。
- **内置路由工具**：
  - `cocos_mcp_status`：查看当前绑定的项目路径、URL、在线状态及缓存工具数。
  - `cocos_mcp_list_projects`：结合运行中进程、Cocos Dashboard 登记和当前工作区列出本机 Cocos 项目及在线状态。
  - `cocos_mcp_select_project`：按绝对路径或唯一项目名切换当前会话的路由目标。

## 目录组成

- `index.mjs` + `discovery.mjs`：单入口 stdio 路由器。
- `funplay-cocos-mcp/`：基于上游 Funplay MCP `v0.7.9` 定制的无菜单、无面板 Cocos Creator 全局扩展（默认 `toolProfile: "full"` 开放全部工具与 Skill、默认关闭 MCP 控制台日志、移除所有 Creator 菜单与 UI 面板）。

## 安装与配置

在仓库根目录执行：

```powershell
node scripts/install-cocos-mcp.js
```

脚本会默认完成四项安装与迁移（可先加 `--dry-run` 预览）：
1. 将本目录链接到 `~/.agents/mcp/cocos-mcp`（单入口 stdio 路由器）；
2. 自动发现本机已安装的 Cocos Creator 3.8.x 版本，将 `funplay-cocos-mcp/` 全局链接到 `~/.CocosCreator/builtin-extensions/<版本>/funplay-cocos-mcp`（已有旧版目录会先备份到 `.work/extension-backups/` 再替换）；
3. 将内置技能 `funplay-cocos-mcp-workflow` 与 `funplay-cocos-ui-composition` 安装到用户级 `~/.agents/skills/`（保留已有本地修改，需覆盖可加 `--update-skills`）；
4. 自动清理本机已存在客户端配置（Codex `~/.codex/config.toml`、Antigravity `~/.gemini/config/mcp_config.json`、Claude Code `~/.claude.json`）中的旧版 Funplay 条目（`funplay_cocos`、`cocos-<project>-<hash>` 等），并注册单条 `cocos-mcp`（跳过客户端配置可加 `--skip-clients`）。

并输出各客户端的配置片段。例如 Codex（`~/.codex/config.toml`）：

```toml
[mcp_servers.cocos-mcp]
command = "node"
args = ["C:/Users/<用户名>/.agents/mcp/cocos-mcp/index.mjs"]
```

## 验证

```powershell
npm --prefix cocos-mcp run check
npm --prefix cocos-mcp test
```
