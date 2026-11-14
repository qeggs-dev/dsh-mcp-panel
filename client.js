window.__ModuleLoader__.load({
  id: '@local/dsh-mcp-panel',
  factory(require) {
    const React = require('react')
    const { useEffect, useRef, useState } = React
    const h = React.createElement

    const STATE_URL = '/mcp-panel/state'
    const TOOLS_URL = '/mcp-panel/tools'
    const DEFAULT_POLL_MS = 2500

    const EN = {
      sectionLabel: 'MCP tools',
      heading: 'MCP tools',
      intro: 'Server start and stop live on the MCP servers page. This page decides which tools of a connected server are sent to the model: a disabled tool costs no context and cannot be called.',
      toolsSummary: '{enabled}/{total} enabled',
      all: 'All', none: 'None', filter: 'Filter tools',
      empty: 'No MCP tool is registered right now.',
      savedAt: 'Choices are saved in {path}',
      loadFailed: 'Could not read the tool list: {error}',
      toggleFailed: 'Could not change {name}: {error}',
      hiddenHint: 'Changes apply to the next model request.',
      status: 'Server status: {status}',
    }
    const ZH = {
      sectionLabel: 'MCP 工具',
      heading: 'MCP 工具',
      intro: '服务器的启停在那节「MCP 服务器」里；这一节只决定每个工具要不要发给模型——关掉的工具不占上下文、也无法被调用。',
      toolsSummary: '已启用 {enabled}/{total}',
      all: '全开', none: '全关', filter: '筛选工具',
      empty: '当前没有注册任何 MCP 工具。',
      savedAt: '选择保存在 {path}',
      loadFailed: '读取工具列表失败：{error}',
      toggleFailed: '切换 {name} 失败：{error}',
      hiddenHint: '改动在下一次模型请求生效。',
      status: '服务器状态：{status}',
    }

    const palette = {
      text: 'var(--dsw-alias-label-primary)',
      secondary: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      strongBorder: 'var(--dsw-alias-border-l2)',
      base: 'var(--dsw-alias-bg-base)',
      surface: 'var(--dsw-alias-bg-layer-1)',
      brand: 'var(--dsw-alias-brand-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
    }

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: '14px', padding: '4px 0 24px' },
      heading: { margin: 0, fontSize: '15px', fontWeight: 600, color: palette.text },
      intro: { margin: 0, fontSize: '13px', lineHeight: 1.6, color: palette.secondary },
      list: { display: 'flex', flexDirection: 'column', gap: '8px' },
      card: { border: `1px solid ${palette.border}`, borderRadius: '8px', background: palette.base },
      head: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px' },
      name: { fontSize: '13px', fontWeight: 600, color: palette.text, overflowWrap: 'anywhere' },
      meta: { fontSize: '12px', color: palette.secondary, overflowWrap: 'anywhere', flex: 1 },
      body: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '0 12px 12px' },
      toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
      quiet: {
        font: 'inherit', fontSize: '12px', color: palette.secondary, background: 'transparent',
        border: `1px solid ${palette.strongBorder}`, borderRadius: '6px', padding: '3px 10px', cursor: 'pointer',
      },
      input: {
        flex: 1, minWidth: '160px', font: 'inherit', fontSize: '12px', color: palette.text,
        background: palette.surface, border: `1px solid ${palette.border}`, borderRadius: '6px', padding: '4px 8px',
      },
      toolList: {
        display: 'flex', flexDirection: 'column', gap: '2px', maxHeight: '300px', overflowY: 'auto',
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

    function ServerCard({ server, t, onApply, busy }) {
      const [filter, setFilter] = useState('')
      const needle = filter.trim().toLowerCase()
      const shown = needle === '' ? server.tools : server.tools.filter((entry) => entry.name.toLowerCase().includes(needle))
      return h('div', { style: styles.card },
        h('div', { style: styles.head },
          h('span', { style: styles.name }, server.server),
          h('span', { style: styles.meta },
            t('toolsSummary', { enabled: server.enabled, total: server.total }),
            typeof server.status === 'string' && server.status !== '' ? ` · ${t('status', { status: server.status })}` : '',
          ),
        ),
        h('div', { style: styles.body },
          h('div', { style: styles.toolbar },
            h('button', {
              type: 'button', style: styles.quiet, disabled: busy,
              onClick: () => onApply({ server: server.server, enabled: true }),
            }, t('all')),
            h('button', {
              type: 'button', style: styles.quiet, disabled: busy,
              onClick: () => onApply({ server: server.server, enabled: false }),
            }, t('none')),
            h('input', {
              type: 'search', value: filter, placeholder: t('filter'), style: styles.input,
              onChange: (event) => setFilter(event.currentTarget.value),
            }),
          ),
          h('div', { style: styles.toolList }, shown.map((entry) => h('label', {
            key: entry.name, style: styles.toolRow,
          },
          h('input', {
            type: 'checkbox', checked: entry.enabled, 'aria-label': entry.name,
            onChange: (event) => onApply({ tool: entry.name, enabled: event.currentTarget.checked }),
            style: { width: '14px', height: '14px', flex: 'none', cursor: 'pointer', accentColor: palette.brand },
          }),
          h('span', { style: entry.enabled ? styles.toolName : styles.toolNameOff }, entry.tool),
          ))),
        ),
      )
    }

    /** @param {{ t: (key: string, options?: object) => string }} props */
    function PanelPage({ t }) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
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
        void load()
        timer = setInterval(() => { void load() }, pollMs)
        return () => {
          alive.current = false
          if (timer !== null) clearInterval(timer)
        }
      }, [t, pollMs])

      const apply = async (body) => {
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
          const next = await fetch(STATE_URL, { cache: 'no-store' }).then(readJson)
          if (alive.current) setState(next)
        } catch (cause) {
          setError(t('toggleFailed', { name: body.tool ?? body.server, error: messageOf(cause) }))
        } finally {
          setBusy(false)
        }
      }

      const servers = Array.isArray(state?.servers) ? state.servers : []

      return h('div', { style: styles.page },
        h('h3', { style: styles.heading }, t('heading')),
        h('p', { style: styles.intro }, t('intro')),
        error === '' ? null : h('div', { style: styles.errorText }, error),
        servers.length === 0
          ? h('div', { style: styles.empty }, t('empty'))
          : h('div', { style: styles.list }, servers.map((server) =>
            h(ServerCard, { key: server.server, server, t, onApply: apply, busy }))),
        h('div', { style: styles.footer }, t('hiddenHint')),
        h('div', { style: styles.footer }, t('savedAt', { path: state?.settingsPath ?? '' })),
      )
    }

    function Boundary({ children }) {
      const [message, setMessage] = useState('')
      if (message !== '') return h('div', { style: styles.errorText }, `MCP panel failed: ${message}`)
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
        const Page = () => h(Boundary, null, h(PanelPage, { t }))
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'mcp-panel', order: 19, label: () => t('sectionLabel') },
            Page,
          ),
        )
      },
    }
  },
})
