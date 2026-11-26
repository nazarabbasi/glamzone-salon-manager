/**
 * Product catalogue (definitions only — quantities change only through stock.js).
 *
 * Financial fields (retail price, unit cost, stock value) are included only when
 * `withFinancials` is true (users with finance.view).
 */
import { conflict, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, bool, oneOf } from '../lib/validate.js'
import { parseMoney, parseQuantity, lineTotal } from '../lib/decimal.js'
import { escapeLike } from '../lib/normalize.js'
import { audit } from './audit.js'
import { diff } from './staff.js'
import { stockValuation, uncostedReceiptLines } from './costing.js'
import { TRACKING_TYPES, usageCounts, unitPlural } from './stock.js'

const nowIso = () => new Date().toISOString()

/** Unit suggestions per tracking type. */
export const UNIT_SUGGESTIONS = {
  container: ['bottle', 'tube', 'jar', 'can', 'tub', 'sachet'],
  pieces: ['piece', 'pair', 'pack', 'box', 'roll', 'set'],
  measured: ['ml', 'litre', 'g', 'kg']
}
const CONTAINER_WORDS = /hair|shampoo|condition|colou?r|dye|developer|gel|serum|oil|cream|lotion|spray|mask|toner|bleach|keratin|cleanser|wash/i
const PIECE_WORDS = /glove|towel|dispos|cotton|foil|tissue|cap|apron|sheet|strip|razor|blade|brush|comb|nail file/i

// ---------------------------------------------------------------- categories

export function listProductCategories(db, { includeInactive = false } = {}) {
  return db
    .prepare(
      `SELECT c.id, c.name, c.is_active,
              (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL AND p.is_active = 1) AS active_products
         FROM product_categories c WHERE (? = 1 OR c.is_active = 1) ORDER BY c.name COLLATE NOCASE`
    )
    .all(includeInactive ? 1 : 0)
    .map((r) => ({ id: r.id, name: r.name, isActive: r.is_active === 1, activeProducts: r.active_products }))
}

export function createProductCategory(db, actor, payload) {
  const p = fields(payload, ['name'])
  const name = text(p.name, { label: 'Category name', max: 80 })
  if (db.prepare('SELECT 1 FROM product_categories WHERE name = ?').get(name)) throw conflict('A category with that name already exists.')
  const id = db.transaction(() => {
    const newId = db.prepare('INSERT INTO product_categories (name) VALUES (?)').run(name).lastInsertRowid
    audit(db, actor, 'product_category.create', { entityType: 'product_category', entityId: newId, details: { name } })
    return newId
  })()
  return listProductCategories(db, { includeInactive: true }).find((c) => c.id === id)
}

export function updateProductCategory(db, actor, payload) {
  const p = fields(payload, ['id', 'name', 'isActive'])
  const catId = validId(p.id, { label: 'Category' })
  const name = text(p.name, { label: 'Category name', max: 80 })
  const isActive = bool(p.isActive, { label: 'Active' })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM product_categories WHERE id = ?').get(catId)
    if (!before) throw notFound('Category not found.')
    if (db.prepare('SELECT 1 FROM product_categories WHERE name = ? AND id <> ?').get(name, catId)) {
      throw conflict('A category with that name already exists.')
    }
    db.prepare('UPDATE product_categories SET name = ?, is_active = ?, updated_at = ? WHERE id = ?').run(name, isActive ? 1 : 0, nowIso(), catId)
    audit(db, actor, 'product_category.update', {
      entityType: 'product_category',
      entityId: catId,
      details: diff({ name: before.name, isActive: before.is_active === 1 }, { name, isActive })
    })
  })()
  return listProductCategories(db, { includeInactive: true }).find((c) => c.id === catId)
}

// ---------------------------------------------------------------- products

const STATUS_SQL = `CASE
  WHEN p.is_active = 0 OR c.is_active = 0 THEN 'inactive'
  WHEN p.stock_qty_milli = 0 THEN 'out'
  WHEN p.min_stock_milli > 0 AND p.stock_qty_milli <= p.min_stock_milli THEN 'low'
  ELSE 'ok' END`

const PRODUCT_SELECT = `
  SELECT p.*, c.name AS category_name, ${STATUS_SQL} AS status
    FROM products p JOIN product_categories c ON c.id = p.category_id`

/**
 * @param valuation  WAC valuation map from costing.stockValuation (financial users only)
 * @param usage      usage counts from stock.usageCounts (quantities)
 */
export function toProduct(r, withFinancials, valuation = null, usage = null) {
  const prod = {
    id: r.id,
    name: r.name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    sku: r.sku,
    barcode: r.barcode,
    trackingType: r.tracking_type,
    unit: r.unit,
    stockMilli: r.stock_qty_milli, // total usable = Available + In Use
    inUseMilli: r.in_use_milli,
    availableMilli: r.stock_qty_milli - r.in_use_milli,
    // Emptied (containers) or used up (pieces / measured): history, not stock. Quantities only.
    usedMonthMilli: usage?.get(r.id)?.monthMilli ?? 0,
    usedAllTimeMilli: usage?.get(r.id)?.allTimeMilli ?? 0,
    minStockMilli: r.min_stock_milli,
    isRetail: r.is_retail === 1,
    isActive: r.status !== 'inactive',
    status: r.status,
    updatedAt: r.updated_at
  }
  if (withFinancials) {
    prod.retailPriceMinor = r.retail_price_minor
    prod.defaultCostMinor = r.default_cost_minor
    // Estimate only (qty x latest unit cost) — never used for profit or cost of goods sold.
    prod.estimatedValueMinor = r.default_cost_minor === null ? null : lineTotal(r.default_cost_minor, r.stock_qty_milli)
    // Stock value at weighted average cost (the accounting value).
    const st = valuation?.byProduct.get(r.id)
    prod.stockValueMinor = st ? st.value : 0
    prod.avgUnitCostMinor = st && st.qty > 0 ? Math.round((st.value * 1000) / st.qty) : null
    prod.valueProvisional = !!(st && st.provisional && st.qty > 0)
  }
  return prod
}

/**
 * @param {{ query?, categoryId?, status?: 'all'|'attention'|'low'|'out'|'inactive', retailOnly? }} payload
 */
export function listProducts(db, payload, { withFinancials }) {
  const p = fields(payload, ['query', 'categoryId', 'status', 'retailOnly'])
  const where = ['p.deleted_at IS NULL']
  const params = []
  const q = typeof p.query === 'string' ? p.query.trim().slice(0, 100) : ''
  if (q) {
    where.push(`(p.name LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.barcode LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')`)
    const like = `%${escapeLike(q)}%`
    params.push(like, like, like, like)
  }
  const categoryId = validId(p.categoryId, { label: 'Category', optional: true })
  if (categoryId) {
    where.push('p.category_id = ?')
    params.push(categoryId)
  }
  const status = p.status ?? 'active'
  const statusFilter = {
    all: null,
    active: `${STATUS_SQL} <> 'inactive'`,
    attention: `${STATUS_SQL} IN ('low', 'out')`,
    low: `${STATUS_SQL} = 'low'`,
    out: `${STATUS_SQL} = 'out'`,
    inactive: `${STATUS_SQL} = 'inactive'`
  }
  if (!(status in statusFilter)) throw validationError('Invalid status filter.')
  if (statusFilter[status]) where.push(statusFilter[status])
  if (p.retailOnly === true) where.push('p.is_retail = 1 AND p.retail_price_minor IS NOT NULL')
  const valuation = withFinancials ? stockValuation(db) : null
  const usage = usageCounts(db)

  return db
    .prepare(`${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.name COLLATE NOCASE LIMIT 1000`)
    .all(...params)
    .map((r) => toProduct(r, withFinancials, valuation, usage))
}

export function getProduct(db, productId, { withFinancials }) {
  const r = db.prepare(`${PRODUCT_SELECT} WHERE p.id = ? AND p.deleted_at IS NULL`).get(productId)
  if (!r) throw notFound('Product not found.')
  return toProduct(r, withFinancials, withFinancials ? stockValuation(db) : null, usageCounts(db, productId))
}

/**
 * Find a product by an exact barcode or SKU (what a scanner — or a person — types).
 * Always available, whether or not automatic scanning is enabled.
 * @returns product view, or null when no product has that code
 */
export function lookupCode(db, payload, { withFinancials }) {
  const p = fields(payload, ['code'])
  const code = typeof p.code === 'string' ? p.code.trim() : ''
  if (!code || code.length > 64) throw validationError('Enter or scan a barcode.')
  const r = db
    .prepare(`${PRODUCT_SELECT} WHERE p.deleted_at IS NULL AND (p.barcode = ? OR p.sku = ?) ORDER BY (p.barcode = ?) DESC LIMIT 1`)
    .get(code, code, code)
  return r ? toProduct(r, withFinancials, withFinancials ? stockValuation(db) : null, usageCounts(db, r.id)) : null
}

/**
 * Suggested tracking type and unit for a new product in a category: copied from the last
 * product created there, otherwise guessed from the category name. Only a suggestion.
 */
export function suggestTracking(db, payload) {
  const p = fields(payload, ['categoryId'])
  const categoryId = validId(p.categoryId, { label: 'Category' })
  const last = db
    .prepare('SELECT tracking_type, unit FROM products WHERE category_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1')
    .get(categoryId)
  if (last) return { trackingType: last.tracking_type, unit: last.unit, source: 'category' }
  const cat = db.prepare('SELECT name FROM product_categories WHERE id = ?').get(categoryId)
  if (!cat) throw notFound('Category not found.')
  if (PIECE_WORDS.test(cat.name)) return { trackingType: 'pieces', unit: 'piece', source: 'name' }
  if (CONTAINER_WORDS.test(cat.name)) return { trackingType: 'container', unit: 'bottle', source: 'name' }
  return { trackingType: 'pieces', unit: 'piece', source: 'default' }
}

/** Counters for the sidebar badge and dashboard. */
export function inventorySummary(db, { withFinancials }) {
  const rows = db.prepare(`SELECT ${STATUS_SQL} AS status, COUNT(*) AS n FROM products p JOIN product_categories c ON c.id = p.category_id WHERE p.deleted_at IS NULL GROUP BY 1`).all()
  const count = (s) => rows.find((r) => r.status === s)?.n ?? 0
  const s = { activeProducts: count('ok') + count('low') + count('out'), lowCount: count('low'), outCount: count('out') }
  if (withFinancials) {
    const v = stockValuation(db)
    s.stockValueMinor = v.totalMinor // weighted average cost
    s.valueProvisional = v.provisional
    s.uncostedReceiptLines = uncostedReceiptLines(db)
  }
  return s
}

function readProductInput(db, p) {
  const prod = {
    name: text(p.name, { label: 'Product name', max: 120 }),
    categoryId: validId(p.categoryId, { label: 'Category' }),
    sku: text(p.sku, { label: 'SKU', max: 60, optional: true }),
    barcode: text(p.barcode, { label: 'Barcode', max: 64, optional: true, pattern: /^[\x21-\x7E]+$/, patternMessage: 'Barcode can contain letters, numbers and symbols, but no spaces.' }),
    trackingType: p.trackingType === undefined ? 'pieces' : oneOf(p.trackingType, TRACKING_TYPES, { label: 'Tracking type' }),
    unit: text(p.unit, { label: 'Unit', max: 20 }),
    minStockMilli: p.minStock === undefined || p.minStock === null || p.minStock === '' ? 0 : parseQuantity(p.minStock, { label: 'Minimum stock' }),
    isRetail: p.isRetail === undefined ? false : bool(p.isRetail, { label: 'Sold to customers' }),
    retailPriceMinor: null,
    defaultCostMinor: p.defaultCost === undefined || p.defaultCost === null || p.defaultCost === '' ? null : parseMoney(p.defaultCost, { label: 'Unit cost' })
  }
  if (prod.isRetail) {
    if (p.retailPrice === undefined || p.retailPrice === null || p.retailPrice === '') {
      throw validationError('Enter a sale price for products sold to customers.')
    }
    prod.retailPriceMinor = parseMoney(p.retailPrice, { label: 'Sale price' })
  }
  if (prod.trackingType !== 'measured' && prod.minStockMilli % 1000 !== 0) {
    throw validationError(`Minimum stock must be a whole number of ${unitPlural(prod.unit)}.`)
  }
  if (!db.prepare('SELECT 1 FROM product_categories WHERE id = ?').get(prod.categoryId)) {
    throw validationError('Selected category does not exist.')
  }
  return prod
}

const PRODUCT_FIELDS = ['name', 'categoryId', 'sku', 'barcode', 'trackingType', 'unit', 'minStock', 'isRetail', 'retailPrice', 'defaultCost']

function assertUnique(db, prod, exceptId = null) {
  if (db.prepare('SELECT 1 FROM products WHERE name = ? AND deleted_at IS NULL AND id IS NOT ?').get(prod.name, exceptId)) {
    throw conflict('A product with that name already exists.')
  }
  // A code identifies exactly one product, whether it is stored as a barcode or a SKU.
  const used = (code) => db.prepare('SELECT name FROM products WHERE (sku = ? OR barcode = ?) AND deleted_at IS NULL AND id IS NOT ?').get(code, code, exceptId)
  if (prod.sku && prod.barcode && prod.sku.toLowerCase() === prod.barcode.toLowerCase()) {
    throw validationError('The SKU and the barcode must be different. Leave the SKU empty if the barcode is enough.')
  }
  let other
  if (prod.barcode && (other = used(prod.barcode))) throw conflict(`This barcode is already registered to ${other.name}.`)
  if (prod.sku && (other = used(prod.sku))) throw conflict(`This SKU is already used by ${other.name}.`)
}

export function createProduct(db, actor, payload) {
  const prod = readProductInput(db, fields(payload, PRODUCT_FIELDS))
  const id = db.transaction(() => {
    assertUnique(db, prod)
    const newId = db
      .prepare(
        `INSERT INTO products (category_id, name, sku, barcode, tracking_type, unit, min_stock_milli, is_retail, retail_price_minor, default_cost_minor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(prod.categoryId, prod.name, prod.sku, prod.barcode, prod.trackingType, prod.unit, prod.minStockMilli, prod.isRetail ? 1 : 0, prod.retailPriceMinor, prod.defaultCostMinor)
      .lastInsertRowid
    audit(db, actor, 'product.create', { entityType: 'product', entityId: newId, details: prod })
    return newId
  })()
  return getProduct(db, id, { withFinancials: true })
}

export function updateProduct(db, actor, payload) {
  const p = fields(payload, ['id', 'isActive', ...PRODUCT_FIELDS])
  const productId = validId(p.id, { label: 'Product' })
  // Editing without a tracking type keeps the current one (never silently becomes 'pieces').
  const current = db.prepare('SELECT tracking_type FROM products WHERE id = ?').get(productId)
  const prod = readProductInput(db, p.trackingType === undefined && current ? { ...p, trackingType: current.tracking_type } : p)
  const isActive = bool(p.isActive, { label: 'Active' })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(productId)
    if (!before) throw notFound('Product not found.')
    assertUnique(db, prod, productId)
    if (prod.trackingType !== before.tracking_type) {
      if (before.tracking_type === 'container' && before.in_use_milli !== 0) {
        throw conflict(`${before.name} has stock In Use. Mark it as empty (or adjust it) before changing the tracking type.`)
      }
      if (prod.trackingType !== 'measured' && before.stock_qty_milli % 1000 !== 0) {
        throw conflict(`${before.name} has a part-unit quantity in stock. Correct it to a whole number before changing the tracking type.`)
      }
    }
    db.prepare(
      `UPDATE products SET category_id = ?, name = ?, sku = ?, barcode = ?, tracking_type = ?, unit = ?, min_stock_milli = ?, is_retail = ?,
              retail_price_minor = ?, default_cost_minor = ?, is_active = ?, updated_at = ? WHERE id = ?`
    ).run(
      prod.categoryId, prod.name, prod.sku, prod.barcode, prod.trackingType, prod.unit, prod.minStockMilli, prod.isRetail ? 1 : 0,
      prod.retailPriceMinor, prod.defaultCostMinor, isActive ? 1 : 0, nowIso(), productId
    )
    audit(db, actor, 'product.update', {
      entityType: 'product',
      entityId: productId,
      details: diff(
        {
          name: before.name, categoryId: before.category_id, sku: before.sku, barcode: before.barcode, trackingType: before.tracking_type, unit: before.unit,
          minStockMilli: before.min_stock_milli, isRetail: before.is_retail === 1, retailPriceMinor: before.retail_price_minor,
          defaultCostMinor: before.default_cost_minor, isActive: before.is_active === 1
        },
        { ...prod, isActive }
      )
    })
  })()
  return getProduct(db, productId, { withFinancials: true })
}

/** Soft delete (Super Admin). Requires zero stock; never removes stock automatically. History is kept. */
export function deleteProduct(db, actor, payload) {
  const p = fields(payload, ['id', 'reason'])
  const productId = validId(p.id, { label: 'Product' })
  const reason = text(p.reason, { label: 'Reason', max: 300 })
  db.transaction(() => {
    const prod = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(productId)
    if (!prod) throw notFound('Product not found.')
    if (prod.stock_qty_milli !== 0) {
      throw conflict('This product still has stock. Reduce it to zero with a stock adjustment (with a reason) before deleting.')
    }
    const now = nowIso()
    db.prepare('UPDATE products SET deleted_at = ?, deleted_by = ?, is_active = 0, updated_at = ? WHERE id = ?').run(now, actor.id, now, productId)
    audit(db, actor, 'product.delete', { entityType: 'product', entityId: productId, details: { reason, name: prod.name, sku: prod.sku } })
  })()
  return true
}
