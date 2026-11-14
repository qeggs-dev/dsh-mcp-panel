// Load the host half outside DSH and call apply() with a stub context, so a
// thrown activation error is visible instead of only a 404.
import { apply } from './index.js'

const routes = new Map()
const effects = []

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
      { name: 'mcp__demo__alpha' },
      { name: 'mcp__demo__beta' },
      { name: 'read' },
    ],
    restrict: () => () => {},
  },
  agents: { list: () => [] },
  pluginManager: { listPlugins: async () => [] },
}

await apply(ctx, { syncIntervalMs: 2000 })

console.log('routes registered:', [...routes.keys()].join(', ') || '(none)')
console.log('effects:', effects.map((e) => e.label).join(', ') || '(none)')

const state = await new Promise((resolve) => {
  const res = {
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
    },
    end(body) {
      resolve({ status: this.status, body: String(body) })
    },
  }
  routes.get('/mcp-panel/state').handler({ method: 'GET', headers: {} }, res)
})
console.log('state response:', state.status, state.body.slice(0, 300))

for (const { dispose } of effects) {
  try {
    if (typeof dispose === 'function') dispose()
  } catch (error) {
    console.log('dispose threw:', error.message)
  }
}
