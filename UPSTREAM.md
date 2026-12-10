# 上游来源

在线编辑依赖独立安装的官方 [FunplayAI/funplay-cocos-mcp](https://github.com/FunplayAI/funplay-cocos-mcp)。服务、Creator 扩展、客户端注册与版本由上游维护。

| 当前内容 | 来源 | 导入提交 / 版本 | 许可记录 |
| --- | --- | --- | --- |
| 技能的离线结构和图像脚本 | 原 `milesmou/cocos3-skill`（仓库已删除） | `8cb5e0f41114bc0bae89ee601b54277dd0ed2bb1` | 导入快照无独立 LICENSE，未另行指定 |
| `cocos-skill/extensions/cocos-preview-node-tree/runtime-node-tree.js` | 本仓库旧预览模板，最初基于用户提供的 MyCookingGirl Creator 3.8.8 模板 | 从旧节点树面板抽离，保留本地面板 | 沿用旧预览模板的来源记录，无独立许可证声明 |
| `cocos-mcp/funplay-cocos-mcp` 扩展源码 | [FunplayAI/funplay-cocos-mcp](https://github.com/FunplayAI/funplay-cocos-mcp) | `v0.7.9`（SHA256 `8c00344a0e5b2a7c66712b0827dd2c2f7e396e1aa887e0857bd9f0bf1d12445a`，定制与合并清单见 [UPSTREAM_SYNC.md](cocos-mcp/UPSTREAM_SYNC.md)） | MIT，保留于 [LICENSE](cocos-mcp/funplay-cocos-mcp/LICENSE) |

历史版本曾合并 Funplay 的 MCP 工作流和 UI 指引，保留 [MIT 声明](cocos-skill/LICENSE.funplay)。当时的服务 fork、Creator 桥接、基于用户提供的 MyCookingGirl 模板制作的预览中继及其原有许可记录可从 Git 历史查阅。当前技能内保留的内容来源详见 [NOTICE.md](cocos-skill/NOTICE.md)。
