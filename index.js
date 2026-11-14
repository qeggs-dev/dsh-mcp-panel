/**
 * MCP tool filter (Host half).
 *
 * DSH ships `@deepseek-ai/dsh-mcp-manager` for server lifecycle (add, enable,
 * disable, probes), and this plugin deliberately does not duplicate it: it only
 * decides which *tools* of a connected server the model may see and call.
 *
 * A Harness restriction cannot be context-global — `tools.restrict` refuses to
 * mask every agent — so the plugin registers `agent.ctx.tools.restrict({ deny })`
 * for each live agent and for every agent created later. A disabled tool then
 * costs no context and cannot be called. The choice persists in
 * `$DSH_HOME/plugin-data`, defaults to "all enabled", and is re-applied whenever
 * the registered MCP tools change (for example after a server reconnects).
 *
 * No service is declared in `inject`: a missing service would leave the plugin
 * silently PENDING, so each one is read lazily and reported instead.
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const STATE_PATH = '/mcp-panel/state'
const TOOLS_PATH = '/mcp-panel/tools'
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
})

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
  }
}

function dshHome() {
  const home = (process.env.DSH_HOME ?? '').trim()
  return home === '' ? join(homedir(), '.dsh') : home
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

/** @param {import('node:http').IncomingMessage} req */
function sameOriginOnly(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  return origin === 'dsh-app://app' || origin === `http://${req.headers.host}`
}

/**
 * @param {any} ctx
 */
function applyInner(ctx, config) {
  const settings = resolveConfig(config)
  const webServer = ctx.get('webServer')
  const tools = ctx.get('tools')
  const agentsService = ctx.get('agents')
  const mcpManager = ctx.get('mcpManager')
  if (webServer === undefined) throw new Error('the web server service is unavailable')

  /** @type {Set<string>} */ const disabled = new Set()
  /** Registrations we own, one per agent: agentId -> disposer. */
  /** @type {Map<string, () => void>} */ const restrictions = new Map()
  /** @type {string[]} */ let visible = []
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
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('[mcp-panel] could not read saved tool choices:', error?.message ?? error)
      }
    }
    loaded = true
  }

  async function persist() {
    const body = JSON.stringify({ version: 1, disabledTools: [...disabled].sort() }, null, 2)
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

  /** Server names the manager knows, so a name containing "__" still splits right. */
  function knownServers() {
    const list = []
    try {
      for (const entry of mcpManager?.list?.() ?? []) {
        if (typeof entry?.name === 'string') list.push(entry)
      }
    } catch {
      // The manager is optional; the regex fallback still groups the tools.
    }
    return list
  }

  /** Split `mcp__<server>__<tool>` using a known server name when possible. */
  function splitTool(name, servers) {
    for (const entry of servers) {
      const prefix = `mcp__${entry.name}__`
      if (name.startsWith(prefix)) return { server: entry.name, tool: name.slice(prefix.length) }
    }
    const match = MCP_TOOL.exec(name)
    return { server: match?.[1] ?? '', tool: match?.[2] ?? name }
  }

  /** Everything the settings page renders, in one payload. */
  function describe() {
    sync()
    const servers = knownServers()
    const status = new Map(servers.map((entry) => [entry.name, entry.status ?? null]))
    const groups = new Map()
    for (const name of visible) {
      const split = splitTool(name, servers)
      if (!groups.has(split.server)) groups.set(split.server, [])
      groups.get(split.server).push({
        name,
        tool: split.tool,
        enabled: !disabled.has(name),
      })
    }
    return {
      servers: [...groups.entries()]
        .map(([server, list]) => ({
          server,
          status: status.get(server) ?? null,
          total: list.length,
          enabled: list.filter((entry) => entry.enabled).length,
          tools: list,
        }))
        .sort((a, b) => a.server.localeCompare(b.server)),
      settingsPath: settingsFile(),
      pollIntervalMs: settings.pollIntervalMs,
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
    try {
      json(res, 200, describe())
    } catch (error) {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  route(TOOLS_PATH, (req, res) => {
    if (req.method === 'GET') {
      json(res, 200, describe())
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
      const known = knownServers()
      const targets = tool === ''
        ? visible.filter((name) => splitTool(name, known).server === server)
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

  // Load the saved choices, then keep the inventory and the masks in step: a
  // server that reconnects registers its tools again.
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

/** Wrap activation so a throw is recorded somewhere readable, then rethrown. */
export function apply(ctx, config) {
  try {
    return applyInner(ctx, config)
  } catch (error) {
    try {
      const line = `${new Date().toISOString()} activation failed: ${error?.stack ?? error}\n`
      appendFileSync(join(dshHome(), 'plugin-data', `${PLUGIN_SLUG}-activation.log`), line)
    } catch {
      // Reporting must never mask the original failure.
    }
    throw error
  }
}
