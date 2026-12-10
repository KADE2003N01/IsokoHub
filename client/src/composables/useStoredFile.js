// Read (new browser tab, the browser's own PDF/image viewer) or download a stored document.
// The file is fetched first with the caller's API client, so signed-in documents work too, and a
// missing file gives a clear message instead of an error page. The new tab has no link back to
// this page (opener cleared), and the temporary blob address is released after a while.
import { errMsg } from "./useApi.js";

async function fetchBlob(client, url) {
  try {
    const res = await client.get(url, { responseType: "blob" });
    return res.data;
  } catch (e) {
    // Error bodies arrive as a Blob too; read the server's message out of it.
    const body = e?.response?.data;
    if (body instanceof Blob) {
      try {
        const parsed = JSON.parse(await body.text());
        if (parsed?.error) throw new Error(parsed.error);
      } catch (inner) {
        if (inner instanceof SyntaxError) throw new Error(errMsg(e));
        throw inner;
      }
    }
    throw new Error(errMsg(e));
  }
}

/** Opens the document in a new tab. Call straight from a click (pop-up blockers). */
export async function readStoredFile(client, url) {
  const tab = window.open("", "_blank");
  if (tab) {
    tab.opener = null;
    tab.document.title = "Opening document…";
    tab.document.body.style.cssText = "font:16px system-ui,sans-serif;padding:2rem;color:#193B50";
    tab.document.body.textContent = "Opening document…";
  }
  try {
    const blob = await fetchBlob(client, url);
    const href = URL.createObjectURL(blob);
    if (tab) tab.location.replace(href);
    else window.open(href, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(href), 10 * 60 * 1000);
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/** Saves the document with its original name. */
export async function downloadStoredFile(client, url, name = "document") {
  const blob = await fetchBlob(client, url);
  const href = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60 * 1000);
}
