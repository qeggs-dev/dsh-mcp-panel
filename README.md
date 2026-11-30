# 服务器开关与工具过滤

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2f5fc4?style=flat-square"></a>
  <img alt="DSH plugin" src="https://img.shields.io/badge/DSH-plugin-2f5fc4?style=flat-square">
  <img alt="Tools" src="https://img.shields.io/badge/tools-2-2f5fc4?style=flat-square">
</p>

一个 DeepSeek Harness 插件：在设置页里管理它加载的 MCP 服务器——**启停整台服务器**、**逐个工具开关**，并给 Agent 两个配套工具（列服务器、申请启停）。

> English: a DeepSeek Harness plugin that manages the MCP servers it loads — start/stop a server, switch individual tools off so they cost no context, and expose two agent tools (list servers, request a start/stop with approval).

## 能力

- **服务器开关**：设置页一键启停，写 `~/.dsh/cordis.patch.yml` 的 `disabled` 行，Loader 即时生效，改前留 `.bak`。
- **工具过滤**：逐工具开关（筛选、全开/全关、启用计数），关掉的工具**不进每次请求**，也无法被调用；选择持久化，默认全开。
- **服务器描述**：把服务器握手时发来的 `instructions` 抓出来展示——停用的服务器也能看出它是什么。
- **Agent 工具**：`list_mcp_servers`（支持正则筛选）与 `set_mcp_server`（**先审批**，被拒即不改）。

## 安装

```bash
# 以目录方式安装（开发）
# 在 DSH 里让 Agent 调 plugin_manager install_bundle，target 指向本仓库目录
```

插件行 id 是 `mcp-panel`，与官方 `@deepseek-ai/dsh-mcp-manager`（行 id `mcp-manager`）不冲突。

## 快速开始

1. 安装后在 **设置 → MCP 服务器** 里看到本 profile 的每个 `@deepseek-ai/dsh-mcp-client` 行。
2. 右侧开关启停整台服务器；「工具 ▾」展开逐工具列表。
3. 对 Agent 说「把 rea 打开」，它会调 `set_mcp_server`，你在卡片上批准即可。

## 文档

- [用法（设置页与两个工具）](docs/usage.md)
- [配置与接口](docs/configuration.md)
- [边界与已知限制](docs/boundaries.md)
- [验证方式](docs/verification.md)

## 许可证

[MIT](LICENSE)
