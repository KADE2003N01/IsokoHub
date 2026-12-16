// Email templates. Each function returns { subject, html, text }.
// To change wording or design, edit this file only; the auth code never builds email content.
// Emails use inline styles and a single-column table because many email apps ignore <style> blocks.

const BRAND = "IsokoHub";
const NAVY = "#193B50";
const TEAL = "#159B83";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function firstName(name) {
  return String(name || "").trim().split(/\s+/)[0] || "there";
}

/** Shared frame: logo bar, white card, footer. `body` is trusted HTML built below. */
function layout({ preview, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${BRAND}</title>
</head>
<body style="margin:0;padding:0;background:#f4f5f7;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preview)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
      <tr><td style="background:${NAVY};border-radius:12px 12px 0 0;padding:18px 28px;">
        <span style="font:800 20px/1 'Segoe UI',Helvetica,Arial,sans-serif;color:#ffffff;letter-spacing:-0.4px;">${BRAND}</span>
      </td></tr>
      <tr><td style="background:#ffffff;border-radius:0 0 12px 12px;padding:28px;font:15px/1.6 'Segoe UI',Helvetica,Arial,sans-serif;color:#2f2f2f;">
        ${body}
      </td></tr>
      <tr><td style="padding:16px 8px;font:12px/1.5 'Segoe UI',Helvetica,Arial,sans-serif;color:#6a6a6a;text-align:center;">
        You received this email because of activity on your ${BRAND} account.<br>
        ${BRAND} will never ask for your password or code by phone or chat.
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

const p = (html) => `<p style="margin:0 0 16px;">${html}</p>`;
const muted = (html) => `<p style="margin:16px 0 0;font-size:13px;color:#6a6a6a;">${html}</p>`;

function button(url, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;"><tr>
  <td style="background:${NAVY};border-radius:8px;">
    <a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 22px;font:600 15px 'Segoe UI',Helvetica,Arial,sans-serif;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a>
  </td></tr></table>`;
}

function codeBox(code) {
  return `<div style="margin:8px 0 20px;padding:14px;border:1px solid #e3e8ed;border-radius:10px;background:#f7f9fb;text-align:center;font:700 30px/1 'Consolas','Courier New',monospace;letter-spacing:8px;color:${NAVY};">${escapeHtml(code)}</div>`;
}

/** 6-digit code to confirm the email address. `link` opens the verify page with the code filled in. */
export function verifyEmailTemplate({ name, code, link, minutes }) {
  return {
    subject: `${code} is your ${BRAND} verification code`,
    html: layout({
      preview: `Your verification code is ${code}. It expires in ${minutes} minutes.`,
      body: [
        p(`Hi ${escapeHtml(firstName(name))},`),
        p(`Enter this code to confirm your email address and finish creating your ${BRAND} account:`),
        codeBox(code),
        p(`Or confirm with one click:`),
        button(link, "Confirm my email"),
        muted(`The code expires in ${minutes} minutes and can be used once. If you didn't create an account, you can ignore this email.`),
      ].join("\n"),
    }),
    text: [
      `Hi ${firstName(name)},`,
      ``,
      `Your ${BRAND} verification code is: ${code}`,
      ``,
      `Or open this link to confirm your email: ${link}`,
      ``,
      `The code expires in ${minutes} minutes and can be used once.`,
      `If you didn't create an account, you can ignore this email.`,
    ].join("\n"),
  };
}

/** 6-digit code for resetting a forgotten password. */
export function passwordResetTemplate({ name, code, minutes }) {
  return {
    subject: `${code} is your ${BRAND} password reset code`,
    html: layout({
      preview: `Your password reset code is ${code}. It expires in ${minutes} minutes.`,
      body: [
        p(`Hi ${escapeHtml(firstName(name))},`),
        p(`We received a request to reset the password for your ${BRAND} account. Enter this code on the reset page:`),
        codeBox(code),
        p(`The code expires in <strong>${minutes} minutes</strong> and can be used once.`),
        `<div style="margin:16px 0 0;padding:12px 14px;border-left:3px solid ${TEAL};background:#f7f9fb;font-size:14px;">
          <strong>Never share this code.</strong> ${BRAND} staff will never ask for it. Anyone with the code can change your password.
        </div>`,
        muted(`If you didn't ask to reset your password, ignore this email: your password stays the same.`),
      ].join("\n"),
    }),
    text: [
      `Hi ${firstName(name)},`,
      ``,
      `Your ${BRAND} password reset code is: ${code}`,
      ``,
      `It expires in ${minutes} minutes and can be used once.`,
      `Never share this code. ${BRAND} staff will never ask for it.`,
      ``,
      `If you didn't ask to reset your password, ignore this email: your password stays the same.`,
    ].join("\n"),
  };
}

export function welcomeTemplate({ name, role, appUrl }) {
  const vendor = role === "VENDOR";
  const next = vendor ? "Set up your shop and add your items so customers can start ordering." : "Browse local businesses and order ahead, for pickup or delivery where the business offers it.";
  const url = vendor ? `${appUrl}/vendor/setup` : appUrl;
  return {
    subject: `Welcome to ${BRAND}`,
    html: layout({
      preview: `Your ${BRAND} account is ready.`,
      body: [
        p(`Hi ${escapeHtml(firstName(name))},`),
        p(`Your ${BRAND} account is ready. ${next}`),
        button(url, vendor ? "Set up my shop" : `Open ${BRAND}`),
      ].join("\n"),
    }),
    text: [`Hi ${firstName(name)},`, ``, `Your ${BRAND} account is ready. ${next}`, ``, url].join("\n"),
  };
}

/** Security notice after a password change or reset. */
export function passwordChangedTemplate({ name, appUrl }) {
  const resetUrl = `${appUrl}/forgot-password`;
  return {
    subject: `Your ${BRAND} password was changed`,
    html: layout({
      preview: "If this was you, no action is needed.",
      body: [
        p(`Hi ${escapeHtml(firstName(name))},`),
        p(`The password for your ${BRAND} account was just changed, and other devices were signed out.`),
        p(`<strong>If this was you</strong>, no action is needed.`),
        p(`<strong style="color:${TEAL};">If it wasn't you</strong>, reset your password now to lock the other person out:`),
        button(resetUrl, "Reset my password"),
      ].join("\n"),
    }),
    text: [
      `Hi ${firstName(name)},`,
      ``,
      `The password for your ${BRAND} account was just changed, and other devices were signed out.`,
      `If this was you, no action is needed.`,
      `If it wasn't you, reset your password now: ${resetUrl}`,
    ].join("\n"),
  };
}

/** Security notice when a Google account is connected to an existing account. */
export function googleLinkedTemplate({ name, appUrl }) {
  return {
    subject: `Google sign-in added to your ${BRAND} account`,
    html: layout({
      preview: "You can now sign in with Google.",
      body: [
        p(`Hi ${escapeHtml(firstName(name))},`),
        p(`Your ${BRAND} account is now connected to Google, so you can sign in with the Google button.`),
        p(`If you didn't do this, reset your password and contact the ${BRAND} team.`),
        button(`${appUrl}/forgot-password`, "Reset my password"),
      ].join("\n"),
    }),
    text: [
      `Hi ${firstName(name)},`,
      ``,
      `Your ${BRAND} account is now connected to Google.`,
      `If you didn't do this, reset your password: ${appUrl}/forgot-password`,
    ].join("\n"),
  };
}

/**
 * Generic notice (admin onboarding invitations, staff invitations, recruitment updates).
 * `lines` are plain text (escaped here). `link` + `linkLabel` add a button.
 */
export function noticeTemplate({ name, subject, heading, lines = [], link = null, linkLabel = "Open", footnote = null }) {
  const body = [
    `<h1 style="margin:0 0 16px;font:700 20px/1.3 'Segoe UI',Helvetica,Arial,sans-serif;color:${NAVY};">${escapeHtml(heading || subject)}</h1>`,
    p(`Hi ${escapeHtml(firstName(name))},`),
    ...lines.map((l) => p(escapeHtml(l))),
    link ? button(link, linkLabel) : "",
    footnote ? muted(escapeHtml(footnote)) : "",
  ].join("\n");
  const text = [`Hi ${firstName(name)},`, "", ...lines, ...(link ? ["", `${linkLabel}: ${link}`] : []), ...(footnote ? ["", footnote] : [])].join("\n");
  return { subject, html: layout({ preview: lines[0] || subject, body }), text };
}
