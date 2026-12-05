window.__ModuleLoader__.load({
  id: '@qeggs-dev/dsh-mcp-panel',
  factory(require) {
    const React = require('react')
    const { useEffect, useRef, useState } = React
    const h = React.createElement

    const STATE_URL = '/mcp-panel/state'
    const TOGGLE_URL = '/mcp-panel/toggle'
    const TOOLS_URL = '/mcp-panel/tools'
    const DEFAULT_POLL_MS = 2500

    const EN = {
      sectionLabel: 'MCP servers',
      heading: 'MCP servers',
      intro: 'Each row is one MCP client registration. The left switch starts or stops the whole server; “Tools” opens the per-tool list. Disabling a tool removes it from every model request until you enable it again.',
      running: 'Running', stopped: 'Off', failed: 'Failed to start', pending: 'Starting', unavailable: 'Cannot switch',
      toolCount: '{count} tools', noTools: 'No tools', toggleLabel: 'Switch {name}',
      empty: 'No MCP server is registered in this profile yet.',
      configPath: 'Patch file: {path}',
      loadFailed: 'Could not read the server list: {error}',
      toggleFailed: 'Could not switch {name}: {error}',
      notInFile: 'This row is not defined in the home patch file, so the switch cannot rewrite it.',
      tools: 'Tools',
      toolsSummary: '{enabled}/{total} enabled',
      all: 'All', none: 'None', filter: 'Filter tools',
      toolsFailed: 'Could not read the tool list: {error}',
      toolToggleFailed: 'Could not change {name}: {error}',
      savedAt: 'Saved choices: {path}',
      hiddenHint: 'A disabled tool is not sent to the model and cannot be called.',
    }
    const ZH = {
      sectionLabel: 'MCP 服务器',
      heading: 'MCP 服务器',
      intro: '每一行就是一条 MCP 客户端注册。左边开关开关整个服务器；「工具」展开逐个工具。关掉的工具会从每次模型请求里移除，直到你再打开。',
      running: '运行中', stopped: '已停用', failed: '启动失败', pending: '启动中', unavailable: '不可开关',
      toolCount: '{count} 个工具', noTools: '无工具', toggleLabel: '开关 {name}',
      empty: '这个 profile 里还没有注册任何 MCP 服务器。',
      configPath: '补丁文件：{path}',
      loadFailed: '读取服务器列表失败：{error}',
      toggleFailed: '切换 {name} 失败：{error}',
      notInFile: '该行不在 home 补丁文件里，开关无法改写它。',
      tools: '工具',
      toolsSummary: '已启用 {enabled}/{total}',
      all: '全开', none: '全关', filter: '筛选工具',
      toolsFailed: '读取工具列表失败：{error}',
      toolToggleFailed: '切换 {name} 失败：{error}',
      savedAt: '选择保存在：{path}',
      hiddenHint: '关掉的工具不会发给模型，也无法被调用。',
    }

    const palette = {
      text: 'var(--dsw-alias-label-primary)',
      secondary: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      strongBorder: 'var(--dsw-alias-border-l2)',
      base: 'var(--dsw-alias-bg-base)',
      surface: 'var(--dsw-alias-bg-layer-1)',
      surface2: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
    }

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: '14px', padding: '4px 0 24px' },
      heading: { margin: 0, fontSize: '15px', fontWeight: 600, color: palette.text },
      titleRow: { display: 'flex', alignItems: 'center', gap: '8px' },
      intro: { margin: 0, fontSize: '13px', lineHeight: 1.6, color: palette.secondary },
      list: { display: 'flex', flexDirection: 'column', gap: '8px' },
      card: { border: `1px solid ${palette.border}`, borderRadius: '8px', background: palette.base },
      row: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px' },
      stack: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0, flex: 1 },
      name: { fontSize: '13px', fontWeight: 600, color: palette.text, overflowWrap: 'anywhere' },
      meta: { fontSize: '12px', color: palette.secondary, overflowWrap: 'anywhere' },
      description: {
        fontSize: '12px', lineHeight: 1.5, color: palette.secondary, overflowWrap: 'anywhere',
        display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
      },
      statusLine: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: palette.secondary, flex: 'none' },
      dot: (color) => ({ width: '6px', height: '6px', flex: 'none', borderRadius: '6px', background: color }),
      switch: {
        position: 'relative', width: '36px', height: '20px', flex: 'none', padding: 0,
        border: 'none', borderRadius: '10px', boxSizing: 'border-box',
        background: palette.strongBorder, transition: 'background 120ms ease',
      },
      knob: (on) => ({
        position: 'absolute', top: '2px', left: on ? '18px' : '2px', width: '16px', height: '16px',
        borderRadius: '50%', background: palette.base,
        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.25)', transition: 'left 120ms ease',
      }),
      quiet: {
        font: 'inherit', fontSize: '12px', color: palette.secondary, background: 'transparent',
        border: `1px solid ${palette.strongBorder}`, borderRadius: '6px', padding: '3px 10px', cursor: 'pointer',
      },
      panel: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '0 12px 12px' },
      toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
      input: {
        flex: 1, minWidth: '160px', font: 'inherit', fontSize: '12px', color: palette.text,
        background: palette.surface, border: `1px solid ${palette.border}`, borderRadius: '6px', padding: '4px 8px',
      },
      toolList: {
        display: 'flex', flexDirection: 'column', gap: '2px', maxHeight: '260px', overflowY: 'auto',
        border: `1px solid ${palette.border}`, borderRadius: '6px', padding: '4px',
      },
      toolRow: { display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 6px', borderRadius: '4px' },
      toolName: { fontSize: '12px', color: palette.text, overflowWrap: 'anywhere', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
      toolNameOff: { fontSize: '12px', color: palette.secondary, overflowWrap: 'anywhere', textDecoration: 'line-through', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
      hint: { fontSize: '12px', color: palette.secondary },
      errorText: { fontSize: '12px', lineHeight: 1.5, color: palette.error, overflowWrap: 'anywhere' },
      footer: { fontSize: '12px', lineHeight: 1.6, color: palette.secondary, overflowWrap: 'anywhere' },
      empty: { fontSize: '12px', color: palette.secondary },
    }

    function detectLanguage() {
      try {
        return (navigator.language ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    /** @param {any} ctx */
    function makeTranslator(ctx) {
      let bound = null
      try {
        ctx?.locale?.register('dshMcpPanel', 'en', EN)
        ctx?.locale?.register('dshMcpPanel', 'zh', ZH)
        bound = ctx?.locale?.bind('dshMcpPanel') ?? null
      } catch {
        bound = null
      }
      const fallback = detectLanguage() === 'zh' ? ZH : EN
      return (key, options) => {
        let value
        try {
          const localized = bound?.(key)
          if (typeof localized === 'string' && localized !== '' && localized !== key) value = localized
        } catch {
          // Fall through to the local dictionary.
        }
        if (value === undefined) value = fallback[key] ?? EN[key] ?? key
        if (typeof value !== 'string' || options === undefined) return value
        return value.replace(/\{(\w+)\}/g, (whole, token) =>
          options[token] === undefined || options[token] === null ? whole : String(options[token]))
      }
    }

    async function readJson(response) {
      const text = await response.text()
      if (text === '') return {}
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(`unexpected response (HTTP ${response.status})`)
      }
    }

    function messageOf(error) {
      const text = String(error?.message ?? error ?? '').trim()
      return text === '' ? 'unknown error' : text
    }

    function Toggle({ checked, disabled, label, onChange }) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, title: label,
        disabled,
        onClick: () => onChange(!checked),
        style: {
          ...styles.switch,
          background: checked ? palette.text : palette.strongBorder,
          opacity: disabled ? 0.55 : 1,
          cursor: disabled ? 'not-allowed' : 'pointer',
        },
      }, h('span', { style: styles.knob(checked) }))
    }

    function Checkbox({ checked, label, onChange }) {
      return h('input', {
        type: 'checkbox', checked, 'aria-label': label, title: label,
        onChange: (event) => onChange(event.currentTarget.checked),
        style: { width: '14px', height: '14px', flex: 'none', cursor: 'pointer', accentColor: palette.brand },
      })
    }

    /**
     * Settings-nav glyph: two stacked server rows, addressed to the section by
     * the `settings.section.icon` slot. It draws with `currentColor` so the
     * shell's row colour (including the selected state) carries through.
     */
    function PanelIcon({ size }) {
      const edge = typeof size === 'number' && size > 0 ? size : 16
      return h('svg', {
        width: edge, height: edge, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('rect', { x: 3, y: 4, width: 18, height: 6, rx: 2 }),
      h('rect', { x: 3, y: 14, width: 18, height: 6, rx: 2 }),
      h('circle', { cx: 7, cy: 7, r: 0.9, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 7, cy: 17, r: 0.9, fill: 'currentColor', stroke: 'none' }),
      h('path', { d: 'M11 7h7' }),
      h('path', { d: 'M11 17h7' }),
      )
    }

    /**
     * In-page mark: the same two-pill idea at header size. Colours come from
     * theme tokens so it reads in light and dark.
     */
    function Mark() {
      return h('svg', {
        viewBox: '0 0 64 64', width: 18, height: 18, 'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      },
      h('rect', { x: 6, y: 10, width: 52, height: 16, rx: 5, fill: palette.brand }),
      h('rect', { x: 6, y: 38, width: 52, height: 16, rx: 5, fill: palette.strongBorder }),
      h('circle', { cx: 15, cy: 18, r: 3.4, fill: palette.base }),
      h('circle', { cx: 15, cy: 46, r: 3.4, fill: palette.secondary }),
      h('rect', { x: 24, y: 15, width: 24, height: 5, rx: 2.5, fill: palette.base, opacity: 0.92 }),
      h('rect', { x: 24, y: 43, width: 24, height: 5, rx: 2.5, fill: palette.secondary, opacity: 0.75 }),
      )
    }

    /** Per-tool list for one server, loaded on first expansion. */
    function ToolPanel({ server, t, tools, setTools, error, setError }) {
      const [filter, setFilter] = useState('')
      const [busy, setBusy] = useState(false)

      const mine = (tools ?? []).filter((entry) => entry.server === server.serverName)
      const enabledCount = mine.filter((entry) => entry.enabled).length
      const needle = filter.trim().toLowerCase()
      const shown = needle === '' ? mine : mine.filter((entry) => entry.name.toLowerCase().includes(needle))

      const apply = async (body, label) => {
        setBusy(true)
        setError('')
        try {
          const response = await fetch(TOOLS_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          const payload = await readJson(response)
          if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
          const next = await fetch(TOOLS_URL, { cache: 'no-store' }).then(readJson)
          setTools(Array.isArray(next?.tools) ? next.tools : [])
        } catch (cause) {
          setError(t('toolToggleFailed', { name: label, error: messageOf(cause) }))
        } finally {
          setBusy(false)
        }
      }

      if (mine.length === 0) return h('div', { style: styles.panel }, h('div', { style: styles.hint }, t('noTools')))

      return h('div', { style: styles.panel },
        h('div', { style: styles.toolbar },
          h('span', { style: styles.hint }, t('toolsSummary', { enabled: enabledCount, total: mine.length })),
          h('button', {
            type: 'button', style: styles.quiet, disabled: busy,
            onClick: () => { void apply({ server: server.serverName, enabled: true }, server.serverName) },
          }, t('all')),
          h('button', {
            type: 'button', style: styles.quiet, disabled: busy,
            onClick: () => { void apply({ server: server.serverName, enabled: false }, server.serverName) },
          }, t('none')),
          h('input', {
            type: 'search', value: filter, placeholder: t('filter'), style: styles.input,
            onChange: (event) => setFilter(event.currentTarget.value),
          }),
        ),
        h('div', { style: styles.toolList }, shown.map((entry) => h('label', {
          key: entry.name, style: styles.toolRow,
        },
        h(Checkbox, {
          checked: entry.enabled,
          label: entry.name,
          onChange: (next) => { void apply({ tool: entry.name, enabled: next }, entry.name) },
        }),
        h('span', { style: entry.enabled ? styles.toolName : styles.toolNameOff }, entry.tool),
        ))),
        h('div', { style: styles.hint }, t('hiddenHint')),
      )
    }

    /** @param {{ t: (key: string, options?: object) => string }} props */
    function ManagerPage({ t }) {
      const [state, setState] = useState(null)
      const [tools, setTools] = useState(null)
      const [error, setError] = useState('')
      const [busyId, setBusyId] = useState('')
      const [expanded, setExpanded] = useState('')
      const alive = useRef(true)
      const pollMs = Number.isFinite(state?.pollIntervalMs) ? state.pollIntervalMs : DEFAULT_POLL_MS

      useEffect(() => {
        alive.current = true
        let timer = null
        const load = async () => {
          try {
            const response = await fetch(STATE_URL, { cache: 'no-store' })
            const payload = await readJson(response)
            if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
            if (!alive.current) return
            setState(payload)
            setError('')
          } catch (cause) {
            if (alive.current) setError(t('loadFailed', { error: messageOf(cause) }))
          }
        }
        const loadTools = async () => {
          try {
            const payload = await fetch(TOOLS_URL, { cache: 'no-store' }).then(readJson)
            if (alive.current) setTools(Array.isArray(payload?.tools) ? payload.tools : [])
          } catch (cause) {
            if (alive.current) setError(t('toolsFailed', { error: messageOf(cause) }))
          }
        }
        void load()
        void loadTools()
        timer = setInterval(() => { void load() }, pollMs)
        return () => {
          alive.current = false
          if (timer !== null) clearInterval(timer)
        }
      }, [t, pollMs])

      const servers = Array.isArray(state?.servers) ? state.servers : []

      const toggle = async (server, next) => {
        setBusyId(server.patchId)
        setError('')
        try {
          const response = await fetch(TOGGLE_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ patchId: server.patchId, enabled: next }),
          })
          const payload = await readJson(response)
          if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
          if (payload?.warning) setError(String(payload.warning))
        } catch (cause) {
          setError(t('toggleFailed', { name: server.serverName, error: messageOf(cause) }))
        } finally {
          setBusyId('')
        }
      }

      const statusOf = (server) => {
        if (!server.enabled) return { text: t('stopped'), color: palette.strongBorder }
        if (server.phase === 'failed') return { text: t('failed'), color: palette.error }
        if (server.phase === 'active') return { text: t('running'), color: palette.success }
        return { text: t('pending'), color: palette.warn }
      }

      return h('div', { style: styles.page },
        h('div', { style: styles.titleRow },
          h(Mark, null),
          h('h3', { style: styles.heading }, t('heading')),
        ),
        h('p', { style: styles.intro }, t('intro')),
        error === '' ? null : h('div', { style: styles.errorText }, error),
        servers.length === 0
          ? h('div', { style: styles.empty }, t('empty'))
          : h('div', { style: styles.list }, servers.map((server) => {
            const status = statusOf(server)
            const busy = busyId === server.patchId
            const isOpen = expanded === server.patchId
            const label = t('toggleLabel', { name: server.serverName })
            const disabledCount = server.disabledToolCount ?? 0
            const summary = server.toolCount === null
              ? t('noTools')
              : t('toolCount', { count: server.toolCount })
            return h('div', { key: server.patchId, style: styles.card },
              h('div', { style: styles.row },
                h('div', { style: styles.stack },
                  h('div', { style: styles.name }, server.serverName),
                  h('div', { style: styles.meta },
                    server.patchId,
                    ' · ',
                    summary,
                    disabledCount > 0 ? ` · ${t('toolsSummary', { enabled: (server.toolCount ?? 0) - disabledCount, total: server.toolCount ?? 0 })}` : '',
                    server.canToggle ? '' : ` · ${t('notInFile')}`,
                  ),
                  typeof server.description === 'string' && server.description !== ''
                    ? h('div', { style: styles.description }, server.description.replace(/\s+/g, ' ').trim())
                    : null,
                ),
                h('div', { style: styles.statusLine },
                  h('span', { style: styles.dot(status.color) }),
                  h('span', null, status.text),
                ),
                h('button', {
                  type: 'button', style: styles.quiet, disabled: (server.toolCount ?? 0) === 0,
                  onClick: () => setExpanded(isOpen ? '' : server.patchId),
                }, `${t('tools')} ${isOpen ? '▴' : '▾'}`),
                h(Toggle, {
                  checked: server.enabled,
                  disabled: busy || (server.canToggle === false && server.reason === 'not-in-home-patch'),
                  label,
                  onChange: (next) => { void toggle(server, next) },
                }),
              ),
              isOpen
                ? h(ToolPanel, {
                  server, t, tools, setTools, error, setError,
                })
                : null,
            )
          })),
        h('div', { style: styles.footer }, t('configPath', { path: state?.configPath ?? '' })),
        h('div', { style: styles.footer }, t('savedAt', { path: state?.settingsPath ?? '' })),
      )
    }

    function Boundary({ children }) {
      const [message, setMessage] = useState('')
      if (message !== '') return h('div', { style: styles.errorText }, `MCP manager failed: ${message}`)
      return h(ErrorCatcher, { onError: setMessage }, children)
    }

    class ErrorCatcher extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(cause) {
        this.props.onError(messageOf(cause))
      }

      render() {
        return this.state.failed ? null : this.props.children
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = makeTranslator(ctx)
        const Page = () => h(Boundary, null, h(ManagerPage, { t }))
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'mcp-panel', order: 18, label: () => t('sectionLabel') },
            Page,
          ),
        )
        // The nav icon is a separate slot addressed by the section id; without
        // it the row keeps the shell's shared gear.
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            { name: 'settings.section.icon', id: 'mcp-panel', order: 18, label: () => t('sectionLabel') },
            PanelIcon,
          ),
        )
      },
    }
  },
})
