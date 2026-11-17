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

/**
 * The web server is the one service activation truly depends on: without it the
 * routes cannot exist. Declaring it here makes Cordis wait for the row that
 * provides it instead of activating early and throwing; the other services stay
 * optional (`ctx.get`) so a profile without them does not leave us PENDING.
 */
export const inject = ['webServer']

/**
 * @param {any} ctx
 */
function applyInner(ctx, config) {
  const settings = resolveConfig(config)
  const webServer = ctx.webServer
  const tools = ctx.get('tools')
  const agentsService = ctx.get('agents')
  const manager = ctx.get('pluginManager')
  const file = patchFilePath()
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

  async function describe() {
    sync()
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
      // Only rows this plugin already reports may be switched.
      const state = await describe()
      const server = state.servers.find((candidate) => candidate.patchId === patchId)
      if (server === undefined) {
        json(res, 404, { error: `unknown MCP server "${patchId}"` })
        return
      }
      if (!server.canToggle) {
        // The row lives in a layer this plugin does not own; the profile-level
        // toggle is the only remaining authority, and it may be overridden.
        if (manager === undefined) {
          json(res, 503, { error: 'the plugin manager service is unavailable' })
          return
        }
        const result = await manager.setPluginEnabled(server.entryId, enabled)
        json(res, 200, {
          changed: result.changed === true,
          application: result.application,
          warning: result.application === 'overridden'
            ? 'a higher-priority layer keeps this row in its current state'
            : undefined,
        })
        return
      }
      const text = await readPatch()
      let next
      try {
        next = withDisabled(text, patchId, !enabled)
      } catch (error) {
        json(res, 409, { error: error instanceof Error ? error.message : String(error) })
        return
      }
      if (next.changed) {
        try {
          await copyFile(file, `${file}.${PLUGIN_SLUG}.bak`)
        } catch {
          // A missing backup does not block the edit.
        }
        await writeFile(file, next.text, 'utf8')
      }
      json(res, 200, { changed: next.changed, application: 'applied' })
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