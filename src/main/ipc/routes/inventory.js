/**
 * Phase 5 routes: product catalogue, stock receiving/adjustments/history, receipts & costs,
 * retail sales.
 *
 * Financial data (prices, costs, valuation, sale totals) is returned only to users with
 * finance.view — with ONE narrowly scoped exception: `sales:create` returns
 * `checkout.amountDueMinor` (the final payable amount of the sale just created) so staff
 * can collect payment. It is never returned by any other route, and cannot be re-fetched.
 */
import { fields, id as validId } from '../../lib/validate.js'
import { hasPermission, P } from '../../security/permissions.js'
import { PUBLIC } from '../router.js'
import { forbidden } from '../../lib/errors.js'
import {
  listProductCategories,
  createProductCategory,
  updateProductCategory,
  listProducts,
  getProduct,
  inventorySummary,
  createProduct,
  updateProduct,
  deleteProduct,
  lookupCode,
  suggestTracking,
  UNIT_SUGGESTIONS
} from '../../services/inventory.js'
import {
  receiveStock,
  adjustStock,
  useStock,
  listMovements,
  movementUsers,
  supplierSuggestions,
  listReceipts,
  setReceiptCosts,
  REASON_CODES,
  TRACKING_TYPES
} from '../../services/stock.js'
import { getSetting } from '../../services/settings.js'
import { createSale, getSale, listSales, voidSale, saleTotal } from '../../services/sales.js'

const money = (user) => hasPermission(user.role, P.FINANCE_VIEW)

export function registerInventoryRoutes(router) {
  // ---------------------------------------------------------------- reference data
  router.register('inventory:meta', { access: P.INVENTORY_VIEW }, (_p, { db }) => ({
    units: UNIT_SUGGESTIONS,
    trackingTypes: TRACKING_TYPES,
    reasonCodes: Object.entries(REASON_CODES).map(([code, label]) => ({ code, label })),
    barcodeScannerEnabled: getSetting(db, 'barcode_scanner_enabled', false) === true
  }))

  // ---------------------------------------------------------------- categories
  router.register('inventory:listCategories', { access: P.INVENTORY_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['includeInactive'])
    return listProductCategories(db, { includeInactive: hasPermission(user.role, P.PRODUCTS_MANAGE) && p.includeInactive === true })
  })
  router.register('inventory:createCategory', { access: P.PRODUCTS_MANAGE }, (p, { db, user }) => createProductCategory(db, user, p))
  router.register('inventory:updateCategory', { access: P.PRODUCTS_MANAGE }, (p, { db, user }) => updateProductCategory(db, user, p))

  // ---------------------------------------------------------------- products
  router.register('inventory:listProducts', { access: P.INVENTORY_VIEW }, (p, { db, user }) =>
    listProducts(db, p, { withFinancials: money(user) })
  )
  router.register('inventory:getProduct', { access: P.INVENTORY_VIEW }, (payload, { db, user }) => {
    const p = fields(payload, ['id'])
    return getProduct(db, validId(p.id, { label: 'Product' }), { withFinancials: money(user) })
  })
  router.register('inventory:summary', { access: P.INVENTORY_VIEW, touch: false }, (_p, { db, user }) =>
    inventorySummary(db, { withFinancials: money(user) })
  )
  // Exact barcode / SKU match. Always available — manual barcode entry works even when
  // automatic scanner detection is switched off. Same non-financial view as the product list.
  router.register('inventory:lookupCode', { access: P.INVENTORY_VIEW }, (p, { db, user }) => lookupCode(db, p, { withFinancials: money(user) }))
  // ---------------------------------------------------------------- global barcode scanner
  // Public so a scan on the sign-in screen can still identify the product. These return only the
  // product's name, codes, type and stock QUANTITIES — never prices or costs — and change nothing.
  // Every inventory change from the scan pop-up goes through stock:use, which needs a signed-in
  // user holding inventory.use (checked by the router like any other request).
  router.register('scan:status', { access: PUBLIC, touch: false }, (payload, { db, user }) => {
    fields(payload, [])
    return {
      enabled: getSetting(db, 'barcode_scanner_enabled', false) === true,
      signedIn: !!user,
      canUse: !!user && hasPermission(user.role, P.INVENTORY_USE)
    }
  })
  router.register('scan:identify', { access: PUBLIC }, (payload, { db, user }) => {
    if (!user && getSetting(db, 'barcode_scanner_enabled', false) !== true) {
      throw forbidden('The barcode scanner is switched off. The owner can switch it on in Settings.')
    }
    const prod = lookupCode(db, payload, { withFinancials: false })
    const canUse = !!user && hasPermission(user.role, P.INVENTORY_USE) && user.must_change_password !== 1
    if (!prod) return { found: false, signedIn: !!user, canUse }
    const { id, name, categoryName, sku, barcode, trackingType, unit, stockMilli, inUseMilli, availableMilli, minStockMilli, isActive, status } = prod
    return {
      found: true,
      signedIn: !!user,
      canUse,
      product: { id, name, categoryName, sku, barcode, trackingType, unit, stockMilli, inUseMilli, availableMilli, minStockMilli, isActive, status }
    }
  })

  router.register('inventory:suggestTracking', { access: P.PRODUCTS_MANAGE }, (p, { db }) => suggestTracking(db, p))
  router.register('inventory:createProduct', { access: P.PRODUCTS_MANAGE }, (p, { db, user }) => createProduct(db, user, p))
  router.register('inventory:updateProduct', { access: P.PRODUCTS_MANAGE }, (p, { db, user }) => updateProduct(db, user, p))
  router.register('inventory:deleteProduct', { access: P.PRODUCTS_DELETE }, (p, { db, user }) => deleteProduct(db, user, p))

  // ---------------------------------------------------------------- stock
  // Admin may send quantities only; a `lineCost` from a user without finance.edit is rejected as an unexpected field.
  router.register('stock:receive', { access: P.INVENTORY_RECEIVE }, (p, { db, user }) => {
    const receiptId = receiveStock(db, user, p, { canEnterCost: hasPermission(user.role, P.FINANCE_EDIT) })
    return { receiptId }
  })
  router.register('stock:adjust', { access: P.INVENTORY_ADJUST }, (p, { db, user }) => adjustStock(db, user, p))
  router.register('stock:use', { access: P.INVENTORY_USE }, (p, { db, user }) => useStock(db, user, p))
  router.register('stock:movements', { access: P.INVENTORY_VIEW }, (p, { db }) => listMovements(db, p))
  router.register('stock:movementUsers', { access: P.INVENTORY_VIEW }, (_p, { db }) => movementUsers(db))
  router.register('stock:supplierSuggestions', { access: P.INVENTORY_RECEIVE }, (p, { db }) => supplierSuggestions(db, p))
  router.register('stock:listReceipts', { access: P.FINANCE_VIEW }, (p, { db }) => listReceipts(db, p))
  router.register('stock:setReceiptCosts', { access: P.FINANCE_EDIT }, (p, { db, user }) => setReceiptCosts(db, user, p))

  // ---------------------------------------------------------------- retail sales
  router.register('sales:create', { access: P.INVENTORY_SELL }, (p, { db, user }) => {
    const id = createSale(db, user, p)
    return {
      sale: getSale(db, id, { withFinancials: money(user) }),
      // Checkout exception: the payable amount of THIS transaction only, for collecting payment.
      checkout: { amountDueMinor: saleTotal(db, id) }
    }
  })
  router.register('sales:list', { access: P.INVENTORY_SELL }, (p, { db, user }) => listSales(db, p, { withFinancials: money(user) }))
  router.register('sales:get', { access: P.INVENTORY_SELL }, (payload, { db, user }) => {
    const p = fields(payload, ['id'])
    return getSale(db, validId(p.id, { label: 'Sale' }), { withFinancials: money(user) })
  })
  router.register('sales:void', { access: P.SALES_VOID }, (p, { db, user }) => voidSale(db, user, p))
}
