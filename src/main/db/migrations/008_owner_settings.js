/**
 * Migration 008 — stored defaults for owner settings.
 *
 * Owner settings live in the settings table (inside the database in %APPDATA%), so whatever the
 * owner chooses survives restarts and app updates. This writes the defaults as real rows, so the
 * stored configuration is always explicit rather than implied by code.
 *   - sign out after inactivity: 30 minutes
 *   - customer receipts: salon details and footer, automatic printing on, 1 copy, 72 mm print width
 *     (no printer is chosen until the owner selects one)
 */
const up = /* sql */ `
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('idle_timeout_minutes', '30'),
  ('receipt_printer_name', 'null'),
  ('receipt_auto_print', 'true'),
  ('receipt_copies', '1'),
  ('receipt_width_mm', '72'),
  ('receipt_salon_name', '"GLAMZONE SALON"'),
  ('receipt_address', '"Main Boulevard, Lahore"'),
  ('receipt_phone', '"042-1234567"'),
  ('receipt_whatsapp', '"0311-7654321"'),
  ('receipt_footer', '"Thank you for visiting Glamzone!"');
`

export default { id: 8, name: 'owner_settings', up }
