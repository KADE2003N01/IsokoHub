// The one place the app sends email from. Auth code calls these functions with plain
// data; this file picks the template and the delivery method.
//
// Delivery:
//   - Brevo HTTP API when BREVO_API_KEY + BREVO_SENDER_EMAIL are set.
//   - Otherwise (development only) the email is printed to the server console so you
//     can test sign-up without an email account. Production refuses to start without Brevo.
//   - Offline mode (ISOKOHUB_ENV=offline, decision D-2) ALWAYS uses the console: nothing
//     leaves the machine, and the result is reported as "console" (captured, NOT sent).
import { config } from "../../config/env.js";
import { sendWithBrevo, EmailDeliveryError } from "./brevoClient.js";
import * as templates from "./templates.js";

export { EmailDeliveryError };

async function isDemoRecipient(user) {
  if (config.isOffline || !config.brevo.enabled || !Number.isSafeInteger(Number(user?.id))) return false;
  const { isDemoUser } = await import("../../utils/demo.js");
  return isDemoUser(user.id);
}

async function deliver(to, message) {
  if (config.isOffline || !config.brevo.enabled) {
    const text = process.env.PLATFORM_TEST_DATABASE_URL
      ? message.text
      : message.text.replace(/([?&]token=)[^&\s]+/gi, "$1[redacted]");
    const label = config.isOffline ? "offline local capture, NOT sent" : "dev console, NOT sent";
    console.log(`\n[email: ${label}] To: ${to.email}\nSubject: ${message.subject}\n${text}\n`);
    return { via: "console", providerMessageId: null };
  }
  const providerMessageId = await sendWithBrevo({
    apiKey: config.brevo.apiKey,
    sender: { name: config.brevo.senderName, email: config.brevo.senderEmail },
    to,
    ...message,
  });
  return { via: "brevo", providerMessageId };
}

/**
 * Sends and reports the outcome instead of throwing, so a temporary email problem
 * never breaks sign-up or login. Callers decide what to tell the user.
 *
 * Returns { via }:
 *   "brevo"   Brevo accepted the message (accepted is not a guarantee of inbox delivery)
 *   "console" development only: printed to the server console, nothing was sent
 *   null      delivery failed
 */
async function send(user, message, kind) {
  try {
    // IsokoHub demo accounts (utils/demo.js) are never emailed: their @example.com addresses
    // can't receive mail, and nothing about a demonstration should leave the platform. Checked
    // only when a real provider would deliver (the local console sends nothing), and loaded
    // lazily so this module stays free of the database client at import time.
    if (await isDemoRecipient(user)) {
      console.log(`Email "${kind}" to user #${user.id} not sent: demo account`);
      return { via: null, providerMessageId: null, errorCode: "DEMO_ACCOUNT" };
    }
    return await deliver({ email: user.email, name: user.name }, message);
  } catch (err) {
    const errorCode = err instanceof EmailDeliveryError ? err.code : "EMAIL_DELIVERY_FAILED";
    console.error(`Email "${kind}" to user #${user.id} failed (${errorCode || "EMAIL_DELIVERY_FAILED"})`);
    return { via: null, providerMessageId: null, errorCode: errorCode || "EMAIL_DELIVERY_FAILED" };
  }
}

export function sendVerificationCode(user, code) {
  const link = `${config.clientUrl}/verify-email?email=${encodeURIComponent(user.email)}&code=${code}`;
  const message = templates.verifyEmailTemplate({ name: user.name, code, link, minutes: config.expiry.verifyCodeMinutes });
  return send(user, message, "verify-email");
}

export function sendPasswordResetCode(user, code) {
  const message = templates.passwordResetTemplate({ name: user.name, code, minutes: config.expiry.resetCodeMinutes });
  return send(user, message, "password-reset");
}

export function sendWelcome(user) {
  return send(user, templates.welcomeTemplate({ name: user.name, role: user.role, appUrl: config.clientUrl }), "welcome");
}

export function sendPasswordChanged(user) {
  return send(user, templates.passwordChangedTemplate({ name: user.name, appUrl: config.clientUrl }), "password-changed");
}

export function sendGoogleLinked(user) {
  return send(user, templates.googleLinkedTemplate({ name: user.name, appUrl: config.clientUrl }), "google-linked");
}

/** A generic notice to `to` ({ email, name }); see templates.noticeTemplate. Returns { via }. */
export function sendNotice(to, notice) {
  return send({ id: to.id ?? "-", email: to.email, name: to.name }, templates.noticeTemplate({ name: to.name, ...notice }), notice.kind || "notice");
}

export const appUrl = (path = "/") => `${config.clientUrl}${path}`;
