/**
 * An error whose message is safe to show to the user.
 * `code` is an optional machine-readable reason the frontend can react to
 * (for example EMAIL_NOT_VERIFIED).
 */
export class AppError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}
