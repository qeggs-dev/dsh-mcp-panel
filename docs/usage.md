# 用法

## 设置页

**设置 → MCP 服务器**（`settings.section`，id `mcp-panel`，order 18）为本 profile 的每个
`@deepseek-ai/dsh-mcp-client` 行渲染一张卡片：

| 元素 | 含义 |
|---|---|
| 服务器名 | 行里的 `config.serverName`（工具的 `mcp__<name>__` 前缀就是它） |
| 副行 | patch id · 工具数 · 被过滤掉的数量 |
| 描述 | 服务器自己的 `instructions`，三行截断 |
| 状态点 | 运行中 / 已停用 / 启动失败 |
| 开关 | 启停整台服务器 |
| 「工具 ▾」 | 展开逐工具列表：筛选框、全开 / 全关、`已启用 N/M`、逐条复选 |

改动**立即生效**，不需要重启：

- 启停写的是 `$DSH_HOME/cordis.patch.yml` 里该行的 `disabled`，Loader 会重新加载这一行；
  写前把原文件备份成 `cordis.patch.yml.dsh-mcp-panel.bak`。
- 工具开关通过 `agent.ctx.tools.restrict({ deny })` 对每个活着的 agent 生效，并在新
  agent 创建时补挂；对**下一次模型请求**可见。

## `list_mcp_servers`

只读。列出服务器及其描述、状态、工具数。

| 参数 | 必填 | 说明 |
|---|---|---|
| `description` | 是 | 本次列出的目的，回显在结果首行 `Purpose:` |
| `pattern` | 否 | JavaScript 正则，同时匹配服务器名与 patch id；默认 `[\s\S]*`（全部）。非法正则直接报错 |
| `fullDescription` | 否 | `true` 渲染完整描述；默认只渲染前 700 字符并给出总长度与提示 |

输出包含 `patchId / serverName / description / enabled / phase / toolCount /
disabledToolCount / canToggle`，可直接喂给 `set_mcp_server` 的 `patchId`。

## `set_mcp_server`

请求启停一台服务器。**必须经过审批**：`allowed-once` 才执行，`rejected` /
`cancelled` / 无人应答一律不改，并在结果里写明「不要重试」。

| 参数 | 必填 | 说明 |
|---|---|---|
| `description` | 是 | 为什么要启停；显示在审批卡上并作为结果 `Purpose:` 行 |
| `patchId` | 是 | 目标行，取 `list_mcp_servers` 的返回值 |
| `enabled` | 是 | `true` 启动，`false` 停止 |

已经处于目标状态时返回 `outcome: no-change`，**不弹审批卡**。返回值里的 `state`
是变更**稳定后**读到的状态（启停是异步的，插件会最多等 5 秒）。
