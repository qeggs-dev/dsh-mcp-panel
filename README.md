# dsh-mcp-panel

Settings-page control over the MCP servers this Harness loads: a server switch,
and a per-tool filter that keeps individual tools out of every request.

> Row id `mcp-panel`. The first-party `@deepseek-ai/dsh-mcp-manager` ships with
> the `mcp-manager` row id, so this plugin deliberately stays off that id.

## What it does

One settings section (`settings.section`, id `mcp-panel`, order 18) lists every
`@deepseek-ai/dsh-mcp-client` row and shows whether it is running and how many
tools it contributes.

- **Server switch** — starts or stops a whole MCP server. `pluginManager.setPluginEnabled`
  only writes the *profile* layer, and a row owned by the *home* layer comes back
  `overridden`, so this plugin edits the layer that owns the row instead: it adds
  or removes `disabled: true` on that entry in `$DSH_HOME/cordis.patch.yml`, which
  the Loader applies immediately. A copy of the file is written to
  `cordis.patch.yml.<plugin>.bak` before every edit.
- **Tool list** — “Tools ▾” expands the server's tools with a filter box,
  select all/none, and an enabled count. Disabled tools are removed from every
  agent through `agent.ctx.tools.restrict({ deny })` (a context-global restriction
  is refused by the Harness by design), so they cost no context and cannot be
  called. Choices persist in `$DSH_HOME/plugin-data/dsh-mcp-panel.json` and
  default to “all enabled”.

The settings section also shows which tools a disabled server would contribute;
a stopped server keeps its saved choices and re-applies them when it reconnects.

## Row config

All optional; invalid values fall back to the default.

| Key | Default | Range | Meaning |
|---|---|---|---|
| `syncIntervalMs` | `5000` | 500–600000 | How often the plugin re-reads the MCP tool registry, so a reconnected server picks its saved choices back up. |
| `pollIntervalMs` | `2500` | 500–60000 | How often the settings page refreshes its state. |
| `maxBodyBytes` | `65536` | 1024–1048576 | Largest accepted request body for the toggle endpoints. |

```yaml
- id: mcp-panel
  name: '@local/dsh-mcp-panel'
  config:
    pollIntervalMs: 5000
```

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/mcp-panel/state` | Servers, their state, tool counts, and the paths in use. |
| POST | `/mcp-panel/toggle` | `{ patchId, enabled }` — start or stop one server. |
| GET | `/mcp-panel/tools` | Every MCP tool with its enabled flag. |
| POST | `/mcp-panel/tools` | `{ tool, enabled }` or `{ server, enabled }`. |

## Tests

```bash
node test-patch-rows.mjs   # YAML edit: idempotence, byte-exact round trip, CRLF, nested rows
node probe-apply.mjs       # host half against a stub context: routes and state payload
```

Both run outside DSH and touch nothing outside a temporary read of the home patch.
