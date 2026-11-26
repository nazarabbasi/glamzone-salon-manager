/**
 * Settings → Employee discounts (Super Admin only; the backend refuses settings:update for Admin).
 * The most an employee may discount a bill: 0–100%, default 15%; 0% = employees give no discounts.
 * The fill bar simply follows the slider (visual feedback only); "Saved" appears after the backend
 * has actually stored the value. A lower limit on an individual account and "No discounts" still apply.
 */
import { useEffect, useState } from 'react'
import Icon from '../../components/Icon'
import { useToast } from '../../components/Toast'

const PRESETS = [0, 5, 10, 15, 20, 25]

export default function DiscountLimitSettings({ settings, onSaved }) {
  const toast = useToast()
  const savedPct = settings ? settings.employeeDiscountMaxBp / 100 : null
  const [pct, setPct] = useState(savedPct ?? 15)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [justSaved, setJustSaved] = useState(false)

  useEffect(() => {
    if (savedPct !== null) setPct(savedPct)
  }, [savedPct])

  const dirty = savedPct !== null && pct !== savedPct
  const set = (v) => {
    setError(null)
    setJustSaved(false)
    setPct(Math.max(0, Math.min(100, Math.round(Number(v) || 0))))
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      await window.api.settings.update({ employeeDiscountMaxBp: pct * 100 })
      toast.success(pct === 0 ? 'Employees can no longer give discounts.' : `Employees can now give discounts of up to ${pct}%.`)
      setJustSaved(true)
      onSaved?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card discount-limit">
      <div className="discount-limit-head">
        <div className="grow">
          <h3><Icon name="percent" size={16} /> Maximum discount employees can give</h3>
          <p className="muted small">
            Applies to every employee account on every bill. You can still give any discount yourself. An account with its own lower limit,
            or with “No discounts”, keeps that restriction (Staff &amp; Accounts).
          </p>
        </div>
        <div className={`discount-limit-figure${pct === 0 ? ' is-off' : ''}`} aria-live="polite">
          <span className="discount-limit-num">{pct}</span>
          <span className="discount-limit-unit">%</span>
        </div>
      </div>

      <div className="discount-limit-track">
        <div className="discount-limit-meter" aria-hidden="true">
          <span className="discount-limit-fill" style={{ width: `${pct}%` }} />
          {savedPct !== null && dirty && <span className="discount-limit-was" style={{ left: `${savedPct}%` }} title={`Saved: ${savedPct}%`} />}
        </div>
        <input
          type="range"
          className="discount-limit-range"
          min={0}
          max={100}
          step={1}
          value={pct}
          disabled={!settings || busy}
          onChange={(e) => set(e.target.value)}
          aria-label="Maximum employee discount (%)"
          aria-valuetext={`${pct}%`}
        />
      </div>
      <div className="discount-limit-scale" aria-hidden="true"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>

      <div className="discount-limit-actions">
        <div className="discount-limit-presets" role="group" aria-label="Quick choices">
          {PRESETS.map((v) => (
            <button key={v} type="button" className={`chip-btn${pct === v ? ' active' : ''}`} onClick={() => set(v)} disabled={!settings || busy}>
              {v === 0 ? 'None' : `${v}%`}
            </button>
          ))}
          <label className="discount-limit-exact">
            <input className="input input-num" inputMode="numeric" value={pct} onChange={(e) => set(e.target.value.replace(/[^\d]/g, ''))} disabled={!settings || busy} aria-label="Exact percentage" />
            <span>%</span>
          </label>
        </div>
        <div className="grow" />
        {justSaved && !dirty && <span className="discount-limit-saved"><Icon name="checkCircle" size={16} /> Saved</span>}
        <button type="button" className="btn btn-primary" onClick={save} disabled={!dirty || busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
      <p className="hint">
        {pct === 0
          ? 'At 0%, employees cannot give any discount: the Discount button is hidden for them and any request is refused.'
          : `Currently ${savedPct ?? '…'}% is saved. Employees asking for more than the limit are refused with a clear message; every discount is recorded in the Activity Log.`}
      </p>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
    </div>
  )
}
