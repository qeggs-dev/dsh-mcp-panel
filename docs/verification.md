# 验证方式

## 自动化

```bash
node tests/patch-rows.test.mjs   # YAML 行编辑
node tests/host-probe.mjs        # Host 半 + 两个工具
```

- `patch-rows.test.mjs`：按 id 定位行、增/改/删 `disabled` 键；覆盖幂等、逐字节往返、
  CRLF、嵌套行，以及真实 patch 文件上的 no-op。
- `host-probe.mjs`：用桩 ctx 直接跑 `apply()`（不需要启动 DSH），覆盖路由注册、服务器
  分组、描述抓取与渲染、正则筛选、非法正则、空 purpose 拒绝、审批通过 / 拒绝两条路径、
  结果可 JSON 往返。它在临时 `DSH_HOME` 里落盘，结束即清理，不碰真实选择。

## 人工核对（发布时）

- 设置页：启停一台服务器，确认状态点与工具数变化；展开工具列表关掉一条，确认下一次
  请求里该工具消失、调用报 `unknown tool`。
- `list_mcp_servers`：`pattern` 过滤、`fullDescription` 截断提示、停用服务器仍显示缓存描述。
- `set_mcp_server`：审批卡显示双语句子与用途；拒绝后状态不变；批准后状态在数秒内稳定。
