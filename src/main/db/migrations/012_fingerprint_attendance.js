/**
 * Migration 012 — fingerprint attendance (see docs/fingerprint-attendance.md).
 *
 *  - work_schedules / work_schedule_days: the salon-wide weekly schedule (staff_id NULL) and optional
 *    per-employee schedules, each effective from a date. A day can be a working day (start/end time)
 *    or a weekly off-day. No schedule is created here — the Super Admin sets it in Settings; until
 *    then nobody is marked late.
 *  - biometric_consents: an employee's consent recorded by the Super Admin BEFORE any enrolment.
 *    Withdrawing consent removes that employee's fingerprints. History is kept.
 *  - fingerprint_enrollments: who is enrolled with which finger. NEVER holds the template itself —
 *    only an opaque reference into the separate encrypted template store (outside the database and
 *    outside backups). At most 2 active fingers per employee. Removal keeps the row (history).
 *  - attendance_punches: append-only. One row per accepted fingerprint punch (duplicates within the
 *    duplicate window are not stored). work_date is the Pakistan working day the punch belongs to
 *    (day boundary from settings, default 04:00), fixed at the moment of the punch.
 *  - attendance_corrections: append-only. A Super Admin correction of an employee's check-in and/or
 *    check-out for one working day, with a mandatory reason. Punches are never changed; the latest
 *    correction for a day overrides what the punches say.
 *
 * Nothing here touches existing tables. No holiday, leave or payroll tables (owner decision A7).
 */
const FINGERS = `('right_thumb','right_index','right_middle','right_ring','right_little','left_thumb','left_index','left_middle','left_ring','left_little')`
const TIME = (col) => `(${col} IS NULL OR (length(${col}) = 5 AND ${col} GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(${col},1,2) < '24'))`
const DATE = (col) => `${col} GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'`
const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

export default {
  id: 12,
  name: 'fingerprint_attendance',
  up: /* sql */ `
    CREATE TABLE work_schedules (
      id              INTEGER PRIMARY KEY,
      staff_id        INTEGER REFERENCES staff(id) ON DELETE RESTRICT, -- NULL = salon-wide
      effective_from  TEXT NOT NULL CHECK (${DATE('effective_from')}),
      created_by      INTEGER REFERENCES users(id) ON DELETE RESTRICT,
      created_at      TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX idx_work_schedules_staff ON work_schedules(staff_id, effective_from);

    CREATE TABLE work_schedule_days (
      schedule_id  INTEGER NOT NULL REFERENCES work_schedules(id) ON DELETE RESTRICT,
      weekday      INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0 = Sunday … 6 = Saturday
      is_working   INTEGER NOT NULL CHECK (is_working IN (0, 1)),
      start_time   TEXT CHECK (${TIME('start_time')}),
      end_time     TEXT CHECK (${TIME('end_time')}),
      PRIMARY KEY (schedule_id, weekday),
      CHECK ((is_working = 1 AND start_time IS NOT NULL AND end_time IS NOT NULL) OR (is_working = 0 AND start_time IS NULL AND end_time IS NULL))
    ) WITHOUT ROWID;

    -- Schedules are history: never changed or deleted, a new one is added instead.
    CREATE TRIGGER trg_work_schedules_no_update BEFORE UPDATE ON work_schedules
    BEGIN SELECT RAISE(ABORT, 'Schedules cannot be changed; add a new schedule instead'); END;
    CREATE TRIGGER trg_work_schedules_no_delete BEFORE DELETE ON work_schedules
    BEGIN SELECT RAISE(ABORT, 'Schedules cannot be deleted'); END;
    CREATE TRIGGER trg_work_schedule_days_no_update BEFORE UPDATE ON work_schedule_days
    BEGIN SELECT RAISE(ABORT, 'Schedules cannot be changed; add a new schedule instead'); END;
    CREATE TRIGGER trg_work_schedule_days_no_delete BEFORE DELETE ON work_schedule_days
    BEGIN SELECT RAISE(ABORT, 'Schedules cannot be deleted'); END;

    CREATE TABLE biometric_consents (
      id               INTEGER PRIMARY KEY,
      staff_id         INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
      consent_version  INTEGER NOT NULL CHECK (consent_version >= 1),
      given_at         TEXT NOT NULL DEFAULT ${NOW},
      recorded_by      INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      withdrawn_at     TEXT,
      withdrawn_by     INTEGER REFERENCES users(id) ON DELETE RESTRICT,
      CHECK ((withdrawn_at IS NULL AND withdrawn_by IS NULL) OR (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL))
    );
    CREATE UNIQUE INDEX idx_consent_active ON biometric_consents(staff_id) WHERE withdrawn_at IS NULL;
    -- Only withdrawal may change a consent record, and only once.
    CREATE TRIGGER trg_consent_update BEFORE UPDATE ON biometric_consents
    WHEN OLD.withdrawn_at IS NOT NULL OR NEW.staff_id <> OLD.staff_id OR NEW.consent_version <> OLD.consent_version
      OR NEW.given_at <> OLD.given_at OR NEW.recorded_by <> OLD.recorded_by
    BEGIN SELECT RAISE(ABORT, 'A consent record can only be withdrawn, once'); END;
    CREATE TRIGGER trg_consent_no_delete BEFORE DELETE ON biometric_consents
    BEGIN SELECT RAISE(ABORT, 'Consent records cannot be deleted'); END;

    CREATE TABLE fingerprint_enrollments (
      id             INTEGER PRIMARY KEY,
      staff_id       INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
      finger         TEXT NOT NULL CHECK (finger IN ${FINGERS}),
      template_ref   TEXT NOT NULL UNIQUE CHECK (length(template_ref) BETWEEN 16 AND 64), -- opaque id in the template store
      consent_id     INTEGER NOT NULL REFERENCES biometric_consents(id) ON DELETE RESTRICT,
      impressions    INTEGER NOT NULL CHECK (impressions BETWEEN 1 AND 10),
      min_agreement  REAL NOT NULL, -- lowest score between the enrolment impressions
      test_score     REAL NOT NULL, -- the confirming test scan
      engine         TEXT NOT NULL, -- e.g. sourceafis-3.18.1-java
      dpi            INTEGER NOT NULL,
      enrolled_at    TEXT NOT NULL DEFAULT ${NOW},
      enrolled_by    INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      removed_at     TEXT,
      removed_by     INTEGER REFERENCES users(id) ON DELETE RESTRICT,
      remove_reason  TEXT CHECK (remove_reason IS NULL OR length(remove_reason) <= 200),
      CHECK ((removed_at IS NULL AND removed_by IS NULL) OR (removed_at IS NOT NULL AND removed_by IS NOT NULL))
    );
    CREATE UNIQUE INDEX idx_enrollment_active_finger ON fingerprint_enrollments(staff_id, finger) WHERE removed_at IS NULL;
    CREATE INDEX idx_enrollment_staff ON fingerprint_enrollments(staff_id);
    -- At most two enrolled fingers per employee.
    CREATE TRIGGER trg_enrollment_max_two BEFORE INSERT ON fingerprint_enrollments
    WHEN (SELECT COUNT(*) FROM fingerprint_enrollments WHERE staff_id = NEW.staff_id AND removed_at IS NULL) >= 2
    BEGIN SELECT RAISE(ABORT, 'An employee can have at most two enrolled fingers'); END;
    -- Enrolments are history: the only change allowed is removal, once.
    CREATE TRIGGER trg_enrollment_update BEFORE UPDATE ON fingerprint_enrollments
    WHEN OLD.removed_at IS NOT NULL OR NEW.staff_id <> OLD.staff_id OR NEW.finger <> OLD.finger
      OR NEW.template_ref <> OLD.template_ref OR NEW.enrolled_at <> OLD.enrolled_at OR NEW.enrolled_by <> OLD.enrolled_by
    BEGIN SELECT RAISE(ABORT, 'An enrolment can only be removed, once'); END;
    CREATE TRIGGER trg_enrollment_no_delete BEFORE DELETE ON fingerprint_enrollments
    BEGIN SELECT RAISE(ABORT, 'Enrolment records cannot be deleted'); END;

    CREATE TABLE attendance_punches (
      id             INTEGER PRIMARY KEY,
      staff_id       INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
      punched_at     TEXT NOT NULL, -- UTC ISO instant
      work_date      TEXT NOT NULL CHECK (${DATE('work_date')}), -- Pakistan working day
      enrollment_id  INTEGER NOT NULL REFERENCES fingerprint_enrollments(id) ON DELETE RESTRICT,
      score          REAL NOT NULL,
      created_at     TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX idx_punches_day ON attendance_punches(work_date, staff_id, punched_at);
    CREATE INDEX idx_punches_staff ON attendance_punches(staff_id, punched_at);
    CREATE TRIGGER trg_punches_no_update BEFORE UPDATE ON attendance_punches
    BEGIN SELECT RAISE(ABORT, 'Attendance punches cannot be changed; record a correction instead'); END;
    CREATE TRIGGER trg_punches_no_delete BEFORE DELETE ON attendance_punches
    BEGIN SELECT RAISE(ABORT, 'Attendance punches cannot be deleted'); END;

    CREATE TABLE attendance_corrections (
      id             INTEGER PRIMARY KEY,
      staff_id       INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
      work_date      TEXT NOT NULL CHECK (${DATE('work_date')}),
      check_in_at    TEXT, -- UTC ISO instant or NULL (= no check-in)
      check_out_at   TEXT, -- UTC ISO instant or NULL (= no check-out)
      reason         TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 300),
      created_by     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at     TEXT NOT NULL DEFAULT ${NOW},
      CHECK (check_out_at IS NULL OR check_in_at IS NOT NULL),
      CHECK (check_out_at IS NULL OR check_out_at > check_in_at)
    );
    CREATE INDEX idx_corrections_day ON attendance_corrections(work_date, staff_id, id);
    CREATE TRIGGER trg_corrections_no_update BEFORE UPDATE ON attendance_corrections
    BEGIN SELECT RAISE(ABORT, 'Corrections cannot be changed; record a new correction instead'); END;
    CREATE TRIGGER trg_corrections_no_delete BEFORE DELETE ON attendance_corrections
    BEGIN SELECT RAISE(ABORT, 'Corrections cannot be deleted'); END;
  `
}
