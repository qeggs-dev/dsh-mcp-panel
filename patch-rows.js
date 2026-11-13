/**
 * The surgical YAML edit behind the MCP manager: locate one list row by its
 * `id` and set, clear or read its `disabled` sibling key. Kept in its own
 * module so it can be tested without the Harness runtime.
 */

/** @param {string} raw */
export function unquote(raw) {
  return raw.replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '')
}

/**
 * Scan a patch file for list rows: `- id: <id>` plus the sibling keys and any
 * nested `serverName` underneath it.
 * @param {string} text
 */
export function scanRows(text) {
  const lines = text.split(/\r?\n/)
  const rows = []
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)-\s+id:\s*(.+?)\s*$/.exec(lines[i])
    if (head === null) continue
    const indent = head[1].length
    const row = {
      id: unquote(head[2]),
      startLine: i,
      endLine: i,
      disabledLine: -1,
      disabled: false,
      name: undefined,
      nameLine: -1,
      serverName: undefined,
    }
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]
      if (line.trim() === '') continue
      const lineIndent = /^\s*/.exec(line)[0].length
      // A sibling list item, or a shallower key, ends this row.
      if (lineIndent <= indent) break
      const entry = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim())
      if (entry !== null) {
        if (lineIndent === indent + 2) {
          if (entry[1] === 'disabled') {
            row.disabledLine = j
            row.disabled = unquote(entry[2]) === 'true'
          } else if (entry[1] === 'name') {
            row.name = unquote(entry[2])
            row.nameLine = j
          }
        } else if (entry[1] === 'serverName') {
          row.serverName = unquote(entry[2])
        }
      }
      row.endLine = j
    }
    rows.push(row)
  }
  return { lines, rows }
}

/**
 * Return the patch text with `disabled` set or cleared on one row.
 * Throws when the row does not exist, so a caller never guesses a target.
 * @param {string} text
 * @param {string} id
 * @param {boolean} disabled
 */
export function withDisabled(text, id, disabled) {
  const { lines } = scanRows(text)
  const row = scanRows(text).rows.find((candidate) => candidate.id === id)
  if (row === undefined) throw new Error(`row "${id}" is not in this patch file`)
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const indent = ' '.repeat(/^\s*/.exec(lines[row.startLine])[0].length + 2)
  if (disabled) {
    if (row.disabledLine >= 0) {
      if (row.disabled) return { text, changed: false }
      lines[row.disabledLine] = `${indent}disabled: true`
      return { text: lines.join(newline), changed: true }
    }
    const anchor = row.nameLine >= 0 ? row.nameLine : row.startLine
    lines.splice(anchor + 1, 0, `${indent}disabled: true`)
    return { text: lines.join(newline), changed: true }
  }
  if (row.disabledLine < 0) return { text, changed: false }
  lines.splice(row.disabledLine, 1)
  return { text: lines.join(newline), changed: true }
}
