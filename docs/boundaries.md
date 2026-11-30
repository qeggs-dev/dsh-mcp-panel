# 边界与已知限制

- **只镜像 `@deepseek-ai/dsh-mcp-client` 行**。插件按 `moduleName ===
  '@deepseek-ai/dsh-mcp-client'` 找行；其它 MCP 实现或其它行的启停不在范围内。
- **启停只对 home 层定义的行有效**。行写在别的层（例如某个 bundle 自己的 patch）时，
  `pluginManager.setPluginEnabled` 写入的 profile 层可能被判 `overridden`，插件会把
  这个结果如实报出来，而不是假装成功。
- **工具开关按 agent 生效**。DSH 拒绝「上下文级」限制（不允许一次屏蔽所有 agent），
  所以插件对每个活 agent 注册一次 `restrict`，并在 `agent/created` 时补挂；效果体现在
  下一次模型请求上，当前正在跑的那一步不受影响。
- **描述需要该服务器跑过一次**。描述取自客户端写进系统提示的 `instructions`；从未连接
  过的服务器没有这段文本，列表里会明说「start it once so its instructions are
  captured」。
- **描述默认截断**。列表默认渲染前 700 字符，`fullDescription: true` 才给全文；设置页
  固定三行。
- **不管理服务器条目本身**。新增 / 删除服务器仍由官方
  `@deepseek-ai/dsh-mcp-manager`（`config.servers`）或直接编辑 patch 完成。
- **版本与兼容**。验证于 DSH `0.2.2-rc.3`；宿主升级后 `settings.section`、`systemPrompt`
  或 `tools.restrict` 的接口若有变动，需要重新适配。
