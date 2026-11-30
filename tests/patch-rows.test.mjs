// Unit test for patch-rows.js against a copy of the real home patch shape.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { scanRows, withDisabled } from '../patch-rows.js'

const source = [
  '- insert:',
  '    - id: rea-mcp',
  '      name: "@deepseek-ai/dsh-mcp-client"',
  '      config:',
  '        serverName: rea',
  '        transport: stdio',
  '        args:',
  '          - C:\\node\\rea.mjs',
  '          - mcp',
  '        env:',
  '          JAVA_HOME: D:\\jdk',
  '    - id: other-mcp',
  '      name: "@deepseek-ai/dsh-mcp-client"',
  '      config:',
  '        serverName: other',
  '',
].join('\n')

const { rows } = scanRows(source)
assert.equal(rows.length, 2)
assert.equal(rows[0].id, 'rea-mcp')
assert.equal(rows[0].serverName, 'rea')
assert.equal(rows[0].disabled, false)
assert.equal(rows[1].serverName, 'other')

const off = withDisabled(source, 'rea-mcp', true)
assert.equal(off.changed, true)
assert.match(off.text, /\n {6}disabled: true\n {6}config:/)
assert.equal(scanRows(off.text).rows[0].disabled, true)
// The sibling row must stay untouched.
assert.equal(scanRows(off.text).rows[1].disabled, false)
assert.equal(scanRows(off.text).rows[1].serverName, 'other')

const again = withDisabled(off.text, 'rea-mcp', true)
assert.equal(again.changed, false, 'disabling twice is a no-op')

const back = withDisabled(off.text, 'rea-mcp', false)
assert.equal(back.changed, true)
assert.equal(back.text, source, 'round trip restores the original bytes')

const noop = withDisabled(source, 'rea-mcp', false)
assert.equal(noop.changed, false)

assert.throws(() => withDisabled(source, 'missing', true), /not in this patch file/)

// CRLF files keep their line endings.
const crlf = source.replace(/\n/g, '\r\n')
const crlfOff = withDisabled(crlf, 'rea-mcp', true)
assert.ok(crlfOff.text.includes('\r\n'), 'CRLF preserved')
assert.equal(withDisabled(crlfOff.text, 'rea-mcp', false).text, crlf)

// A deeper nested row (inside a group) is still found by id, and its own
// indent is used rather than the top-level one.
const nested = ['- group:', '    - insert:', '        - id: deep', '          name: x'].join('\n')
const nestedOff = withDisabled(nested, 'deep', true)
assert.match(nestedOff.text, /\n {10}disabled: true/)

// The real file, when present, must stay parseable and unchanged by a no-op.
// Its location follows the same DSH_HOME rule as the plugin, not this machine.
const realPatch = join((process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh'), 'cordis.patch.yml')
try {
  const real = await readFile(realPatch, 'utf8')
  const parsed = scanRows(real)
  const row = parsed.rows.find((candidate) => candidate.id === 'rea-mcp')
  assert.ok(row !== undefined, 'real patch still has rea-mcp')
  // Re-applying whatever the file already says must not touch a single byte,
  // whether the row is currently enabled or disabled.
  const noop = withDisabled(real, 'rea-mcp', row.disabled)
  assert.equal(noop.changed, false, 're-applying the current state changes nothing')
  assert.equal(noop.text, real, 'real patch no-op keeps bytes')
  assert.equal(row.serverName, 'rea')
  console.log('real patch:', realPatch, '| rows =', parsed.rows.map((r) => r.id).join(', '),
    '| rea serverName =', row.serverName, '| disabled =', row.disabled)
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
  console.log('real patch not found; synthetic cases only')
}

console.log('patch-rows: all assertions passed')
