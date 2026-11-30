// The Harness loads a plugin's client half by package name and requires it to
// register that exact id. A rename that misses client.js fails at page load
// with "loaded without registering <name>", which no host-side test catches.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (name) => readFile(join(ROOT, name), 'utf8')

const manifest = JSON.parse(await read('package.json'))
const client = await read('client.js')
const patch = await read('cordis.patch.yml')

const registered = /__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/.exec(client)
assert.ok(registered !== null, 'client.js must call __ModuleLoader__.load with an id')
assert.equal(registered[1], manifest.name, 'client.js id must equal the package name')

const rowName = /name:\s*'([^']+)'/.exec(patch)
assert.ok(rowName !== null, 'cordis.patch.yml must name the package')
assert.equal(rowName[1], manifest.name, 'patch row name must equal the package name')

const rowId = /id:\s*([\w-]+)/.exec(patch)
assert.ok(rowId !== null && rowId[1] !== '', 'patch row needs an id')
assert.notEqual(rowId[1], 'mcp-manager', 'row id must not collide with the first-party manager')

assert.match(manifest.license, /^MIT$/)
assert.equal(manifest.author, 'Qeggs', 'the author field is the person, not the GitHub account')

console.log('manifest: name =', manifest.name, '| row id =', rowId[1], '| version =', manifest.version)
console.log('manifest: all assertions passed')
