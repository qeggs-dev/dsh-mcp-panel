# 配置与接口

## 插件行

```yaml
- id: mcp-panel
  name: '@qeggs-dev/dsh-mcp-panel'
  config:
    pollIntervalMs: 5000
```

行 id 固定为 `mcp-panel`。所有配置项可选，非法值回落到默认：

| 键 | 默认 | 范围 | 含义 |
|---|---|---|---|
| `syncIntervalMs` | `5000` | 500–600000 | 多久重读一次 MCP 工具注册表（服务器重连后自动恢复已保存的选择） |
| `pollIntervalMs` | `2500` | 500–60000 | 设置页刷新状态的间隔 |
| `maxBodyBytes` | `65536` | 1024–1048576 | 写接口接受的最大请求体 |
| `descriptionCacheMs` | `30000` | 1000–600000 | 从系统提示重读服务器描述的间隔 |

## 数据文件

| 路径 | 内容 |
|---|---|
| `$DSH_HOME/plugin-data/dsh-mcp-panel.json` | `{ version, disabledTools: [工具全名], descriptions: { 服务器名: 描述 } }`；工具列表为空 = 全开 |
| `$DSH_HOME/cordis.patch.yml` | 服务器启停写在这里（`disabled` 行）；写前备份 `*.dsh-mcp-panel.bak` |

`$DSH_HOME` 未设置时按 `~/.dsh` 解析。

## HTTP 接口（设置页使用）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/mcp-panel/state` | 服务器列表、状态、工具数、描述与两个路径 |
| POST | `/mcp-panel/toggle` | `{ patchId, enabled }` 启停一台服务器 |
| GET | `/mcp-panel/tools` | 所有 MCP 工具的启用状态 |
| POST | `/mcp-panel/tools` | `{ tool, enabled }` 或 `{ server, enabled }` |

写接口要求同源（`Origin` 缺失、`null`、`dsh-app://app` 或与 `Host` 相同的 http(s) 源）。
