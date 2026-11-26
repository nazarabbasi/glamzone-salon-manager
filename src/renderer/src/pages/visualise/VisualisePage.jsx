/**
 * Visualise — the owner's interactive analytics centre (Super Admin only: the route needs
 * analytics.view and every request is checked again in the main process).
 *
 * Finance & Reports stays the accounting / reconciliation area (exact statements, CSV). Visualise is
 * for exploring: periods and comparisons, filters, chart types, rearranging and resizing widgets,
 * and opening the records behind any chart. Everything comes from the real records; the screen
 * refreshes itself when payments, visits, stock or attendance change (no polling).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Icon from '../../components/Icon'
import ConfirmModal from '../../components/ConfirmModal'
import { SkeletonBlock } from '../../components/Motion'
import { useAuth } from '../../context/AuthContext'
import { useToast } from '../../components/Toast'
import { formatRelative } from '../../lib/format'
import { WIDGETS, WIDGET_BY_ID, TABS, KPIS, KpiValue, CHART_TYPE_LABELS, FILTER_LABELS, defaultSize } from './widgets'
import { VIS_PERIODS, COMPARE_OPTIONS, periodFor, comparisonFor, prettyRange, trend } from './format'
import { addDays } from '../../lib/periods'
import DrillDrawer from './DrillDrawer'

const LIVE_DOMAINS = new Set(['payments', 'bills', 'visits', 'customers', 'stock', 'attendance', 'services', 'staff', 'all'])
const REFRESH_DEBOUNCE_MS = 1500
const SIZE_SPAN = { s: 4, m: 6, l: 12 }
const KPI_BY_TAB = {
  overview: KPIS.map((k) => k.key),
  revenue: ['revenueMinor', 'receivedMinor', 'outstandingMinor', 'averageBillMinor'],
  customers: ['visits', 'newCustomers', 'returningCustomers'],
  services: ['servicesPerformed', 'revenueMinor', 'averageBillMinor'],
  inventory: ['inventoryValueMinor', 'retailSalesMinor', 'productsSold'],
  employees: ['attendanceRateBp', 'overtimeMinutes', 'servicesPerformed']
}

// ------------------------------------------------------------------ saved layout (per owner, this PC)
const layoutKey = (userId) => `glamzone.visualise.layout.v1.${userId}`
function defaultLayout() {
  return Object.fromEntries(TABS.map((t) => [t.key, { order: WIDGETS.filter((w) => w.tabs.includes(t.key)).map((w) => w.id), hidden: [], size: {}, type: {} }]))
}
function loadLayout(userId) {
  const base = defaultLayout()
  try {
    const saved = JSON.parse(localStorage.getItem(layoutKey(userId)) || 'null')
    if (!saved) return base
    for (const t of TABS) {
      const s = saved[t.key]
      if (!s) continue
      const known = base[t.key].order
      const order = (s.order ?? []).filter((id) => known.includes(id))
      for (const id of known) if (!order.includes(id)) order.push(id) // widgets added later
      base[t.key] = { order, hidden: (s.hidden ?? []).filter((id) => known.includes(id)), size: s.size ?? {}, type: s.type ?? {} }
    }
  } catch {
    /* a damaged saved layout falls back to the default */
  }
  return base
}

export default function VisualisePage() {
  const { user, handleAuthError } = useAuth()
  const toast = useToast()

  // ---------------------------------------------------------------- period, comparison, filters
  const [periodKey, setPeriodKey] = useState('last30')
  const [custom, setCustom] = useState(() => ({ from: addDays(periodFor('today', {})[0], -13), to: periodFor('today', {})[0] }))
  const [compareMode, setCompareMode] = useState('previous')
  const [compareCustom, setCompareCustom] = useState({ from: '', to: '' })
  const [grain, setGrain] = useState('auto')
  const [filters, setFilters] = useState({})
  const [showFilters, setShowFilters] = useState(false)
  const [options, setOptions] = useState(null)
  const [from, to] = periodFor(periodKey, custom)
  const cmp = comparisonFor(compareMode, [from, to], compareCustom)
  const filterKey = JSON.stringify(filters)
  const payload = useMemo(
    () => ({ from, to, ...(cmp ? { compareFrom: cmp[0], compareTo: cmp[1] } : {}), ...(grain !== 'auto' ? { grain } : {}), filters: JSON.parse(filterKey) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [from, to, cmp?.[0], cmp?.[1], grain, filterKey]
  )

  // ---------------------------------------------------------------- data
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [liveFlash, setLiveFlash] = useState(0)
  const seq = useRef(0)
  const load = useCallback(
    async ({ quiet = false } = {}) => {
      const mine = ++seq.current
      if (quiet) setRefreshing(true)
      else setLoading(true)
      try {
        const d = await (quiet ? window.api.analytics.overviewQuiet(payload) : window.api.analytics.overview(payload))
        if (mine !== seq.current) return
        setData(d)
        setError(null)
        if (quiet) setLiveFlash((n) => n + 1)
      } catch (err) {
        if (mine !== seq.current) return
        if (!handleAuthError(err)) setError(err.message)
      } finally {
        if (mine === seq.current) setLoading(false), setRefreshing(false)
      }
    },
    [payload, handleAuthError]
  )
  useEffect(() => {
    load()
  }, [load])

  // Live updates: refresh after relevant changes anywhere in Glamzone (debounced; no polling).
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    let timer = null
    let pending = false
    const run = () => {
      timer = null
      if (document.hidden) return void (pending = true)
      pending = false
      loadRef.current({ quiet: true })
    }
    const off = window.api.events?.onDataChanged?.((note) => {
      if (!note.domains.some((d) => LIVE_DOMAINS.has(d))) return
      clearTimeout(timer)
      timer = setTimeout(run, REFRESH_DEBOUNCE_MS)
    })
    const onVisible = () => !document.hidden && pending && run()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off?.()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // "Updated 2 min ago" stays current.
  const [, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!showFilters || options) return
    window.api.analytics.options().then(setOptions).catch((err) => toast.error(err.message))
  }, [showFilters, options, toast])

  // ---------------------------------------------------------------- layout & customisation
  const [layout, setLayout] = useState(() => loadLayout(user?.id))
  const [customizing, setCustomizing] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [tab, setTab] = useState('overview')
  const saveLayout = (next) => {
    setLayout(next)
    try {
      localStorage.setItem(layoutKey(user?.id), JSON.stringify(next))
    } catch {
      /* storage full: keep the layout for this session */
    }
  }
  const tabLayout = layout[tab]
  const updateTab = (fn) => saveLayout({ ...layout, [tab]: fn({ ...tabLayout }) })
  const setType = (id, type) => updateTab((t) => ({ ...t, type: { ...t.type, [id]: type } }))
  const setSize = (id, size) => updateTab((t) => ({ ...t, size: { ...t.size, [id]: size } }))
  const hide = (id) => updateTab((t) => ({ ...t, hidden: [...t.hidden, id] }))
  const unhide = (id) => updateTab((t) => ({ ...t, hidden: t.hidden.filter((x) => x !== id) }))
  const move = (id, delta) =>
    updateTab((t) => {
      const order = [...t.order]
      const i = order.indexOf(id)
      const j = i + delta
      if (i < 0 || j < 0 || j >= order.length) return t
      ;[order[i], order[j]] = [order[j], order[i]]
      return { ...t, order }
    })
  const dragId = useRef(null)
  const onDragOver = (e, overId) => {
    e.preventDefault()
    const id = dragId.current
    if (!id || id === overId) return
    updateTab((t) => {
      const order = t.order.filter((x) => x !== id)
      order.splice(order.indexOf(overId), 0, id)
      return { ...t, order }
    })
  }

  // ---------------------------------------------------------------- drill-down
  const [drillReq, setDrillReq] = useState(null)
  const drill = useCallback(
    (kind, key, extra = {}) => {
      let f = from
      let t = to
      let k = key
      let bucket = extra.bucket ?? null
      if (typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k)) (bucket = k), (k = null)
      if (bucket && data) {
        const g = data.grain
        const end = g === 'day' ? bucket : g === 'week' ? addDays(bucket, 6) : addDays(nextMonth(bucket), -1)
        f = bucket < from ? from : bucket
        t = end > to ? to : end
      }
      setDrillReq({ payload: { kind, key: k, from: f, to: t, filters: JSON.parse(filterKey), ...(grain !== 'auto' ? { grain } : {}) }, title: extra.title ?? null })
    },
    [from, to, data, filterKey, grain]
  )

  // ---------------------------------------------------------------- tabs indicator
  const tabsRef = useRef(null)
  const [indicator, setIndicator] = useState({ left: 0, width: 0 })
  useLayoutEffect(() => {
    const el = tabsRef.current?.querySelector(`[data-tab="${tab}"]`)
    if (el) setIndicator({ left: el.offsetLeft, width: el.offsetWidth })
  }, [tab, data])

  const activeFilters = Object.entries(filters).filter(([, v]) => v !== null && v !== '' && v !== undefined)
  const attendanceOff = data && !data.employees.attendanceInUse
  const widgets = tabLayout.order.map((id) => WIDGET_BY_ID[id]).filter((w) => w && !tabLayout.hidden.includes(w.id))
  const hiddenWidgets = tabLayout.hidden.map((id) => WIDGET_BY_ID[id]).filter(Boolean)
  const kpis = KPI_BY_TAB[tab].map((k) => KPIS.find((x) => x.key === k))

  return (
    <div className="page visualise">
      <div className="vis-hero">
        <div className="vis-hero-text">
          <div className="eyebrow">Management · Business insight</div>
          <h1 className="vis-title">
            <span className="vis-title-icon" aria-hidden="true"><Icon name="visualise" size={22} /></span>
            Visualise
          </h1>
          <p className="muted">Explore how the salon is doing: revenue, customers, services, stock and staff — with comparisons, filters and the records behind every chart.</p>
        </div>
        <div className="vis-hero-actions">
          <div className={`vis-live${refreshing ? ' is-refreshing' : ''}`} key={liveFlash} title="Visualise refreshes itself when payments, visits, stock or attendance change.">
            <span className="vis-live-dot" aria-hidden="true" />
            <span>{refreshing ? 'Updating…' : data ? `Updated ${formatRelative(data.generatedAt)}` : 'Loading…'}</span>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => load({ quiet: !!data })} disabled={loading || refreshing}>
            <Icon name="refresh" size={16} className={refreshing ? 'spin' : ''} /> Refresh
          </button>
          <button type="button" className={`btn btn-sm${customizing ? ' btn-primary' : ''}`} onClick={() => setCustomizing((c) => !c)} aria-pressed={customizing}>
            <Icon name="layout" size={16} /> {customizing ? 'Done' : 'Customize'}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmReset(true)}>
            Reset layout
          </button>
        </div>
      </div>

      {/* ---------------------------------------------------------- toolbar */}
      <div className="vis-toolbar card">
        <label className="vis-field">
          <span>Period</span>
          <select className="select" value={periodKey} onChange={(e) => setPeriodKey(e.target.value)}>
            {Object.entries(VIS_PERIODS).map(([k, p]) => (
              <option key={k} value={k}>{p.label}</option>
            ))}
          </select>
        </label>
        {periodKey === 'custom' && (
          <>
            <label className="vis-field">
              <span>From</span>
              <input className="input" type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            </label>
            <label className="vis-field">
              <span>To</span>
              <input className="input" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            </label>
          </>
        )}
        <label className="vis-field">
          <span>Compare with</span>
          <select className="select" value={compareMode} onChange={(e) => setCompareMode(e.target.value)}>
            {Object.entries(COMPARE_OPTIONS).map(([k, l]) => (
              <option key={k} value={k}>{l}</option>
            ))}
          </select>
        </label>
        {compareMode === 'custom' && (
          <>
            <label className="vis-field">
              <span>Compare from</span>
              <input className="input" type="date" value={compareCustom.from} onChange={(e) => setCompareCustom((c) => ({ ...c, from: e.target.value }))} />
            </label>
            <label className="vis-field">
              <span>Compare to</span>
              <input className="input" type="date" value={compareCustom.to} onChange={(e) => setCompareCustom((c) => ({ ...c, to: e.target.value }))} />
            </label>
          </>
        )}
        <label className="vis-field">
          <span>Group by</span>
          <select className="select" value={grain} onChange={(e) => setGrain(e.target.value)}>
            <option value="auto">Automatic</option>
            <option value="day">Day</option>
            <option value="week">Week</option>
            <option value="month">Month</option>
          </select>
        </label>
        <div className="grow" />
        <button type="button" className={`btn${showFilters || activeFilters.length ? ' btn-selected' : ''}`} onClick={() => setShowFilters((s) => !s)} aria-expanded={showFilters}>
          <Icon name="sliders" size={16} /> Filters{activeFilters.length ? ` · ${activeFilters.length}` : ''}
        </button>
        <div className="vis-range">
          <strong>{prettyRange(from, to)}</strong>
          {cmp && <span>vs {prettyRange(cmp[0], cmp[1])}</span>}
        </div>
      </div>

      {showFilters && (
        <div className="vis-filters card">
          {!options ? (
            <SkeletonBlock height={44} />
          ) : (
            <>
              <FilterSelect label="Employee" value={filters.staffId} onChange={(v) => setFilters((f) => ({ ...f, staffId: v }))} items={options.staff.map((s) => [s.id, s.name + (s.active ? '' : ' (inactive)')])} />
              <FilterSelect label="Service" value={filters.serviceId} onChange={(v) => setFilters((f) => ({ ...f, serviceId: v }))} items={options.services.map((s) => [s.id, `${s.name} · ${s.category}`])} />
              <FilterSelect label="Product" value={filters.productId} onChange={(v) => setFilters((f) => ({ ...f, productId: v }))} items={options.products.map((p) => [p.id, p.name])} />
              <FilterSelect label="Product category" value={filters.productCategoryId} onChange={(v) => setFilters((f) => ({ ...f, productCategoryId: v }))} items={options.productCategories.map((c) => [c.id, c.name])} />
              <FilterSelect label="Customer" value={filters.customerId} onChange={(v) => setFilters((f) => ({ ...f, customerId: v }))} items={options.customers.map((c) => [c.id, c.name + (c.phone ? ` · ${c.phone}` : '')])} />
              <FilterSelect label="Payment method" value={filters.method} onChange={(v) => setFilters((f) => ({ ...f, method: v }))} items={[['cash', 'Cash'], ['card', 'Card'], ['online', 'Online transfer']]} raw />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFilters({})} disabled={!activeFilters.length}>
                Clear filters
              </button>
            </>
          )}
        </div>
      )}

      {/* ---------------------------------------------------------- tabs */}
      <div className="vis-tabs" role="tablist" ref={tabsRef}>
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" data-tab={t.key} aria-selected={tab === t.key} className={`vis-tab${tab === t.key ? ' active' : ''}`} onClick={() => setTab(t.key)}>
            <Icon name={t.icon} size={16} /> {t.label}
          </button>
        ))}
        <span className="vis-tab-indicator" style={{ transform: `translateX(${indicator.left}px)`, width: indicator.width }} aria-hidden="true" />
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      {/* ---------------------------------------------------------- KPIs */}
      <div key={`kpi-${tab}`} className={`vis-kpis kpis-${tab}`}>
        {kpis.map((k, i) => {
          const off = k.attendance && attendanceOff
          const value = data?.kpis[k.key]
          const before = data?.compare?.kpis[k.key]
          const tr = data?.compare && !off ? trend(value, before, { lowerIsBetter: k.lowerIsBetter }) : null
          const onClick = k.drill ? () => drill(k.drill[0], k.drill[1], { title: k.label }) : k.tab ? () => setTab(k.tab) : null
          return (
            <button key={k.key} type="button" className={`kpi${k.overtime ? ' kpi-overtime' : ''}`} style={{ '--i': i }} onClick={onClick ?? undefined} disabled={!onClick || !data}>
              <span className="kpi-top">
                <span className="kpi-ico"><Icon name={k.icon} size={17} /></span>
                <span className="kpi-label">{k.label}</span>
              </span>
              <span className="kpi-value">{!data ? <span className="skeleton skeleton-line" /> : off ? <span className="kpi-na">Not in use</span> : <KpiValue value={value} format={k.format} />}</span>
              <span className="kpi-foot">
                {tr ? (
                  <span className={`trend trend-${tr.dir} ${tr.good ? 'is-good' : 'is-bad'}`} title={`Comparison: ${k.format(before)}`}>
                    <Icon name={tr.dir === 'down' ? 'trendDown' : 'trendUp'} size={14} />
                    {tr.pct === null ? 'new' : `${Math.abs(tr.pct) >= 100 ? Math.round(Math.abs(tr.pct)) : Math.abs(tr.pct).toFixed(1)}%`}
                  </span>
                ) : null}
                <span className="kpi-note">{tr ? 'vs comparison' : k.note ?? ''}</span>
              </span>
            </button>
          )
        })}
      </div>

      {/* ---------------------------------------------------------- widgets */}
      {customizing && (
        <div className="vis-customize-bar">
          <Icon name="grip" size={16} />
          <span>Drag widgets to rearrange them, choose a size (S, M, L), or hide the ones you don’t need. Changes are saved on this computer.</span>
          {hiddenWidgets.length > 0 && (
            <span className="vis-hidden-list">
              Hidden:
              {hiddenWidgets.map((w) => (
                <button key={w.id} type="button" className="chip-btn" onClick={() => unhide(w.id)}>
                  <Icon name="plus" size={13} /> {w.title}
                </button>
              ))}
            </span>
          )}
        </div>
      )}

      <div key={`grid-${tab}`} className={`vis-grid${customizing ? ' is-customizing' : ''}`}>
        {widgets.map((w, i) => {
          const type = tabLayout.type[w.id] && w.types.includes(tabLayout.type[w.id]) ? tabLayout.type[w.id] : w.types[0]
          const size = tabLayout.size[w.id] ?? defaultSize(w, tab)
          const unaffected = activeFilters.map(([k]) => k).filter((k) => !w.filters.includes(k))
          return (
            <section
              key={w.id}
              className={`card widget${dragId.current === w.id ? ' is-dragging' : ''}`}
              style={{ gridColumn: `span ${SIZE_SPAN[size]}`, '--i': i }}
              draggable={customizing}
              onDragStart={() => (dragId.current = w.id)}
              onDragEnd={() => (dragId.current = null)}
              onDragOver={customizing ? (e) => onDragOver(e, w.id) : undefined}
              aria-label={w.title}
            >
              <header className="widget-head">
                {customizing && <span className="widget-grip" title="Drag to move"><Icon name="grip" size={16} /></span>}
                <div className="widget-titles">
                  <h3>{w.title}</h3>
                  <p className="widget-desc">{w.description}</p>
                </div>
                {w.types.length > 1 && (
                  <div className="chart-type" role="group" aria-label="Chart type">
                    {w.types.map((t) => (
                      <button key={t} type="button" className={t === type ? 'active' : ''} onClick={() => setType(w.id, t)} title={CHART_TYPE_LABELS[t][0]} aria-pressed={t === type}>
                        <Icon name={CHART_TYPE_LABELS[t][1]} size={15} />
                      </button>
                    ))}
                  </div>
                )}
                {customizing && (
                  <div className="widget-tools">
                    <div className="size-toggle" role="group" aria-label="Widget size">
                      {['s', 'm', 'l'].map((s) => (
                        <button key={s} type="button" className={s === size ? 'active' : ''} onClick={() => setSize(w.id, s)} aria-pressed={s === size}>
                          {s.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => move(w.id, -1)} title="Move earlier" aria-label="Move earlier"><Icon name="arrowUp" size={15} /></button>
                    <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => move(w.id, 1)} title="Move later" aria-label="Move later"><Icon name="arrowDown" size={15} /></button>
                    <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => hide(w.id)} title="Hide this widget" aria-label="Hide this widget"><Icon name="eyeOff" size={15} /></button>
                  </div>
                )}
              </header>
              {unaffected.length > 0 && <p className="widget-filter-note"><Icon name="info" size={13} /> Not affected by the {unaffected.map((k) => FILTER_LABELS[k].toLowerCase()).join(' and ')} filter.</p>}
              <div className="widget-body">
                {!data ? (
                  <SkeletonBlock height={240} />
                ) : w.attendance && attendanceOff ? (
                  <div className="chart-empty" style={{ height: 160 }}>Fingerprint attendance is not in use, so there are no attendance figures.</div>
                ) : (
                  w.render({ d: data, type, drill })
                )}
              </div>
            </section>
          )
        })}
        {!widgets.length && (
          <div className="card empty-state">
            <div className="empty-icon"><Icon name="layout" size={24} /></div>
            <p>All widgets on this tab are hidden. Use Customize to add them back, or reset the layout.</p>
          </div>
        )}
      </div>

      <p className="vis-footnote">
        Figures use the same rules as Finance &amp; Reports: revenue by bill date after discounts (tax excluded), money received by payment date, stock at weighted average cost. Comparisons use the real records of the comparison period. For statements and CSV exports use <a className="link" href="#/finance">Finance &amp; Reports</a>.
      </p>

      {drillReq && <DrillDrawer request={drillReq} onClose={() => setDrillReq(null)} />}
      {confirmReset && (
        <ConfirmModal
          title="Reset the Visualise layout?"
          message="Every tab goes back to the standard widgets, order, sizes and chart types. Your data is not affected."
          confirmLabel="Reset layout"
          onClose={() => setConfirmReset(false)}
          onConfirm={() => {
            saveLayout(defaultLayout())
            setConfirmReset(false)
            toast.success('The Visualise layout was reset.')
          }}
        />
      )}
    </div>
  )
}

function nextMonth(key) {
  const [y, m] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
}

function FilterSelect({ label, value, onChange, items, raw = false }) {
  return (
    <label className="vis-field">
      <span>{label}</span>
      <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : raw ? e.target.value : Number(e.target.value))}>
        <option value="">All</option>
        {items.map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </select>
    </label>
  )
}
