# 项目约定

本项目名为 `cocos-mcp-skills`，是面向 Cocos Creator 工程的辅助诊断技能仓库。项目仓库为 `https://github.com/milesmou/cocos-mcp-skills`。

## 目录与技能

- `cocos-skill/` 是工程管理和诊断的统一技能，唯一入口为 `SKILL.md`。`modules/` 维护 Windows Dashboard 工程管理与 Chrome Web 预览排障，`scripts/` 提供 Dashboard 登记查询和面向 Creator 3.8.5 及以上 3.8.x 的离线检查与图像工具。
- `cocos-mcp/` 是面向多项目的 Funplay MCP 单入口 stdio 路由器（`index.mjs` + `discovery.mjs`），按当前工作目录或会话选择动态转发至各工程编辑器内的 Funplay HTTP `/mcp/project/<project-id>/` 端点。
- `cocos-skill/extensions/cocos-preview-node-tree/` 是 Creator 网页预览的独立全局插件，由 `scripts/install-codex.js` 随技能安装，使用 Creator 自带的预览服务。
- `scripts/install-codex.js` 使用仓库源码链接用户级技能，`scripts/install-cocos-mcp.js` 将 `cocos-mcp/` 链接到 `~/.agents/mcp/cocos-mcp`，均保持已有独立技能与 MCP 配置。Creator 扩展和 Codex MCP 注册使用官方 Funplay 入口。默认按 Creator 版本全局安装扩展，并安装 Funplay 用户级技能。目标工程使用 `full` 并关闭 MCP 控制台日志，见 [Funplay MCP 安装默认](cocos-skill/modules/setup-funplay-mcp.md)。

项目专属规则随目标工程维护，共享机制随 toolkit 维护。每个技能目录只维护一个技能入口，新增或调整能力时同步更新模块索引和适用范围。保留 [UPSTREAM.md](UPSTREAM.md) 与技能内来源记录，按来源保留对应许可。

在线编辑和 UI 制作使用 Funplay 官方技能 `funplay-cocos-mcp-workflow` 与 `funplay-cocos-ui-composition`。通过 MCP 操作外部工程前，显式读取目标工程的 `AGENTS.md`、适用目录级规则和任务相关文档。确认官方 Funplay 已在目标 Creator 工程内启动，并用 `get_project_info` 核对实际路径和版本。工具按当前服务 schema 使用。Web 预览的调试和性能分析可由独立的 Chrome DevTools MCP 提供。

在仓库根目录执行 `npm --prefix cocos-skill run check`、`npm --prefix cocos-skill test`、`npm --prefix cocos-mcp run check` 与 `npm --prefix cocos-mcp test` 检查脚本与路由器，使用 `node --check scripts/install-codex.js` 和 `node --check scripts/install-cocos-mcp.js` 检查安装器。根目录没有 npm 工程。

文档和脚本中的仓库内部路径相对仓库根目录或所在文件解析，明确各自基准。待编辑的 Cocos Creator 工程以用户指定路径为准，不将本仓库当作默认游戏工程，也不写死个人机器上的工程路径。

## Cocos Creator 工作流

- 开始操作前，确认目标工程、Cocos Creator 版本、MCP 连接状态及可用工具。引擎版本以目标工程配置和编辑器实际信息为准；使用对应版本的 API，不混用 Creator 2.x 与 3.x 的接口。
- 先查询当前工程、场景、节点、组件和资源状态，再执行修改。使用查询返回的实际标识定位对象；名称或路径匹配多个对象时，先消除歧义。
- 场景、Prefab、组件和资源数据库操作优先使用已确认可用的编辑器或 MCP 接口。确需直接修改序列化文件时，先检查当前版本格式及引用关系，修改后通过编辑器重新加载并验证。
- 保留资源 UUID、`.meta` 文件及场景和 Prefab 引用关系。移动、重命名和删除资源时同步处理元数据与引用，优先通过编辑器资源接口完成；不通过重新生成 `.meta` 修复问题。
- 脚本修改遵循目标工程的语言、目录、组件生命周期和现有代码风格。只修改任务涉及的内容，不顺带升级引擎、替换依赖或调整项目架构。
- 编辑完成后读取实际结果。根据改动验证节点与组件属性、Prefab 引用、资源导入、脚本编译或运行效果；UI 改动同时检查相关分辨率下的布局与交互。

## 工具与技能开发

- MCP 工具职责保持明确，参数有清晰的类型、必填项、默认值和校验规则；返回可定位的对象信息、操作结果及错误原因。多步操作失败时说明已完成的步骤和当前状态，不将部分成功报告为全部成功。
- 使用实际存在的工具名称、参数和能力，不在技能文档中编造接口。异步操作需要等待完成，并读取结果或状态确认；请求已受理不代表操作已完成。
- 技能模块说明适用场景、前置条件、输入、执行步骤、验证方式及交付内容。优先复用已有工具与模块，避免复制多套会相互漂移的操作流程。
- 修改在线工作流时，在可用的目标工程中验证；缺少环境时明确说明未验证项，不以静态检查代替实际运行结论。
- 仅修改文档时检查路径、命令、模块索引和能力描述的一致性，不为文档改动添加无关测试。

## 临时产物与交付

本仓库的导出快照、日志和临时验证产物放在根目录 `.work/`；用户未指定位置的交付文件放在根目录 `exports/` 的任务子目录，两者已忽略。操作外部 Creator 工程时，截图和运行时中间文件可放该工程的 `temp/cocos-skill/<任务>/`，同时遵循实际工具的输出限制，再按需复制交付。外部工程的缓存和构建产物不复制进本仓库，另有明确交付要求的除外。

交付时说明修改了哪些文件或工程对象、完成了哪些验证，以及仍需用户处理的事项。区分已编辑、已保存、已预览、已构建和已验证，不将中间状态描述为最终完成；截图和日志只能作为对应检查的证据。

## Git 约定

- 使用 `git diff` 命令时加上 `-w` 参数，忽略空白和换行差异。
- 用户要求“提交 git”时，使用本地仓库的 Git 命令提交，并自动推送到当前所在的远程分支。提交前检查变更范围，不夹带无关文件；推送失败时如实说明原因，不强制推送。
