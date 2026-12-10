# 预览运行时节点树

适用于 Creator 3.8.5 及以上的 3.8.x 浏览器预览，包括运行后创建的节点。节点树插件独立于 Funplay MCP，脚本由 Creator 的网页预览端口提供。

## 安装与启动

在本仓库根目录运行 `node scripts/install-codex.js`。安装结果中的 `extensions` 列出版本及全局路径。Windows 使用目录联接，安装目录位于 `~/.CocosCreator/builtin-extensions/<Creator 版本>/cocos-preview-node-tree`。Creator 下一次打开工程时加载插件；已打开的工程可在扩展管理器启用插件，或保存后重新打开工程。

插件源码位于技能的 [extensions/cocos-preview-node-tree](../extensions/cocos-preview-node-tree) 目录。升级时重新运行安装器即可迁移指向旧仓库目录的全局链接。

插件通过 Creator 的浏览器预览 `renderData` 钩子，在原有预览地址返回的页面中加载节点树脚本。工程无需创建 `preview-template`。已有的 `index.ejs` 需要保留 Creator 的 `cocosTemplate` 引用，静态 `index.html` 不经过此钩子。旧版插件曾在模板中写入 `/cocos-preview-node-tree/preview.js`，升级后可手动移除旧标签。

## 查看运行时节点

1. 在 Creator 打开目标工程的 **浏览器预览**。已有预览页时刷新页面。
2. 点击左侧 **节点树**，或按 **Ctrl + 反引号**。展开树或搜索节点，点击节点可查看其组件和属性。面板的拾取模式也可从游戏画面定位节点。
3. 场景换页或动态创建节点后，使用面板的 **刷新** 更新快照。面板内的临时属性调整作用于当前预览会话。

验证插件时，打开面板确认出现运行场景名称和节点数，并在 Chrome 网络面板确认 `/cocos-preview-node-tree/preview.js` 返回 HTTP 200。

## 多工程同时预览

分别从各自的 Creator 窗口打开浏览器预览，使用该工程实际打开的 URL。插件在同一个页面来源下请求节点树脚本，由每个 Creator 实例自己的预览服务响应。插件无需监听额外端口。通过 Funplay MCP 调试时，可在核对工程身份后用 `get_preview_mode` 读取该工程的 `localUrl`。

在 Windows 的 Creator 3.8.8 上，先打开的工程使用 `7456`，第二个工程在该端口已占用时自动使用 `7457`。第二个工程的节点树脚本也从 `7457` 加载。
