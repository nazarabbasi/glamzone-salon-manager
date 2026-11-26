/**
 * Sends Glamzone's account emails (setup verification, password reset, notices) through the owner's
 * sending account (security/mailSettings.js). Main process only.
 *
 * `createTransport(options)` is nodemailer's in the app; tests inject a recording stand-in or point
 * the real nodemailer at a local SMTP server. Messages are plain text: no remote images, no tracking.
 */
const FROM_NAME = 'Glamzone Salon Manager'
const SEND_TIMEOUT_MS = 30_000

/**
 * @param {{ settings: ReturnType<import('../security/mailSettings.js').createMailSettingsStore>,
 *           createTransport: (options: object) => { sendMail(msg: object): Promise<any>, verify(): Promise<any>, close?(): void } }} deps
 */
export function createMailer({ settings, createTransport }) {
  const timeoutOpts = { connectionTimeout: SEND_TIMEOUT_MS, greetingTimeout: SEND_TIMEOUT_MS, socketTimeout: SEND_TIMEOUT_MS }

  async function withTransport(options, fn) {
    const { from, ...smtp } = options
    const t = createTransport({ ...smtp, ...timeoutOpts })
    try {
      return await fn(t, from)
    } finally {
      t.close?.()
    }
  }

  return {
    isConfigured: () => settings.transportOptions() !== null,
    status: () => settings.status(),

    /**
     * Check a sending account by logging in to the mail server (nothing is sent, nothing saved).
     * @returns {Promise<void>} rejects with a readable message
     */
    async verifyAccount(address, password) {
      try {
        await withTransport(settings.candidateOptions(address, password), (t) => t.verify())
      } catch (err) {
        throw new Error(describeSmtpError(err))
      }
    },

    /** @param {{ to: string, subject: string, text: string }} msg */
    async send({ to, subject, text, html }) {
      const options = settings.transportOptions()
      if (!options) throw new Error('Email is not set up on this computer.')
      try {
        return await withTransport(options, (t, from) => t.sendMail({ from: { name: FROM_NAME, address: from }, to, subject, text, ...(html ? { html } : {}) }))
      } catch (err) {
        throw new Error(describeSmtpError(err))
      }
    }
  }
}

/** Turn SMTP/network errors into something the owner can act on (never includes the password). */
export function describeSmtpError(err) {
  const code = err?.code ?? ''
  const response = String(err?.response ?? err?.message ?? '')
  if (code === 'EAUTH' || /535|534|Username and Password not accepted|Application-specific password required/i.test(response)) {
    return 'The email account rejected the sign-in. Check the Gmail address and use a 16-character App Password (Google Account → Security → 2-Step Verification → App passwords), not your normal Gmail password.'
  }
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION'].includes(code)) {
    return 'Could not reach the email server. Check the internet connection and try again.'
  }
  if (code === 'EENVELOPE') return 'The email address was refused by the mail server.'
  return 'The email could not be sent. Please try again.'
}
