/**
 * Migration 011 — employee profiles, job roles, service assignments and encrypted CNIC.
 *
 *  - job_roles: managed by the Super Admin. Existing free-text designations become job roles
 *    (one per distinct name) and each employee is linked to theirs. The old `designation`
 *    column is kept, untouched, for history.
 *  - staff gains: job role, email, residential address, joining date, emergency contact
 *    (name, phone, relationship), notes, and the CNIC fields:
 *      cnic_cipher  AES-256-GCM ciphertext (never the number itself)
 *      cnic_lookup  keyed fingerprint (HMAC-SHA256) so duplicates are refused without
 *                   storing the number in readable form — unique
 *      cnic_last4   the last four digits, for the masked form shown to the Super Admin
 *    The three are always all set or all empty. See src/main/security/cnic.js.
 *  - staff_services: which services each employee performs. Owner decision C3: every existing
 *    active employee starts assigned to every currently active service; the Super Admin narrows
 *    this afterwards. Historical visits are not touched.
 *  - The CNIC encryption key is NOT created here: it needs the owner's recovery key, so it is
 *    created when the owner sets up Glamzone or creates a new recovery key.
 */

function up(db) {
  db.exec(/* sql */ `
    CREATE TABLE job_roles (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 80),
      is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    ALTER TABLE staff ADD COLUMN job_role_id INTEGER REFERENCES job_roles(id) ON DELETE RESTRICT;
    ALTER TABLE staff ADD COLUMN email TEXT CHECK (email IS NULL OR length(email) <= 120);
    ALTER TABLE staff ADD COLUMN address TEXT CHECK (address IS NULL OR length(address) <= 300);
    ALTER TABLE staff ADD COLUMN joining_date TEXT
      CHECK (joining_date IS NULL OR joining_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]');
    ALTER TABLE staff ADD COLUMN emergency_name TEXT CHECK (emergency_name IS NULL OR length(emergency_name) <= 120);
    ALTER TABLE staff ADD COLUMN emergency_phone TEXT CHECK (emergency_phone IS NULL OR length(emergency_phone) <= 30);
    ALTER TABLE staff ADD COLUMN emergency_relationship TEXT
      CHECK (emergency_relationship IS NULL OR length(emergency_relationship) <= 60);
    ALTER TABLE staff ADD COLUMN notes TEXT CHECK (notes IS NULL OR length(notes) <= 1000);
    ALTER TABLE staff ADD COLUMN cnic_cipher TEXT;
    ALTER TABLE staff ADD COLUMN cnic_lookup TEXT;
    ALTER TABLE staff ADD COLUMN cnic_last4 TEXT
      CHECK (cnic_last4 IS NULL OR (length(cnic_last4) = 4 AND cnic_last4 GLOB '[0-9][0-9][0-9][0-9]'));

    CREATE UNIQUE INDEX idx_staff_cnic_lookup ON staff(cnic_lookup) WHERE cnic_lookup IS NOT NULL;
    CREATE INDEX idx_staff_job_role ON staff(job_role_id);

    -- The CNIC fields are always complete or all empty.
    CREATE TRIGGER trg_staff_cnic_complete_ins BEFORE INSERT ON staff
    WHEN NOT ((NEW.cnic_cipher IS NULL AND NEW.cnic_lookup IS NULL AND NEW.cnic_last4 IS NULL)
           OR (NEW.cnic_cipher IS NOT NULL AND NEW.cnic_lookup IS NOT NULL AND NEW.cnic_last4 IS NOT NULL))
    BEGIN SELECT RAISE(ABORT, 'CNIC fields must be complete'); END;
    CREATE TRIGGER trg_staff_cnic_complete_upd BEFORE UPDATE OF cnic_cipher, cnic_lookup, cnic_last4 ON staff
    WHEN NOT ((NEW.cnic_cipher IS NULL AND NEW.cnic_lookup IS NULL AND NEW.cnic_last4 IS NULL)
           OR (NEW.cnic_cipher IS NOT NULL AND NEW.cnic_lookup IS NOT NULL AND NEW.cnic_last4 IS NOT NULL))
    BEGIN SELECT RAISE(ABORT, 'CNIC fields must be complete'); END;

    -- Employees added from now on always have a CNIC and a job role (owner decision C2).
    CREATE TRIGGER trg_staff_new_requires_cnic BEFORE INSERT ON staff
    WHEN NEW.cnic_cipher IS NULL OR NEW.job_role_id IS NULL
    BEGIN SELECT RAISE(ABORT, 'A new employee needs a CNIC and a job role'); END;

    CREATE TABLE staff_services (
      staff_id    INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
      service_id  INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      PRIMARY KEY (staff_id, service_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_staff_services_service ON staff_services(service_id, staff_id);
  `)

  // Existing designations become job roles (first spelling wins; names compare without case).
  const designations = db
    .prepare("SELECT DISTINCT trim(designation) AS name FROM staff WHERE designation IS NOT NULL AND trim(designation) <> '' ORDER BY id")
    .all()
  const addRole = db.prepare('INSERT OR IGNORE INTO job_roles (name) VALUES (?)')
  for (const { name } of designations) addRole.run(name.slice(0, 80))
  db.exec(`
    UPDATE staff SET job_role_id = (SELECT r.id FROM job_roles r WHERE r.name = trim(staff.designation) COLLATE NOCASE)
     WHERE designation IS NOT NULL AND trim(designation) <> '';
  `)

  // Owner decision C3: existing active employees x currently active services.
  db.exec(`
    INSERT INTO staff_services (staff_id, service_id)
    SELECT st.id, sv.id
      FROM staff st
      CROSS JOIN services sv
      JOIN service_categories c ON c.id = sv.category_id
     WHERE st.is_active = 1 AND sv.is_active = 1 AND c.is_active = 1;
  `)
}

export default { id: 11, name: 'staff_profiles_cnic', up }
