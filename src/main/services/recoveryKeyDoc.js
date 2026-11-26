/**
 * The owner recovery key as a printable / PDF document (A4, Glamzone-branded).
 *
 * Built in the main process only for the key that was JUST generated (the route checks it against the
 * stored hash), shown or saved once at the owner's request, and never written anywhere else. Contains
 * only what the owner needs: the key, the owner account name, the date, and storage instructions — no
 * password, email address, CNICs or other sensitive data.
 */
import { brandAssets } from './branding.js'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** "XXXX-XXXX-..." groups for display. */
export const formatRecoveryKey = (canon) => canon.match(/.{4}/g).join('-')

/**
 * @param {{ key: string, username: string, displayName?: string, createdAt?: Date }} p  key already formatted
 */
export function recoveryKeyDocumentHtml({ key, username, displayName, createdAt = new Date() }) {
  const date = createdAt.toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const groups = key.split('-').map((g) => `<span>${esc(g)}</span>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>Glamzone owner recovery key</title>
<style>
  @page { size: A4; margin: 16mm; }
  html, body { margin: 0; padding: 0; background: #fff; color: #231c25; font: 11pt/1.5 "Segoe UI", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { max-width: 178mm; margin: 0 auto; }
  /* Header: the original GLAMZONE / by Sonia Imran logo (never stretched) and a thin dusty-rose rule. */
  .brand { display: flex; align-items: flex-end; justify-content: space-between; padding: 0 0 5mm; border-bottom: 1.5px solid #b98291; }
  .brand img { display: block; width: 58mm; height: auto; }
  .brand .name { font: 22pt/1 Constantia, "Palatino Linotype", Georgia, serif; letter-spacing: .08em; color: #342833; }
  .brand .sub { font-size: 8.5pt; letter-spacing: .14em; text-transform: uppercase; color: #6b5d69; }
  .brand .doc { text-align: right; font-size: 10pt; color: #342833; font-weight: 600; }
  .brand .doc span { display: block; font-weight: 400; color: #8e5566; font-size: 9pt; letter-spacing: .08em; text-transform: uppercase; }
  h1 { font-size: 17pt; margin: 9mm 0 2mm; }
  .lead { color: #4a4049; margin: 0 0 6mm; }
  .key { display: flex; flex-wrap: wrap; justify-content: center; gap: 3mm; border: 1.5px solid #b98291; border-radius: 10px; padding: 7mm 5mm; background: #f8f5f1; }
  .key span { font: 700 19pt/1 Consolas, "Courier New", monospace; letter-spacing: .12em; padding: 2mm 3mm; background: #fff; border: 1px solid #e9dbe3; border-radius: 6px; }
  table { width: 100%; border-collapse: collapse; margin: 6mm 0; font-size: 10.5pt; }
  td { padding: 2.2mm 0; border-bottom: 1px solid #eee5ea; vertical-align: top; }
  td:first-child { color: #6b6069; width: 45mm; }
  h2 { font-size: 12.5pt; margin: 7mm 0 2mm; }
  ol, ul { margin: 0; padding-left: 6mm; }
  li { margin: 1.2mm 0; }
  .warn { margin-top: 7mm; border-left: 4px solid #b3261e; background: #fdf1f0; padding: 4mm 5mm; border-radius: 0 8px 8px 0; }
  .warn strong { color: #8c1d18; }
  .foot { margin-top: 9mm; font-size: 8.5pt; color: #8a7f88; border-top: 1px solid #eee5ea; padding-top: 3mm; }
</style></head><body><div class="sheet">
  <div class="brand">${brandBlock()}<div class="doc">Owner recovery key<span>Keep private</span></div></div>
  <h1>Owner recovery key</h1>
  <p class="lead">This key lets the owner set a new password if it is forgotten, and unlocks the encrypted employee CNIC numbers on a new computer.</p>
  <div class="key" aria-label="Recovery key">${groups}</div>
  <table>
    <tr><td>Owner account</td><td><strong>${esc(username)}</strong>${displayName ? ` (${esc(displayName)})` : ''}</td></tr>
    <tr><td>Key created</td><td>${esc(date)} (Pakistan time)</td></tr>
    <tr><td>Used for</td><td>Owner password reset without email · unlocking CNIC records after a restore</td></tr>
  </table>
  <h2>How to store it</h2>
  <ol>
    <li>Keep this page (or the PDF on a USB drive) somewhere private and safe — <strong>not next to the salon computer</strong>.</li>
    <li>Do not email it, photograph it to WhatsApp, or keep it in cloud storage.</li>
    <li>Write the date above next to the key if you copy it by hand: Glamzone tells you which key opens an older backup by its date.</li>
    <li>When you create a new key, keep the old one too until you are sure no old backup needs it.</li>
  </ol>
  <div class="warn"><strong>Important:</strong> anyone with this key can reset the owner password. Glamzone keeps only a scrambled (hashed) form and can never show this key again. If both the registered email account and this key are lost, the owner password and the protected CNIC records may become permanently inaccessible.</div>
  <div class="foot">Glamzone Salon Manager · generated on the salon computer · this document contains no password, email address or customer data.</div>
</div></body></html>`
}

/** The original logo when loaded (the app); a plain wordmark otherwise (automated tests). */
function brandBlock() {
  const logo = brandAssets().documentLogo
  if (logo) return `<img src="${esc(logo)}" alt="GLAMZONE by Sonia Imran">`
  return '<div><div class="name">GLAMZONE</div><div class="sub">Salon Manager</div></div>'
}
