/**
 * Visualise widgets: one entry per chart. Each declares its tab, the chart types it can be shown as,
 * its default width, the filters it follows (the screen notes any active filter that does not affect
 * it), and how it renders and drills down to records.
 */
import { CartesianChart, HBarChart, DonutChart, CHART_COLORS } from '../../components/Charts'
import { AnimatedNumber } from '../../components/Motion'
import Icon from '../../components/Icon'
import { formatQty } from '../../lib/qty'
import { money, moneyCompact, count, percentBp, hours, hoursAxis, shortBucket, longBucket } from './format'

export const TABS = [
  { key: 'overview', label: 'Overview', icon: 'dashboard' },
  { key: 'revenue', label: 'Revenue', icon: 'cash' },
  { key: 'customers', label: 'Customers', icon: 'users' },
  { key: 'services', label: 'Services', icon: 'scissors' },
  { key: 'inventory', label: 'Inventory', icon: 'box' },
  { key: 'employees', label: 'Employees', icon: 'badge' }
]

export const CHART_TYPE_LABELS = {
  line: ['Line', 'line'],
  area: ['Area', 'area'],
  bar: ['Bars', 'visualise'],
  grouped: ['Side by side', 'stacked'],
  stacked: ['Stacked', 'stacked'],
  hbar: ['Ranking', 'barH'],
  donut: ['Donut', 'donut'],
  pie: ['Pie', 'pie']
}

export const FILTER_LABELS = { staffId: 'Employee', serviceId: 'Service', productId: 'Product', productCategoryId: 'Product category', customerId: 'Customer', method: 'Payment method' }

const LINES = ['staffId', 'serviceId', 'productId', 'productCategoryId', 'customerId']
const SVC = ['staffId', 'serviceId', 'customerId']
const STOCK = ['productId', 'productCategoryId']
const METHOD_LABEL = { cash: 'Cash', card: 'Card', online: 'Online transfer' }
const METHOD_COLOR = { cash: '#547c65', card: '#342833', online: '#b98291' }
const qty = (milli, unit, measured) => (measured ? `${formatQty(milli)} ${unit ?? ''}`.trim() : `${formatQty(milli)} ${unit ?? ''}`.trim())

/** Time-series rows with readable labels. */
const ts = (d) => d.series.map((r) => ({ ...r, label: shortBucket(r.key, d.grain), long: longBucket(r.key, d.grain) }))
const tsCompare = (d) => (d.compareSeries ? d.compareSeries.map((r) => ({ ...r })) : null)

function cartesianProps(d) {
  return { xLabel: (r) => r.label, xAxisLabel: d.grain === 'day' ? 'Day' : d.grain === 'week' ? 'Week' : 'Month' }
}

/** A chart that can be a donut, pie or ranking of the same items. */
function ShareChart({ type, items, format, onSelect, centerLabel, secondary }) {
  if (type === 'hbar') return <HBarChart items={items} format={format} onSelect={onSelect} secondary={secondary} />
  if (type === 'bar')
    return (
      <CartesianChart
        type="bar"
        data={items.map((i) => ({ key: i.key, label: i.label, v: i.value, item: i }))}
        xLabel={(r) => r.label}
        series={[{ key: 'v', label: centerLabel }]}
        format={format}
        axisFormat={format === money ? moneyCompact : undefined}
        onSelect={onSelect ? (r) => onSelect(r.item) : undefined}
        height={240}
      />
    )
  return <DonutChart variant={type === 'pie' ? 'pie' : 'donut'} items={items} format={format} onSelect={onSelect} centerLabel={centerLabel} />
}

export const WIDGETS = [
  // ------------------------------------------------------------------ revenue
  {
    id: 'rev-trend',
    tabs: ['overview', 'revenue'],
    title: 'Revenue and money received',
    description: 'Revenue by bill date (after discounts, before tax) and money received by payment date.',
    types: ['area', 'line', 'grouped'],
    size: 'l',
    filters: [...LINES, 'method'],
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={ts(d)}
        {...cartesianProps(d)}
        series={[
          { key: 'revenueMinor', label: 'Revenue', color: CHART_COLORS[0] },
          { key: 'receivedMinor', label: 'Money received', color: CHART_COLORS[1] }
        ]}
        compare={d.compareSeries ? { data: tsCompare(d), series: [{ key: 'revenueMinor', label: 'Revenue (comparison)' }] } : null}
        format={money}
        axisFormat={moneyCompact}
        yLabel="Rupees"
        onSelect={(r, k) => drill(k === 'receivedMinor' ? 'payments' : 'bills', r.key, { title: r.long })}
      />
    )
  },
  {
    id: 'rev-methods',
    tabs: ['overview', 'revenue'],
    title: 'How customers paid',
    description: 'Money received by payment method. Click a method to see its payments.',
    types: ['donut', 'pie', 'hbar'],
    size: 'm',
    filters: [...LINES, 'method'],
    render: ({ d, type, drill }) => (
      <ShareChart
        type={type}
        items={d.revenue.byMethod.map((m) => ({ key: m.key, label: METHOD_LABEL[m.key], value: m.amountMinor, color: METHOD_COLOR[m.key], sub: `${m.payments} payment${m.payments === 1 ? '' : 's'}` }))}
        format={money}
        centerLabel="Received"
        onSelect={(it) => drill('payments', it.key)}
      />
    )
  },
  {
    id: 'rev-methods-trend',
    tabs: ['revenue'],
    title: 'Payments by method over time',
    description: 'Cash, card and online transfers received in each period.',
    types: ['stacked', 'grouped', 'line'],
    size: 'l',
    filters: [...LINES, 'method'],
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={ts(d)}
        {...cartesianProps(d)}
        series={['cash', 'card', 'online'].map((m) => ({ key: m, label: METHOD_LABEL[m], color: METHOD_COLOR[m] }))}
        format={money}
        axisFormat={moneyCompact}
        yLabel="Rupees"
        onSelect={(r, k) => drill('payments', k && ['cash', 'card', 'online'].includes(k) ? k : r.key, k ? { bucket: r.key, title: `${METHOD_LABEL[k] ?? 'Payments'} — ${r.long}` } : { title: r.long })}
      />
    )
  },
  {
    id: 'rev-outstanding',
    tabs: ['revenue', 'overview'],
    title: 'Unpaid balances by age',
    description: 'What was still unpaid at the end of the period, by how long ago the bill was made.',
    types: ['hbar', 'bar', 'donut'],
    size: 'm',
    filters: LINES,
    render: ({ d, type, drill }) => (
      <>
        <ShareChart
          type={type}
          items={d.revenue.aging.map((a, i) => ({ key: a.key, label: a.label, value: a.amountMinor, sub: `${a.bills} bill${a.bills === 1 ? '' : 's'}`, color: ['#c29545', '#b98291', '#a63d45', '#6b2a30'][i] }))}
          format={money}
          centerLabel="Unpaid"
          onSelect={(it) => drill('outstanding', it.key, { title: `Unpaid for ${it.label.toLowerCase()}` })}
        />
        <p className="widget-foot">{d.revenue.openBills} open bill{d.revenue.openBills === 1 ? '' : 's'} · {money(d.kpis.outstandingMinor)} in total</p>
      </>
    )
  },
  {
    id: 'rev-discounts',
    tabs: ['revenue'],
    title: 'Discounts given',
    description: 'Discount amounts on bills in each period.',
    types: ['bar', 'line', 'area'],
    size: 'm',
    filters: LINES,
    render: ({ d, type, drill }) => (
      <>
        <CartesianChart type={type} data={ts(d)} {...cartesianProps(d)} series={[{ key: 'discountMinor', label: 'Discounts', color: CHART_COLORS[7] }]} format={money} axisFormat={moneyCompact} yLabel="Rupees" onSelect={() => drill('bills', 'discounted', { title: 'Discounted bills' })} height={220} />
        <p className="widget-foot">{d.revenue.discountedBills} discounted bill{d.revenue.discountedBills === 1 ? '' : 's'} · {money(d.revenue.discountMinor)} in total</p>
      </>
    )
  },
  {
    id: 'rev-avgbill',
    tabs: ['revenue'],
    title: 'Average bill value',
    description: 'Revenue divided by the number of bills in each period.',
    types: ['line', 'bar', 'area'],
    size: 'm',
    filters: LINES,
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={ts(d).map((r) => ({ ...r, avg: r.bills ? Math.round(r.revenueMinor / r.bills) : 0 }))}
        {...cartesianProps(d)}
        series={[{ key: 'avg', label: 'Average bill', color: CHART_COLORS[2] }]}
        format={money}
        axisFormat={moneyCompact}
        yLabel="Rupees"
        onSelect={(r) => drill('bills', r.key, { title: r.long })}
        height={220}
      />
    )
  },

  // ------------------------------------------------------------------ customers
  {
    id: 'cus-new-returning',
    tabs: ['overview', 'customers'],
    title: 'New and returning customers',
    description: 'Visits by customers coming for the first time and by returning customers.',
    types: ['stacked', 'grouped', 'line'],
    size: 'm',
    filters: LINES,
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={ts(d)}
        {...cartesianProps(d)}
        series={[
          { key: 'returningVisits', label: 'Returning', color: CHART_COLORS[0] },
          { key: 'newVisits', label: 'New customers', color: CHART_COLORS[1] }
        ]}
        format={count}
        yLabel="Visits"
        onSelect={(r, k) => drill('visits', k === 'newVisits' ? 'new' : k === 'returningVisits' ? 'returning' : r.key, { bucket: k ? r.key : null, title: r.long })}
      />
    )
  },
  {
    id: 'cus-visits',
    tabs: ['customers'],
    title: 'Customer visits over time',
    description: 'Completed visits in each period.',
    types: ['area', 'line', 'bar'],
    size: 'l',
    filters: LINES,
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={ts(d)}
        {...cartesianProps(d)}
        series={[{ key: 'visits', label: 'Visits', color: CHART_COLORS[0] }]}
        compare={d.compareSeries ? { data: tsCompare(d), series: [{ key: 'visits', label: 'Visits (comparison)' }] } : null}
        format={count}
        yLabel="Visits"
        onSelect={(r) => drill('visits', r.key, { title: r.long })}
      />
    )
  },
  {
    id: 'cus-top',
    tabs: ['customers'],
    title: 'Most frequent customers',
    description: 'Customers with the most visits; the amount is what they were billed in the period.',
    types: ['hbar'],
    size: 'm',
    filters: LINES,
    render: ({ d, drill }) => (
      <HBarChart
        items={d.customers.top.map((c) => ({ key: c.customerId, label: c.name, value: c.visits, spent: c.spentMinor }))}
        format={(v) => `${v} visit${v === 1 ? '' : 's'}`}
        secondary={(it) => money(it.spent)}
        onSelect={(it) => drill('customer', it.key)}
      />
    )
  },
  {
    id: 'cus-retention',
    tabs: ['customers', 'overview'],
    title: 'Customer retention',
    description: 'Of the customers who visited in the equally long period before, how many came back.',
    types: ['donut', 'pie'],
    size: 'm',
    filters: ['customerId'],
    render: ({ d, type }) => {
      const r = d.customers.retention
      return (
        <>
          <DonutChart
            variant={type}
            size={170}
            items={[
              { key: 'back', label: 'Came back', value: r.returned, color: CHART_COLORS[2] },
              { key: 'not', label: 'Not yet', value: Math.max(0, r.previousCustomers - r.returned), color: '#d9cbc5' }
            ]}
            format={count}
            centerLabel="Customers"
            empty="No customers visited in the previous period."
          />
          <p className="widget-foot">Retention {percentBp(r.rateBp)} · average spend per customer {money(d.customers.averageSpendMinor)}</p>
        </>
      )
    }
  },
  {
    id: 'cus-frequency',
    tabs: ['customers'],
    title: 'How often customers visit',
    description: 'Customers grouped by their number of visits in the period.',
    types: ['bar', 'hbar', 'donut'],
    size: 'm',
    filters: LINES,
    render: ({ d, type }) => <ShareChart type={type} items={d.customers.frequency.map((f) => ({ key: f.key, label: f.label, value: f.customers }))} format={count} centerLabel="Customers" />
  },
  {
    id: 'cus-weekdays',
    tabs: ['customers'],
    title: 'Busiest visiting days',
    description: 'Visits by day of the week. Click a day to see its visits.',
    types: ['bar', 'hbar'],
    size: 'l',
    filters: LINES,
    render: ({ d, type, drill }) => <ShareChart type={type} items={d.customers.weekdays.map((w) => ({ key: w.key, label: w.label, value: w.visits }))} format={count} centerLabel="Visits" onSelect={(it) => drill('weekday', it.key)} />
  },

  // ------------------------------------------------------------------ services
  {
    id: 'svc-top',
    tabs: ['overview', 'services'],
    title: 'Most popular services',
    description: 'Services performed most often; the amount is their revenue after discounts.',
    types: ['hbar', 'donut', 'bar'],
    size: { overview: 'm', services: 'l' },
    filters: SVC,
    render: ({ d, type, drill }) => (
      <ShareChart
        type={type}
        items={d.services.ranking.slice(0, 8).map((s) => ({ key: s.serviceId, label: s.name, sub: s.category, value: s.count, rev: s.revenueMinor }))}
        format={count}
        secondary={(it) => money(it.rev)}
        centerLabel="Services"
        onSelect={(it) => drill('services', it.key)}
      />
    )
  },
  {
    id: 'svc-least',
    tabs: ['services'],
    title: 'Least popular services',
    description: 'Services performed least often in the period (services never performed are not listed).',
    types: ['hbar'],
    size: 'm',
    filters: SVC,
    render: ({ d, drill }) => (
      <HBarChart
        items={[...d.services.ranking].reverse().slice(0, 8).map((s) => ({ key: s.serviceId, label: s.name, sub: s.category, value: s.count }))}
        format={count}
        color={CHART_COLORS[6]}
        onSelect={(it) => drill('services', it.key)}
      />
    )
  },
  {
    id: 'svc-revenue',
    tabs: ['services'],
    title: 'Service revenue',
    description: 'Revenue from each service after discounts (shares of a bill discount are split by price).',
    types: ['hbar', 'donut', 'pie'],
    size: 'm',
    filters: SVC,
    render: ({ d, type, drill }) => (
      <ShareChart
        type={type}
        items={[...d.services.ranking].sort((a, z) => z.revenueMinor - a.revenueMinor).slice(0, 8).map((s) => ({ key: s.serviceId, label: s.name, value: s.revenueMinor }))}
        format={money}
        centerLabel="Revenue"
        onSelect={(it) => drill('services', it.key)}
      />
    )
  },
  {
    id: 'svc-trend',
    tabs: ['services'],
    title: 'Service popularity over time',
    description: 'How often the five most popular services were performed in each period.',
    types: ['line', 'stacked', 'grouped'],
    size: 'l',
    filters: SVC,
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={d.services.popularity.map((r) => ({ ...r, label: shortBucket(r.key, d.grain), long: longBucket(r.key, d.grain) }))}
        {...cartesianProps(d)}
        series={d.services.top5.map((s) => ({ key: s.key, label: s.name }))}
        format={count}
        yLabel="Times performed"
        onSelect={(r, k) => {
          const s = d.services.top5.find((x) => x.key === k)
          if (s) drill('services', s.serviceId)
        }}
      />
    )
  },
  {
    id: 'svc-staff',
    tabs: ['services', 'employees'],
    title: 'Services by employee',
    description: 'Services each employee performed, by service category.',
    types: ['stacked', 'grouped'],
    size: 'l',
    filters: SVC,
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={d.services.staffDistribution.map((r) => ({ ...r, key: r.staffId ?? 0, label: r.name }))}
        xLabel={(r) => r.label}
        xAxisLabel="Employee"
        series={d.services.categories.map((c) => ({ key: c, label: c }))}
        format={count}
        yLabel="Services"
        onSelect={(r) => drill('staff', r.key, { title: `Services by ${r.label}` })}
      />
    )
  },

  // ------------------------------------------------------------------ inventory
  {
    id: 'inv-value',
    tabs: ['inventory'],
    title: 'Stock value by category',
    description: 'What the stock on the shelves cost (weighted average), as it stands now.',
    types: ['donut', 'pie', 'hbar'],
    size: 'm',
    filters: STOCK,
    render: ({ d, type }) => <ShareChart type={type} items={d.inventory.valueByCategory.map((c) => ({ key: c.name, label: c.name, value: c.valueMinor }))} format={money} centerLabel="Stock value" />
  },
  {
    id: 'inv-fast',
    tabs: ['inventory'],
    title: 'Fast-moving products',
    description: 'Products sold, used in the salon or finished most often in the period.',
    types: ['hbar'],
    size: 'm',
    filters: STOCK,
    render: ({ d, drill }) => (
      <HBarChart
        items={d.inventory.fastMoving.map((p) => ({ key: p.productId, label: p.name, sub: p.category, value: p.events, out: qty(p.outMilli, p.unit, p.measured) }))}
        format={(v) => `${v}×`}
        secondary={(it) => it.out}
        color={CHART_COLORS[2]}
        onSelect={(it) => drill('products', it.key)}
      />
    )
  },
  {
    id: 'inv-slow',
    tabs: ['inventory'],
    title: 'Slow-moving products',
    description: 'Active products that moved least (or not at all) in the period.',
    types: ['hbar'],
    size: 'm',
    filters: STOCK,
    render: ({ d, drill }) => (
      <HBarChart
        items={d.inventory.slowMoving.map((p) => ({ key: p.productId, label: p.name, sub: p.category, value: p.events }))}
        format={(v) => (v ? `${v}×` : 'No movement')}
        color={CHART_COLORS[6]}
        max={Math.max(1, ...d.inventory.fastMoving.map((p) => p.events))}
        onSelect={(it) => drill('products', it.key)}
      />
    )
  },
  {
    id: 'inv-sold',
    tabs: ['inventory'],
    title: 'Products sold',
    description: 'Retail and visit product sales: revenue after discounts and quantity sold.',
    types: ['hbar', 'donut'],
    size: 'm',
    filters: [...STOCK, 'customerId', 'staffId'],
    render: ({ d, type, drill }) => (
      <ShareChart
        type={type}
        items={d.inventory.sold.map((p) => ({ key: p.productId, label: p.name, value: p.revenueMinor, q: qty(p.quantityMilli, p.unit, p.measured) }))}
        format={money}
        secondary={(it) => it.q}
        centerLabel="Product sales"
        onSelect={(it) => drill('products', it.key)}
      />
    )
  },
  {
    id: 'inv-alerts',
    tabs: ['overview', 'inventory'],
    title: 'Low and out of stock',
    description: 'Products at or below their reorder level right now.',
    types: ['list'],
    size: 'm',
    filters: STOCK,
    render: ({ d, drill }) =>
      d.inventory.alerts.length ? (
        <ul className="vis-alerts">
          {d.inventory.alerts.slice(0, 7).map((p) => (
            <li key={p.productId}>
              <button type="button" onClick={() => drill('products', p.productId)}>
                <span className={`badge ${p.status === 'out' ? 'badge-danger' : 'badge-warning'}`}>{p.status === 'out' ? 'Out' : 'Low'}</span>
                <span className="vis-alert-name">{p.name}</span>
                <span className="vis-alert-qty">{p.status === 'out' ? '0' : formatQty(p.stockMilli)} {p.unit}</span>
              </button>
            </li>
          ))}
          {d.inventory.alerts.length > 7 && (
            <li>
              <button type="button" className="link-button" onClick={() => drill('alerts', null)}>All {d.inventory.alerts.length} products</button>
            </li>
          )}
        </ul>
      ) : (
        <div className="vis-all-good"><Icon name="checkCircle" size={22} /> Every product is above its reorder level.</div>
      )
  },
  {
    id: 'inv-consumption',
    tabs: ['inventory'],
    title: 'Stock consumption',
    description: 'Cost of products sold and used in the salon in each period (weighted average cost).',
    types: ['bar', 'area', 'line'],
    size: 'm',
    filters: STOCK,
    render: ({ d, type }) => <CartesianChart type={type} data={ts(d)} {...cartesianProps(d)} series={[{ key: 'consumedMinor', label: 'Stock used and sold (cost)', color: CHART_COLORS[3] }]} format={money} axisFormat={moneyCompact} yLabel="Rupees" height={220} />
  },
  {
    id: 'inv-purchases',
    tabs: ['inventory'],
    title: 'Stock received',
    description: 'Deliveries recorded and their cost. Click to see the deliveries.',
    types: ['bar', 'line'],
    size: 'l',
    filters: STOCK,
    render: ({ d, type, drill }) => (
      <>
        <CartesianChart type={type} data={ts(d)} {...cartesianProps(d)} series={[{ key: 'purchasesMinor', label: 'Cost of stock received', color: CHART_COLORS[4] }]} format={money} axisFormat={moneyCompact} yLabel="Rupees" onSelect={(r) => drill('purchases', r.key, { title: `Stock received — ${r.long}` })} height={220} />
        <p className="widget-foot">
          {d.inventory.purchases.count} deliver{d.inventory.purchases.count === 1 ? 'y' : 'ies'} · {money(d.inventory.purchases.costMinor)}
          {d.inventory.purchases.uncostedLines > 0 && ` · ${d.inventory.purchases.uncostedLines} line(s) still without a cost`}
        </p>
      </>
    )
  },

  // ------------------------------------------------------------------ employees
  {
    id: 'emp-attendance',
    tabs: ['overview', 'employees'],
    title: 'Attendance by employee',
    description: 'Days present, late arrivals and absences on scheduled working days.',
    types: ['grouped', 'stacked'],
    size: 'l',
    filters: ['staffId'],
    attendance: true,
    render: ({ d, type, drill }) => (
      <CartesianChart
        type={type}
        data={d.employees.rows.filter((r) => r.scheduledDays || r.presentDays).map((r) => ({ key: r.staffId, label: r.name, present: r.presentDays, late: r.lateArrivals, absent: r.absences }))}
        xLabel={(r) => r.label}
        xAxisLabel="Employee"
        series={[
          { key: 'present', label: 'Days present', color: CHART_COLORS[2] },
          { key: 'late', label: 'Late arrivals', color: CHART_COLORS[3] },
          { key: 'absent', label: 'Absences', color: '#a63d45' }
        ]}
        format={count}
        yLabel="Days"
        onSelect={(r) => drill('attendance', r.key)}
        empty="No attendance recorded in this period."
      />
    )
  },
  {
    id: 'emp-overtime',
    tabs: ['employees'],
    title: 'Overtime by employee',
    description: 'Time worked after the overtime start time, and on how many days.',
    types: ['hbar', 'bar'],
    size: 'm',
    filters: ['staffId'],
    attendance: true,
    render: ({ d, type, drill }) => {
      const items = d.employees.rows.filter((r) => r.overtimeMinutes > 0).sort((a, z) => z.overtimeMinutes - a.overtimeMinutes).map((r) => ({ key: r.staffId, label: r.name, value: r.overtimeMinutes, days: r.overtimeDays }))
      return type === 'bar' ? (
        <CartesianChart type="bar" data={items.map((i) => ({ ...i, v: i.value }))} xLabel={(r) => r.label} xAxisLabel="Employee" series={[{ key: 'v', label: 'Overtime', color: 'var(--overtime)' }]} format={hours} axisFormat={hoursAxis} yLabel="Hours" onSelect={(r) => drill('attendance', r.key)} empty="No overtime in this period." />
      ) : (
        <HBarChart items={items} format={hours} secondary={(it) => `${it.days} day${it.days === 1 ? '' : 's'}`} color="var(--overtime)" onSelect={(it) => drill('attendance', it.key)} empty="No overtime in this period." />
      )
    }
  },
  {
    id: 'emp-services',
    tabs: ['employees'],
    title: 'Services and revenue by employee',
    description: 'Services performed and the revenue they brought in (after discounts).',
    types: ['hbar'],
    size: 'm',
    filters: SVC,
    render: ({ d, drill }) => (
      <HBarChart
        items={d.employees.rows.filter((r) => r.services).sort((a, z) => z.revenueMinor - a.revenueMinor).map((r) => ({ key: r.staffId, label: r.name, value: r.revenueMinor, sub: `${r.services} service${r.services === 1 ? '' : 's'}` }))}
        format={money}
        onSelect={(it) => drill('staff', it.key)}
      />
    )
  },
  {
    id: 'emp-rate',
    tabs: ['employees'],
    title: 'Attendance rate over time',
    description: 'Share of scheduled working days on which employees checked in.',
    types: ['line', 'area', 'bar'],
    size: 'l',
    filters: ['staffId'],
    attendance: true,
    render: ({ d, type }) => (
      <CartesianChart
        type={type}
        data={d.employees.attendanceSeries.map((r) => ({ ...r, label: shortBucket(r.key, d.grain), rate: r.rateBp === null ? 0 : r.rateBp / 100 }))}
        xLabel={(r) => r.label}
        xAxisLabel={d.grain === 'day' ? 'Day' : d.grain === 'week' ? 'Week' : 'Month'}
        series={[{ key: 'rate', label: 'Attendance rate', color: CHART_COLORS[2] }]}
        format={(v) => `${Math.round(v)}%`}
        yLabel="Percent"
        empty="No attendance recorded in this period."
      />
    )
  }
]

/** Default width of a widget on a tab ('m' = half, 'l' = full width, 's' = a third). */
export const defaultSize = (w, tab) => (typeof w.size === 'object' ? (w.size[tab] ?? 'm') : w.size)

export const WIDGET_BY_ID = Object.fromEntries(WIDGETS.map((w) => [w.id, w]))

/** KPI cards: value key, format, drill-down, whether lower is better. */
export const KPIS = [
  { key: 'revenueMinor', label: 'Total revenue', icon: 'chart', format: money, drill: ['bills', null] },
  { key: 'receivedMinor', label: 'Money received', icon: 'cash', format: money, drill: ['payments', null] },
  { key: 'outstandingMinor', label: 'Outstanding', icon: 'receipt', format: money, drill: ['outstanding', null], lowerIsBetter: true, note: 'at the end of the period' },
  { key: 'visits', label: 'Customer visits', icon: 'visit', format: count, drill: ['visits', null] },
  { key: 'newCustomers', label: 'New customers', icon: 'user', format: count, drill: ['visits', 'new'] },
  { key: 'returningCustomers', label: 'Returning customers', icon: 'users', format: count, drill: ['visits', 'returning'] },
  { key: 'averageBillMinor', label: 'Average bill value', icon: 'wallet', format: money, drill: ['bills', null] },
  { key: 'servicesPerformed', label: 'Services performed', icon: 'scissors', format: count, drill: ['services', null] },
  { key: 'retailSalesMinor', label: 'Retail sales', icon: 'bag', format: money, tab: 'inventory' },
  { key: 'inventoryValueMinor', label: 'Inventory value', icon: 'box', format: money, tab: 'inventory', note: 'at cost, end of the period' },
  { key: 'productsSold', label: 'Products sold', icon: 'bottle', format: count, tab: 'inventory', note: 'items' },
  { key: 'attendanceRateBp', label: 'Employee attendance', icon: 'fingerprint', format: percentBp, tab: 'employees', note: 'of scheduled days', attendance: true },
  { key: 'overtimeMinutes', label: 'Overtime hours', icon: 'clock', format: hours, tab: 'employees', attendance: true, overtime: true }
]

export function KpiValue({ value, format }) {
  if (value === null || value === undefined) return <span className="kpi-na">—</span>
  return <AnimatedNumber value={value} format={format} />
}
