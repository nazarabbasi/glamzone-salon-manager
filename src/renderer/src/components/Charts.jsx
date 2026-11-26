/**
 * Glamzone chart kit — small, dependency-free SVG charts for Visualise (and anywhere else).
 *
 *   <CartesianChart type="line|area|bar|stacked|grouped" … />  time series; optional dashed comparison
 *   <HBarChart … />                                              ranked lists (horizontal bars)
 *   <DonutChart variant="donut|pie" … />                         shares of a whole
 *
 * Shared behaviour: axis labels, a legend that shows / hides series, tooltips, keyboard- and
 * mouse-friendly data points that call `onSelect` (drill-down), formatted numbers, and motion:
 * values grow from zero on first show and glide to new values when data changes (CSS transitions on
 * SVG geometry — no re-mount, no jumping). With "reduce motion" everything appears instantly.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

export const CHART_COLORS = ['#342833', '#b98291', '#547c65', '#c29545', '#5a7fa6', '#7e63b3', '#a08f87', '#8e5566']

/** Width of an element, kept up to date. */
function useWidth(ref, fallback = 600) {
  const [w, setW] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    setW(el.clientWidth || fallback)
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, Math.round(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, fallback])
  return w
}

/** false on the first paint, true right after — values animate from zero to their real size. */
function useAppear() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let a = 0
    let b = 0
    a = requestAnimationFrame(() => (b = requestAnimationFrame(() => setOn(true))))
    return () => (cancelAnimationFrame(a), cancelAnimationFrame(b))
  }, [])
  return on
}

/** 0, 1, 2, 2.5, 5 × 10^n steps; returns tick values from 0 to ≥ max. */
export function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1]
  const raw = max / count
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow
  const out = []
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(+v.toFixed(6))
  if (out[out.length - 1] < max) out.push(+(out[out.length - 1] + step).toFixed(6))
  return out
}

function Legend({ items, hidden, onToggle }) {
  if (items.length < 2) return null
  return (
    <div className="chart-legend" role="group" aria-label="Show or hide series">
      {items.map((s) => (
        <button
          key={s.key}
          type="button"
          className={`legend-item${hidden.has(s.key) ? ' off' : ''}`}
          onClick={() => onToggle(s.key)}
          aria-pressed={!hidden.has(s.key)}
          title={hidden.has(s.key) ? `Show ${s.label}` : `Hide ${s.label}`}
        >
          <span className={`legend-swatch${s.dashed ? ' dashed' : ''}`} style={{ '--c': s.color }} />
          {s.label}
        </button>
      ))}
    </div>
  )
}

function useHidden() {
  const [hidden, setHidden] = useState(() => new Set())
  const toggle = (k) =>
    setHidden((h) => {
      const n = new Set(h)
      n.has(k) ? n.delete(k) : n.add(k)
      return n
    })
  return [hidden, toggle]
}

/**
 * @param {{
 *   type: 'line'|'area'|'bar'|'stacked'|'grouped',
 *   data: object[], xKey?: string, xLabel?: (row) => string,
 *   series: { key: string, label: string, color?: string }[],
 *   compare?: { data: object[], series: { key: string, label: string }[] } | null,
 *   format?: (v:number) => string, axisFormat?: (v:number) => string,
 *   yLabel?: string, xAxisLabel?: string, height?: number,
 *   onSelect?: (row: object, seriesKey: string|null) => void, empty?: string
 * }} props
 */
export function CartesianChart({ type = 'line', data, xKey = 'key', xLabel = (r) => r[xKey], series, compare = null, format = String, axisFormat, yLabel, xAxisLabel, height = 260, onSelect, empty = 'No data for this period.' }) {
  const wrap = useRef(null)
  const width = useWidth(wrap)
  const on = useAppear()
  const [hidden, toggle] = useHidden()
  const [hover, setHover] = useState(null)
  const colored = series.map((s, i) => ({ ...s, color: s.color ?? CHART_COLORS[i % CHART_COLORS.length] }))
  const cmpSeries = compare ? compare.series.map((s, i) => ({ ...s, key: `cmp:${s.key}`, src: s.key, color: colored.find((c) => c.key === s.key)?.color ?? CHART_COLORS[i], dashed: true })) : []
  const visible = colored.filter((s) => !hidden.has(s.key))
  const visibleCmp = cmpSeries.filter((s) => !hidden.has(s.key))
  const fmtAxis = axisFormat ?? format

  const pad = { l: 64, r: 16, t: 14, b: xAxisLabel ? 46 : 30 }
  const iw = Math.max(40, width - pad.l - pad.r)
  const ih = height - pad.t - pad.b
  const n = data.length

  const max = useMemo(() => {
    let m = 0
    for (const r of data) {
      if (type === 'stacked') m = Math.max(m, visible.reduce((s, x) => s + (r[x.key] || 0), 0))
      else for (const x of visible) m = Math.max(m, r[x.key] || 0)
    }
    if (compare) for (const r of compare.data) for (const x of visibleCmp) m = Math.max(m, r[x.src] || 0)
    return m
  }, [data, compare, type, visible, visibleCmp])
  const ticks = niceTicks(max)
  const top = ticks[ticks.length - 1] || 1
  const y = (v) => pad.t + ih - (on ? (v / top) * ih : 0)
  const band = iw / Math.max(1, n)
  const xMid = (i) => pad.l + band * i + band / 2
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 76))))
  const allEmpty = !n || (max === 0 && data.every((r) => colored.every((s) => !r[s.key])))

  const linePath = (rows, key) => rows.map((r, i) => `${i ? 'L' : 'M'}${xMid(i).toFixed(1)},${y(r[key] || 0).toFixed(1)}`).join(' ')
  const areaPath = (rows, key) => `${linePath(rows, key)} L${xMid(rows.length - 1).toFixed(1)},${pad.t + ih} L${xMid(0).toFixed(1)},${pad.t + ih} Z`

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const i = Math.floor((e.clientX - rect.left - pad.l * (rect.width / width)) / (band * (rect.width / width)))
    setHover(i >= 0 && i < n ? i : null)
  }
  const pick = (i, key = null) => onSelect && data[i] && onSelect(data[i], key)
  const barW = type === 'grouped' ? Math.max(3, Math.min(26, (band * 0.72) / Math.max(1, visible.length))) : Math.max(4, Math.min(42, band * 0.62))

  return (
    <div className="chart" ref={wrap}>
      <Legend items={[...colored, ...cmpSeries]} hidden={hidden} onToggle={toggle} />
      {allEmpty ? (
        <div className="chart-empty" style={{ height }}>{empty}</div>
      ) : (
        <div className="chart-canvas" style={{ height }}>
          <svg width={width} height={height} role="img" aria-label={`${yLabel ?? 'Values'} by ${xAxisLabel ?? 'period'}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} onClick={() => hover !== null && pick(hover)} className={onSelect ? 'clickable' : ''}>
            {/* grid + y axis */}
            {ticks.map((t) => (
              <g key={t}>
                <line className="chart-grid" x1={pad.l} x2={pad.l + iw} y1={pad.t + ih - (t / top) * ih} y2={pad.t + ih - (t / top) * ih} />
                <text className="chart-tick" x={pad.l - 10} y={pad.t + ih - (t / top) * ih} dy="0.32em" textAnchor="end">{fmtAxis(t)}</text>
              </g>
            ))}
            {yLabel && (
              <text className="chart-axis-label" transform={`translate(13 ${pad.t + ih / 2}) rotate(-90)`} textAnchor="middle">{yLabel}</text>
            )}
            {/* x labels */}
            {data.map((r, i) =>
              i % labelEvery === 0 ? (
                <text key={i} className="chart-tick" x={xMid(i)} y={pad.t + ih + 18} textAnchor="middle">{xLabel(r)}</text>
              ) : null
            )}
            {xAxisLabel && <text className="chart-axis-label" x={pad.l + iw / 2} y={height - 6} textAnchor="middle">{xAxisLabel}</text>}
            {hover !== null && <rect className="chart-hover-band" x={pad.l + band * hover} y={pad.t} width={band} height={ih} />}

            {/* bars */}
            {(type === 'bar' || type === 'grouped' || type === 'stacked') &&
              data.map((r, i) => {
                let acc = 0
                return visible.map((s, si) => {
                  const v = r[s.key] || 0
                  const h = on ? (v / top) * ih : 0
                  let x = xMid(i) - barW / 2
                  let yy = pad.t + ih - h
                  if (type === 'grouped') x = xMid(i) - (barW * visible.length) / 2 + barW * si
                  if (type === 'stacked') {
                    yy = pad.t + ih - (on ? ((acc + v) / top) * ih : 0)
                    acc += v
                  }
                  return (
                    <rect
                      key={s.key}
                      className={`chart-bar${hover === i ? ' is-hover' : ''}`}
                      style={{ x, y: yy, width: barW - (type === 'grouped' ? 1.5 : 0), height: Math.max(0, h), fill: s.color, transitionDelay: on ? `${Math.min(i, 24) * 18}ms` : '0ms' }}
                      rx={type === 'stacked' ? 1.5 : 3}
                      onClick={(e) => (e.stopPropagation(), pick(i, s.key))}
                    />
                  )
                })
              })}

            {/* comparison (dashed lines, drawn under the main series) */}
            {visibleCmp.map((s) => (
              <path key={s.key} className="chart-line chart-line-cmp" style={{ d: `path("${linePath(compare.data.slice(0, n), s.src)}")`, stroke: s.color }} />
            ))}

            {/* lines / areas */}
            {(type === 'line' || type === 'area') &&
              visible.map((s) => (
                <g key={s.key}>
                  {type === 'area' && <path className="chart-area" style={{ d: `path("${areaPath(data, s.key)}")`, fill: s.color }} />}
                  <path className="chart-line" style={{ d: `path("${linePath(data, s.key)}")`, stroke: s.color }} />
                  {data.map((r, i) => (
                    <circle
                      key={i}
                      className={`chart-dot${hover === i ? ' is-hover' : ''}`}
                      style={{ cx: xMid(i), cy: y(r[s.key] || 0), stroke: s.color }}
                      r={hover === i ? 5 : n > 40 ? 0 : 3}
                      onClick={(e) => (e.stopPropagation(), pick(i, s.key))}
                    />
                  ))}
                </g>
              ))}
          </svg>
          {hover !== null && data[hover] && (
            <div className="chart-tip" style={{ left: Math.min(width - 210, Math.max(0, xMid(hover) + 14)), top: 8 }}>
              <div className="chart-tip-title">{xLabel(data[hover])}</div>
              {(type === 'stacked' ? [...visible].reverse() : visible).map((s) => (
                <div key={s.key} className="chart-tip-row">
                  <span className="legend-swatch" style={{ '--c': s.color }} />
                  <span>{s.label}</span>
                  <strong>{format(data[hover][s.key] || 0)}</strong>
                </div>
              ))}
              {visibleCmp.map((s) =>
                compare.data[hover] ? (
                  <div key={s.key} className="chart-tip-row cmp">
                    <span className="legend-swatch dashed" style={{ '--c': s.color }} />
                    <span>{s.label}</span>
                    <strong>{format(compare.data[hover][s.src] || 0)}</strong>
                  </div>
                ) : null
              )}
              {onSelect && <div className="chart-tip-hint">Click to see the records</div>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Horizontal bars for rankings. `items`: { key, label, value, sub?, color? }. `secondary` shows a
 * second figure on the right (e.g. revenue next to a count).
 */
export function HBarChart({ items, format = String, secondary = null, onSelect, empty = 'Nothing to show for this period.', color = CHART_COLORS[0], max: maxProp }) {
  const on = useAppear()
  const max = maxProp ?? Math.max(1, ...items.map((i) => i.value))
  if (!items.length) return <div className="chart-empty" style={{ height: 120 }}>{empty}</div>
  return (
    <ol className="hbar">
      {items.map((it, i) => (
        <li key={it.key}>
          <button type="button" className="hbar-row" onClick={onSelect ? () => onSelect(it) : undefined} disabled={!onSelect} title={onSelect ? 'Open the records' : undefined}>
            <span className="hbar-label">
              <span className="hbar-name">{it.label}</span>
              {it.sub && <span className="hbar-sub">{it.sub}</span>}
            </span>
            <span className="hbar-track">
              <span className="hbar-fill" style={{ width: on ? `${Math.max(it.value > 0 ? 1.5 : 0, (it.value / max) * 100)}%` : 0, background: it.color ?? color, transitionDelay: `${i * 40}ms` }} />
            </span>
            <span className="hbar-value">{format(it.value)}</span>
            {secondary && <span className="hbar-value hbar-secondary">{secondary(it)}</span>}
          </button>
        </li>
      ))}
    </ol>
  )
}

/** Donut / pie with a legend; hover highlights, click drills down. `items`: { key, label, value, color? }. */
export function DonutChart({ items, variant = 'donut', format = String, centerLabel = 'Total', onSelect, size = 200, empty = 'Nothing to show for this period.' }) {
  const on = useAppear()
  const [hover, setHover] = useState(null)
  const total = items.reduce((s, i) => s + i.value, 0)
  if (!total) return <div className="chart-empty" style={{ height: size }}>{empty}</div>
  const colored = items.map((it, i) => ({ ...it, color: it.color ?? CHART_COLORS[i % CHART_COLORS.length] }))
  const pie = variant === 'pie'
  const r = pie ? size / 4 : size / 2 - 18
  const sw = pie ? size / 2 : 26
  const c = 2 * Math.PI * r
  let acc = 0
  const shown = hover !== null ? colored[hover] : null
  return (
    <div className="donut">
      <div className="donut-figure" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Share of total">
          <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
            {colored.map((it, i) => {
              const len = (it.value / total) * c
              const seg = (
                <circle
                  key={it.key}
                  className={`donut-seg${hover === i ? ' is-hover' : ''}${onSelect ? ' clickable' : ''}`}
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  style={{ stroke: it.color, strokeWidth: hover === i && !pie ? sw + 6 : sw, strokeDasharray: `${on ? Math.max(0, len - (pie ? 0 : 2)) : 0} ${c}`, strokeDashoffset: -acc, transitionDelay: `${i * 70}ms` }}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  onClick={onSelect ? () => onSelect(it) : undefined}
                />
              )
              acc += len
              return seg
            })}
          </g>
        </svg>
        {!pie && (
          <div className="donut-center">
            <span className="donut-center-label">{shown ? shown.label : centerLabel}</span>
            <strong>{format(shown ? shown.value : total)}</strong>
            {shown && <span className="donut-center-pct">{Math.round((shown.value / total) * 100)}%</span>}
          </div>
        )}
      </div>
      <ul className="donut-legend">
        {colored.map((it, i) => (
          <li key={it.key}>
            <button type="button" className={`donut-legend-item${hover === i ? ' is-hover' : ''}`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={onSelect ? () => onSelect(it) : undefined} disabled={!onSelect}>
              <span className="legend-swatch" style={{ '--c': it.color }} />
              <span className="donut-legend-name">{it.label}</span>
              <span className="donut-legend-value">{format(it.value)}</span>
              <span className="donut-legend-pct">{Math.round((it.value / total) * 100)}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
