/**
 * Expected, user-facing errors. Anything else thrown in a handler is treated as an
 * internal error and its details are never sent to the UI.
 */
export class AppError extends Error {
  /**
   * @param {ErrorCode} code
   * @param {string} message  safe to show to the user
   * @param {object} [details] optional structured data for the UI (must be safe for the caller's role)
   */
  constructor(code, message, details) {
    super(message)
    this.code = code
    if (details !== undefined) this.details = details
  }
}

/** @typedef {'VALIDATION'|'UNAUTHENTICATED'|'FORBIDDEN'|'NOT_FOUND'|'CONFLICT'|'DUPLICATE'|'LOCKED'|'PASSWORD_CHANGE_REQUIRED'|'MAINTENANCE'|'CONFIRM_REQUIRED'|'CNIC_SETUP'|'CNIC_LOCKED'|'CNIC_UNREADABLE'|'INTERNAL'} ErrorCode */

export const validationError = (msg) => new AppError('VALIDATION', msg)
export const forbidden = (msg = 'You do not have permission to perform this action.') => new AppError('FORBIDDEN', msg)
export const notFound = (msg = 'Record not found.') => new AppError('NOT_FOUND', msg)
export const conflict = (msg) => new AppError('CONFLICT', msg)
