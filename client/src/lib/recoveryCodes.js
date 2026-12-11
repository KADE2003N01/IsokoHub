import { stamp } from "./format.js";
// Recovery codes are shown once. These helpers only build the text the person copies or
// downloads; nothing is stored, logged or sent anywhere.

export function recoveryCodesText(codes, account) {
  return [
    "IsokoHub Admin Portal: recovery codes",
    account ? `Account: ${account}` : null,
    `Created: ${stamp(new Date())}`,
    "",
    "Each code works only once. Use one if you can't use your authenticator app.",
    "Keep this somewhere safe and separate from your phone. Creating new codes cancels these.",
    "",
    ...codes,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/** true when copied. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function downloadText(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
