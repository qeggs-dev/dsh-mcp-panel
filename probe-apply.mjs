// Load the host half outside DSH and call apply() with a stub context, so the
// grouping, the toggle and a thrown activation error are visible without DSH.
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { apply } from './index.js'

const routes = new Map()
const effects = []
const restrictions = []

const ctx = {
  get(name) {
    return ctx[name]
  },
  effect(fn, label) {
    const dispose = fn()
    effects.push({ label, dispose })
    return dispose
  },
  on(name, handler) {
    effects.push({ label: name, dispose: () => {} })
    return () => {}
  },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
  tools: {
    definitions: () => [
      { name: 'mcp__alpha__read' },
      { name: 'mcp__alpha__write' },
      { name: 'mcp__beta__scan' },
      { name: 'bash' },
    ],
    restrict: (filter) => {
      restrictions.push(filter)
      return () => {}
    },
  },
  agents: {
    list: () => [{ id: 's1', ctx: { tools: { restrict: (filter) => { restrictions.push(filter); return () => {} } } } }],
  },
  mcpManager: {
    list: () => [
      { name: 'alpha', configured: true, status: 'ready' },
      { name: 'beta', configured: true, status: 'ready' },
    ],
  },
}

const call = async (path, method = 'GET', body) => new Promise((resolve, reject) => {
  const handler = routes.get(path)?.handler
  if (handler === undefined) return reject(new Error(`no route ${path}`))
  const chunks = []
  const req = {
    method,
    headers: { origin: 'http://127.0.0.1:9', host: '127.0.0.1:9' },
    on(event, listener) {
      if (event === 'data' && body !== undefined) listener(Buffer.from(JSON.stringify(body)))
      if (event === 'end') listener()
      if (event === 'error') {}
    },
  }
  const res = {
    writeHead(status) {
      this.status = status
      return this
    },
    end(text) {
      resolve({ status: this.status, body: text === undefined ? '' : JSON.parse(String(text)) })
    },
  }
  handler(req, res)
})

// Persist into a throwaway DSH home so the probe never touches real choices.
process.env.DSH_HOME = join(process.cwd(), '.probe-home')
await mkdir(join(process.cwd(), '.probe-home'), { recursive: true })
await apply(ctx, { pollIntervalMs: 9000 })
await new Promise((resolve) => setTimeout(resolve, 50))

console.log('routes:', [...routes.keys()].join(', '))
console.log('no server-toggle route:', !routes.has('/mcp-panel/toggle'))

const state = await call('/mcp-panel/state')
console.log('state status:', state.status)
console.log('groups:', state.body.servers.map((s) => `${s.server}(${s.enabled}/${s.total},${s.status})`).join(' '))
console.log('pollIntervalMs from config:', state.body.pollIntervalMs)
console.log('non-MCP tool excluded:', !JSON.stringify(state.body).includes('bash'))

const off = await call('/mcp-panel/tools', 'POST', { tool: 'mcp__alpha__write', enabled: false })
console.log('disable one:', off.status, JSON.stringify(off.body))
const after = await call('/mcp-panel/state')
const alpha = after.body.servers.find((s) => s.server === 'alpha')
console.log('alpha now:', alpha.enabled, '/', alpha.total)
console.log('restriction registered:', restrictions.length > 0)

const bulk = await call('/mcp-panel/tools', 'POST', { server: 'alpha', enabled: true })
console.log('bulk enable:', bulk.status, JSON.stringify(bulk.body))
const final = await call('/mcp-panel/state')
console.log('final enabled:', final.body.servers.map((s) => `${s.server}=${s.enabled}/${s.total}`).join(' '))

for (const { dispose } of effects) {
  try {
    if (typeof dispose === 'function') await dispose()
  } catch (error) {
    console.log('dispose threw:', error.message)
  }
}

await rm(join(process.cwd(), '.probe-home'), { recursive: true, force: true })
console.log('probe home cleaned')
