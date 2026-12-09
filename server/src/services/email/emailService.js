// The one place the app sends email from. Auth code calls these functions with plain
// data; this file picks the template and the delivery method.
//
// Delivery:
//   - Brevo HTTP API when BREVO_API_KEY + BREVO_SENDER_EMAIL are set.
//   - Otherwise (development only) the email is printed to the server console so you
//     can test sign-up without an email account. Production refuses to start without Brevo.
import { config } from "../../config/env.js";
import { sendWithBrevo, EmailDeliveryError } from "./brevoClient.js";
import * as templates from "./templates.js";

export { EmailDeliveryError };

async function deliver(to, message) {
  if (!config.brevo.enabled) {
    console.log(`\n[email: dev console, NOT sent] To: ${to.email}\nSubject: ${message.subject}\n${message.text}\n`);
    return "console";
  }
  await sendWithBrevo({
    apiKey: config.brevo.apiKey,
    sender: { name: config.brevo.senderName, email: config.brevo.senderEmail },
    to,
    ...message,
  });
  return "brevo";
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
    return { via: await deliver({ email: user.email, name: user.name }, message) };
  } catch (err) {
    // Log the reason (it never contains the API key) but not the code or link in the email.
    console.error(`Email "${kind}" to user #${user.id} failed: ${err instanceof EmailDeliveryError ? err.message : err}`);
    return { via: null };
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
