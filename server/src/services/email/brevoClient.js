// Talks to Brevo's transactional email HTTP API (HTTPS, not SMTP).
// Docs: https://developers.brevo.com/reference/sendtransacemail
// This file only knows how to deliver a finished message; it knows nothing about auth.

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";
const TIMEOUT_MS = 10_000;

export class EmailDeliveryError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "EmailDeliveryError";
    this.code = code;
  }
}

/**
 * Hands one message to Brevo. Resolves with Brevo's messageId when Brevo ACCEPTS it.
 * Accepted is not the same as delivered: the email can still bounce or land in spam.
 */
export async function sendWithBrevo({ apiKey, sender, to, subject, html, text }) {
  let response;
  try {
    response = await fetch(BREVO_URL, {
      method: "POST",
      headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender,
        to: [to],
        subject,
        htmlContent: html,
        textContent: text,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err.name === "TimeoutError";
    throw new EmailDeliveryError(
      timedOut ? `Brevo did not respond within ${TIMEOUT_MS / 1000}s` : "Brevo network request failed",
      timedOut ? "BREVO_TIMEOUT" : "BREVO_NETWORK_ERROR",
    );
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerCode = typeof body.code === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(body.code) ? body.code : null;
    throw new EmailDeliveryError(
      `Brevo rejected the email (HTTP ${response.status}${providerCode ? `, ${providerCode}` : ""})`,
      providerCode ? `BREVO_${providerCode.toUpperCase()}` : `BREVO_HTTP_${response.status}`,
    );
  }
  return typeof body.messageId === "string" ? body.messageId : null;
}
