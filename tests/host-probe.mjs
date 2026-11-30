// Load the host half outside DSH and exercise it with a stub context: the two
// tools, the approval gate, and the patch-file edit. Everything happens in a
// temporary DSH home, so no real choice or patch file is touched.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))
const HOME = join(PLUGIN_ROOT, '.probe-home')
process.env.DSH_HOME = HOME
await mkdir(join(HOME, 'plugin-data'), { recursive: true })
const PATCH = join(HOME, 'cordis.patch.yml')
await writeFile(PATCH, [
  '- insert:',
  '    - id: rea-mcp',
  '      name: "@deepseek-ai/dsh-mcp-client"',
  '      disabled: true',
  '      config:',
  '        serverName: rea',
  '',
].join('\n'), 'utf8')

const { apply } = await import('../index.js')

const routes = new Map()
const effects = []
const definitions = new Map()
const restrictions = []
let approvalOutcome = 'allowed-once'
const approvalAsks = []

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
      { name: 'mcp__rea__xrefs' },
      { name: 'mcp__rea__analyze_function' },
      { name: 'read' },
    ],
    restrict: (filter) => {
      restrictions.push(filter)
      return () => {}
    },
    register(definition) {
      definitions.set(definition.name, definition)
      return () => definitions.delete(definition.name)
    },
  },
  agents: { list: () => [] },
  pluginManager: {
    // Reflect the patch file, so the tool's settle-wait sees the change it made.
    listPlugins: async () => {
      const text = await readFile(PATCH, 'utf8')
      const enabled = !/^\s+disabled: true\s*$/m.test(text)
      return [{
        entryId: 'include:rea-mcp',
        patchId: 'rea-mcp',
        moduleName: '@deepseek-ai/dsh-mcp-client',
        enabled,
        fiberPhase: enabled ? 'active' : null,
      }]
    },
  },
  mcpManager: { list: () => [{ name: 'rea', configured: true, status: 'stopped' }] },
  systemPrompt: {
    // The client puts server instructions into the system prompt as literal text.
    assemble: async () => ({
      sections: [
        { name: 'mcp', text: '## MCP server: rea\n\nREA provides reverse-engineering tools for local artifacts.' },
        { name: 'unrelated', text: 'other prompt text' },
      ],
    }),
  },
  approval: {
    request: async (request) => {
      approvalAsks.push(request)
      return approvalOutcome
    },
  },
}

await apply(ctx, { syncIntervalMs: 2000 })
await new Promise((resolve) => setTimeout(resolve, 30))

console.log('tools registered:', [...definitions.keys()].join(', '))
console.log('routes:', [...routes.keys()].join(', '))

const exec = { agent: { id: 's1' }, signal: new AbortController().signal, callId: 'c1' }

const listDefault = await definitions.get('list_mcp_servers').execute({ description: 'check servers' }, exec)
console.log('list (default pattern):', listDefault.matched, 'server(s)', JSON.stringify(listDefault.servers))
console.log('description captured:', JSON.stringify(listDefault.servers[0]?.description))
console.log('description rendered:', JSON.stringify(definitions.get('list_mcp_servers').output.render({}, listDefault)[0].text))

const listFiltered = await definitions.get('list_mcp_servers').execute({ description: 'check', pattern: '^nomatch$' }, exec)
console.log('list (no match):', listFiltered.matched)

let regexError = ''
try {
  await definitions.get('list_mcp_servers').execute({ description: 'bad regex', pattern: '([' }, exec)
} catch (error) {
  regexError = error.message
}
console.log('invalid regex:', regexError)

let purposeError = ''
try {
  await definitions.get('list_mcp_servers').execute({ description: '   ' }, exec)
} catch (error) {
  purposeError = error.message
}
console.log('empty purpose rejected:', purposeError)

const before = await readFile(PATCH, 'utf8')
const started = await definitions.get('set_mcp_server').execute({ description: 'start rea for the probe', patchId: 'rea-mcp', enabled: true }, exec)
const after = await readFile(PATCH, 'utf8')
const hasUndefined = (value) => value !== null && typeof value === 'object'
  ? Object.values(value).some((entry) => entry === undefined || hasUndefined(entry))
  : value === undefined
console.log('set(start):', JSON.stringify({ outcome: started.outcome, changed: started.changed, state: started.state }))
console.log('result is lossless JSON:', !hasUndefined(started))
console.log('approval asked once:', approvalAsks.length, '| card zh:', approvalAsks[0]?.displayReason?.zh?.slice(0, 60))
console.log('patch line removed:', before.includes('disabled: true') && !after.includes('disabled: true'))

const stopped = await definitions.get('set_mcp_server').execute({ description: 'stop it again', patchId: 'rea-mcp', enabled: false }, exec)
console.log('set(stop):', JSON.stringify({ outcome: stopped.outcome, changed: stopped.changed, state: stopped.state }))

approvalOutcome = 'rejected'
const refused = await definitions.get('set_mcp_server').execute({ description: 'try again', patchId: 'rea-mcp', enabled: true }, exec)
console.log('set(rejected):', JSON.stringify({ outcome: refused.outcome, changed: refused.changed }))
console.log('approval asks total:', approvalAsks.length)

const text = definitions.get('set_mcp_server').output.render({}, { ...refused, serverName: 'rea', requested: true })
console.log('render(rejected):', JSON.stringify(text[0].text))

for (const { dispose } of effects) {
  try {
    if (typeof dispose === 'function') await dispose()
  } catch (error) {
    console.log('dispose threw:', error.message)
  }
}
await rm(HOME, { recursive: true, force: true })
console.log('probe home cleaned')
