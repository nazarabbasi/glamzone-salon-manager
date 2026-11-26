import CopyrightFooter from '../../components/CopyrightFooter'
import { BrandLogo } from '../../components/Brand'

/**
 * Split-screen layout shared by setup, login and forced password change.
 * The deep-plum brand panel carries the original GLAMZONE / by Sonia Imran logo (ivory version, ~215 px,
 * upper left) over slow, soft ambient shapes. `aside` (sign-in screen only) replaces the brand text with
 * the staff attendance panel. The form side stays completely still.
 */
export default function AuthLayout({ title, subtitle, children, footer, aside = null, wide = false }) {
  return (
    <div className="auth-screen">
      <aside className="auth-brand">
        <div className="auth-ambient" aria-hidden="true">
          <span className="amb amb-1" />
          <span className="amb amb-2" />
          <span className="amb amb-3" />
          <span className="amb-ring" />
        </div>
        <div className="auth-logo">
          <BrandLogo tone="light" width={215} />
          <span className="auth-logo-rule" aria-hidden="true" />
          <span className="auth-logo-tag">Salon Management System</span>
        </div>
        {aside ?? (
          <div className="auth-brand-copy">
            <h2>Your salon, beautifully organised.</h2>
            <p>Customer visits and history, payments, inventory and staff attendance in one place — stored securely on this computer.</p>
          </div>
        )}
        <div className="auth-brand-foot">Offline · data stays on this PC</div>
      </aside>
      <main className="auth-panel">
        <div className={`auth-card${wide ? ' auth-card-wide' : ''}`}>
          <h1>{title}</h1>
          {subtitle && <p className="muted auth-subtitle">{subtitle}</p>}
          {children}
        </div>
        {footer && <div className="auth-footer">{footer}</div>}
        <CopyrightFooter className="app-copyright-auth" />
      </main>
    </div>
  )
}
