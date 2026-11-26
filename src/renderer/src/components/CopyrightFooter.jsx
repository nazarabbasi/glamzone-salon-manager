/**
 * Developer attribution shown at the bottom of every screen. The year follows the computer's
 * clock, so it never needs editing. Attribution only — the salon's data belongs to the salon.
 */
export default function CopyrightFooter({ className = '' }) {
  const year = new Date().getFullYear()
  return (
    <footer className={`app-copyright ${className}`.trim()}>
      © {year} Glamzone Salon. All Rights Reserved. Developed by Nazar Abbasi.
    </footer>
  )
}
