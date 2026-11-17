/**
 * MCP server manager (Host half).
 *
 * Two independent controls over the MCP rows this Harness loads:
 *
 * 1. Per-server on/off. The Harness registers one `@deepseek-ai/dsh-mcp-client`
 *    row per server in a Cordis patch layer. `pluginManager.setPluginEnabled`
 *    only writes the *profile* layer, so a row owned by the *home* layer comes
 *    back `overridden` and keeps running. This plugin switches such a row by
 *    editing the layer that owns it (the home patch's `disabled` flag), which
 *    the Loader applies immediately.
 * 2. Per-tool on/off. A Harness restriction cannot be context-global — it
 *    deliberately refuses to mask every agent — so the plugin registers
 *    `agent.ctx.tools.restrict({ deny })` for each live agent and for every
 *    agent created later. A disabled tool then costs no context and cannot be
 *    called. The choice persists in `$DSH_HOME/plugin-data`, defaults to "all
 *    enabled", and is re-applied whenever the registered MCP tools change.
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { scanRows, withDisabled } from './patch-rows.js'

const STATE_PATH = '/mcp-panel/state'
const TOGGLE_PATH = '/mcp-panel/toggle'
const TOOLS_PATH = '/mcp-panel/tools'
const MCP_MODULE = '@deepseek-ai/dsh-mcp-client'
const MCP_TOOL = /^mcp__([A-Za-z0-9_-]+)__(.+)$/

/** The package's own name decides the data file, not a second copy of it. */
const PACKAGE_NAME = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).name ?? '')
  } catch {
    return ''
  }
})()
const PLUGIN_SLUG = basename(PACKAGE_NAME) || 'dsh-mcp-panel'

/** Row config defaults; every value is overridable from the patch row. */
const DEFAULT_CONFIG = Object.freeze({
  syncIntervalMs: 5000,
  pollIntervalMs: 2500,
  maxBodyBytes: 64 * 1024,
  descriptionCacheMs: 30_000,
})

/** Longest server description kept from the prompt or the data file. */
const MAX_DESCRIPTION_CHARS = 4000

/**
 * Accept only in-range integers, so a typo in the patch row falls back to the
 * default instead of making the plugin unusable.
 * @param {any} value
 * @param {number} low
 * @param {number} high
 * @param {number} fallback
 */
function boundedInt(value, low, high, fallback) {
  return Number.isInteger(value) && value >= low && value <= high ? value : fallback
}

/** @param {any} config */
function resolveConfig(config) {
  return {
    syncIntervalMs: boundedInt(config?.syncIntervalMs, 500, 600_000, DEFAULT_CONFIG.syncIntervalMs),
    pollIntervalMs: boundedInt(config?.pollIntervalMs, 500, 60_000, DEFAULT_CONFIG.pollIntervalMs),
    maxBodyBytes: boundedInt(config?.maxBodyBytes, 1024, 1_048_576, DEFAULT_CONFIG.maxBodyBytes),
    descriptionCacheMs: boundedInt(config?.descriptionCacheMs, 1000, 600_000, DEFAULT_CONFIG.descriptionCacheMs),
  }
}

// No hard inject: a missing service would leave the plugin silently PENDING.
// Each optional service is read lazily and reported instead.

function dshHome() {
  const home = (process.env.DSH_HOME ?? '').trim()
  return home === '' ? join(homedir(), '.dsh') : home
}

/** Absolute path of the home patch layer that owns the MCP registrations. */
function patchFilePath() {
  return join(dshHome(), 'cordis.patch.yml')
}

/** Where the per-tool choices live; survives restarts and profile switches. */
function settingsFile() {
  return join(dshHome(), 'plugin-data', `${PLUGIN_SLUG}.json`)
}

/** @param {import('node:http').ServerResponse} res */
function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** @param {import('node:http').IncomingMessage} req */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** @param {string} text */
function sameOriginOnly(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  return origin === 'dsh-app://app' || origin === `http://${req.headers.host}`
}

/** Longest accepted call purpose, matching the workspace's purpose-line rule. */
const MAX_PURPOSE_CHARS = 500

/**
 * Require the one-line purpose every state-changing tool call must state.
 * @param {unknown} value - the raw `description` argument.
 * @returns {string} the trimmed purpose.
 */
function normalizePurpose(value) {
  if (typeof value !== 'string') throw new Error('invalid `description`: purpose must not be empty')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new Error('invalid `description`: purpose must not be empty')
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('invalid `description`: purpose must not contain control characters or line breaks')
  }
  if (trimmed.length > MAX_PURPOSE_CHARS) {
    throw new Error(`invalid \`description\`: purpose must be at most ${MAX_PURPOSE_CHARS} characters`)
  }
  return trimmed
}

/** One model-facing text block. */
function textBlock(text) {
  return [{ type: 'text', text }]
}

/**
 * Compile the caller's server filter; an invalid pattern is the caller's error.
 * @param {unknown} value
 */
function compilePattern(value) {
  if (value === undefined || value === null || value === '') return new RegExp('[\\s\\S]*')
  if (typeof value !== 'string') throw new Error('invalid `pattern`: must be a regular expression string')
  try {
    return new RegExp(value)
  } catch (error) {
    throw new Error(`invalid \`pattern\`: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * The web server is the one service activation truly depends on: without it the
 * routes cannot exist. Declaring it here makes Cordis wait for the row that
 * provides it instead of activating early and throwing; the other services stay
 * optional (`ctx.get`) so a profile without them does not leave us PENDING.
 */
export const inject = ['tools', 'webServer']

/**
 * @param {any} ctx
 */
function applyInner(ctx, config) {
  const settings = resolveConfig(config)
  const webServer = ctx.webServer
  const tools = ctx.tools
  const agentsService = ctx.get('agents')
  const manager = ctx.get('pluginManager')
  const file = patchFilePath()
  /** @type {Set<string>} */ const disabled = new Set()
  /** Registrations we own, one per agent: agentId -> disposer. */
  /** @type {Map<string, () => void>} */ const restrictions = new Map()
  /** @type {string[]} */ let visible = []
  /** Last known descriptions, kept for a server that is currently stopped. */
  /** @type {Map<string, string>} */ const descriptions = new Map()
  let descriptionsAt = 0
  let loaded = false
  let appliedDeny = null
  let appliedAgents = ''

  async function loadStored() {
    try {
      const raw = await readFile(settingsFile(), 'utf8')
      const parsed = JSON.parse(raw)
      for (const name of parsed?.disabledTools ?? []) {
        if (typeof name === 'string' && MCP_TOOL.test(name)) disabled.add(name)
      }
      const savedDescriptions = parsed?.descriptions
      if (savedDescriptions !== null && typeof savedDescriptions === 'object') {
        for (const [name, text] of Object.entries(savedDescriptions)) {
          if (typeof text === 'string' && text !== '') descriptions.set(name, text.slice(0, MAX_DESCRIPTION_CHARS))
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('[mcp-panel] could not read saved tool choices:', error?.message ?? error)
      }
    }
    loaded = true
  }

  async function persist() {
    const body = JSON.stringify({
      version: 1,
      disabledTools: [...disabled].sort(),
      descriptions: Object.fromEntries([...descriptions.entries()].sort(([a], [b]) => a.localeCompare(b))),
    }, null, 2)
    await mkdir(dirname(settingsFile()), { recursive: true })
    await writeFile(settingsFile(), body, 'utf8')
  }

  /** Live agents that expose a context; their restrict() is what we own. */
  function liveAgents() {
    const agents = []
    for (const agent of agentsService?.list?.() ?? []) {
      if (agent?.ctx !== undefined) agents.push(agent)
    }
    return agents
  }

  function currentDeny() {
    return visible.filter((name) => disabled.has(name))
  }

  /**
   * Register the deny mask once per agent, and only when the mask or the agent
   * set changed. `restrict` refuses names that are not registered right now, so
   * a stopped server keeps its saved choices without breaking the filter.
   */
  function refreshAgents() {
    const deny = currentDeny()
    const signature = deny.join('\u0000')
    const agents = liveAgents()
    const ids = agents.map((agent) => String(agent.id)).sort().join('\u0000')
    if (signature === appliedDeny && ids === appliedAgents) return
    for (const dispose of restrictions.values()) {
      try {
        dispose()
      } catch {
        // A disposed agent scope may already be gone.
      }
    }
    restrictions.clear()
    appliedDeny = signature
    appliedAgents = ids
    if (deny.length === 0) return
    for (const agent of agents) {
      try {
        restrictions.set(String(agent.id), agent.ctx.tools.restrict({ deny }))
      } catch (error) {
        console.warn('[mcp-panel] could not restrict tools for one agent:', error?.message ?? error)
      }
    }
  }

  /** Recompute the MCP tool inventory, then make every agent's mask match. */
  function sync() {
    if (!loaded) return
    const names = []
    for (const definition of tools?.definitions?.() ?? []) {
      if (typeof definition.name === 'string' && MCP_TOOL.test(definition.name)) names.push(definition.name)
    }
    names.sort()
    visible = names
    refreshAgents()
  }

  async function readPatch() {
    try {
      return await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return ''
      throw error
    }
  }

  function toolCounts() {
    const counts = new Map()
    for (const name of visible) {
      const match = MCP_TOOL.exec(name)
      if (!match) continue
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
    }
    return counts
  }

  /**
   * Every server name we can name: the manager's list, the live tool prefixes,
   * and names whose description was captured earlier.
   */
  function serverNames() {
    const names = new Set()
    try {
      for (const entry of ctx.get('mcpManager')?.list?.() ?? []) {
        if (typeof entry?.name === 'string') names.add(entry.name)
      }
    } catch {
      // The manager is optional; the tool prefixes below still name servers.
    }
    for (const name of visible) {
      const match = MCP_TOOL.exec(name)
      if (match !== null) names.add(match[1])
    }
    for (const name of descriptions.keys()) names.add(name)
    return [...names]
  }

  /**
   * Server descriptions are the MCP `instructions` the client puts into the
   * system prompt as literal text, so read them from there. A stopped server
   * keeps the last text seen, which is what a caller needs to decide whether to
   * start it.
   */
  async function refreshDescriptions(force = false) {
    if (!force && Date.now() - descriptionsAt < settings.descriptionCacheMs) return
    descriptionsAt = Date.now()
    const prompt = ctx.get('systemPrompt')
    if (prompt === undefined) return
    let sections = []
    try {
      const assembly = await prompt.assemble({})
      sections = Array.isArray(assembly?.sections) ? assembly.sections : []
    } catch (error) {
      console.warn('[mcp-panel] could not read server instructions:', error?.message ?? error)
      return
    }
    let changed = false
    for (const name of serverNames()) {
      const marker = `MCP server: ${name}`
      const section = sections.find((entry) => typeof entry?.text === 'string' && entry.text.includes(marker))
      if (section === undefined) continue
      const text = section.text
      const start = text.indexOf(marker)
      const rest = text.slice(start)
      // A section may carry several servers; stop at the next server heading.
      const next = rest.slice(marker.length).search(/\n#{1,6} MCP server: /)
      const body = (next < 0 ? rest : rest.slice(0, marker.length + next)).trim().slice(0, MAX_DESCRIPTION_CHARS)
      // Drop the heading itself; the instructions are the part worth keeping.
      const lines = body.split('\n')
      if (lines[0] !== undefined && lines[0].trim() === marker) lines.shift()
      const cleaned = lines.join('\n').trim()
      if (cleaned === '' || descriptions.get(name) === cleaned) continue
      descriptions.set(name, cleaned)
      changed = true
    }
    if (changed) {
      try {
        await persist()
      } catch (error) {
        console.warn('[mcp-panel] could not save server descriptions:', error?.message ?? error)
      }
    }
  }

  async function describe() {
    sync()
    await refreshDescriptions()
    const [plugins, text] = await Promise.all([manager === undefined ? [] : manager.listPlugins(), readPatch()])
    const { rows } = scanRows(text)
    const rowsById = new Map(rows.map((row) => [row.id, row]))
    const counts = toolCounts()
    const servers = plugins
      .filter((plugin) => plugin.moduleName === MCP_MODULE)
      .map((plugin) => {
        const patchId = plugin.patchId ?? String(plugin.entryId).replace(/^include:/, '')
        const row = rowsById.get(patchId)
        const serverName = row?.serverName
        const names = serverName === undefined
          ? []
          : visible.filter((name) => MCP_TOOL.exec(name)?.[1] === serverName)
        return {
          entryId: String(plugin.entryId),
          patchId,
          serverName: serverName ?? patchId,
          description: descriptions.get(serverName ?? patchId) ?? null,
          enabled: plugin.enabled === true,
          phase: plugin.fiberPhase ?? null,
          diagnostic: plugin.diagnostic ?? null,
          toolCount: serverName === undefined ? null : (counts.get(serverName) ?? 0),
          disabledToolCount: names.filter((name) => disabled.has(name)).length,
          canToggle: row !== undefined,
          reason: row === undefined ? 'not-in-home-patch' : (plugin.readOnlyReason ?? null),
        }
      })
    servers.sort((a, b) => a.patchId.localeCompare(b.patchId))
    return { servers, configPath: file, settingsPath: settingsFile(), pollIntervalMs: settings.pollIntervalMs }
  }

  function listTools() {
    sync()
    return visible.map((name) => {
      const match = MCP_TOOL.exec(name)
      return {
        name,
        server: match?.[1] ?? '',
        tool: match?.[2] ?? name,
        enabled: !disabled.has(name),
      }
    })
  }

  /**
   * Start or stop one MCP server. Shared by the settings page and the
   * `set_mcp_server` tool so both apply exactly the same rules.
   * @param {string} patchId
   * @param {boolean} enabled
   */
  async function toggleServer(patchId, enabled) {
    const state = await describe()
    const server = state.servers.find((candidate) => candidate.patchId === patchId)
    if (server === undefined) throw new Error(`unknown MCP server "${patchId}"`)
    if (!server.canToggle) {
      // The row lives in a layer this plugin does not own; the profile-level
      // toggle is the only remaining authority, and it may be overridden.
      if (manager === undefined) throw new Error('the plugin manager service is unavailable')
      const result = await manager.setPluginEnabled(server.entryId, enabled)
      return {
        server,
        changed: result.changed === true,
        application: result.application,
        warning: result.application === 'overridden'
          ? 'a higher-priority layer keeps this row in its current state'
          : undefined,
      }
    }
    const text = await readPatch()
    const next = withDisabled(text, patchId, !enabled)
    if (next.changed) {
      try {
        await copyFile(file, `${file}.${PLUGIN_SLUG}.bak`)
      } catch {
        // A missing backup does not block the edit.
      }
      await writeFile(file, next.text, 'utf8')
    }
    return { server, changed: next.changed, application: 'applied' }
  }

  /**
   * Poll the live state until the request settles, so a tool result does not
   * report the pre-change value: unloading a server is asynchronous.
   * @param {string} patchId
   * @param {boolean} enabled
   * @param {number} timeoutMs
   */
  async function waitForState(patchId, enabled, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const state = await describe()
      const server = state.servers.find((candidate) => candidate.patchId === patchId)
      if (server !== undefined && server.enabled === enabled) return server
      if (Date.now() >= deadline) return server
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  const route = (path, handler) => ctx.effect(
    () => webServer.register({ kind: 'exact', path, handler }),
    `mcp-panel: ${path}`,
  )

  route(STATE_PATH, (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    describe().then(
      (state) => json(res, 200, state),
      (error) => json(res, 500, { error: error instanceof Error ? error.message : String(error) }),
    )
  })

  route(TOOLS_PATH, (req, res) => {
    if (req.method === 'GET') {
      json(res, 200, { tools: listTools(), settingsPath: settingsFile() })
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    if (!sameOriginOnly(req)) {
      res.writeHead(403).end()
      return
    }
    readBody(req, settings.maxBodyBytes).then(async (body) => {
      let payload
      try {
        payload = body === '' ? {} : JSON.parse(body)
      } catch {
        json(res, 400, { error: 'body is not valid JSON' })
        return
      }
      const enabled = payload?.enabled
      if (typeof enabled !== 'boolean') {
        json(res, 400, { error: 'a boolean enabled is required' })
        return
      }
      const tool = typeof payload?.tool === 'string' ? payload.tool : ''
      const server = typeof payload?.server === 'string' ? payload.server : ''
      if (tool === '' && server === '') {
        json(res, 400, { error: 'tool or server is required' })
        return
      }
      sync()
      const targets = tool === ''
        ? visible.filter((name) => MCP_TOOL.exec(name)?.[1] === server)
        : visible.filter((name) => name === tool)
      if (targets.length === 0) {
        json(res, 404, { error: `no MCP tool matches "${tool === '' ? server : tool}"` })
        return
      }
      for (const name of targets) {
        if (enabled) disabled.delete(name)
        else disabled.add(name)
      }
      await persist()
      refreshAgents()
      json(res, 200, { changed: targets.length, disabledToolCount: disabled.size })
    }).catch((error) => {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) })
    })
  })

  route(TOGGLE_PATH, (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    if (!sameOriginOnly(req)) {
      res.writeHead(403).end()
      return
    }
    readBody(req, settings.maxBodyBytes).then(async (body) => {
      let payload
      try {
        payload = body === '' ? {} : JSON.parse(body)
      } catch {
        json(res, 400, { error: 'body is not valid JSON' })
        return
      }
      const patchId = typeof payload?.patchId === 'string' ? payload.patchId : ''
      const enabled = payload?.enabled
      if (patchId === '' || typeof enabled !== 'boolean') {
        json(res, 400, { error: 'patchId and a boolean enabled are required' })
        return
      }
      try {
        const result = await toggleServer(patchId, enabled)
        json(res, 200, {
          changed: result.changed,
          application: result.application,
          warning: result.warning,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        json(res, message.startsWith('unknown MCP server') ? 404 : 409, { error: message })
      }
    }).catch((error) => {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) })
    })
  })

  // Two model-facing tools: discover the servers, then ask to change one.
  ctx.effect(() => tools.register({
    name: 'list_mcp_servers',
    description:
      'List the MCP servers this profile loads, with each server\'s description, state, and how many tools it contributes. Read-only. '
      + 'The description is the server\'s own instructions text; a stopped server keeps the last description seen while it ran. '
      + 'The optional pattern is a JavaScript regular expression tested against the server name and its patch id.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description'],
      properties: {
        description: {
          type: 'string',
          description: 'Required: why this list is needed now. Echoed as the result\'s Purpose line (one line, at most 500 characters).',
        },
        pattern: {
          type: 'string',
          description: 'JavaScript regular expression matched against the server name and the patch id. Defaults to [\\s\\S]*, which matches every server.',
        },
        fullDescription: {
          type: 'boolean',
          description: 'Render each server\'s whole instructions text instead of its first 700 characters. Defaults to false.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['purpose', 'pattern', 'matched', 'servers', 'configPath'],
        properties: {
          purpose: { type: 'string' },
          pattern: { type: 'string' },
          matched: { type: 'integer' },
          configPath: { type: 'string' },
          servers: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['patchId', 'serverName', 'description', 'enabled', 'phase', 'toolCount', 'disabledToolCount', 'canToggle'],
              properties: {
                patchId: { type: 'string' },
                serverName: { type: 'string' },
                description: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                enabled: { type: 'boolean' },
                phase: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                toolCount: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
                disabledToolCount: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
                canToggle: { type: 'boolean' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const head = `Purpose: ${value.purpose}`
        if (value.matched === 0) return textBlock(`${head}\nNo MCP server matches /${value.pattern}/.`)
        const rows = value.servers.map((server) => {
          const state = server.enabled ? 'running' : 'stopped'
          const tools = server.toolCount === null ? 'tools unknown' : `${server.toolCount} tools`
          const hidden = server.disabledToolCount > 0 ? `, ${server.disabledToolCount} of them filtered out` : ''
          const head = `- ${server.patchId} (${server.serverName}): ${state}, ${tools}${hidden}`
          if (typeof server.description !== 'string' || server.description === '') {
            return `${head}\n  description: (none recorded; start it once so its instructions are captured)`
          }
          const text = server.description.replace(/\s+/g, ' ').trim()
          if (_args?.fullDescription === true || text.length <= 700) return `${head}\n  description: ${text}`
          return `${head}\n  description: ${text.slice(0, 700)}… (${text.length} characters; pass fullDescription: true for the rest)`
        })
        return textBlock(`${head}\n${value.matched} MCP server(s) match /${value.pattern}/:\n${rows.join('\n')}`)
      },
    },
    async execute(args) {
      const purpose = normalizePurpose(args?.description)
      const pattern = compilePattern(args?.pattern)
      // An explicit list is where descriptions matter, so pay for a fresh read.
      await refreshDescriptions(true)
      const state = await describe()
      const servers = state.servers
        .filter((server) => pattern.test(server.serverName) || pattern.test(server.patchId))
        .map((server) => ({
          patchId: server.patchId,
          serverName: server.serverName,
          description: server.description ?? null,
          enabled: server.enabled,
          phase: server.phase ?? null,
          toolCount: server.toolCount ?? null,
          disabledToolCount: server.disabledToolCount ?? null,
          canToggle: server.canToggle === true,
        }))
      return { purpose, pattern: pattern.source, matched: servers.length, servers, configPath: state.configPath }
    },
  }), 'mcp-panel: tool list_mcp_servers')

  ctx.effect(() => tools.register({
    name: 'set_mcp_server',
    description:
      'Ask the user to approve starting or stopping one MCP server, then apply that decision. Starting a server connects it and '
      + 'adds its tools to the model; stopping it unloads the process and removes those tools. The call needs the person\'s '
      + 'approval: a refusal, cancellation, or unavailable answerer changes nothing. Call list_mcp_servers first to learn the patch id.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'patchId', 'enabled'],
      properties: {
        description: {
          type: 'string',
          description: 'Required: why this server should start or stop now. Shown on the approval card and echoed as the result\'s Purpose line (one line, at most 500 characters).',
        },
        patchId: {
          type: 'string',
          description: 'The MCP server row to change, exactly as list_mcp_servers reports its patchId (for example "rea-mcp").',
        },
        enabled: {
          type: 'boolean',
          description: 'true asks to start the server; false asks to stop it.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['purpose', 'patchId', 'serverName', 'requested', 'outcome', 'changed', 'state'],
        properties: {
          purpose: { type: 'string' },
          patchId: { type: 'string' },
          serverName: { type: 'string' },
          requested: { type: 'boolean' },
          outcome: { type: 'string', enum: ['allowed-once', 'rejected', 'cancelled', 'unavailable', 'no-change'] },
          changed: { type: 'boolean' },
          warning: { type: 'string' },
          state: {
            type: 'object',
            additionalProperties: false,
            required: ['enabled', 'phase', 'toolCount'],
            properties: {
              enabled: { type: 'boolean' },
              phase: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              toolCount: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
            },
          },
        },
      },
      render: (_args, value) => {
        const verb = value.requested ? 'start' : 'stop'
        const head = `Purpose: ${value.purpose}`
        if (value.outcome === 'no-change') {
          return textBlock(`${head}\n${value.serverName} (${value.patchId}) is already ${value.requested ? 'running' : 'stopped'}; nothing was requested.`)
        }
        const lines = [`${head}\nRequested to ${verb} ${value.serverName} (${value.patchId}) → ${value.outcome}.`]
        if (value.outcome === 'allowed-once') {
          if (!value.changed) {
            lines.push('The server already matched the request, so nothing changed.')
          } else if (value.state.enabled === value.requested) {
            const tools = value.state.toolCount === null ? '' : ` with ${value.state.toolCount} tools`
            lines.push(`The flag was written: it is now ${value.requested ? 'running' : 'stopped'}${tools}.`)
          } else {
            const observed = value.state.enabled ? 'running' : 'stopped'
            lines.push(`The flag was written, but the server still reports ${observed} while it settles; check again shortly.`)
          }
        } else {
          lines.push('No change was made. Do not retry unless the person asks you to.')
        }
        if (value.warning !== undefined) lines.push(`Note: ${value.warning}`)
        return textBlock(lines.join('\n'))
      },
    },
    async execute(args, exec) {
      const purpose = normalizePurpose(args?.description)
      const patchId = typeof args?.patchId === 'string' ? args.patchId.trim() : ''
      if (patchId === '') throw new Error('invalid `patchId`: name the server row reported by list_mcp_servers')
      const enabled = args?.enabled
      if (typeof enabled !== 'boolean') throw new Error('invalid `enabled`: pass true to start the server or false to stop it')
      if (exec.agent === undefined) {
        throw new Error('set_mcp_server needs an owning agent session: it can only be called from inside an agent turn')
      }
      const before = await describe()
      const server = before.servers.find((candidate) => candidate.patchId === patchId)
      if (server === undefined) throw new Error(`unknown MCP server "${patchId}"; call list_mcp_servers for the exact patch id`)
      if (server.enabled === enabled) {
        return {
          purpose,
          patchId,
          serverName: server.serverName,
          requested: enabled,
          outcome: 'no-change',
          changed: false,
          state: { enabled: server.enabled, phase: server.phase ?? null, toolCount: server.toolCount ?? null },
        }
      }
      const approval = ctx.get('approval')
      if (approval === undefined) {
        return {
          purpose,
          patchId,
          serverName: server.serverName,
          requested: enabled,
          outcome: 'unavailable',
          changed: false,
          state: { enabled: server.enabled, phase: server.phase ?? null, toolCount: server.toolCount ?? null },
        }
      }
      const noun = enabled ? 'start' : 'stop'
      const outcome = await approval.request({
        agent: exec.agent,
        toolName: 'set_mcp_server',
        reason: `set_mcp_server ${noun} ${patchId} · ${purpose}`,
        displayReason: {
          en: enabled
            ? `Start the MCP server "${server.serverName}" (${patchId})? It spawns that server's process and adds its tools to the model's context. Agent's stated purpose: ${purpose}`
            : `Stop the MCP server "${server.serverName}" (${patchId})? It unloads that server's process and removes its ${server.toolCount ?? 0} tools from the model's context. Agent's stated purpose: ${purpose}`,
          zh: enabled
            ? `启动 MCP 服务器「${server.serverName}」(${patchId})？会拉起它的进程，并把它提供的工具加入模型上下文。Agent 说的用途：${purpose}`
            : `停止 MCP 服务器「${server.serverName}」(${patchId})？会卸载它的进程，并把它的 ${server.toolCount ?? 0} 个工具从模型上下文移除。Agent 说的用途：${purpose}`,
        },
        signal: exec.signal,
      })
      let changed = false
      let warning
      if (outcome === 'allowed-once') {
        const result = await toggleServer(patchId, enabled)
        changed = result.changed === true
        warning = result.warning
      }
      const now = await waitForState(patchId, enabled)
      /** Only present when the toggle reported one: an undefined key is not lossless JSON. */
      const result = {
        purpose,
        patchId,
        serverName: server.serverName,
        requested: enabled,
        outcome,
        changed,
        state: {
          enabled: now?.enabled ?? server.enabled,
          phase: now?.phase ?? null,
          toolCount: now?.toolCount ?? null,
        },
      }
      if (warning !== undefined) result.warning = warning
      return result
    },
  }), 'mcp-panel: tool set_mcp_server')

  // Every new agent gets the current mask before its first turn resolves tools.
  ctx.on('agent/created', ({ agent }) => {
    if (!loaded || agent?.ctx === undefined) return
    const deny = currentDeny()
    if (deny.length === 0) return
    try {
      restrictions.set(String(agent.id), agent.ctx.tools.restrict({ deny }))
    } catch (error) {
      console.warn('[mcp-panel] could not restrict tools for a new agent:', error?.message ?? error)
    }
  })

  // Load the saved choices, then keep both the inventory and the masks in step:
  // a server that reconnects registers its tools again.
  ctx.effect(() => {
    let timer = null
    void loadStored().then(() => {
      sync()
      timer = setInterval(() => {
        try {
          sync()
        } catch {
          // A transient registry state is retried on the next tick.
        }
      }, settings.syncIntervalMs)
      timer.unref?.()
    })
    return () => {
      if (timer !== null) clearInterval(timer)
      for (const dispose of restrictions.values()) {
        try {
          dispose()
        } catch {
          // The agent scope may already be gone.
        }
      }
      restrictions.clear()
    }
  }, 'mcp-panel: tool filter')
}

/** Keep the activation log bounded: a loop of failures must not fill the disk. */
function appendActivationLog(line) {
  const path = join(dshHome(), 'plugin-data', `${PLUGIN_SLUG}-activation.log`)
  const CAP = 64 * 1024
  const KEEP = 16 * 1024
  try {
    const current = readFileSync(path, 'utf8')
    if (current.length > CAP) writeFileSync(path, current.slice(-KEEP), 'utf8')
  } catch {
    // A missing log is the normal case; nothing to trim.
  }
  appendFileSync(path, line)
}

/** Wrap activation so a throw is recorded somewhere readable, then rethrown. */
export function apply(ctx, config) {
  try {
    return applyInner(ctx, config)
  } catch (error) {
    try {
      appendActivationLog(`${new Date().toISOString()} activation failed: ${error?.stack ?? error}\n`)
    } catch {
      // Reporting must never mask the original failure.
    }
    throw error
  }
}