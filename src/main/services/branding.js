/**
 * Glamzone brand artwork for documents made in the main process (thermal receipts, PDFs).
 *
 * The artwork itself lives in resources/branding (the original GLAMZONE / by Sonia Imran logo
 * supplied by the salon — raster PNG, not a vector master). main/index.js reads the two files
 * once at start-up and hands them over as data: URIs, so receipt and PDF windows need no file
 * access. Automated tests run without them and get the plain text header instead.
 */
let assets = Object.freeze({ receiptLogo: null, documentLogo: null })

/** @param {{ receiptLogo?: string|null, documentLogo?: string|null }} next  data: URIs */
export function setBrandAssets(next) {
  assets = Object.freeze({ ...assets, ...next })
}

export const brandAssets = () => assets

/** Receipt logo geometry: 576 × 212 px artwork printed 44 mm wide (inside the 40–48 mm target). */
export const RECEIPT_LOGO = Object.freeze({ widthMm: 44, heightMm: +((44 * 212) / 576).toFixed(2) })
