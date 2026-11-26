/**
 * The original Glamzone artwork (GLAMZONE / by Sonia Imran), from resources/branding — never redrawn
 * with a font, never stretched (fixed width, height auto, object-fit: contain). See Logo-Placement-Guide.md.
 *
 *  <BrandLogo tone="dark" />    full logo, black version, for light surfaces (splash, documents)
 *  <BrandLogo tone="light" />   full logo, ivory version, for the deep-plum sign-in / setup panel
 *  <SidebarWordmark />          GLAMZONE wordmark from the sidebar artwork + "Salon Manager" label
 *  <Monogram />                 the G from the original wordmark (collapsed sidebar)
 */
import fullBlack from '@brand/01_Glamzone_Full_Logo_Black_Transparent.png'
import fullIvory from '@brand/02_Glamzone_Full_Logo_Ivory_Transparent.png'
import sidebarWordmark from '@brand/07_Glamzone_Sidebar_Wordmark_Transparent.png'
import monogram from '@brand/04_Glamzone_G_Monogram_Transparent.png'

const ALT = 'GLAMZONE by Sonia Imran'

export function BrandLogo({ tone = 'dark', width = 220, className = '' }) {
  return <img className={`brand-logo ${className}`} src={tone === 'light' ? fullIvory : fullBlack} alt={ALT} width={width} draggable="false" />
}

/**
 * Expanded sidebar. The artwork's small "SALON MANAGER" line would be ~3 px tall at sidebar size, so
 * the image is cropped to its GLAMZONE lettering (no scaling change) and the label is live text beneath.
 * On the plum sidebar the dark artwork is shown in ivory with a CSS filter (no recoloured copy).
 */
export function SidebarWordmark() {
  return (
    <div className="sidebar-wordmark" aria-label="Glamzone Salon Manager">
      <span className="sidebar-wordmark-crop">
        <img src={sidebarWordmark} alt="" draggable="false" />
      </span>
      <span className="sidebar-wordmark-sub">Salon Manager</span>
    </div>
  )
}

export function Monogram({ size = 40, className = '' }) {
  return (
    <span className={`brand-monogram ${className}`} style={{ width: size, height: size }} aria-label="Glamzone">
      <img src={monogram} alt="" draggable="false" />
    </span>
  )
}
