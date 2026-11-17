# dsh-mcp-panel

Settings page over the MCP servers this Harness loads: a per-server switch, and
a per-tool filter that keeps individual tools out of every request.

> Row id `mcp-panel`. DSH ships `@deepseek-ai/dsh-mcp-manager` on the
> `mcp-manager` row id; that package is host-only (no client bundle, no Settings
> section), so this page is still the GUI for server start/stop.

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

A stopped server keeps its saved tool choices and re-applies them when it
reconnects.

## Agent tools

| Tool | Purpose |
|---|---|
| `list_mcp_servers` | Lists the registered MCP servers with their description, state, and tool counts. `pattern` is a JavaScript regular expression matched against the server name and patch id; it defaults to `[\s\S]*` (every server). Read-only. |
| `set_mcp_server` | Asks the person to approve starting (`enabled: true`) or stopping (`enabled: false`) one server, then applies that decision with the same code path as the page. A refusal, cancellation, or missing answerer changes nothing. |

### Server descriptions

A server's description is the `instructions` text it sends during the MCP
handshake. The client puts that text into the system prompt, so the plugin reads
it from there, caches it for `descriptionCacheMs`, and stores the last text seen
in the plugin data file — a stopped server still shows what it is, which is what
decides whether to start it. The first capture therefore needs one run of that
server; until then the row says so.

`list_mcp_servers` renders the first 700 characters by default and offers
`fullDescription: true` for the whole text. The settings page shows the same
description under each server name, clamped to three lines.

Both tools take a required `description` (the stated purpose): it is shown on the
approval card and echoed as the result's `Purpose:` line. The approval card is
bilingual, and `set_mcp_server` reports the observed state after the change has
settled instead of the pre-change snapshot.

## Row config

All optional; invalid values fall back to the default.

| Key | Default | Range | Meaning |
|---|---|---|---|
| `syncIntervalMs` | `5000` | 500–600000 | How often the plugin re-reads the MCP tool registry, so a reconnected server picks its saved choices back up. |
| `pollIntervalMs` | `2500` | 500–60000 | How often the settings page refreshes its state. |
| `maxBodyBytes` | `65536` | 1024–1048576 | Largest accepted request body for the write endpoints. |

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

Both run outside DSH; the probe never writes real choices.
