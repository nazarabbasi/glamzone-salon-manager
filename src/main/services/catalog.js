/**
 * Service catalogue: categories and services.
 *
 * Prices are financial data. Functions that return services take `withPrices`;
 * routes pass true only for users holding the finance.view permission.
 * Services are deactivated rather than deleted, so past visits stay intact.
 */
import { conflict, notFound, validationError } from '../lib/errors.js'
import { fields, text, id as validId, bool } from '../lib/validate.js'
import { parseMoney } from '../lib/decimal.js'
import { audit } from './audit.js'
import { diff, setServiceStaff } from './staff.js'

const nowIso = () => new Date().toISOString()

// ---------------------------------------------------------------- categories

export function listCategories(db, { includeInactive = false } = {}) {
  return db
    .prepare(
      `SELECT c.id, c.name, c.is_active,
              (SELECT COUNT(*) FROM services s WHERE s.category_id = c.id AND s.is_active = 1) AS active_services
         FROM service_categories c
        WHERE (? = 1 OR c.is_active = 1)
        ORDER BY c.name COLLATE NOCASE`
    )
    .all(includeInactive ? 1 : 0)
    .map((r) => ({ id: r.id, name: r.name, isActive: r.is_active === 1, activeServices: r.active_services }))
}

export function createCategory(db, actor, payload) {
  const p = fields(payload, ['name'])
  const name = text(p.name, { label: 'Category name', max: 80 })
  if (db.prepare('SELECT 1 FROM service_categories WHERE name = ?').get(name)) {
    throw conflict('A category with that name already exists.')
  }
  const id = db.transaction(() => {
    const newId = db.prepare('INSERT INTO service_categories (name) VALUES (?)').run(name).lastInsertRowid
    audit(db, actor, 'service_category.create', { entityType: 'service_category', entityId: newId, details: { name } })
    return newId
  })()
  return listCategories(db, { includeInactive: true }).find((c) => c.id === id)
}

export function updateCategory(db, actor, payload) {
  const p = fields(payload, ['id', 'name', 'isActive'])
  const catId = validId(p.id, { label: 'Category' })
  const name = text(p.name, { label: 'Category name', max: 80 })
  const isActive = bool(p.isActive, { label: 'Active' })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM service_categories WHERE id = ?').get(catId)
    if (!before) throw notFound('Category not found.')
    if (db.prepare('SELECT 1 FROM service_categories WHERE name = ? AND id <> ?').get(name, catId)) {
      throw conflict('A category with that name already exists.')
    }
    db.prepare('UPDATE service_categories SET name = ?, is_active = ?, updated_at = ? WHERE id = ?').run(
      name, isActive ? 1 : 0, nowIso(), catId
    )
    audit(db, actor, 'service_category.update', {
      entityType: 'service_category',
      entityId: catId,
      details: diff({ name: before.name, isActive: before.is_active === 1 }, { name, isActive })
    })
  })()
  return listCategories(db, { includeInactive: true }).find((c) => c.id === catId)
}

// ---------------------------------------------------------------- services

function toService(r, withPrices) {
  const s = {
    id: r.id,
    name: r.name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    durationMinutes: r.duration_minutes,
    description: r.description,
    isActive: r.is_active === 1 && r.category_active === 1
  }
  if (withPrices) s.priceMinor = r.price_minor
  return s
}

/**
 * Service price list (owner decision 2026-11-23): every active service in an active category with its
 * current price, for answering customers at the front desk. Read-only, for Super Admin AND Admin.
 * The price is services.price_minor — exactly the value createVisit bills — so the list can never
 * disagree with a bill. Nothing else about money is included.
 * @returns {Array<{ id: number, name: string, categoryId: number, categoryName: string, durationMinutes: number|null, priceMinor: number }>}
 */
export function servicePriceList(db) {
  return db
    .prepare(
      `SELECT s.id, s.name, s.category_id, c.name AS category_name, s.duration_minutes, s.price_minor
         FROM services s JOIN service_categories c ON c.id = s.category_id
        WHERE s.is_active = 1 AND c.is_active = 1
        ORDER BY c.name COLLATE NOCASE, s.name COLLATE NOCASE`
    )
    .all()
    .map((r) => ({ id: r.id, name: r.name, categoryId: r.category_id, categoryName: r.category_name, durationMinutes: r.duration_minutes, priceMinor: r.price_minor }))
}

/**
 * @param {{ withPrices: boolean, includeInactive?: boolean }} opts
 */
export function listServices(db, { withPrices, includeInactive = false }) {
  return db
    .prepare(
      `SELECT s.*, c.name AS category_name, c.is_active AS category_active
         FROM services s JOIN service_categories c ON c.id = s.category_id
        WHERE (? = 1 OR (s.is_active = 1 AND c.is_active = 1))
        ORDER BY c.name COLLATE NOCASE, s.name COLLATE NOCASE`
    )
    .all(includeInactive ? 1 : 0)
    .map((r) => toService(r, withPrices))
}

function readServiceInput(db, p) {
  const s = {
    name: text(p.name, { label: 'Service name', max: 120 }),
    categoryId: validId(p.categoryId, { label: 'Category' }),
    priceMinor: parseMoney(p.price, { label: 'Price' }),
    durationMinutes: null,
    description: text(p.description, { label: 'Description', max: 1000, optional: true })
  }
  if (p.durationMinutes !== undefined && p.durationMinutes !== null && p.durationMinutes !== '') {
    const d = Number(p.durationMinutes)
    if (!Number.isInteger(d) || d < 1 || d > 1440) throw validationError('Duration must be between 1 and 1440 minutes.')
    s.durationMinutes = d
  }
  if (!db.prepare('SELECT 1 FROM service_categories WHERE id = ?').get(s.categoryId)) {
    throw validationError('Selected category does not exist.')
  }
  return s
}

const SERVICE_FIELDS = ['name', 'categoryId', 'price', 'durationMinutes', 'description', 'staffIds']

/**
 * `staffIds` (optional): the employees who perform this service — the same assignments as on the
 * employee profiles (staff_services). Omitted = assignments unchanged.
 */
export function createService(db, actor, payload) {
  const p = fields(payload, SERVICE_FIELDS)
  const s = readServiceInput(db, p)
  const id = db.transaction(() => {
    if (db.prepare('SELECT 1 FROM services WHERE category_id = ? AND name = ?').get(s.categoryId, s.name)) {
      throw conflict('This category already has a service with that name.')
    }
    const newId = db
      .prepare(
        'INSERT INTO services (category_id, name, price_minor, duration_minutes, description) VALUES (?, ?, ?, ?, ?)'
      )
      .run(s.categoryId, s.name, s.priceMinor, s.durationMinutes, s.description).lastInsertRowid
    const details = { ...s }
    if (p.staffIds !== undefined) {
      const staff = setServiceStaff(db, newId, p.staffIds)
      if (staff.added.length) details.employees = staff.added
    }
    audit(db, actor, 'service.create', { entityType: 'service', entityId: newId, details })
    return newId
  })()
  return listServices(db, { withPrices: true, includeInactive: true }).find((x) => x.id === id)
}

export function updateService(db, actor, payload) {
  const p = fields(payload, ['id', 'isActive', ...SERVICE_FIELDS])
  const serviceId = validId(p.id, { label: 'Service' })
  const s = readServiceInput(db, p)
  const isActive = bool(p.isActive, { label: 'Active' })
  db.transaction(() => {
    const before = db.prepare('SELECT * FROM services WHERE id = ?').get(serviceId)
    if (!before) throw notFound('Service not found.')
    if (db.prepare('SELECT 1 FROM services WHERE category_id = ? AND name = ? AND id <> ?').get(s.categoryId, s.name, serviceId)) {
      throw conflict('This category already has a service with that name.')
    }
    db.prepare(
      `UPDATE services SET category_id = ?, name = ?, price_minor = ?, duration_minutes = ?, description = ?,
              is_active = ?, updated_at = ? WHERE id = ?`
    ).run(s.categoryId, s.name, s.priceMinor, s.durationMinutes, s.description, isActive ? 1 : 0, nowIso(), serviceId)
    const staff = p.staffIds === undefined ? { added: [], removed: [] } : setServiceStaff(db, serviceId, p.staffIds)
    const details = diff(
      {
        name: before.name,
        categoryId: before.category_id,
        priceMinor: before.price_minor,
        durationMinutes: before.duration_minutes,
        description: before.description,
        isActive: before.is_active === 1
      },
      { ...s, isActive }
    )
    if (staff.added.length) details.employeesAdded = staff.added
    if (staff.removed.length) details.employeesRemoved = staff.removed
    audit(db, actor, 'service.update', { entityType: 'service', entityId: serviceId, details })
  })()
  return listServices(db, { withPrices: true, includeInactive: true }).find((x) => x.id === serviceId)
}
