/**
 * Find a product: search by name, category, SKU or barcode — or type / scan a barcode and
 * press Enter. Used by Receive stock, New sale and the everyday stock actions.
 *
 * Manual search and manual barcode entry always work. When the owner has enabled the barcode
 * scanner, a scan anywhere on the page also picks the product (see lib/barcode.js).
 */
import { useState } from 'react'
import Icon from '../../components/Icon'
import { useBarcodeScanner } from '../../lib/barcode'
import { useLoad } from '../../lib/useLoad'
import { stockLine } from '../../lib/qty'

export function useScannerEnabled() {
  const meta = useLoad(() => window.api.inventory.meta(), [])
  return meta.data?.barcodeScannerEnabled === true
}

export const matchesProduct = (p, q) => {
  const s = q.trim().toLowerCase()
  return !s || [p.name, p.categoryName, p.sku, p.barcode].some((v) => v && v.toLowerCase().includes(s))
}

/**
 * @param products     products that may be picked here
 * @param unavailable  (product) => reason it cannot be picked here, shown when its code is entered
 * @param scanActive   false while something else on the page (e.g. a dialog) should own the scanner
 */
export default function ProductPicker({ products, excludeIds = [], onPick, emptyText = 'No products available.', unavailable, scanActive = true }) {
  const [q, setQ] = useState('')
  const [notice, setNotice] = useState(null)
  const scanner = useScannerEnabled()
  const exclude = new Set(excludeIds)
  const list = products.filter((p) => !exclude.has(p.id) && matchesProduct(p, q))

  const pick = (p) => (onPick(p), setQ(''), setNotice(null))

  /** Exact barcode / SKU lookup — the same for a scan and for a code typed by hand. */
  async function findCode(raw) {
    const code = raw.trim()
    if (!code) return
    setNotice(null)
    const local = products.find((p) => [p.barcode, p.sku].some((c) => c && c.toLowerCase() === code.toLowerCase()))
    let found = local
    if (!found) {
      try {
        found = await window.api.inventory.lookupCode({ code })
      } catch (err) {
        setNotice({ kind: 'error', text: err.message })
        return
      }
    }
    if (!found) {
      setNotice({ kind: 'error', text: `No product has the code “${code}”. Search by name instead.` })
      return
    }
    if (exclude.has(found.id)) {
      setNotice({ kind: 'info', text: `${found.name} is already in the list.` })
      setQ('')
      return
    }
    const ok = products.find((p) => p.id === found.id)
    if (!ok) {
      setNotice({ kind: 'error', text: unavailable?.(found) ?? `${found.name} can't be used here.` })
      return
    }
    pick(ok)
  }

  useBarcodeScanner(scanner && scanActive, findCode)

  return (
    <div>
      <div className="input-icon grow">
        <Icon name="search" size={16} />
        <input
          className="input"
          placeholder="Search by name, category or SKU — or type a barcode and press Enter"
          aria-label="Find product"
          value={q}
          onChange={(e) => (setQ(e.target.value), setNotice(null))}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            // One match by name: take it. Otherwise treat the text as a barcode / SKU.
            if (list.length === 1 && q.trim()) pick(list[0])
            else findCode(q)
          }}
        />
      </div>
      <div className="scan-hint">
        <Icon name="barcode" size={14} />
        {scanner ? 'Barcode scanner on — scan a product at any time.' : 'Type a barcode and press Enter to find a product.'}
      </div>
      {notice && <div className={`alert ${notice.kind === 'error' ? 'alert-error' : 'alert-info'} alert-tight`} role="status">{notice.text}</div>}
      <div className="pick-list pick-list-tall">
        {list.length === 0 ? (
          <div className="pick-empty">{products.length ? 'No products match.' : emptyText}</div>
        ) : (
          list.map((p) => (
            <button key={p.id} type="button" className="pick-item" onClick={() => pick(p)}>
              <span className="grow">
                <span className="cell-strong">{p.name}</span>
                <span className="cell-sub-muted"> · {p.categoryName}</span>
              </span>
              <span className={`cell-sub-muted${p.status === 'out' ? ' text-danger' : p.status === 'low' ? ' text-warning' : ''}`}>{stockLine(p)}</span>
              <Icon name="plus" size={16} />
            </button>
          ))
        )}
      </div>
    </div>
  )
}
